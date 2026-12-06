use crate::api::probe::{NoPublicIp, ProbeOutcome, ProbeTarget};
use crate::api::types::DialStatus;
use crate::config::DeviceConfig;
use crate::context::AppContext;
use crate::db::models::{HardwareStatusDoc, PppoeStatusDoc};
use crate::error::OtMonError;
use crate::monitor::relogin::{self, ReloginScope, ReloginTrigger};
use crate::notify::events::{DisconnectedLine, Notifier, NotifyMessage};
use crate::notify::messages::format_duration;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

/// What the poller remembers about one device between rounds.
#[derive(Default)]
struct DeviceState {
    /// Set while the device is unreachable, so the alert fires once per outage
    /// instead of every round.
    unreachable_since: Option<Instant>,
    /// Consecutive polls each line has been seen disconnected, by line key.
    disconnect_streaks: HashMap<String, u32>,
    /// Since when each connected line's reported upstream has stayed below the
    /// slow-line threshold, by line key. A missing entry means it is not slow.
    low_upspeed_since: HashMap<String, Instant>,
    /// When this device was last probed over SSH. Probes are spaced at least
    /// one slow-speed window apart, even when different lines go slow at
    /// different times, so the daemon does not connect to a device often.
    last_probe_at: Option<Instant>,
}

impl DeviceState {
    /// Records a successful poll. Returns the outage length when this ends one.
    fn mark_reachable(&mut self) -> Option<Duration> {
        self.unreachable_since.take().map(|since| since.elapsed())
    }

    /// Records a failed poll. Returns `true` only when this starts an outage.
    fn mark_unreachable(&mut self) -> bool {
        // A failed poll interrupts a sequence of observed disconnections and
        // low-speed stretches.
        self.disconnect_streaks.clear();
        self.low_upspeed_since.clear();
        if self.unreachable_since.is_some() {
            return false;
        }
        self.unreachable_since = Some(Instant::now());
        true
    }

    /// Updates the streaks from one status snapshot and returns the keys of the
    /// lines whose streak reached `threshold`.
    fn record_lines(&mut self, lines: &[DialStatus], threshold: u32) -> HashSet<String> {
        let observed: HashMap<_, _> = lines
            .iter()
            .map(|line| (line.line_key(), line.needs_relogin()))
            .collect();

        // Missing lines break the consecutive sequence and should not leave
        // stale counters behind when the device configuration changes.
        self.disconnect_streaks
            .retain(|line, _| observed.contains_key(line));
        for (line, disconnected) in observed {
            if disconnected {
                let streak = self.disconnect_streaks.entry(line).or_insert(0);
                *streak = streak.saturating_add(1);
            } else {
                self.disconnect_streaks.remove(&line);
            }
        }

        self.disconnect_streaks
            .iter()
            .filter(|&(_, &streak)| streak >= threshold)
            .map(|(line, _)| line.clone())
            .collect()
    }

    /// Tracks how long each connected line has stayed below `threshold`
    /// bytes/s. A line that recovers, disappears or stops reporting its speed
    /// is dropped, so only a continuous low-speed stretch counts.
    fn record_upspeed(&mut self, lines: &[DialStatus], threshold: u64) {
        let slow: HashMap<_, _> = lines
            .iter()
            .filter(|line| line.is_upspeed_low(threshold))
            .map(|line| (line.line_key(), ()))
            .collect();
        self.low_upspeed_since
            .retain(|line, _| slow.contains_key(line));
        for line in slow.into_keys() {
            self.low_upspeed_since
                .entry(line)
                .or_insert_with(Instant::now);
        }
    }

    /// Indices of lines that have stayed slow for at least `minimum` and can
    /// be relogged.
    fn probe_candidates(&self, lines: &[DialStatus], minimum: Duration) -> Vec<usize> {
        lines
            .iter()
            .enumerate()
            .filter(|(_, line)| {
                !line.macaddr.is_empty()
                    && self
                        .low_upspeed_since
                        .get(&line.line_key())
                        .is_some_and(|since| since.elapsed() >= minimum)
            })
            .map(|(index, _)| index)
            .collect()
    }

