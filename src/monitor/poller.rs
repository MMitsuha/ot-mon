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
}

impl DeviceState {
    /// Records a successful poll. Returns the outage length when this ends one.
    fn mark_reachable(&mut self) -> Option<Duration> {
        self.unreachable_since.take().map(|since| since.elapsed())
    }

    /// Records a failed poll. Returns `true` only when this starts an outage.
    fn mark_unreachable(&mut self) -> bool {
        // A failed poll interrupts a sequence of observed disconnections.
        self.disconnect_streaks.clear();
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

    fn streak(&self, line: &str) -> u32 {
        self.disconnect_streaks.get(line).copied().unwrap_or(0)
    }

    /// Starts the streaks of freshly relogged lines over.
    fn reset_streaks(&mut self, lines: &HashSet<String>) {
        self.disconnect_streaks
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

    let threshold = app.config.monitor.disconnect_threshold;
    let over_threshold = state.record_lines(&status.multidial, threshold);
    if over_threshold.is_empty() || device.dry {
        return;
    }

    if let Some(remaining) = app.relogin_cooldown.remaining(&device.ip) {
        // Nothing is relogged, so each line is reported only on the poll that
        // takes it to the threshold. Its streak carries on: the first poll
        // after the cooldown relogins the lines that are still down.
        let reached: HashSet<String> = over_threshold
            .into_iter()
            .filter(|line| state.streak(line) == threshold)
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
                lines: disconnected_lines(&status.multidial, &reached, state),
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
            lines: disconnected_lines(&status.multidial, &over_threshold, state),
            cooldown_remaining: None,
        })
        .await;

    let summary = relogin::relogin_device(
        app,
        device,
        ReloginScope::Selected(&over_threshold),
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

/// The lines named in `keys`, for a disconnect alert.
fn disconnected_lines(
    lines: &[DialStatus],
    keys: &HashSet<String>,
    state: &DeviceState,
) -> Vec<DisconnectedLine> {
    lines
        .iter()
        .filter(|line| keys.contains(&line.line_key()))
        .map(|line| DisconnectedLine {
            key: line.line_key(),
            macaddr: line.macaddr.clone(),
            ipaddr: line.ipaddr.clone(),
            status: line.status.clone(),
            consecutive_disconnects: state.streak(&line.line_key()),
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

    fn line(tag: &str, status: &str, macaddr: &str) -> DialStatus {
        DialStatus {
            tag: tag.to_string(),
            status: status.to_string(),
            macaddr: macaddr.to_string(),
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
}

#[cfg(test)]
mod workflow_tests {
    use super::{DeviceState, poll_network_status};
    use crate::config::DeviceConfig;
    use crate::context::AppContext;
    use crate::notify::events::{Notifier, NotifyMessage};
    use crate::notify::messages;
    use crate::test_support::{
        LOGIN_INFO_PATH, RANDOM_LOGIN_PATH, TestServer, app_context, fake_device, fake_srun,
        hourly_cooldown, ok,
    };
    use serde_json::json;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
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
