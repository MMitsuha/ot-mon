use crate::api::probe::NoPublicIp;
use crate::api::types::{DialStatus, PppoeStatusResponse, SrunApiError};
use crate::error::{OtMonError, http_failure};
use crate::monitor::relogin::{ReloginError, ReloginSummary};
use crate::notify::events::{DisconnectedLine, NotifyMessage};
use std::time::Duration;

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Renders a notification as Telegram HTML.
pub fn render(message: &NotifyMessage) -> String {
    match message {
        NotifyMessage::LineDisconnected {
            device_name,
            lines,
            cooldown_remaining,
        } => format_disconnect(device_name, lines, *cooldown_remaining),
        NotifyMessage::ReloginComplete { summary } => format_relogin_summary(summary),
        NotifyMessage::ManualReloginComplete { summaries, .. } => match summaries.as_slice() {
            [summary] => format_relogin_summary(summary),
            _ => format_batch_relogin_complete("手动重拨完成", summaries),
        },
        NotifyMessage::DailyReloginStart => "🔄 <b>每日定时重拨开始</b>".to_string(),
        NotifyMessage::DailyReloginComplete { summaries } => {
            format_batch_relogin_complete("每日重拨完成", summaries)
        }
        NotifyMessage::DeviceUnreachable { device_name, error } => format!(
            "🔴 <b>{}</b>: 设备不可达\n原因: {}",
            escape_html(device_name),
            describe_error(error)
        ),
        NotifyMessage::DeviceRecovered {
            device_name,
            outage,
        } => format!(
            "🟢 <b>{}</b>: 设备已恢复 (断连 {})",
            escape_html(device_name),
            format_duration(*outage)
        ),
    }
}

fn format_disconnect(
    device_name: &str,
    lines: &[DisconnectedLine],
    cooldown_remaining: Option<Duration>,
) -> String {
    let mut msg = format!(
        "🔴 <b>{}</b>: 检测到 {} 条线路断线",
        escape_html(device_name),
        lines.len()
    );
    for line in lines {
        let detail = match &line.probe_failure {
            Some(reason) => format!("已连接但查不到公网 IP ({})", describe_no_public_ip(reason)),
            None => format!(
                "{} (连续断线 {}次)",
                escape_html(&line.status),
                line.consecutive_disconnects
            ),
        };
        msg.push_str(&format!(
            "\n  {} ({}) [{}]: {}",
            escape_html(&line.key),
            escape_html(&line.macaddr),
            escape_html(&line.ipaddr),
            detail
        ));
    }
    if let Some(remaining) = cooldown_remaining {
        msg.push_str(&format!("\n⏸️ {}，暂不重拨", describe_cooldown(remaining)));
    }
    msg
}

/// Telegram wording for why a connected line has no public IP. Returns HTML.
fn describe_no_public_ip(reason: &NoPublicIp) -> String {
    const NO_ECHO: &str =
        "能连外网，但所有 IP 查询服务都没有返回有效结果（可能被劫持或跳转到提示页";
    match reason {
        NoPublicIp::MissingAddress => "线路接口没有内网 IP".to_string(),
        NoPublicIp::Unreachable => "线路不通，外网连接全部失败".to_string(),
        NoPublicIp::NoEcho(code) if code.is_empty() || code == "000" => format!("{NO_ECHO}）"),
        NoPublicIp::NoEcho(code) => format!("{NO_ECHO}，HTTP {}）", escape_html(code)),
    }
}

/// How long a paused device still waits for its automatic relogins.
fn describe_cooldown(remaining: Duration) -> String {
    format!("自动重拨冷却中，剩余 {}", format_duration(remaining))
}

/// Telegram wording for the step a relogin stopped at. Returns HTML.
fn describe_relogin_error(error: &ReloginError) -> String {
    match error {
        ReloginError::Disabled => "设备已禁用 (disable)，不执行重拨".to_string(),
        ReloginError::Dry => "设备为 dry 模式，不执行重拨".to_string(),
        ReloginError::CoolingDown { remaining } => describe_cooldown(*remaining),
        ReloginError::NoLines => "设备没有线路".to_string(),
        ReloginError::Status(error) => format!("获取线路状态失败，{}", describe_error(error)),
        ReloginError::Login(error) => format!("批量登录失败，{}", describe_error(error)),
        ReloginError::Upload(error) => format!("配置上传失败，{}", describe_error(error)),
    }
}

/// Telegram wording for an error: what went wrong in plain Chinese, with codes
/// set in `<code>`. Returns HTML; the full technical text stays in the logs.
fn describe_error(error: &OtMonError) -> String {
    match error {
        OtMonError::DeviceApi { source, .. } => format!("设备{}", http_failure(source)),
        OtMonError::DeviceRejected { code, message, .. } => {
            with_detail(format!("设备返回错误 <code>{code}</code>"), message)
        }
        OtMonError::DeviceProtocol {
            endpoint, message, ..
        } => format!(
            "设备响应异常: {} {}",
            escape_html(endpoint),
            escape_html(message)
        ),
        OtMonError::SrunRequest(source) => format!("srun-auto-dial {}", http_failure(source)),
        OtMonError::SrunProtocol(message) => {
            format!("srun-auto-dial 响应异常: {}", escape_html(message))
        }
        OtMonError::SrunRejected { error, .. } => describe_srun_rejection(error),
        OtMonError::SrunOperationFailed { message, .. } => escape_html(message),
        OtMonError::Mongo(_) => "数据库操作失败".to_string(),
        OtMonError::Crypto(message) => format!("配置加密失败: {}", escape_html(message)),
        OtMonError::Json(_) => "配置序列化失败".to_string(),
    }
}