    /// Whether another SSH probe is allowed yet.
    fn may_probe(&self, minimum_gap: Duration) -> bool {
        self.last_probe_at
            .is_none_or(|at| at.elapsed() >= minimum_gap)
    }

    fn streak(&self, line: &str) -> u32 {
        self.disconnect_streaks.get(line).copied().unwrap_or(0)
    }

    /// Starts the streaks of freshly relogged lines over.
    fn reset_streaks(&mut self, lines: &HashSet<String>) {
        self.disconnect_streaks
            .retain(|line, _| !lines.contains(line));
    }

    /// Restarts the slow-speed window of probed lines, so the next probe of
    /// them waits another full window.
    fn reset_low_upspeed(&mut self, lines: &HashSet<String>) {
        self.low_upspeed_since
            .retain(|line, _| !lines.contains(line));
    }
}

pub async fn run(app: Arc<AppContext>, notifier: Notifier, cancel: CancellationToken) {
    let monitor = &app.config.monitor;
    let interval = Duration::from_secs(monitor.poll_interval_secs);
    // Disabled devices are never polled, so they get no state either.
    let mut devices: Vec<(&DeviceConfig, DeviceState)> = app
        .config
        .monitored_devices()
        .map(|device| (device, DeviceState::default()))
        .collect();
    tracing::info!(
        devices = devices.len(),
        interval_secs = monitor.poll_interval_secs,
        disconnect_threshold = monitor.disconnect_threshold,
        dead_line_upspeed = monitor.dead_line_upspeed_bytes_per_sec,
        slow_window_secs = monitor.dead_line_low_speed_secs,
        probe_enabled = app.outbound_probe.enabled(),
        "ℹ️ 状态轮询启动"
    );

    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                tracing::info!("ℹ️ 状态轮询已停止");
                break;
            }
            _ = tokio::time::sleep(interval) => {}
        }

        for (device, state) in &mut devices {
            poll_network_status(&app, device, state, &notifier).await;
            poll_hardware_status(&app, device).await;
        }
    }
}

async fn poll_network_status(
    app: &AppContext,
    device: &DeviceConfig,
    state: &mut DeviceState,
    notifier: &Notifier,
) {
    let status = match app.device_client.get_pppoe_status(&device.ip).await {
        Ok(status) => status,
        Err(error) => {
            report_unreachable(device, error, state, notifier).await;
            return;
        }
    };

    if let Some(outage) = state.mark_reachable() {
        tracing::info!(
            device = %device.name,
            outage = %format_duration(outage),
            "🟢 设备已恢复"
        );
        notifier
            .send(NotifyMessage::DeviceRecovered {
                device_name: device.name.clone(),
                outage,
            })
            .await;
    }

    if let Err(error) = app
        .mongo
        .insert_status(PppoeStatusDoc::new(device, &status))
        .await
    {
        tracing::error!(device = %device.name, %error, "❌ 保存状态到 MongoDB 失败");
    }

    let monitor = &app.config.monitor;
    let threshold = monitor.disconnect_threshold;
    let mut over_threshold = state.record_lines(&status.multidial, threshold);
    state.record_upspeed(&status.multidial, monitor.dead_line_upspeed_bytes_per_sec);

    // A connected line below the speed threshold may simply be idle. Only once
    // it has stayed slow for the configured window does the poller SSH into
    // the device to see whether the line can still obtain a public IP.
    let mut probe_failures = HashMap::new();
    let slow_window = Duration::from_secs(monitor.dead_line_low_speed_secs);
    if !device.dry && app.outbound_probe.enabled() && state.may_probe(slow_window) {
        let candidates = state.probe_candidates(&status.multidial, slow_window);
        if !candidates.is_empty() {
            state.last_probe_at = Some(Instant::now());
            probe_slow_lines(
                app,
                device,
                state,
                &status.multidial,
                &candidates,
                &mut over_threshold,
                &mut probe_failures,
            )
            .await;
        }
    }

    if over_threshold.is_empty() || device.dry {
        return;
    }

    if let Some(remaining) = app.relogin_cooldown.remaining(&device.ip) {
        // Nothing is relogged, so each line is reported only on the poll that
        // takes it to the threshold. Its streak carries on: the first poll
        // after the cooldown relogins the lines that are still down. A line
        // the probe just confirmed has no public IP is reported once.
        let reached: HashSet<String> = over_threshold
            .into_iter()
            .filter(|line| state.streak(line) == threshold || probe_failures.contains_key(line))
            .collect();
        if reached.is_empty() {
            return;
        }
        tracing::warn!(
            device = %device.name,
            lines = reached.len(),
            threshold,
            remaining = %format_duration(remaining),
            "🔴 检测到线路断线，自动重拨冷却中，暂不重拨"
        );
        notifier
            .send(NotifyMessage::LineDisconnected {
                device_name: device.name.clone(),
                lines: disconnected_lines(&status.multidial, &reached, state, &probe_failures),
                cooldown_remaining: Some(remaining),
            })
            .await;
        return;
    }

    tracing::warn!(
        device = %device.name,
        lines = over_threshold.len(),
        threshold,
        "🔴 检测到线路断线"
    );
    notifier
        .send(NotifyMessage::LineDisconnected {
            device_name: device.name.clone(),
            lines: disconnected_lines(&status.multidial, &over_threshold, state, &probe_failures),
            cooldown_remaining: None,
        })
        .await;

    let no_public_ip: HashSet<String> = probe_failures.keys().cloned().collect();
    let summary = relogin::relogin_device(
        app,
        device,
        ReloginScope::Selected {
            lines: &over_threshold,
            no_public_ip: &no_public_ip,
        },
        ReloginTrigger::AutoDisconnect,
    )
    .await;
    // A relogin the cooldown refused replaced nothing, so those lines keep
    // their streaks and are not reported again while it lasts.
    if summary.cooldown_remaining().is_none() {
        state.reset_streaks(&over_threshold);
    }
    notifier
        .send(NotifyMessage::ReloginComplete { summary })
        .await;
}

