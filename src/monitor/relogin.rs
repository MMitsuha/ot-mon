use crate::api::probe::{ProbeOutcome, ProbeTarget};
use crate::api::types::{DialStatus, NetworkLineConfig, NetworkLineEntry, NetworkLineMinimal};
use crate::config::DeviceConfig;
use crate::context::AppContext;
use crate::crypto;
use crate::db::models::ReloginEventDoc;
use crate::error::{OtMonError, Result};
use crate::monitor::cooldown::CooldownPolicy;
use crate::notify::messages::format_duration;
use bson::DateTime;
use std::collections::HashSet;
use std::time::Duration;

/// Extra srun-auto-dial batches allowed when a batch comes back short.
const LOGIN_RETRIES: u32 = 3;

pub struct ReloginSummary {
    pub device_name: String,
    pub total_lines: usize,
    pub replaced_count: usize,
    pub new_macs: Vec<String>,
    pub failed_logins: usize,
    pub config_uploaded: bool,
    pub error: Option<ReloginError>,
    /// Set when this relogin reached the device's automatic relogin limit, so
    /// the device's automatic relogins are now paused under this policy.
    pub started_cooldown: Option<CooldownPolicy>,
}

/// The step at which a relogin stopped, with the underlying error. `Display`
/// gives the technical text for logs; Telegram phrases it in `messages`.
#[derive(Debug, thiserror::Error)]
pub enum ReloginError {
    #[error("设备已禁用")]
    Disabled,
    #[error("设备配置为 dry 模式")]
    Dry,
    /// An automatic relogin of a device whose automatic relogins are paused.
    #[error("自动重拨冷却中，剩余 {}", format_duration(*.remaining))]
    CoolingDown { remaining: Duration },
    #[error("设备没有线路")]
    NoLines,
    #[error("获取状态失败: {0}")]
    Status(OtMonError),
    #[error("批量登录失败: {0}")]
    Login(OtMonError),
    #[error("配置上传失败: {0}")]
    Upload(OtMonError),
}

impl ReloginSummary {
    pub fn is_noop(&self) -> bool {
        self.replaced_count == 0 && self.failed_logins == 0 && self.error.is_none()
    }

    pub fn is_successful(&self) -> bool {
        self.is_noop() || (self.config_uploaded && self.failed_logins == 0 && self.error.is_none())
    }

    /// Time left in the cooldown that kept this relogin from running, if one did.
    pub fn cooldown_remaining(&self) -> Option<Duration> {
        match self.error {
            Some(ReloginError::CoolingDown { remaining }) => Some(remaining),
            _ => None,
        }
    }

    /// Status emoji shared by the Telegram summary and the log: ℹ️ nothing to
    /// do, ⏸️ paused by the cooldown, ✅ success, ⚠️ uploaded with problems,
    /// ❌ not uploaded.
    pub fn status_icon(&self) -> &'static str {
        if self.is_noop() {
            "ℹ️"
        } else if self.cooldown_remaining().is_some() {
            "⏸️"
        } else if self.is_successful() {
            "✅"
        } else if self.config_uploaded {
            "⚠️"
        } else {
            "❌"
        }
    }

    fn without_upload(
        device: &DeviceConfig,
        total_lines: usize,
        failed_logins: usize,
        error: Option<ReloginError>,
    ) -> Self {
        Self {
            device_name: device.name.clone(),
            total_lines,
            replaced_count: 0,
            new_macs: Vec::new(),
            failed_logins,
            config_uploaded: false,
            error,
            started_cooldown: None,
        }
    }

    fn after_upload(
        device: &DeviceConfig,
        total_lines: usize,
        new_macs: Vec<String>,
        failed_logins: usize,
        upload_error: Option<OtMonError>,
    ) -> Self {
        let config_uploaded = upload_error.is_none();
        Self {
            device_name: device.name.clone(),
            total_lines,
            replaced_count: if config_uploaded { new_macs.len() } else { 0 },
            new_macs,
            failed_logins,
            config_uploaded,
            error: upload_error.map(ReloginError::Upload),
            started_cooldown: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReloginTrigger {
    AutoDisconnect,
    DailySchedule,
    Manual,
}

impl ReloginTrigger {
    /// Whether the daemon started this relogin on its own. Only those count
    /// toward the relogin limit and wait out a cooldown.
    pub fn is_automatic(self) -> bool {
        matches!(self, Self::AutoDisconnect | Self::DailySchedule)
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::AutoDisconnect => "auto_disconnect",
            Self::DailySchedule => "daily_schedule",
            Self::Manual => "manual",
        }
    }
}

/// Which lines of a device a relogin replaces.
#[derive(Debug, Clone, Copy)]
pub enum ReloginScope<'a> {
    /// 断线重拨: every disconnected line that still has a MAC address.
    Disconnected,
    /// 断线重拨 limited to `lines` (the poller's over-threshold set).
    /// `no_public_ip` names the connected lines the outbound probe confirmed
    /// have no public IP; only those may be replaced while still connected.
    Selected {
        lines: &'a HashSet<String>,
        no_public_ip: &'a HashSet<String>,
    },
    /// 全量重拨: every line on the device.
    All,
}