/// Appends the upstream's own explanation, when it gave one.
fn with_detail(summary: String, detail: &str) -> String {
    if detail.is_empty() {
        summary
    } else {
        format!("{summary}: {}", escape_html(detail))
    }
}

fn describe_srun_rejection(error: &SrunApiError) -> String {
    let code = escape_html(&error.code);
    if error.code == "unauthorized" {
        return format!(
            "srun-auto-dial 认证失败，请检查 <code>srun.api_key</code> (<code>{code}</code>)"
        );
    }
    if error.code == "validation_failed" && error.field.as_deref() == Some("userinfo_path") {
        return format!(
            "srun-auto-dial 拒绝了 <code>userinfo_path</code>，请填写已登记的凭据池 ID (<code>{code}</code>)"
        );
    }
    if error.requires_manual_intervention() {
        // srun-auto-dial could not clean up a temporary interface and asks
        // not to be retried automatically.
        return format!(
            "srun-auto-dial 临时接口清理失败，需检查网络状态后手动重试 (<code>{code}</code>)"
        );
    }

    let mut text = with_detail(
        format!("srun-auto-dial 返回 <code>{code}</code>"),
        &error.message,
    );
    if let Some(field) = &error.field {
        text.push_str(&format!(" (字段 <code>{}</code>)", escape_html(field)));
    }
    text
}

/// Render a duration as `5s` / `2m30s` / `1h5m` / `1d2h` etc.
/// Shows the two most significant units; sub-second values round up to `1s`.
pub fn format_duration(d: Duration) -> String {
    let total = d.as_secs().max(1);
    let days = total / 86_400;
    let hours = total / 3_600 % 24;
    let minutes = total / 60 % 60;
    let seconds = total % 60;
    match (days, hours, minutes, seconds) {
        (0, 0, 0, s) => format!("{s}s"),
        (0, 0, m, 0) => format!("{m}m"),
        (0, 0, m, s) => format!("{m}m{s}s"),
        (0, h, 0, _) => format!("{h}h"),
        (0, h, m, _) => format!("{h}h{m}m"),
        (d, 0, _, _) => format!("{d}d"),
        (d, h, _, _) => format!("{d}d{h}h"),
    }
}

pub fn format_relogin_summary(s: &ReloginSummary) -> String {
    let device_name = escape_html(&s.device_name);
    if s.is_noop() {
        return format!("ℹ️ <b>{device_name}</b>: 无需重拨\n未检测到需要替换的线路");
    }
    if let Some(remaining) = s.cooldown_remaining() {
        return format!(
            "⏸️ <b>{device_name}</b>: 跳过重拨\n{}",
            describe_cooldown(remaining)
        );
    }

    let mut msg = format!(
        "{} <b>{device_name}</b>: 重拨完成\n\
         替换: {}/{} 条线路\n\
         配置上传: {}",
        s.status_icon(),
        s.replaced_count,
        s.total_lines,
        if s.config_uploaded {
            "成功"
        } else {
            "失败"
        },
    );

    push_relogin_details(&mut msg, s, "", "⚠️ ");

    if !s.new_macs.is_empty() {
        msg.push_str("\n新MAC:");
        for mac in &s.new_macs {
            msg.push_str(&format!("\n  <code>{}</code>", escape_html(mac)));
        }
    }

    msg
}

/// Appends optional login-failure, error, and cooldown lines shared by
/// single-device and batched relogin summaries.
fn push_relogin_details(msg: &mut String, s: &ReloginSummary, indent: &str, failed_prefix: &str) {
    if s.failed_logins > 0 {
        msg.push_str(&format!(
            "\n{indent}{failed_prefix}登录失败: {} 条",
            s.failed_logins
        ));
    }
    if let Some(err) = &s.error {
        msg.push_str(&format!("\n{indent}错误: {}", describe_relogin_error(err)));
    }
    if let Some(policy) = s.started_cooldown {
        msg.push_str(&format!(
            "\n{indent}⏸️ {} 内已自动重拨 {} 次，暂停自动重拨 {} (手动重拨不受影响)",
            format_duration(policy.window),
            policy.limit,
            format_duration(policy.cooldown)
        ));
    }
}

/// A disconnect alert that resolves without a relogin: the lines reconnected
/// before the relogin could replace them. Closes the alert with 🟢 like a
/// recovery, instead of the ℹ️ a standalone no-op summary uses.
pub fn format_self_recovered(device_name: &str) -> String {
    format!(
        "🟢 <b>{}</b>: 线路已恢复\n无需重拨",
        escape_html(device_name)
    )
}

fn format_batch_relogin_complete(title: &str, summaries: &[ReloginSummary]) -> String {
    if summaries.is_empty() {
        return format!("ℹ️ <b>{title}</b>\n没有可执行重拨的设备");
    }

    let total_replaced: usize = summaries.iter().map(|s| s.replaced_count).sum();
    let total_lines: usize = summaries.iter().map(|s| s.total_lines).sum();
    let all_ok = summaries.iter().all(ReloginSummary::is_successful);

    let mut msg = format!(
        "📋 <b>{title}</b>\n\
         总替换: {total_replaced}/{total_lines} 条线路\n\
         状态: {}",
        if all_ok {
            "全部成功 ✅"
        } else {
            "部分失败 ❌"
        },
    );

    for s in summaries {
        msg.push_str(&format!(
            "\n\n{} <b>{}</b>: {}/{} 条",
            s.status_icon(),
            escape_html(&s.device_name),
            s.replaced_count,
            s.total_lines
        ));
        if s.is_noop() {
            msg.push_str("（无需重拨）");
        }
        push_relogin_details(&mut msg, s, "  ", "");
    }

    msg
}