/// Probes the lines that stayed slow long enough and folds the result into
/// this poll: confirmed no-public-IP lines become relogin candidates, while
/// lines that still have a public IP are left alone even at a low speed.
/// Every probed line's slow-speed window restarts, so the daemon does not
/// connect to the device again for another window.
async fn probe_slow_lines(
    app: &AppContext,
    device: &DeviceConfig,
    state: &mut DeviceState,
    lines: &[DialStatus],
    candidates: &[usize],
    over_threshold: &mut HashSet<String>,
    probe_failures: &mut HashMap<String, NoPublicIp>,
) {
    let targets: Vec<ProbeTarget> = candidates
        .iter()
        .map(|&index| {
            let line = &lines[index];
            ProbeTarget {
                interface: if line.practicnic.is_empty() {
                    line.logicnic.clone()
                } else {
                    line.practicnic.clone()
                },
                ipaddr: line.ipaddr.clone(),
            }
        })
        .collect();
    let keys: Vec<String> = candidates
        .iter()
        .map(|&index| lines[index].line_key())
        .collect();

    tracing::info!(
        device = %device.name,
        lines = targets.len(),
        "🔄 线路持续低速，开始出网探测"
    );

    let outcomes = match app.outbound_probe.probe(&device.ip, &targets).await {
        Ok(outcomes) => outcomes,
        Err(error) => {
            tracing::warn!(
                device = %device.name,
                %error,
                "⚠️ 出网探测失败，本轮不判定线路"
            );
            state.reset_low_upspeed(&keys.into_iter().collect());
            return;
        }
    };

    for (key, outcome) in keys.iter().zip(outcomes) {
        match outcome {
            Some(ProbeOutcome::PublicIp(public_ip)) => tracing::info!(
                device = %device.name,
                line = %key,
                %public_ip,
                "ℹ️ 线路持续低速但仍有公网 IP，判定正常"
            ),
            Some(ProbeOutcome::NoPublicIp(reason)) => {
                tracing::warn!(
                    device = %device.name,
                    line = %key,
                    %reason,
                    "🔴 线路已连接但查不到公网 IP"
                );
                over_threshold.insert(key.clone());
                probe_failures.insert(key.clone(), reason);
            }
            None => tracing::warn!(
                device = %device.name,
                line = %key,
                "⚠️ 出网探测没有返回该线路的结果"
            ),
        }
    }
    state.reset_low_upspeed(&keys.into_iter().collect());
}