impl ReloginScope<'_> {
    fn label(self) -> &'static str {
        match self {
            Self::Disconnected | Self::Selected { .. } => "断线重拨",
            Self::All => "全量重拨",
        }
    }

    /// Whether this relogin replaces the line. `probed_no_public_ip` holds the
    /// connected lines the manual outbound probe just found without a public
    /// IP; `Selected` carries the poller's own confirmed set.
    fn includes(self, line: &DialStatus, probed_no_public_ip: &HashSet<String>) -> bool {
        match self {
            Self::Disconnected => {
                let key = line.line_key();
                line.needs_relogin()
                    || (!line.macaddr.is_empty()
                        && !line.disable
                        && probed_no_public_ip.contains(&key))
            }
            // The status is re-read under the workflow lock, so a line that
            // reconnected since the poll is skipped unless the probe had just
            // confirmed it still has no public IP.
            Self::Selected {
                lines,
                no_public_ip,
            } => {
                let key = line.line_key();
                lines.contains(&key)
                    && !line.macaddr.is_empty()
                    && !line.disable
                    && (line.needs_relogin() || no_public_ip.contains(&key))
            }
            Self::All => true,
        }
    }
}

/// Replaces the MACs of the lines in `scope`: logs in fresh random MACs
/// through srun-auto-dial, uploads the new line configuration to the device
/// and records one event per attempted line. An automatic relogin of a device
/// in cooldown is refused; any other that goes on to log in counts toward the
/// relogin limit.
pub async fn relogin_device(
    app: &AppContext,
    device: &DeviceConfig,
    scope: ReloginScope<'_>,
    trigger: ReloginTrigger,
) -> ReloginSummary {
    if device.disable {
        tracing::warn!(
            device = %device.name,
            "⚠️ 设备已禁用，不能执行{}",
            scope.label()
        );
        return ReloginSummary::without_upload(device, 0, 0, Some(ReloginError::Disabled));
    }
    if device.dry {
        tracing::warn!(
            device = %device.name,
            "⚠️ 设备配置为 dry 模式，不能执行{}",
            scope.label()
        );
        return ReloginSummary::without_upload(device, 0, 0, Some(ReloginError::Dry));
    }

    let workflow_guard = app.srun.lock_relogin_workflow().await;
    // Checked under the workflow lock: the relogin this one waited for may
    // just have started a cooldown.
    if trigger.is_automatic()
        && let Some(remaining) = app.relogin_cooldown.remaining(&device.ip)
    {
        tracing::warn!(
            device = %device.name,
            remaining = %format_duration(remaining),
            "⚠️ 自动重拨冷却中，跳过{}",
            scope.label()
        );
        let error = ReloginError::CoolingDown { remaining };
        return ReloginSummary::without_upload(device, 0, 0, Some(error));
    }

    // Read the status under the workflow lock. A snapshot taken before waiting
    // for another relogin could otherwise restore that workflow's old MACs.
    let lines = match app.device_client.get_pppoe_status(&device.ip).await {
        Ok(status) => status.multidial,
        Err(error) => {
            return ReloginSummary::without_upload(device, 0, 0, Some(ReloginError::Status(error)));
        }
    };

    // 手动 /relogin 先看速度: 已连接且当前上行低于阈值的线路立即做出网探测,
    // 查不到公网 IP 的与断线一样替换; 速度正常的线路不探测。自动重拨使用
    // 轮询器已经做过的探测结果 (Selected)。
    let mut probed_no_public_ip = HashSet::new();
    if matches!(scope, ReloginScope::Disconnected) && app.outbound_probe.enabled() {
        let dead_line_upspeed = app.config.monitor.dead_line_upspeed_bytes_per_sec;
        let candidates: Vec<(String, ProbeTarget)> = lines
            .iter()
            .filter(|line| line.is_upspeed_low(dead_line_upspeed) && !line.macaddr.is_empty())
            .map(|line| (line.line_key(), ProbeTarget::from(line)))
            .collect();
        if !candidates.is_empty() {
            tracing::info!(
                device = %device.name,
                lines = candidates.len(),
                "🔄 手动重拨前出网探测..."
            );
            let targets: Vec<ProbeTarget> = candidates
                .iter()
                .map(|(_, target)| target.clone())
                .collect();
            match app.outbound_probe.probe(&device.ip, &targets).await {
                Ok(outcomes) => {
                    for ((key, _), outcome) in candidates.iter().zip(outcomes) {
                        if matches!(outcome, Some(ProbeOutcome::NoPublicIp(_))) {
                            probed_no_public_ip.insert(key.clone());
                        }
                    }
                }
                Err(error) => tracing::warn!(
                    device = %device.name,
                    %error,
                    "⚠️ 出网探测失败，只重拨状态断线的线路"
                ),
            }
        }
    }

    let total = lines.len();
    let replace_count = lines
        .iter()
        .filter(|line| scope.includes(line, &probed_no_public_ip))
        .count();
    if replace_count == 0 {
        // A full relogin covers every line, so only an empty device gets here.
        let error = matches!(scope, ReloginScope::All).then_some(ReloginError::NoLines);
        return ReloginSummary::without_upload(device, total, 0, error);
    }

    tracing::info!(
        device = %device.name,
        replace = replace_count,
        total,
        "🔄 开始{}...",
        scope.label()
    );
    let started_cooldown = count_toward_limit(app, device, trigger);

    let mut summary = match app
        .srun
        .login_random_until_success(
            replace_count as u32,
            LOGIN_RETRIES,
            device.userinfo_path.as_deref(),
        )
        .await
    {
        Ok(new_macs) => {
            // 仅拿到新 MAC 的线路使用精简格式，其余线路保留完整配置。
            let entries = build_network_entries(&lines, &new_macs, |line| {
                scope.includes(line, &probed_no_public_ip)
            });
            let upload_error = upload_config(app, device, &entries).await.err();
            let failed_logins = replace_count - new_macs.len();
            ReloginSummary::after_upload(device, total, new_macs, failed_logins, upload_error)
        }
        Err(error) => ReloginSummary::without_upload(
            device,
            total,
            replace_count,
            Some(ReloginError::Login(error)),
        ),
    };
    drop(workflow_guard);
    summary.started_cooldown = started_cooldown;
    log_completion(device, scope, trigger, &summary);

    let attempted = lines
        .iter()
        .filter(|line| scope.includes(line, &probed_no_public_ip));
    let events = build_relogin_events(device, attempted, trigger, &summary);
    if let Err(error) = app.mongo.insert_relogin_events(events).await {
        tracing::error!(device = %device.name, lines = replace_count, %error, "❌ 保存重拨事件失败");
    }
    summary
}