/// Telegram rejects longer messages; it counts UTF-16 code units.
const TELEGRAM_TEXT_LIMIT: usize = 4096;
/// Down lines listed per device in `/status`; any others are only counted.
const STATUS_DOWN_LINES_SHOWN: usize = 5;

/// One monitored device in the `/status` reply.
pub struct StatusRow<'a> {
    pub name: &'a str,
    pub status: Result<PppoeStatusResponse, OtMonError>,
    /// Time left in the device's relogin cooldown, if it is paused.
    pub cooldown_remaining: Option<Duration>,
}

/// The `/status` reply as one message: a fleet summary, then one row per
/// monitored device with the lines that are down, and last one row per
/// disabled device, which is not queried. Healthy lines are only counted,
/// which keeps a large fleet within Telegram's message limit.
pub fn format_status_report(devices: &[StatusRow<'_>], disabled: &[&str]) -> String {
    let reachable: Vec<&PppoeStatusResponse> = devices
        .iter()
        .filter_map(|device| device.status.as_ref().ok())
        .collect();
    let fleet = LineTotals::of(reachable.iter().flat_map(|status| &status.multidial));
    let mut device_count = if reachable.len() == devices.len() {
        format!("{} 台设备", devices.len())
    } else {
        format!("{}/{} 台设备可达", reachable.len(), devices.len())
    };
    if !disabled.is_empty() {
        device_count.push_str(&format!(" (另有 {} 台已禁用)", disabled.len()));
    }

    let mut msg = format!(
        "📊 <b>PPPoE 状态总览</b>\n{device_count} · {}/{} 条线路在线 · {}\n",
        fleet.online,
        fleet.total,
        fleet.speeds()
    );
    for device in devices {
        msg.push('\n');
        match &device.status {
            Ok(status) => push_device_status(&mut msg, device.name, status),
            Err(error) => msg.push_str(&format!(
                "🔴 <b>{}</b> · 无法获取状态\n  原因: {}",
                escape_html(device.name),
                describe_error(error)
            )),
        }
        if let Some(remaining) = device.cooldown_remaining {
            msg.push_str(&format!("\n  ⏸️ {}", describe_cooldown(remaining)));
        }
    }
    for name in disabled {
        msg.push_str(&format!(
            "\n⏸️ <b>{}</b> · 已禁用 (disable)",
            escape_html(name)
        ));
    }
    fit_telegram_limit(msg)
}

fn push_device_status(msg: &mut String, name: &str, status: &PppoeStatusResponse) {
    let name = escape_html(name);
    let lines = LineTotals::of(&status.multidial);
    if lines.total == 0 {
        msg.push_str(&format!("ℹ️ <b>{name}</b> · 没有线路"));
        return;
    }

    let icon = if lines.online == lines.total {
        "🟢"
    } else if lines.online == 0 {
        "🔴"
    } else {
        "⚠️"
    };
    msg.push_str(&format!(
        "{icon} <b>{name}</b> · {}/{} 在线",
        lines.online, lines.total
    ));
    if lines.online > 0 {
        msg.push_str(&format!(" · {}", lines.speeds()));
    }

    let down = status.multidial.iter().filter(|line| !line.is_connected());
    for line in down.take(STATUS_DOWN_LINES_SHOWN) {
        msg.push_str(&format!("\n  🔴 {} 断线", escape_html(&line.line_key())));
        // "disconnected" is what 断线 already says; other states add detail.
        if !line.status.is_empty() && line.status != "disconnected" {
            msg.push_str(&format!(" ({})", escape_html(&line.status)));
        }
        if !line.macaddr.is_empty() {
            msg.push_str(&format!(" <code>{}</code>", escape_html(&line.macaddr)));
        }
    }
    let offline = lines.total - lines.online;
    if offline > STATUS_DOWN_LINES_SHOWN {
        msg.push_str(&format!(
            "\n  … 另有 {} 条断线",
            offline - STATUS_DOWN_LINES_SHOWN
        ));
    }
}

/// Online and total line counts, plus the summed speed of the online lines.
#[derive(Default)]
struct LineTotals {
    online: usize,
    total: usize,
    download: i64,
    upload: i64,
}

impl LineTotals {
    fn of<'a>(lines: impl IntoIterator<Item = &'a DialStatus>) -> Self {
        let mut totals = Self::default();
        for line in lines {
            totals.total += 1;
            if line.is_connected() {
                totals.online += 1;
                totals.download += line.downspeed.unwrap_or(0);
                totals.upload += line.upspeed.unwrap_or(0);
            }
        }
        totals
    }

    fn speeds(&self) -> String {
        format!(
            "↓ {} ↑ {}",
            format_speed(self.download),
            format_speed(self.upload)
        )
    }
}