/// The lines named in `keys`, for a disconnect alert.
fn disconnected_lines(
    lines: &[DialStatus],
    keys: &HashSet<String>,
    state: &DeviceState,
    probe_failures: &HashMap<String, NoPublicIp>,
) -> Vec<DisconnectedLine> {
    lines
        .iter()
        .filter(|line| keys.contains(&line.line_key()))
        .map(|line| {
            let key = line.line_key();
            DisconnectedLine {
                probe_failure: probe_failures.get(&key).cloned(),
                key,
                macaddr: line.macaddr.clone(),
                ipaddr: line.ipaddr.clone(),
                status: line.status.clone(),
                consecutive_disconnects: state.streak(&line.line_key()),
            }
        })
        .collect()
}

/// Handles a failed status poll. Only the first failure of an outage notifies;
/// repeated failures are logged without spamming the chat.
async fn report_unreachable(
    device: &DeviceConfig,
    error: OtMonError,
    state: &mut DeviceState,
    notifier: &Notifier,
) {
    if !state.mark_unreachable() {
        tracing::warn!(device = %device.name, %error, "🔴 设备持续不可达");
        return;
    }

    tracing::error!(device = %device.name, %error, "🔴 设备不可达");
    notifier
        .send(NotifyMessage::DeviceUnreachable {
            device_name: device.name.clone(),
            error,
        })
        .await;
}

async fn poll_hardware_status(app: &AppContext, device: &DeviceConfig) {
    match app.device_client.get_hardware_status(&device.ip).await {
        Ok(hardware) => {
            if let Err(error) = app
                .mongo
                .insert_hw_status(HardwareStatusDoc::new(device, hardware))
                .await
            {
                tracing::error!(device = %device.name, %error, "❌ 保存硬件状态到 MongoDB 失败");
            }
        }
        Err(error) => tracing::warn!(device = %device.name, %error, "⚠️ 获取硬件状态失败"),
    }
}

#[cfg(test)]
mod tests {
    use super::DeviceState;
    use crate::api::types::DialStatus;
    use std::collections::HashSet;
    use std::time::{Duration, Instant};

    fn line(tag: &str, status: &str, macaddr: &str) -> DialStatus {
        DialStatus {
            tag: tag.to_string(),
            status: status.to_string(),
            macaddr: macaddr.to_string(),
            ..DialStatus::default()
        }
    }

    fn speed_line(tag: &str, upspeed: i64) -> DialStatus {
        DialStatus {
            tag: tag.to_string(),
            status: "connected".to_string(),
            macaddr: "00:00:00:00:00:01".to_string(),
            upspeed: Some(upspeed),
            ..DialStatus::default()
        }
    }

    #[test]
    fn streaks_count_consecutive_disconnects_until_the_threshold() {
        let mut state = DeviceState::default();
        let lines = [
            line("wan1", "disconnected", "00:00:00:00:00:01"),
            line("wan2", "disconnected", ""),
            line("wan3", "connected", "00:00:00:00:00:03"),
        ];

        assert!(state.record_lines(&lines, 2).is_empty());
        assert_eq!(
            state.record_lines(&lines, 2),
            HashSet::from(["wan1".to_string()])
        );
        // Lines without a MAC are never relogin candidates.
        assert_eq!(state.streak("wan2"), 0);

        state.record_lines(&[line("wan1", "connected", "00:00:00:00:00:01")], 2);
        assert_eq!(state.streak("wan1"), 0);
    }

    #[test]
    fn missing_lines_clear_disconnect_history() {
        let mut state = DeviceState::default();
        state.record_lines(&[line("wan1", "disconnected", "00:00:00:00:00:01")], 1);
        assert_eq!(state.streak("wan1"), 1);

        state.record_lines(&[], 1);
        assert!(state.disconnect_streaks.is_empty());
    }