/// Counts an automatic relogin that is about to log in, whether or not it then
/// succeeds. Returns the policy when it reaches the limit and starts a cooldown.
fn count_toward_limit(
    app: &AppContext,
    device: &DeviceConfig,
    trigger: ReloginTrigger,
) -> Option<CooldownPolicy> {
    if !trigger.is_automatic() {
        return None;
    }
    let policy = app.relogin_cooldown.record(&device.ip)?;
    tracing::warn!(
        device = %device.name,
        limit = policy.limit,
        window = %format_duration(policy.window),
        cooldown = %format_duration(policy.cooldown),
        "⚠️ 自动重拨次数达到上限，暂停自动重拨"
    );
    Some(policy)
}

/// Logs a finished relogin with the status icon of its Telegram summary, at
/// the matching severity.
fn log_completion(
    device: &DeviceConfig,
    scope: ReloginScope<'_>,
    trigger: ReloginTrigger,
    summary: &ReloginSummary,
) {
    let device = &device.name;
    let trigger = trigger.as_str();
    let (replaced, total) = (summary.replaced_count, summary.total_lines);
    let (icon, label) = (summary.status_icon(), scope.label());

    if let Some(error) = &summary.error {
        tracing::error!(%device, %trigger, replaced, total, %error, "{icon} {label}完成");
    } else if summary.failed_logins > 0 {
        let failed_logins = summary.failed_logins;
        tracing::warn!(%device, %trigger, replaced, total, failed_logins, "{icon} {label}完成");
    } else {
        tracing::info!(%device, %trigger, replaced, total, "{icon} {label}完成");
    }
}

/// Relogins every device that is neither `dry` nor disabled, in turn. An
/// automatic fleet relogin reports the devices in cooldown as skipped.
pub async fn relogin_fleet(
    app: &AppContext,
    scope: ReloginScope<'_>,
    trigger: ReloginTrigger,
) -> Vec<ReloginSummary> {
    let mut summaries = Vec::new();
    for device in app.config.relogin_devices() {
        summaries.push(relogin_device(app, device, scope, trigger).await);
    }
    summaries
}

/// Pairs new MACs, in order, with the lines that `should_replace` selects.
fn build_network_entries(
    lines: &[DialStatus],
    new_macs: &[String],
    should_replace: impl Fn(&DialStatus) -> bool,
) -> Vec<NetworkLineEntry> {
    let mut macs = new_macs.iter();
    lines
        .iter()
        .map(|line| {
            if should_replace(line)
                && let Some(mac) = macs.next()
            {
                return NetworkLineMinimal::new(&line.nic, mac).into();
            }
            NetworkLineConfig::from_dial_status(line).into()
        })
        .collect()
}

fn build_relogin_events<'a>(
    device: &DeviceConfig,
    attempted: impl IntoIterator<Item = &'a DialStatus>,
    trigger: ReloginTrigger,
    summary: &ReloginSummary,
) -> Vec<ReloginEventDoc> {
    let failure = summary.error.as_ref().map(ToString::to_string);
    // Match the assignment order in build_network_entries. Unassigned lines
    // never reached the upload stage, even if that upload also failed.
    attempted
        .into_iter()
        .enumerate()
        .map(|(index, line)| {
            let (mac, error) = match summary.new_macs.get(index) {
                Some(mac) => (mac.as_str(), failure.as_deref()),
                None if matches!(summary.error, Some(ReloginError::Login(_))) => {
                    ("", failure.as_deref())
                }
                None => ("", Some("批量登录失败: 未获得可用 MAC")),
            };
            build_relogin_event(device, line, mac, trigger, error)
        })
        .collect()
}

fn build_relogin_event(
    device: &DeviceConfig,
    line: &DialStatus,
    mac: &str,
    trigger: ReloginTrigger,
    error: Option<&str>,
) -> ReloginEventDoc {
    ReloginEventDoc {
        device_ip: device.ip.clone(),
        device_name: device.name.clone(),
        macaddr: mac.to_string(),
        lineid: line.lineid,
        tag: line.line_key(),
        trigger: trigger.as_str().to_string(),
        success: error.is_none(),
        error_msg: error.map(str::to_string),
        login_data: None,
        timestamp: DateTime::now(),
    }
}