/// A byte rate in the dashboard's units: KB/s, MB/s, or GB/s.
fn format_speed(bytes_per_sec: i64) -> String {
    let bytes = bytes_per_sec.max(0) as f64;
    let mib = bytes / 1_048_576.0;
    if mib >= 1000.0 {
        format!("{:.1} GB/s", mib / 1024.0)
    } else if mib >= 1.0 {
        format!("{mib:.1} MB/s")
    } else {
        format!("{:.1} KB/s", bytes / 1024.0)
    }
}

/// Cuts an over-long message at a line break so Telegram accepts it. No tag
/// in these messages spans lines, so the markup stays balanced.
fn fit_telegram_limit(text: String) -> String {
    const NOTE: &str = "…（消息过长，其余内容已省略）";
    let length = |text: &str| text.encode_utf16().count();
    if length(&text) <= TELEGRAM_TEXT_LIMIT {
        return text;
    }

    let mut remaining = TELEGRAM_TEXT_LIMIT - length(NOTE);
    let mut kept = String::new();
    for line in text.lines() {
        let cost = length(line) + 1;
        if cost > remaining {
            break;
        }
        remaining -= cost;
        kept.push_str(line);
        kept.push('\n');
    }
    kept + NOTE
}

#[cfg(test)]
mod tests {
    use super::{
        StatusRow, TELEGRAM_TEXT_LIMIT, describe_error, escape_html, format_batch_relogin_complete,
        format_duration, format_relogin_summary, format_speed, format_status_report, render,
    };
    use crate::api::probe::NoPublicIp;
    use crate::api::types::{PppoeStatusResponse, SrunApiError};
    use crate::error::OtMonError;
    use crate::monitor::cooldown::CooldownPolicy;
    use crate::monitor::relogin::{ReloginError, ReloginSummary};
    use crate::notify::events::{DisconnectedLine, NotifyMessage};
    use crate::test_support::TestServer;
    use std::time::Duration;
    use tokio::net::TcpListener;

    const MINUTE: Duration = Duration::from_secs(60);

    fn device_rejected(code: i32, message: &str) -> OtMonError {
        OtMonError::DeviceRejected {
            device_ip: "192.0.2.1".to_string(),
            endpoint: "multpppoe/status".to_string(),
            code,
            message: message.to_string(),
        }
    }

    fn srun_rejected(code: &str, message: &str, field: Option<&str>) -> OtMonError {
        OtMonError::SrunRejected {
            operation: "login/random count=1".to_string(),
            error: SrunApiError {
                code: code.to_string(),
                message: message.to_string(),
                field: field.map(str::to_string),
            },
        }
    }

    fn device_api(source: reqwest::Error) -> OtMonError {
        OtMonError::DeviceApi {
            device_ip: "127.0.0.1".to_string(),
            source,
        }
    }