    #[test]
    fn streaks_saturate_and_reset_after_relogin_or_failed_polls() {
        let mut state = DeviceState::default();
        state
            .disconnect_streaks
            .insert("wan1".to_string(), u32::MAX);
        state.record_lines(&[line("wan1", "disconnected", "00:00:00:00:00:01")], 1);
        assert_eq!(state.streak("wan1"), u32::MAX);

        state.reset_streaks(&HashSet::from(["wan1".to_string()]));
        assert_eq!(state.streak("wan1"), 0);

        state.record_lines(&[line("wan1", "disconnected", "00:00:00:00:00:01")], 1);
        state.mark_unreachable();
        assert!(state.disconnect_streaks.is_empty());
    }

    #[test]
    fn reachability_changes_are_reported_once() {
        let mut state = DeviceState::default();
        assert_eq!(state.mark_reachable(), None);

        assert!(state.mark_unreachable());
        assert!(!state.mark_unreachable());

        assert!(state.mark_reachable().is_some());
        assert_eq!(state.mark_reachable(), None);
    }

    #[test]
    fn slow_speed_timers_need_a_continuous_stretch() {
        const DEAD: u64 = 10 * 1024;
        let mut state = DeviceState::default();
        let slow = [speed_line("wan1", 500)];

        state.record_upspeed(&slow, DEAD);
        assert_eq!(state.probe_candidates(&slow, Duration::ZERO), [0]);
        // Not slow for long enough yet: no SSH probe.
        assert!(
            state
                .probe_candidates(&slow, Duration::from_secs(600))
                .is_empty()
        );

        // Recovering for one poll restarts the window.
        let healthy = [speed_line("wan1", 5_000_000)];
        state.record_upspeed(&healthy, DEAD);
        assert!(state.low_upspeed_since.is_empty());
        state.record_upspeed(&slow, DEAD);
        assert!(
            state
                .probe_candidates(&slow, Duration::from_secs(600))
                .is_empty()
        );

        // A firmware that stops reporting speed clears the window too.
        let mut silent = slow.clone();
        silent[0].upspeed = None;
        state.record_upspeed(&silent, DEAD);
        assert!(state.low_upspeed_since.is_empty());
    }

    #[test]
    fn probe_candidates_need_a_mac_and_respect_the_probe_gap() {
        let mut state = DeviceState::default();
        let mut lines = [speed_line("wan1", 500), speed_line("wan2", 0)];
        lines[1].macaddr.clear();
        state.record_upspeed(&lines, 10 * 1024);
        state.low_upspeed_since.insert(
            "wan1".to_string(),
            Instant::now() - Duration::from_secs(600),
        );
        state.low_upspeed_since.insert(
            "wan2".to_string(),
            Instant::now() - Duration::from_secs(600),
        );

        assert_eq!(
            state.probe_candidates(&lines, Duration::from_secs(600)),
            [0]
        );

        assert!(state.may_probe(Duration::from_secs(600)));
        state.last_probe_at = Some(Instant::now());
        assert!(!state.may_probe(Duration::from_secs(600)));
        assert!(state.may_probe(Duration::ZERO));
    }

    #[test]
    fn failed_polls_clear_the_slow_speed_window() {
        let mut state = DeviceState::default();
        state.record_upspeed(&[speed_line("wan1", 500)], 10 * 1024);
        assert_eq!(state.low_upspeed_since.len(), 1);

        state.mark_unreachable();
        assert!(state.low_upspeed_since.is_empty());
    }
}

#[cfg(test)]
mod workflow_tests {
    use super::{DeviceState, poll_network_status};
    use crate::api::probe::{
        NoPublicIp, ProbeClient, ProbeError, ProbeFuture, ProbeOutcome, ProbeTarget,
    };
    use crate::config::DeviceConfig;
    use crate::context::AppContext;
    use crate::notify::events::{Notifier, NotifyMessage};
    use crate::notify::messages;
    use crate::test_support::{
        LOGIN_INFO_PATH, RANDOM_LOGIN_PATH, TestServer, app_context, fake_device, fake_srun,
        hourly_cooldown, ok,
    };
    use serde_json::json;
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tokio::sync::mpsc;