/// 加密配置并上传到设备
async fn upload_config(
    app: &AppContext,
    device: &DeviceConfig,
    entries: &[NetworkLineEntry],
) -> Result<()> {
    let encrypted = crypto::encrypt_request(entries)?;
    app.device_client
        .set_network_config(&device.ip, &encrypted)
        .await?;
    tracing::info!(device = %device.name, lines = entries.len(), "✅ 配置上传成功");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{ReloginScope, ReloginTrigger, build_network_entries, build_relogin_event};
    use crate::api::types::{DialStatus, NetworkLineEntry};
    use crate::config::DeviceConfig;
    use crate::error::OtMonError;
    use std::collections::HashSet;

    fn upload_rejected() -> OtMonError {
        OtMonError::DeviceRejected {
            device_ip: "192.0.2.1".to_string(),
            endpoint: "multpppoe/set_dhcp_conf".to_string(),
            code: 1,
            message: "rejected".to_string(),
        }
    }

    fn line(status: &str, macaddr: &str, nic: &str) -> DialStatus {
        DialStatus {
            status: status.to_string(),
            macaddr: macaddr.to_string(),
            nic: nic.to_string(),
            ..DialStatus::default()
        }
    }

    #[test]
    fn disconnected_relogin_consumes_macs_only_for_eligible_lines() {
        let lines = vec![
            line("connected", "00:00:00:00:00:01", "eth0"),
            line("disconnected", "00:00:00:00:00:02", "eth1"),
        ];
        let macs = vec!["02:11:22:33:44:55".to_string()];

        let entries = build_network_entries(&lines, &macs, DialStatus::needs_relogin);

        assert_eq!(entries.len(), lines.len());
        assert!(matches!(&entries[0], NetworkLineEntry::Full(_)));
        match &entries[1] {
            NetworkLineEntry::Minimal(entry) => {
                assert_eq!(entry.nic, "eth1");
                assert_eq!(entry.macaddr, "02:11:22:33:44:55");
            }
            NetworkLineEntry::Full(_) => panic!("eligible line should use a minimal entry"),
        }
    }

    #[test]
    fn automatic_relogin_selects_only_lines_over_their_threshold() {
        let selected = HashSet::from(["wan2".to_string(), "wan3".to_string()]);
        let no_public_ip = HashSet::from(["wan3".to_string()]);
        let scope = ReloginScope::Selected {
            lines: &selected,
            no_public_ip: &no_public_ip,
        };

        let mut below_threshold = line("disconnected", "00:00:00:00:00:01", "eth0");
        below_threshold.tag = "wan1".to_string();
        let mut over_threshold = line("disconnected", "00:00:00:00:00:02", "eth1");
        over_threshold.tag = "wan2".to_string();
        let mut selected_without_mac = line("disconnected", "", "eth2");
        selected_without_mac.tag = "wan2".to_string();
        // A line that reconnected between the poll and the relogin is skipped.
        let mut recovered = line("connected", "00:00:00:00:00:04", "eth4");
        recovered.tag = "wan2".to_string();
        // A connected line the probe confirmed has no public IP is selected
        // even though it does not count as a status-level disconnect.
        let mut probe_dead = line("connected", "00:00:00:00:00:03", "eth3");
        probe_dead.tag = "wan3".to_string();

        let manual_probe = HashSet::new();
        assert!(!scope.includes(&below_threshold, &manual_probe));
        assert!(scope.includes(&over_threshold, &manual_probe));
        assert!(!scope.includes(&selected_without_mac, &manual_probe));
        assert!(!scope.includes(&recovered, &manual_probe));
        assert!(scope.includes(&probe_dead, &manual_probe));
        assert!(!probe_dead.needs_relogin());
        probe_dead.disable = true;
        assert!(!scope.includes(&probe_dead, &manual_probe));

        // A manual relogin replaces offline lines and the connected lines its
        // own probe confirmed have no public IP.
        let none = HashSet::new();
        assert!(ReloginScope::Disconnected.includes(&below_threshold, &none));
        let mut connected = line("connected", "00:00:00:00:00:05", "eth5");
        connected.tag = "wan5".to_string();
        assert!(!ReloginScope::Disconnected.includes(&connected, &none));
        let probed = HashSet::from(["wan5".to_string()]);
        assert!(ReloginScope::Disconnected.includes(&connected, &probed));
        assert!(ReloginScope::All.includes(&line("connected", "", "eth3"), &none));
    }

    #[test]
    fn partial_full_relogin_preserves_lines_without_new_macs() {
        let lines = vec![
            line("connected", "00:00:00:00:00:01", "eth0"),
            line("connected", "00:00:00:00:00:02", "eth1"),
        ];
        let macs = vec!["02:11:22:33:44:55".to_string()];

        let entries = build_network_entries(&lines, &macs, |_| true);

        assert_eq!(entries.len(), lines.len());
        assert!(matches!(&entries[0], NetworkLineEntry::Minimal(_)));
        match &entries[1] {
            NetworkLineEntry::Full(entry) => {
                assert_eq!(entry.nic, "eth1");
                assert_eq!(entry.macaddr, "00:00:00:00:00:02");
            }
            NetworkLineEntry::Minimal(_) => {
                panic!("line without a new MAC must retain its complete configuration")
            }
        }
    }

    #[test]
    fn relogin_triggers_match_persisted_values() {
        assert_eq!(ReloginTrigger::AutoDisconnect.as_str(), "auto_disconnect");
        assert_eq!(ReloginTrigger::DailySchedule.as_str(), "daily_schedule");
        assert_eq!(ReloginTrigger::Manual.as_str(), "manual");

        let device = DeviceConfig {
            name: "test-device".to_string(),
            ip: "192.0.2.1".to_string(),
            dry: false,
            disable: false,
            userinfo_path: None,
        };
        let mut line = line("disconnected", "00:00:00:00:00:01", "eth0");
        line.lineid = 7;
        line.tag = "wan7".to_string();
        let event = build_relogin_event(
            &device,
            &line,
            "02:11:22:33:44:55",
            ReloginTrigger::Manual,
            Some("upload failed"),
        );
        assert_eq!(event.lineid, 7);
        assert_eq!(event.tag, "wan7");
        assert_eq!(event.trigger, "manual");
        assert!(!event.success);
        assert_eq!(event.error_msg.as_deref(), Some("upload failed"));

        let event = build_relogin_event(
            &device,
            &line,
            "02:11:22:33:44:55",
            ReloginTrigger::Manual,
            None,
        );
        assert!(event.success);
        assert_eq!(event.error_msg, None);
    }

    #[test]
    fn every_attempt_gets_an_event_even_if_login_is_short_or_fails() {
        use super::{ReloginError, ReloginSummary, build_relogin_events};

        let device = DeviceConfig {
            name: "test-device".to_string(),
            ip: "192.0.2.1".to_string(),
            dry: false,
            disable: false,
            userinfo_path: None,
        };
        let lines = [
            DialStatus {
                lineid: 2,
                ..Default::default()
            },
            DialStatus {
                lineid: 4,
                ..Default::default()
            },
        ];
        let events = |summary: &ReloginSummary| {
            build_relogin_events(&device, &lines, ReloginTrigger::AutoDisconnect, summary)
        };
        let failure = ReloginError::Login(OtMonError::SrunProtocol("bad response".into()));
        let failed = events(&ReloginSummary::without_upload(
            &device,
            4,
            2,
            Some(failure),
        ));
        assert_eq!(failed.len(), 2);
        for event in failed {
            assert!(!event.success);
            assert!(event.macaddr.is_empty());
            assert!(event.error_msg.unwrap().contains("bad response"));
        }

        for upload_error in [None, Some(upload_rejected())] {
            let uploaded = upload_error.is_none();
            let results = events(&ReloginSummary::after_upload(
                &device,
                4,
                vec!["new".into()],
                1,
                upload_error,
            ));
            assert_eq!(results.len(), 2);
            assert_eq!(results[0].lineid, 2);
            assert_eq!(results[0].macaddr, "new");
            assert_eq!(results[0].success, uploaded);
            if !uploaded {
                assert!(
                    results[0]
                        .error_msg
                        .as_ref()
                        .unwrap()
                        .contains("配置上传失败")
                );
            }
            assert_eq!(results[1].lineid, 4);
            assert!(results[1].macaddr.is_empty());
            assert!(!results[1].success);
            assert!(
                results[1]
                    .error_msg
                    .as_ref()
                    .unwrap()
                    .contains("批量登录失败")
            );
        }
    }

    #[test]
    fn status_icons_follow_the_relogin_outcome() {
        let device = DeviceConfig {
            name: "test-device".to_string(),
            ip: "192.0.2.1".to_string(),
            dry: false,
            disable: false,
            userinfo_path: None,
        };
        let noop = super::ReloginSummary::without_upload(&device, 2, 0, None);
        let success = super::ReloginSummary::after_upload(&device, 2, vec!["m".into()], 0, None);
        let partial = super::ReloginSummary::after_upload(&device, 2, vec!["m".into()], 1, None);
        let failed = super::ReloginSummary::after_upload(
            &device,
            2,
            vec!["m".into()],
            0,
            Some(upload_rejected()),
        );

        let paused = super::ReloginSummary::without_upload(
            &device,
            0,
            0,
            Some(super::ReloginError::CoolingDown {
                remaining: std::time::Duration::from_secs(60),
            }),
        );

        assert_eq!(noop.status_icon(), "ℹ️");
        assert_eq!(success.status_icon(), "✅");
        assert_eq!(partial.status_icon(), "⚠️");
        assert_eq!(failed.status_icon(), "❌");
        assert_eq!(paused.status_icon(), "⏸️");
    }

    #[test]
    fn failed_upload_does_not_report_lines_as_replaced() {
        let device = DeviceConfig {
            name: "test-device".to_string(),
            ip: "192.0.2.1".to_string(),
            dry: false,
            disable: false,
            userinfo_path: None,
        };
        let summary = super::ReloginSummary::after_upload(
            &device,
            2,
            vec!["02:11:22:33:44:55".to_string()],
            1,
            Some(upload_rejected()),
        );

        assert!(!summary.config_uploaded);
        assert!(matches!(
            summary.error,
            Some(super::ReloginError::Upload(_))
        ));
        assert_eq!(summary.replaced_count, 0);
        assert_eq!(summary.new_macs.len(), 1);
    }
}