    /// A local address with nothing listening on it.
    async fn closed_port_url() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        format!("http://{address}/")
    }

    fn format_daily_complete(summaries: Vec<ReloginSummary>) -> String {
        render(&NotifyMessage::DailyReloginComplete { summaries })
    }

    fn summary(
        replaced_count: usize,
        failed_logins: usize,
        config_uploaded: bool,
        error: Option<ReloginError>,
    ) -> ReloginSummary {
        ReloginSummary {
            device_name: "test-device".to_string(),
            total_lines: 2,
            replaced_count,
            new_macs: Vec::new(),
            failed_logins,
            config_uploaded,
            error,
            started_cooldown: None,
        }
    }

    #[test]
    fn format_duration_sub_second() {
        assert_eq!(format_duration(Duration::from_millis(500)), "1s");
    }

    #[test]
    fn format_duration_seconds() {
        assert_eq!(format_duration(Duration::from_secs(45)), "45s");
    }

    #[test]
    fn format_duration_minutes_seconds() {
        assert_eq!(format_duration(Duration::from_secs(2 * 60 + 30)), "2m30s");
    }

    #[test]
    fn format_duration_hours_minutes() {
        assert_eq!(format_duration(Duration::from_secs(3600 + 5 * 60)), "1h5m");
    }

    #[test]
    fn format_duration_exact_hours() {
        assert_eq!(format_duration(Duration::from_secs(2 * 3600)), "2h");
    }

    #[test]
    fn format_duration_days_hours() {
        assert_eq!(
            format_duration(Duration::from_secs(86_400 + 2 * 3600)),
            "1d2h"
        );
    }

    #[test]
    fn relogin_summary_distinguishes_noop_from_failure() {
        let message = format_relogin_summary(&summary(0, 0, false, None));
        assert!(message.contains("无需重拨"));
        assert!(!message.contains("失败"));
    }

    #[test]
    fn daily_summary_marks_partial_login_as_failure() {
        let message = format_daily_complete(vec![summary(1, 1, true, None)]);
        assert!(message.contains("部分失败"));
        assert!(message.contains("登录失败: 1 条"));
        assert!(!message.contains("全部成功"));
    }

    #[test]
    fn empty_daily_summary_reports_no_eligible_devices() {
        let message = format_daily_complete(Vec::new());
        assert!(message.contains("没有可执行重拨的设备"));
        assert!(!message.contains("全部成功"));
    }

    #[test]
    fn manual_summary_is_not_labeled_as_daily() {
        let message = render(&NotifyMessage::ManualReloginComplete {
            summaries: vec![summary(2, 0, true, None), summary(1, 0, true, None)],
            start: None,
        });
        assert!(message.contains("手动重拨完成"));
        assert!(!message.contains("每日重拨完成"));
    }

    #[test]
    fn a_self_recovery_closes_a_disconnect_alert_with_the_recovery_icon() {
        assert_eq!(
            super::format_self_recovered("test-device"),
            "🟢 <b>test-device</b>: 线路已恢复\n无需重拨"
        );
        assert_eq!(
            super::format_self_recovered("device <A>"),
            "🟢 <b>device &lt;A&gt;</b>: 线路已恢复\n无需重拨"
        );
    }

    #[test]
    fn manual_results_render_single_or_batched_to_match_the_command() {
        let single = render(&NotifyMessage::ManualReloginComplete {
            summaries: vec![summary(1, 0, true, None)],
            start: None,
        });
        assert!(single.starts_with("✅ <b>test-device</b>: 重拨完成"));
        assert!(!single.contains("手动重拨完成"));

        let batch = render(&NotifyMessage::ManualReloginComplete {
            summaries: vec![summary(1, 0, true, None), summary(2, 0, true, None)],
            start: None,
        });
        assert!(batch.starts_with("📋 <b>手动重拨完成</b>"));

        let empty = render(&NotifyMessage::ManualReloginComplete {
            summaries: Vec::new(),
            start: None,
        });
        assert!(empty.contains("没有可执行重拨的设备"));
    }

    #[test]
    fn disconnect_alert_lists_each_line_with_its_streak() {
        let alert = |cooldown_remaining| {
            render(&NotifyMessage::LineDisconnected {
                device_name: "device <A>".to_string(),
                lines: vec![DisconnectedLine {
                    key: "wan<1>".to_string(),
                    macaddr: "00:00:00:00:00:01".to_string(),
                    ipaddr: "10.0.0.2".to_string(),
                    status: "disconnected".to_string(),
                    consecutive_disconnects: 3,
                    probe_failure: None,
                }],
                cooldown_remaining,
            })
        };
        let lines = "🔴 <b>device &lt;A&gt;</b>: 检测到 1 条线路断线\n  wan&lt;1&gt; (00:00:00:00:00:01) [10.0.0.2]: disconnected (连续断线 3次)";

        assert_eq!(alert(None), lines);
        assert_eq!(
            alert(Some(57 * MINUTE)),
            format!("{lines}\n⏸️ 自动重拨冷却中，剩余 57m，暂不重拨")
        );
    }

    #[test]
    fn a_probe_confirmed_dead_line_says_it_has_no_public_ip() {
        let message = render(&NotifyMessage::LineDisconnected {
            device_name: "设备1".to_string(),
            lines: vec![DisconnectedLine {
                key: "line3".to_string(),
                macaddr: "d6:cc:14:98:06:f6".to_string(),
                ipaddr: "10.150.240.222".to_string(),
                status: "connected".to_string(),
                consecutive_disconnects: 0,
                probe_failure: Some(NoPublicIp::NoEcho("200".to_string())),
            }],
            cooldown_remaining: None,
        });

        assert_eq!(
            message,
            "🔴 <b>设备1</b>: 检测到 1 条线路断线\n  \
             line3 (d6:cc:14:98:06:f6) [10.150.240.222]: 已连接但查不到公网 IP \
             (能连外网，但所有 IP 查询服务都没有返回有效结果（可能被劫持或跳转到提示页，HTTP 200）)"
        );
    }

    #[test]
    fn no_public_ip_reasons_are_rendered_in_chinese() {
        assert_eq!(
            super::describe_no_public_ip(&NoPublicIp::MissingAddress),
            "线路接口没有内网 IP"
        );
        assert_eq!(
            super::describe_no_public_ip(&NoPublicIp::Unreachable),
            "线路不通，外网连接全部失败"
        );
        assert_eq!(
            super::describe_no_public_ip(&NoPublicIp::NoEcho(String::new())),
            "能连外网，但所有 IP 查询服务都没有返回有效结果（可能被劫持或跳转到提示页）"
        );
        assert_eq!(
            super::describe_no_public_ip(&NoPublicIp::NoEcho("000".to_string())),
            "能连外网，但所有 IP 查询服务都没有返回有效结果（可能被劫持或跳转到提示页）"
        );
        assert_eq!(
            super::describe_no_public_ip(&NoPublicIp::NoEcho("<b>".to_string())),
            "能连外网，但所有 IP 查询服务都没有返回有效结果（可能被劫持或跳转到提示页，HTTP &lt;b&gt;）"
        );
    }

    fn hourly_policy(limit: u32) -> CooldownPolicy {
        CooldownPolicy {
            limit,
            window: 60 * MINUTE,
            cooldown: 60 * MINUTE,
        }
    }

    #[test]
    fn a_relogin_that_starts_a_cooldown_says_so() {
        let mut value = summary(1, 0, true, None);
        value.new_macs = vec!["02:00:00:00:00:01".to_string()];
        value.started_cooldown = Some(hourly_policy(5));
        assert_eq!(
            format_relogin_summary(&value),
            "✅ <b>test-device</b>: 重拨完成\n替换: 1/2 条线路\n配置上传: 成功\n\
             ⏸️ 1h 内已自动重拨 5 次，暂停自动重拨 1h (手动重拨不受影响)\n\
             新MAC:\n  <code>02:00:00:00:00:01</code>"
        );

        // A failed attempt counts toward the limit as well.
        let no_macs = OtMonError::SrunOperationFailed {
            operation: "login/random count=2".to_string(),
            message: "经过 4 个批次仍未获得可用 MAC".to_string(),
        };
        let mut value = summary(0, 2, false, Some(ReloginError::Login(no_macs)));
        value.started_cooldown = Some(hourly_policy(3));
        let message = format_daily_complete(vec![value]);
        assert!(message.ends_with(
            "\n  登录失败: 2 条\n  错误: 批量登录失败，经过 4 个批次仍未获得可用 MAC\n  \
             ⏸️ 1h 内已自动重拨 3 次，暂停自动重拨 1h (手动重拨不受影响)"
        ));
    }

    #[test]
    fn a_relogin_skipped_for_the_cooldown_says_how_long_is_left() {
        let paused = || {
            let error = ReloginError::CoolingDown {
                remaining: 35 * MINUTE,
            };
            ReloginSummary {
                total_lines: 0,
                ..summary(0, 0, false, Some(error))
            }
        };

        assert_eq!(
            format_relogin_summary(&paused()),
            "⏸️ <b>test-device</b>: 跳过重拨\n自动重拨冷却中，剩余 35m"
        );
        assert_eq!(
            format_daily_complete(vec![summary(2, 0, true, None), paused()]),
            "📋 <b>每日重拨完成</b>\n总替换: 2/2 条线路\n状态: 部分失败 ❌\n\n\
             ✅ <b>test-device</b>: 2/2 条\n\n\
             ⏸️ <b>test-device</b>: 0/0 条\n  错误: 自动重拨冷却中，剩余 35m"
        );
    }

    #[test]
    fn daily_start_and_recovery_render_as_before() {
        assert_eq!(
            render(&NotifyMessage::DailyReloginStart),
            "🔄 <b>每日定时重拨开始</b>"
        );
        assert_eq!(
            render(&NotifyMessage::DeviceRecovered {
                device_name: "test-device".to_string(),
                outage: Duration::from_secs(150),
            }),
            "🟢 <b>test-device</b>: 设备已恢复 (断连 2m30s)"
        );
    }

    #[test]
    fn telegram_html_values_are_escaped() {
        assert_eq!(escape_html("line<&>"), "line&lt;&amp;&gt;");

        let upload_error = ReloginError::Upload(device_rejected(1, "upload <failed> & retry"));
        let mut value = summary(1, 0, false, Some(upload_error));
        value.device_name = "device <A>".to_string();
        value.new_macs = vec!["02:11:22:33:44:55<&".to_string()];
        let message = format_relogin_summary(&value);
        assert!(message.contains("device &lt;A&gt;"));
        assert!(message.contains(
            "\n错误: 配置上传失败，设备返回错误 <code>1</code>: upload &lt;failed&gt; &amp; retry"
        ));
        assert!(message.contains("02:11:22:33:44:55&lt;&amp;"));

        let rejected = srun_rejected("<code>", "a < b", Some("x&y"));
        assert_eq!(
            describe_error(&rejected),
            "srun-auto-dial 返回 <code>&lt;code&gt;</code>: a &lt; b (字段 <code>x&amp;y</code>)"
        );
    }

    #[tokio::test]
    async fn network_failures_read_as_their_cause() {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(200))
            .build()
            .unwrap();
        let refused_client = reqwest::Client::builder().build().unwrap();

        let refused = refused_client
            .get(closed_port_url().await)
            .send()
            .await
            .unwrap_err();
        assert_eq!(
            describe_error(&device_api(refused)),
            "设备连接失败 (连接被拒绝)"
        );
        let refused = refused_client
            .get(closed_port_url().await)
            .send()
            .await
            .unwrap_err();
        assert_eq!(
            describe_error(&OtMonError::SrunRequest(refused)),
            "srun-auto-dial 连接失败 (连接被拒绝)"
        );

        // Accepted by the kernel but never answered.
        let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", silent.local_addr().unwrap());
        let timed_out = client.get(url).send().await.unwrap_err();
        assert_eq!(describe_error(&device_api(timed_out)), "设备请求超时");

        let server = TestServer::start(|request| match request.path.as_str() {
            "/busy" => ("503 Service Unavailable", "{}".to_string()),
            _ => ("200 OK", "not json".to_string()),
        })
        .await;
        let status = client
            .get(format!("{}/busy", server.url))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap_err();
        assert_eq!(describe_error(&device_api(status)), "设备返回 HTTP 503");
        let decode = client
            .get(format!("{}/garbled", server.url))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap_err();
        assert_eq!(describe_error(&device_api(decode)), "设备响应格式无法解析");
    }

    #[test]
    fn srun_rejections_identify_the_setting_to_fix() {
        let auth = describe_error(&srun_rejected(
            "unauthorized",
            "A valid API key is required.",
            None,
        ));
        assert!(
            auth.contains("srun.api_key") && auth.contains("unauthorized"),
            "{auth}"
        );
        let pool = describe_error(&srun_rejected(
            "validation_failed",
            "userinfo_path must be a registered pool ID.",
            Some("userinfo_path"),
        ));
        assert!(
            pool.contains("userinfo_path")
                && pool.contains("凭据池")
                && pool.contains("validation_failed"),
            "{pool}"
        );
    }

    #[tokio::test]
    async fn srun_disconnect_before_response_is_identifiable_in_logs_and_telegram() {
        use tokio::io::AsyncReadExt;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/api/login/random", listener.local_addr().unwrap());
        let peer = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0; 1024];
            assert!(socket.read(&mut buf).await.unwrap() > 0);
        });
        let source = reqwest::Client::new()
            .post(url)
            .header("X-API-Key", "test-secret")
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .unwrap_err();
        peer.await.unwrap();
        let error = OtMonError::SrunRequest(source);
        for text in [describe_error(&error), error.to_string()] {
            assert!(
                text.contains("未收到 HTTP 响应") || text.contains("连接被重置"),
                "{text}"
            );
            assert!(!text.contains("test-secret"));
        }
    }

    #[test]
    fn upstream_rejections_show_their_codes() {
        assert_eq!(
            describe_error(&device_rejected(10016, "登录过期，请重新登录")),
            "设备返回错误 <code>10016</code>: 登录过期，请重新登录"
        );
        assert_eq!(
            describe_error(&device_rejected(7, "")),
            "设备返回错误 <code>7</code>"
        );
        assert_eq!(
            describe_error(&srun_rejected(
                "operation_in_progress",
                "Another network operation is already in progress.",
                None
            )),
            "srun-auto-dial 返回 <code>operation_in_progress</code>: Another network operation is already in progress."
        );
        assert_eq!(
            describe_error(&srun_rejected(
                "validation_failed",
                "count must be between 1 and 100.",
                Some("count")
            )),
            "srun-auto-dial 返回 <code>validation_failed</code>: count must be between 1 and 100. (字段 <code>count</code>)"
        );
        assert_eq!(
            describe_error(&srun_rejected(
                "cleanup_failed_after_success",
                "Check the server logs and network state.",
                None
            )),
            "srun-auto-dial 临时接口清理失败，需检查网络状态后手动重试 (<code>cleanup_failed_after_success</code>)"
        );
        assert_eq!(
            describe_error(&OtMonError::SrunOperationFailed {
                operation: "login/random count=2".to_string(),
                message: "经过 4 个批次仍未获得可用 MAC".to_string(),
            }),
            "经过 4 个批次仍未获得可用 MAC"
        );
    }

    #[test]
    fn unreachable_alert_explains_the_cause() {
        assert_eq!(
            render(&NotifyMessage::DeviceUnreachable {
                device_name: "设备1".to_string(),
                error: device_rejected(10016, "登录过期，请重新登录"),
            }),
            "🔴 <b>设备1</b>: 设备不可达\n原因: 设备返回错误 <code>10016</code>: 登录过期，请重新登录"
        );
    }

    fn pppoe_status(lines: serde_json::Value) -> PppoeStatusResponse {
        serde_json::from_value(serde_json::json!({ "multidial": lines })).unwrap()
    }

    fn row(name: &str, status: Result<PppoeStatusResponse, OtMonError>) -> StatusRow<'_> {
        StatusRow {
            name,
            status,
            cooldown_remaining: None,
        }
    }

    fn line(tag: &str, status: &str, mac: &str, down: i64, up: i64) -> serde_json::Value {
        serde_json::json!({
            "tag": tag, "status": status, "macaddr": mac, "downspeed": down, "upspeed": up,
        })
    }

    #[test]
    fn status_report_summarises_every_device_in_one_message() {
        const MIB: i64 = 1_048_576;
        let healthy = pppoe_status(serde_json::json!([
            line("wan1", "connected", "02:00:00:00:00:01", MIB, MIB / 4),
            line("wan2", "connected", "02:00:00:00:00:02", MIB, MIB / 4),
        ]));
        let degraded = pppoe_status(serde_json::json!([
            line("wan1", "connected", "02:00:00:00:00:11", MIB, 0),
            line("wan2", "disconnected", "02:00:00:00:00:12", 0, 0),
            line("wan3", "connecting", "02:00:00:00:00:13", 0, 0),
            line("wan<4>", "", "02:00:00:00:00:14", 0, 0),
            line("wan5", "disconnected", "", 0, 0),
            line("wan6", "disconnected", "02:00:00:00:00:16", 0, 0),
            line("wan7", "disconnected", "02:00:00:00:00:17", 0, 0),
        ]));
        let report = format_status_report(
            &[
                row("设备1", Ok(healthy)),
                StatusRow {
                    cooldown_remaining: Some(35 * MINUTE),
                    ..row("设备2", Ok(degraded))
                },
                StatusRow {
                    cooldown_remaining: Some(5 * MINUTE),
                    ..row("设备3", Err(device_rejected(10016, "登录过期")))
                },
                row("设备4", Ok(pppoe_status(serde_json::json!([])))),
            ],
            &[],
        );

        assert_eq!(
            report,
            [
                "📊 <b>PPPoE 状态总览</b>",
                "3/4 台设备可达 · 3/9 条线路在线 · ↓ 3.0 MB/s ↑ 512.0 KB/s",
                "",
                "🟢 <b>设备1</b> · 2/2 在线 · ↓ 2.0 MB/s ↑ 512.0 KB/s",
                "⚠️ <b>设备2</b> · 1/7 在线 · ↓ 1.0 MB/s ↑ 0.0 KB/s",
                "  🔴 wan2 断线 <code>02:00:00:00:00:12</code>",
                "  🔴 wan3 断线 (connecting) <code>02:00:00:00:00:13</code>",
                "  🔴 wan&lt;4&gt; 断线 <code>02:00:00:00:00:14</code>",
                "  🔴 wan5 断线",
                "  🔴 wan6 断线 <code>02:00:00:00:00:16</code>",
                "  … 另有 1 条断线",
                "  ⏸️ 自动重拨冷却中，剩余 35m",
                "🔴 <b>设备3</b> · 无法获取状态",
                "  原因: 设备返回错误 <code>10016</code>: 登录过期",
                "  ⏸️ 自动重拨冷却中，剩余 5m",
                "ℹ️ <b>设备4</b> · 没有线路",
            ]
            .join("\n")
        );
    }

    #[test]
    fn status_report_of_a_fully_reachable_fleet_counts_devices_only() {
        let report = format_status_report(
            &[row(
                "设备1",
                Ok(pppoe_status(serde_json::json!([line(
                    "wan1",
                    "disconnected",
                    "02:00:00:00:00:01",
                    0,
                    0
                ),]))),
            )],
            &[],
        );
        assert_eq!(
            report,
            "📊 <b>PPPoE 状态总览</b>\n1 台设备 · 0/1 条线路在线 · ↓ 0.0 KB/s ↑ 0.0 KB/s\n\n\
             🔴 <b>设备1</b> · 0/1 在线\n  🔴 wan1 断线 <code>02:00:00:00:00:01</code>"
        );
    }

    #[test]
    fn status_report_lists_disabled_devices_last_without_counting_them() {
        const MIB: i64 = 1_048_576;
        let report = format_status_report(
            &[
                row(
                    "设备1",
                    Ok(pppoe_status(serde_json::json!([line(
                        "wan1",
                        "connected",
                        "02:00:00:00:00:01",
                        MIB,
                        0
                    )]))),
                ),
                row("设备2", Err(device_rejected(10016, "登录过期"))),
            ],
            &["设备<3>", "设备4"],
        );

        assert_eq!(
            report,
            [
                "📊 <b>PPPoE 状态总览</b>",
                "1/2 台设备可达 (另有 2 台已禁用) · 1/1 条线路在线 · ↓ 1.0 MB/s ↑ 0.0 KB/s",
                "",
                "🟢 <b>设备1</b> · 1/1 在线 · ↓ 1.0 MB/s ↑ 0.0 KB/s",
                "🔴 <b>设备2</b> · 无法获取状态",
                "  原因: 设备返回错误 <code>10016</code>: 登录过期",
                "⏸️ <b>设备&lt;3&gt;</b> · 已禁用 (disable)",
                "⏸️ <b>设备4</b> · 已禁用 (disable)",
            ]
            .join("\n")
        );
    }

    #[test]
    fn status_report_stays_within_the_telegram_limit() {
        let down: Vec<_> = (0..7)
            .map(|index| {
                line(
                    &format!("wan{index}"),
                    "connecting",
                    "02:00:00:00:00:01",
                    0,
                    0,
                )
            })
            .collect();
        let names: Vec<String> = (0..80).map(|index| format!("设备{index}")).collect();
        let devices: Vec<_> = names
            .iter()
            .map(|name| {
                row(
                    name,
                    Ok(pppoe_status(serde_json::Value::Array(down.clone()))),
                )
            })
            .collect();

        let report = format_status_report(&devices, &[]);

        assert!(report.encode_utf16().count() <= TELEGRAM_TEXT_LIMIT);
        assert!(report.starts_with("📊 <b>PPPoE 状态总览</b>\n80 台设备 · 0/560 条线路在线"));
        assert!(report.ends_with("\n…（消息过长，其余内容已省略）"));
        assert_eq!(
            report.matches("<b>").count(),
            report.matches("</b>").count()
        );
        assert_eq!(
            report.matches("<code>").count(),
            report.matches("</code>").count()
        );
    }

    #[test]
    fn speeds_use_the_dashboard_units() {
        assert_eq!(format_speed(0), "0.0 KB/s");
        assert_eq!(format_speed(-5), "0.0 KB/s");
        assert_eq!(format_speed(1536), "1.5 KB/s");
        assert_eq!(format_speed(1_048_576), "1.0 MB/s");
        assert_eq!(format_speed(1000 * 1_048_576), "1.0 GB/s");
    }

    #[test]
    fn relogin_errors_name_the_step_that_failed() {
        let no_macs = OtMonError::SrunOperationFailed {
            operation: "login/random count=2".to_string(),
            message: "经过 4 个批次仍未获得可用 MAC".to_string(),
        };
        let message =
            format_relogin_summary(&summary(0, 2, false, Some(ReloginError::Login(no_macs))));
        assert!(message.contains("\n错误: 批量登录失败，经过 4 个批次仍未获得可用 MAC"));

        let status = ReloginError::Status(device_rejected(10016, "登录过期"));
        let message =
            format_batch_relogin_complete("手动重拨完成", &[summary(0, 0, false, Some(status))]);
        assert!(
            message
                .contains("\n  错误: 获取线路状态失败，设备返回错误 <code>10016</code>: 登录过期")
        );

        let disabled = format_relogin_summary(&summary(0, 0, false, Some(ReloginError::Disabled)));
        assert!(disabled.contains("\n错误: 设备已禁用 (disable)，不执行重拨"));
        let dry = format_relogin_summary(&summary(0, 0, false, Some(ReloginError::Dry)));
        assert!(dry.contains("\n错误: 设备为 dry 模式，不执行重拨"));
        let empty = format_relogin_summary(&summary(0, 0, false, Some(ReloginError::NoLines)));
        assert!(empty.contains("\n错误: 设备没有线路"));
    }
}