    fn device(dry: bool) -> DeviceConfig {
        DeviceConfig {
            name: "test-device".to_string(),
            ip: "127.0.0.1".to_string(),
            dry,
            disable: false,
            userinfo_path: None,
        }
    }

    struct Harness {
        _device_api: TestServer,
        srun_api: TestServer,
        app: AppContext,
        state: DeviceState,
        notifier: Notifier,
        notify_rx: mpsc::Receiver<NotifyMessage>,
    }

    impl Harness {
        async fn new(device_api: TestServer, device: DeviceConfig, threshold: u32) -> Self {
            let srun_api = fake_srun().await;
            let mut app = app_context(&device_api, &srun_api, vec![device]).await;
            app.config.monitor.disconnect_threshold = threshold;
            let (notifier, notify_rx) = Notifier::channel(16);
            Self {
                _device_api: device_api,
                srun_api,
                app,
                state: DeviceState::default(),
                notifier,
                notify_rx,
            }
        }

        /// Runs one network-status poll and returns the notifications it sent.
        async fn poll(&mut self) -> Vec<String> {
            let device = &self.app.config.devices[0];
            poll_network_status(&self.app, device, &mut self.state, &self.notifier).await;

            let mut sent = Vec::new();
            while let Ok(message) = self.notify_rx.try_recv() {
                sent.push(messages::render(&message));
            }
            sent
        }
    }

    /// An outbound probe that returns scripted results and counts its calls.
    struct FakeProbe {
        outcomes: Mutex<VecDeque<Result<Vec<Option<ProbeOutcome>>, ProbeError>>>,
        calls: AtomicUsize,
    }

    impl FakeProbe {
        fn new(outcomes: Vec<Result<Vec<Option<ProbeOutcome>>, ProbeError>>) -> Self {
            Self {
                outcomes: Mutex::new(VecDeque::from(outcomes)),
                calls: AtomicUsize::new(0),
            }
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl ProbeClient for FakeProbe {
        fn enabled(&self) -> bool {
            true
        }

        fn probe<'a>(&'a self, _device_ip: &'a str, targets: &'a [ProbeTarget]) -> ProbeFuture<'a> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let response = self.outcomes.lock().unwrap().pop_front();
            Box::pin(async move { response.unwrap_or_else(|| Ok(vec![None; targets.len()])) })
        }
    }

    fn slow_line() -> serde_json::Value {
        json!({"tag": "wan1", "status": "connected", "macaddr": "00:00:00:00:00:01",
               "ipaddr": "10.150.240.222", "upspeed": 500, "practicnic": "macvlan4vr0"})
    }