#[cfg(test)]
mod workflow_tests {
    use super::{
        ReloginError, ReloginScope, ReloginSummary, ReloginTrigger, relogin_device, relogin_fleet,
    };
    use crate::api::probe::{NoPublicIp, ProbeError, ProbeOutcome};
    use crate::config::DeviceConfig;
    use crate::error::OtMonError;
    use crate::test_support::{
        FakeProbe, PPPOE_STATUS_PATH, RANDOM_LOGIN_PATH, Response, SET_CONFIG_PATH, TestServer,
        app_context, failing_srun, fake_device, fake_mac, fake_srun, hourly_cooldown, ok,
    };
    use serde_json::json;
    use std::collections::HashSet;
    use std::sync::Arc;

    const UPLOAD_OK: &str = r#"{"code":0,"message":"ok"}"#;

    fn device(dry: bool) -> DeviceConfig {
        DeviceConfig {
            name: "test-device".to_string(),
            ip: "127.0.0.1".to_string(),
            dry,
            disable: false,
            userinfo_path: Some("/etc/srun/line.json".to_string()),
        }
    }

    fn line(tag: &str, status: &str, macaddr: &str) -> serde_json::Value {
        json!({"tag": tag, "status": status, "macaddr": macaddr, "nic": format!("nic-{tag}")})
    }

    fn speed_line(tag: &str, macaddr: &str, upspeed: i64) -> serde_json::Value {
        json!({
            "tag": tag, "status": "connected", "macaddr": macaddr,
            "nic": format!("nic-{tag}"), "upspeed": upspeed,
            "ipaddr": "10.150.1.2", "practicnic": format!("macvlan4vr{tag}"),
        })
    }

    async fn run_disconnected(
        device_api: &TestServer,
        srun_api: &TestServer,
        device: &DeviceConfig,
        selected: Option<&HashSet<String>>,
    ) -> ReloginSummary {
        let app = app_context(device_api, srun_api, vec![device.clone()]).await;
        let no_public_ip = HashSet::new();
        let scope = selected.map_or(ReloginScope::Disconnected, |lines| ReloginScope::Selected {
            lines,
            no_public_ip: &no_public_ip,
        });
        relogin_device(&app, device, scope, ReloginTrigger::Manual).await
    }

    async fn run_all(
        device_api: &TestServer,
        srun_api: &TestServer,
        device: &DeviceConfig,
    ) -> ReloginSummary {
        let app = app_context(device_api, srun_api, vec![device.clone()]).await;
        relogin_device(&app, device, ReloginScope::All, ReloginTrigger::Manual).await
    }

    async fn upload_ok_device(lines: serde_json::Value) -> TestServer {
        fake_device(lines, ok(UPLOAD_OK)).await
    }