    #[tokio::test]
    async fn a_confirmed_no_public_ip_line_is_relogged_after_the_slow_window() {
        let device_api = fake_device(json!([slow_line()]), ok(r#"{"code":0}"#)).await;
        let mut harness = Harness::new(device_api, device(false), 1).await;
        let probe = Arc::new(FakeProbe::new(vec![Ok(vec![Some(
            ProbeOutcome::NoPublicIp(NoPublicIp::NoEcho("200".to_string())),
        )])]));
        harness.app.outbound_probe = probe.clone();

        // The first poll only starts the slow-speed window: no SSH connection.
        assert!(harness.poll().await.is_empty());
        assert_eq!(probe.calls(), 0);

        // Once the window has passed, the line is probed and replaced.
        harness.state.low_upspeed_since.insert(
            "wan1".to_string(),
            Instant::now() - Duration::from_secs(600),
        );
        let messages = harness.poll().await;
        assert_eq!(probe.calls(), 1);
        assert_eq!(messages.len(), 2, "{messages:?}");
        assert!(
            messages[0].contains("已连接但查不到公网 IP"),
            "{}",
            messages[0]
        );
        assert!(messages[1].starts_with("✅"), "{}", messages[1]);
        assert_eq!(harness.srun_api.requests_to(RANDOM_LOGIN_PATH).len(), 1);
    }

    #[tokio::test]
    async fn a_slow_line_with_a_public_ip_is_left_alone() {
        let device_api = fake_device(json!([slow_line()]), ok(r#"{"code":0}"#)).await;
        let mut harness = Harness::new(device_api, device(false), 1).await;
        let probe = Arc::new(FakeProbe::new(vec![Ok(vec![Some(
            ProbeOutcome::PublicIp("183.157.180.153".to_string()),
        )])]));
        harness.app.outbound_probe = probe.clone();
        harness.state.low_upspeed_since.insert(
            "wan1".to_string(),
            Instant::now() - Duration::from_secs(600),
        );

        assert!(harness.poll().await.is_empty());
        assert_eq!(probe.calls(), 1);
        assert!(harness.srun_api.requests().is_empty());
        assert!(harness.state.low_upspeed_since.is_empty());
    }

    #[tokio::test]
    async fn probes_are_spaced_for_the_whole_slow_window() {
        let device_api = fake_device(json!([slow_line()]), ok(r#"{"code":0}"#)).await;
        let mut harness = Harness::new(device_api, device(false), 1).await;
        let probe = Arc::new(FakeProbe::new(vec![
            Ok(vec![Some(ProbeOutcome::PublicIp(
                "183.157.180.153".to_string(),
            ))]),
            Ok(vec![Some(ProbeOutcome::PublicIp(
                "183.157.180.154".to_string(),
            ))]),
        ]));
        harness.app.outbound_probe = probe.clone();
        harness.state.low_upspeed_since.insert(
            "wan1".to_string(),
            Instant::now() - Duration::from_secs(600),
        );
        harness.poll().await;
        assert_eq!(probe.calls(), 1);

        // The line is slow again, but the device was probed just now.
        harness.state.low_upspeed_since.insert(
            "wan1".to_string(),
            Instant::now() - Duration::from_secs(600),
        );
        assert!(harness.poll().await.is_empty());
        assert_eq!(probe.calls(), 1);
    }

    #[tokio::test]
    async fn a_failed_probe_never_relogins_and_restarts_the_window() {
        let device_api = fake_device(json!([slow_line()]), ok(r#"{"code":0}"#)).await;
        let mut harness = Harness::new(device_api, device(false), 1).await;
        let probe = Arc::new(FakeProbe::new(vec![Err(ProbeError::Timeout)]));
        harness.app.outbound_probe = probe.clone();
        harness.state.low_upspeed_since.insert(
            "wan1".to_string(),
            Instant::now() - Duration::from_secs(600),
        );

        assert!(harness.poll().await.is_empty());
        assert_eq!(probe.calls(), 1);
        assert!(harness.srun_api.requests().is_empty());
        assert!(harness.state.low_upspeed_since.is_empty());
    }

    #[tokio::test]
    async fn relogins_a_line_once_it_reaches_the_threshold() {
        let device_api = fake_device(
            json!([
                {"tag": "wan1", "status": "disconnected", "macaddr": "00:00:00:00:00:01",
                 "ipaddr": "10.0.0.2", "nic": "eth0"},
                {"tag": "wan2", "status": "connected", "macaddr": "00:00:00:00:00:02", "nic": "eth1"},
            ]),
            ok(r#"{"code":0}"#),
        )
        .await;
        let mut harness = Harness::new(device_api, device(false), 2).await;

        assert!(harness.poll().await.is_empty());
        assert_eq!(
            harness.poll().await,
            [
                "🔴 <b>test-device</b>: 检测到 1 条线路断线\n  wan1 (00:00:00:00:00:01) [10.0.0.2]: disconnected (连续断线 2次)",
                "✅ <b>test-device</b>: 重拨完成\n替换: 1/2 条线路\n配置上传: 成功\n新MAC:\n  <code>02:00:00:00:00:00</code>",
            ]
        );
        // The relogin restarts the streak, so the still-offline line has to
        // reach the threshold again.
        assert!(harness.poll().await.is_empty());
        assert_eq!(harness.srun_api.requests_to(RANDOM_LOGIN_PATH).len(), 1);
    }

    #[tokio::test]
    async fn alerts_once_per_outage_and_reports_the_recovery() {
        let healthy = Arc::new(AtomicBool::new(false));
        let device_api = {
            let healthy = healthy.clone();
            TestServer::start(move |request| {
                if !healthy.load(Ordering::SeqCst) {
                    return ("503 Service Unavailable", "{}".to_string());
                }
                match request.path.as_str() {
                    LOGIN_INFO_PATH => ok(r#"{"code":0,"result":{"sn":"SN-0001"}}"#),
                    _ => ok(r#"{"totalline":1,"connectedline":1,"multidial":[
                        {"tag":"wan1","status":"connected","macaddr":"00:00:00:00:00:01"}]}"#),
                }
            })
            .await
        };
        let mut harness = Harness::new(device_api, device(false), 1).await;

        assert_eq!(
            harness.poll().await,
            ["🔴 <b>test-device</b>: 设备不可达\n原因: 设备返回 HTTP 503"]
        );
        assert!(harness.poll().await.is_empty());

        healthy.store(true, Ordering::SeqCst);
        assert_eq!(
            harness.poll().await,
            ["🟢 <b>test-device</b>: 设备已恢复 (断连 1s)"]
        );
        assert!(harness.poll().await.is_empty());
    }

    #[tokio::test]
    async fn a_paused_device_reports_each_disconnect_once_and_relogins_after_the_cooldown() {
        let device_api = fake_device(
            json!([{"tag": "wan1", "status": "disconnected", "macaddr": "00:00:00:00:00:01",
                    "ipaddr": "10.0.0.2", "nic": "eth0"}]),
            ok(r#"{"code":0}"#),
        )
        .await;
        let mut harness = Harness::new(device_api, device(false), 1).await;
        harness.app.relogin_cooldown = hourly_cooldown(1);
        let alert = |streak: u32| {
            format!(
                "🔴 <b>test-device</b>: 检测到 1 条线路断线\n  \
                 wan1 (00:00:00:00:00:01) [10.0.0.2]: disconnected (连续断线 {streak}次)"
            )
        };
        let relogged = "✅ <b>test-device</b>: 重拨完成\n替换: 1/1 条线路\n配置上传: 成功";
        let new_mac = "新MAC:\n  <code>02:00:00:00:00:00</code>";

        // The relogin that reaches the limit announces the cooldown.
        assert_eq!(
            harness.poll().await,
            [
                alert(1),
                format!(
                    "{relogged}\n⏸️ 1h 内已自动重拨 1 次，暂停自动重拨 1h (手动重拨不受影响)\n{new_mac}"
                ),
            ]
        );

        // The line is still down and reaches the threshold again: it is
        // reported once and not relogged while the cooldown lasts.
        let paused = harness.poll().await;
        assert_eq!(paused.len(), 1, "{paused:?}");
        // How much is left depends on the clock; `messages` tests its wording.
        let note = paused[0].strip_prefix(&format!("{}\n", alert(1))).unwrap();
        assert!(
            note.starts_with("⏸️ 自动重拨冷却中，剩余 ") && note.ends_with("，暂不重拨"),
            "{note}"
        );
        assert!(harness.poll().await.is_empty());
        assert_eq!(harness.srun_api.requests_to(RANDOM_LOGIN_PATH).len(), 1);

        // Once the cooldown is over the line is relogged, its streak intact.
        harness.app.relogin_cooldown = hourly_cooldown(2);
        assert_eq!(
            harness.poll().await,
            [alert(3), format!("{relogged}\n{new_mac}")]
        );
        assert_eq!(harness.srun_api.requests_to(RANDOM_LOGIN_PATH).len(), 2);
    }

    #[tokio::test]
    async fn dry_devices_are_monitored_without_relogin() {
        let device_api = fake_device(
            json!([{"tag": "wan1", "status": "disconnected", "macaddr": "00:00:00:00:00:01"}]),
            ok(r#"{"code":0}"#),
        )
        .await;
        let mut harness = Harness::new(device_api, device(true), 1).await;

        assert!(harness.poll().await.is_empty());
        assert!(harness.poll().await.is_empty());
        assert!(harness.srun_api.requests().is_empty());
    }
}