    fn upload_rejected() -> Response {
        ok(r#"{"code":1,"message":"rejected"}"#)
    }

    #[tokio::test]
    async fn disconnected_relogin_replaces_only_offline_lines_with_macs() {
        let device_api = upload_ok_device(json!([
            line("wan1", "connected", "00:00:00:00:00:01"),
            line("wan2", "disconnected", "00:00:00:00:00:02"),
            line("wan3", "disconnected", ""),
        ]))
        .await;
        let srun_api = fake_srun().await;

        let summary = run_disconnected(&device_api, &srun_api, &device(false), None).await;

        assert_eq!(summary.device_name, "test-device");
        assert_eq!(summary.total_lines, 3);
        assert_eq!(summary.replaced_count, 1);
        assert_eq!(summary.new_macs, [fake_mac(0)]);
        assert_eq!(summary.failed_logins, 0);
        assert!(summary.config_uploaded);
        assert!(summary.error.is_none());
        assert!(summary.is_successful());

        let logins = srun_api.requests_to(RANDOM_LOGIN_PATH);
        assert_eq!(logins.len(), 1);
        assert_eq!(logins[0].json()["count"], 1);
        assert_eq!(logins[0].json()["userinfo_path"], "/etc/srun/line.json");
        assert_eq!(device_api.requests_to(SET_CONFIG_PATH).len(), 1);
    }

    #[tokio::test]
    async fn disconnected_relogin_honours_the_poller_selection() {
        let device_api = upload_ok_device(json!([
            line("wan1", "disconnected", "00:00:00:00:00:01"),
            line("wan2", "disconnected", "00:00:00:00:00:02"),
        ]))
        .await;
        let srun_api = fake_srun().await;
        let selected = HashSet::from(["wan2".to_string()]);

        let summary =
            run_disconnected(&device_api, &srun_api, &device(false), Some(&selected)).await;

        assert_eq!(summary.total_lines, 2);
        assert_eq!(summary.replaced_count, 1);
        assert_eq!(srun_api.requests()[0].json()["count"], 1);
    }

    #[tokio::test]
    async fn disconnected_relogin_without_offline_lines_is_a_noop() {
        let device_api = upload_ok_device(json!([
            line("wan1", "connected", "00:00:00:00:00:01"),
            line("wan2", "disconnected", ""),
        ]))
        .await;
        let srun_api = fake_srun().await;

        let summary = run_disconnected(&device_api, &srun_api, &device(false), None).await;

        assert!(summary.is_noop());
        assert_eq!(summary.total_lines, 2);
        assert!(!summary.config_uploaded);
        assert!(srun_api.requests().is_empty());
        assert!(device_api.requests_to(SET_CONFIG_PATH).is_empty());
    }

    #[tokio::test]
    async fn manual_relogin_probes_low_speed_lines_and_replaces_the_dead_ones() {
        let device_api = upload_ok_device(json!([
            speed_line("wan1", "00:00:00:00:00:01", 500),
            speed_line("wan2", "00:00:00:00:00:02", 5_000_000),
        ]))
        .await;
        let srun_api = fake_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        let probe = Arc::new(FakeProbe::new(vec![Ok(vec![Some(
            ProbeOutcome::NoPublicIp(NoPublicIp::NoEcho("200".to_string())),
        )])]));
        app.outbound_probe = probe.clone();

        let summary = relogin_device(
            &app,
            &device,
            ReloginScope::Disconnected,
            ReloginTrigger::Manual,
        )
        .await;

        // Only the slow line was probed and, with no public IP, replaced.
        assert_eq!(probe.calls(), 1);
        assert_eq!(summary.total_lines, 2);
        assert_eq!(summary.replaced_count, 1);
        assert!(summary.config_uploaded);
        assert_eq!(
            srun_api.requests_to(RANDOM_LOGIN_PATH)[0].json()["count"],
            1
        );
    }

    #[tokio::test]
    async fn manual_relogin_does_not_probe_lines_with_a_normal_speed() {
        let device_api =
            upload_ok_device(json!([speed_line("wan1", "00:00:00:00:00:01", 5_000_000)])).await;
        let srun_api = fake_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        let probe = Arc::new(FakeProbe::new(Vec::new()));
        app.outbound_probe = probe.clone();

        let summary = relogin_device(
            &app,
            &device,
            ReloginScope::Disconnected,
            ReloginTrigger::Manual,
        )
        .await;

        assert!(summary.is_noop());
        assert_eq!(probe.calls(), 0);
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn manual_relogin_keeps_a_low_speed_line_that_still_has_a_public_ip() {
        let device_api =
            upload_ok_device(json!([speed_line("wan1", "00:00:00:00:00:01", 500)])).await;
        let srun_api = fake_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        let probe = Arc::new(FakeProbe::new(vec![Ok(vec![Some(
            ProbeOutcome::PublicIp("183.157.180.153".to_string()),
        )])]));
        app.outbound_probe = probe.clone();

        let summary = relogin_device(
            &app,
            &device,
            ReloginScope::Disconnected,
            ReloginTrigger::Manual,
        )
        .await;

        assert_eq!(probe.calls(), 1);
        assert!(summary.is_noop());
        assert!(srun_api.requests().is_empty());
        assert!(device_api.requests_to(SET_CONFIG_PATH).is_empty());
    }

    #[tokio::test]
    async fn manual_relogin_does_not_replace_lines_when_the_probe_fails() {
        let device_api =
            upload_ok_device(json!([speed_line("wan1", "00:00:00:00:00:01", 500)])).await;
        let srun_api = fake_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        let probe = Arc::new(FakeProbe::new(vec![Err(ProbeError::Timeout)]));
        app.outbound_probe = probe.clone();

        let summary = relogin_device(
            &app,
            &device,
            ReloginScope::Disconnected,
            ReloginTrigger::Manual,
        )
        .await;

        assert_eq!(probe.calls(), 1);
        assert!(summary.is_noop());
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn full_relogin_replaces_every_line() {
        let device_api = upload_ok_device(json!([
            line("wan1", "connected", "00:00:00:00:00:01"),
            line("wan2", "disconnected", ""),
        ]))
        .await;
        let srun_api = fake_srun().await;

        let summary = run_all(&device_api, &srun_api, &device(false)).await;

        assert_eq!(summary.total_lines, 2);
        assert_eq!(summary.replaced_count, 2);
        assert_eq!(summary.new_macs, [fake_mac(0), fake_mac(1)]);
        assert!(summary.is_successful());
        assert_eq!(srun_api.requests()[0].json()["count"], 2);
        assert_eq!(device_api.requests_to(SET_CONFIG_PATH).len(), 1);
    }

    #[tokio::test]
    async fn full_relogin_reports_a_device_without_lines() {
        let device_api = upload_ok_device(json!([])).await;
        let srun_api = fake_srun().await;

        let summary = run_all(&device_api, &srun_api, &device(false)).await;

        assert_eq!(summary.total_lines, 0);
        assert!(matches!(summary.error, Some(ReloginError::NoLines)));
        assert!(!summary.is_successful());
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn dry_devices_are_never_contacted() {
        let device_api = upload_ok_device(json!([line("wan1", "disconnected", "00:01")])).await;
        let srun_api = fake_srun().await;

        let disconnected = run_disconnected(&device_api, &srun_api, &device(true), None).await;
        let all = run_all(&device_api, &srun_api, &device(true)).await;

        assert!(matches!(disconnected.error, Some(ReloginError::Dry)));
        assert!(matches!(all.error, Some(ReloginError::Dry)));
        assert_eq!(disconnected.total_lines, 0);
        assert!(device_api.requests().is_empty());
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn disabled_devices_are_never_contacted() {
        let device_api = upload_ok_device(json!([line("wan1", "disconnected", "00:01")])).await;
        let srun_api = fake_srun().await;

        // `disable` takes precedence over `dry`.
        for dry in [false, true] {
            let disabled = DeviceConfig {
                disable: true,
                ..device(dry)
            };
            let disconnected = run_disconnected(&device_api, &srun_api, &disabled, None).await;
            let all = run_all(&device_api, &srun_api, &disabled).await;

            assert!(matches!(disconnected.error, Some(ReloginError::Disabled)));
            assert!(matches!(all.error, Some(ReloginError::Disabled)));
            assert_eq!(all.total_lines, 0);
        }
        assert!(device_api.requests().is_empty());
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn rejected_upload_keeps_new_macs_but_replaces_nothing() {
        let device_api = fake_device(
            json!([line("wan1", "disconnected", "00:00:00:00:00:01")]),
            upload_rejected(),
        )
        .await;
        let srun_api = fake_srun().await;

        let summary = run_disconnected(&device_api, &srun_api, &device(false), None).await;

        assert!(!summary.config_uploaded);
        assert_eq!(summary.replaced_count, 0);
        assert_eq!(summary.new_macs, [fake_mac(0)]);
        assert!(matches!(
            &summary.error,
            Some(ReloginError::Upload(OtMonError::DeviceRejected { code: 1, message, .. }))
                if message == "rejected"
        ));
        assert!(!summary.is_successful());
    }

    #[tokio::test]
    async fn failed_logins_skip_the_upload() {
        let device_api = upload_ok_device(json!([
            line("wan1", "disconnected", "00:00:00:00:00:01"),
            line("wan2", "connected", "00:00:00:00:00:02"),
        ]))
        .await;
        let srun_api = failing_srun().await;

        let disconnected = run_disconnected(&device_api, &srun_api, &device(false), None).await;
        let all = run_all(&device_api, &srun_api, &device(false)).await;

        assert_eq!(disconnected.total_lines, 2);
        assert_eq!(disconnected.failed_logins, 1);
        assert_eq!(all.failed_logins, 2);
        for summary in [&disconnected, &all] {
            assert!(matches!(
                &summary.error,
                Some(ReloginError::Login(OtMonError::SrunRejected { error, .. }))
                    if error.code == "operation_in_progress"
            ));
            assert!(!summary.config_uploaded);
        }
        assert!(device_api.requests_to(SET_CONFIG_PATH).is_empty());
    }

    #[tokio::test]
    async fn unreadable_status_aborts_before_logging_in() {
        let device_api =
            TestServer::start(|_| ("500 Internal Server Error", "{}".to_string())).await;
        let srun_api = fake_srun().await;

        let summary = run_all(&device_api, &srun_api, &device(false)).await;

        assert!(matches!(
            &summary.error,
            Some(ReloginError::Status(OtMonError::DeviceApi { .. }))
        ));
        assert_eq!(summary.total_lines, 0);
        assert_eq!(device_api.requests_to(PPPOE_STATUS_PATH).len(), 1);
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn fleet_relogin_skips_dry_and_disabled_devices() {
        let device_api = upload_ok_device(json!([line("wan1", "connected", "00:01")])).await;
        let srun_api = fake_srun().await;
        let dry = DeviceConfig {
            name: "dry-device".to_string(),
            ip: "127.0.0.2".to_string(),
            ..device(true)
        };
        let disabled = DeviceConfig {
            name: "disabled-device".to_string(),
            ip: "127.0.0.3".to_string(),
            disable: true,
            ..device(false)
        };
        let devices = vec![dry, disabled, device(false)];
        let app = app_context(&device_api, &srun_api, devices).await;

        let summaries = relogin_fleet(&app, ReloginScope::All, ReloginTrigger::DailySchedule).await;

        let names: Vec<_> = summaries.iter().map(|s| s.device_name.as_str()).collect();
        assert_eq!(names, ["test-device"]);
        assert!(summaries[0].is_successful());
    }

    #[tokio::test]
    async fn automatic_relogins_pause_once_they_reach_the_limit() {
        let device_api = upload_ok_device(json!([
            line("wan1", "disconnected", "00:00:00:00:00:01"),
            line("wan2", "connected", "00:00:00:00:00:02"),
        ]))
        .await;
        let srun_api = fake_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        app.relogin_cooldown = hourly_cooldown(2);
        let auto = || {
            relogin_device(
                &app,
                &device,
                ReloginScope::Disconnected,
                ReloginTrigger::AutoDisconnect,
            )
        };

        let first = auto().await;
        assert!(first.is_successful());
        assert_eq!(first.started_cooldown, None);
        let second = auto().await;
        assert!(second.is_successful());
        assert_eq!(second.started_cooldown.map(|policy| policy.limit), Some(2));
        let contacted = (device_api.requests().len(), srun_api.requests().len());

        let paused = auto().await;
        assert!(matches!(
            paused.error,
            Some(ReloginError::CoolingDown { .. })
        ));
        let daily = relogin_fleet(&app, ReloginScope::All, ReloginTrigger::DailySchedule).await;
        assert!(daily[0].cooldown_remaining().is_some());
        assert_eq!(daily[0].replaced_count, 0);

        // Neither looked at the device nor logged in.
        let after = (device_api.requests().len(), srun_api.requests().len());
        assert_eq!(after, contacted);
    }

    #[tokio::test]
    async fn failed_attempts_count_but_relogins_with_nothing_to_replace_do_not() {
        let device_api = upload_ok_device(json!([
            line("wan1", "connected", "00:00:00:00:00:01"),
            line("wan2", "connected", "00:00:00:00:00:02"),
        ]))
        .await;
        let srun_api = failing_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        app.relogin_cooldown = hourly_cooldown(1);

        let noop = relogin_device(
            &app,
            &device,
            ReloginScope::Disconnected,
            ReloginTrigger::AutoDisconnect,
        )
        .await;
        assert!(noop.is_noop());
        assert_eq!(app.relogin_cooldown.remaining(&device.ip), None);

        let failed = relogin_device(
            &app,
            &device,
            ReloginScope::All,
            ReloginTrigger::DailySchedule,
        )
        .await;
        assert!(matches!(failed.error, Some(ReloginError::Login(_))));
        assert_eq!(failed.started_cooldown.map(|policy| policy.limit), Some(1));
        assert!(app.relogin_cooldown.remaining(&device.ip).is_some());
    }

    #[tokio::test]
    async fn manual_relogins_neither_count_nor_wait_for_the_cooldown() {
        let device_api =
            upload_ok_device(json!([line("wan1", "disconnected", "00:00:00:00:00:01")])).await;
        let srun_api = fake_srun().await;
        let device = device(false);
        let mut app = app_context(&device_api, &srun_api, vec![device.clone()]).await;
        app.relogin_cooldown = hourly_cooldown(1);
        let relogin = |trigger| relogin_device(&app, &device, ReloginScope::All, trigger);

        for _ in 0..2 {
            let manual = relogin(ReloginTrigger::Manual).await;
            assert!(manual.is_successful());
            assert_eq!(manual.started_cooldown, None);
        }
        assert_eq!(app.relogin_cooldown.remaining(&device.ip), None);

        assert!(
            relogin(ReloginTrigger::DailySchedule)
                .await
                .started_cooldown
                .is_some()
        );
        assert!(app.relogin_cooldown.remaining(&device.ip).is_some());

        let manual = relogin(ReloginTrigger::Manual).await;
        assert!(manual.is_successful());
        assert_eq!(manual.started_cooldown, None);
        assert_eq!(srun_api.requests_to(RANDOM_LOGIN_PATH).len(), 4);
    }
}
