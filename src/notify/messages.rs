use crate::api::types::{PppoeStatusResponse, SrunApiError};
use crate::error::OtMonError;
use crate::monitor::relogin::{ReloginError, ReloginSummary};
use crate::notify::events::{DisconnectedLine, NotifyMessage};
use std::io::ErrorKind;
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
        NotifyMessage::LineDisconnected { device_name, lines } => {
            format_disconnect(device_name, lines)
        }
        NotifyMessage::ReloginComplete { summary } => format_relogin_summary(summary),
        NotifyMessage::DailyReloginStart => "🔄 <b>每日定时重拨开始</b>".to_string(),
        NotifyMessage::DailyReloginComplete { summaries } => {
            format_batch_relogin_complete("每日重拨完成", summaries)
        }
        NotifyMessage::DeviceUnreachable { device_name, error } => {
            format_device_unreachable(device_name, error)
        }
        NotifyMessage::DeviceRecovered {
            device_name,
            outage,
        } => format_device_recovered(device_name, *outage),
    }
}

fn format_disconnect(device_name: &str, lines: &[DisconnectedLine]) -> String {
    let mut msg = format!(
        "🔴 <b>{}</b>: 检测到 {} 条线路断线",
        escape_html(device_name),
        lines.len()
    );
    for line in lines {
        msg.push_str(&format!(
            "\n  {} ({}) [{}]: {} (连续断线 {}次)",
            escape_html(&line.key),
            escape_html(&line.macaddr),
            escape_html(&line.ipaddr),
            escape_html(&line.status),
            line.consecutive_disconnects
        ));
    }
    msg
}

fn format_device_unreachable(device_name: &str, error: &OtMonError) -> String {
    format!(
        "🔴 <b>{}</b>: 设备不可达\n原因: {}",
        escape_html(device_name),
        describe_error(error)
    )
}

/// Reply to `/status` for a device whose status could not be read.
pub fn format_status_failure(device_name: &str, error: &OtMonError) -> String {
    format!(
        "⚠️ <b>{}</b>: 获取状态失败\n原因: {}",
        escape_html(device_name),
        describe_error(error)
    )
}

/// Telegram wording for the step a relogin stopped at. Returns HTML.
fn describe_relogin_error(error: &ReloginError) -> String {
    match error {
        ReloginError::Dry => "设备为 dry 模式，不执行重拨".to_string(),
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
        OtMonError::DeviceApi { source, .. } => describe_http_failure("设备", source),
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
        OtMonError::SrunRequest(source) => describe_http_failure("srun-auto-dial ", source),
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

/// `subject` names the peer so it reads naturally before Chinese text:
/// "设备" or "srun-auto-dial ".
fn describe_http_failure(subject: &str, error: &reqwest::Error) -> String {
    if error.is_connect() {
        return match connect_failure_cause(error) {
            Some(cause) => format!("{subject}连接失败 ({cause})"),
            None => format!("{subject}连接失败"),
        };
    }
    if error.is_timeout() {
        return format!("{subject}请求超时");
    }
    if let Some(status) = error.status() {
        return format!("{subject}返回 HTTP {}", status.as_u16());
    }
    if error.is_decode() {
        return format!("{subject}响应格式无法解析");
    }
    format!("{subject}请求失败")
}

/// The OS-level reason a connection attempt failed, when one was reported.
fn connect_failure_cause(error: &reqwest::Error) -> Option<&'static str> {
    if error.is_timeout() {
        return Some("连接超时");
    }

    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(current) = source {
        if let Some(io_error) = current.downcast_ref::<std::io::Error>() {
            return match io_error.kind() {
                ErrorKind::ConnectionRefused => Some("连接被拒绝"),
                ErrorKind::TimedOut => Some("连接超时"),
                ErrorKind::HostUnreachable => Some("主机不可达"),
                ErrorKind::NetworkUnreachable => Some("网络不可达"),
                ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted => Some("连接被重置"),
                _ => None,
            };
        }
        source = current.source();
    }
    None
}

fn format_device_recovered(device_name: &str, outage: Duration) -> String {
    let device_name = escape_html(device_name);
    format!(
        "🟢 <b>{device_name}</b>: 设备已恢复 (断连 {})",
        format_duration(outage)
    )
}

/// Render a duration as `5s` / `2m30s` / `1h5m` / `1d2h` etc.
/// Shows the two most significant units; sub-second values round up to `1s`.
pub fn format_duration(d: Duration) -> String {
    let total = d.as_secs();
    if total == 0 {
        return "1s".to_string();
    }
    let days = total / 86_400;
    let hours = (total % 86_400) / 3_600;
    let minutes = (total % 3_600) / 60;
    let seconds = total % 60;

    if days > 0 {
        if hours > 0 {
            format!("{days}d{hours}h")
        } else {
            format!("{days}d")
        }
    } else if hours > 0 {
        if minutes > 0 {
            format!("{hours}h{minutes}m")
        } else {
            format!("{hours}h")
        }
    } else if minutes > 0 {
        if seconds > 0 {
            format!("{minutes}m{seconds}s")
        } else {
            format!("{minutes}m")
        }
    } else {
        format!("{seconds}s")
    }
}

pub fn format_relogin_summary(s: &ReloginSummary) -> String {
    let device_name = escape_html(&s.device_name);
    if s.is_noop() {
        return format!("ℹ️ <b>{device_name}</b>: 无需重拨\n未检测到需要替换的线路");
    }

    let status_icon = s.status_icon();
    let mut msg = format!(
        "{status_icon} <b>{}</b>: 重拨完成\n\
         替换: {}/{} 条线路\n\
         配置上传: {}",
        device_name,
        s.replaced_count,
        s.total_lines,
        if s.config_uploaded {
            "成功"
        } else {
            "失败"
        },
    );

    if s.failed_logins > 0 {
        msg.push_str(&format!("\n⚠️ 登录失败: {} 条", s.failed_logins));
    }

    if let Some(ref err) = s.error {
        msg.push_str(&format!("\n错误: {}", describe_relogin_error(err)));
    }

    if !s.new_macs.is_empty() {
        msg.push_str("\n新MAC:");
        for mac in &s.new_macs {
            msg.push_str(&format!("\n  <code>{}</code>", escape_html(mac)));
        }
    }

    msg
}

pub fn format_manual_complete(summaries: &[ReloginSummary]) -> String {
    format_batch_relogin_complete("手动重拨完成", summaries)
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
        let device_name = escape_html(&s.device_name);
        let icon = s.status_icon();
        msg.push_str(&format!(
            "\n\n{icon} <b>{}</b>: {}/{} 条",
            device_name, s.replaced_count, s.total_lines
        ));
        if s.is_noop() {
            msg.push_str("（无需重拨）");
        }
        if s.failed_logins > 0 {
            msg.push_str(&format!("\n  登录失败: {} 条", s.failed_logins));
        }
        if let Some(ref err) = s.error {
            msg.push_str(&format!("\n  错误: {}", describe_relogin_error(err)));
        }
    }

    msg
}

fn mib_per_sec(bytes_per_sec: i64) -> f64 {
    bytes_per_sec as f64 / 1_048_576.0
}

pub fn format_status_report(statuses: &[(String, PppoeStatusResponse)]) -> Vec<String> {
    let mut reports = Vec::new();
    reports.push("📊 <b>PPPoE 状态总览</b>".to_string());

    for (device_name, status) in statuses {
        let device_name = escape_html(device_name);
        let mut msg = format!(
            "\n📡 <b>{device_name}</b> (在线: {}/{})\n",
            status.connectedline, status.totalline
        );
        let mut total_upspeed = 0;
        let mut total_downspeed = 0;
        for line in &status.multidial {
            let line_key = escape_html(&line.line_key());
            let icon = if line.is_connected() { "🟢" } else { "🔴" };
            if line.is_connected() {
                total_upspeed += line.upspeed;
                total_downspeed += line.downspeed;
                msg.push_str(&format!(
                    "  {icon} {}: {} @ {} (↓{:.1}MB/s ↑{:.1}MB/s)\n",
                    line_key,
                    escape_html(&line.username),
                    escape_html(&line.ipaddr),
                    mib_per_sec(line.downspeed),
                    mib_per_sec(line.upspeed),
                ));
            } else {
                msg.push_str(&format!(
                    "  {icon} {}: 断线 ({}) mac={}\n",
                    line_key,
                    escape_html(&line.status),
                    escape_html(&line.macaddr),
                ));
            }
        }
        msg.push_str(&format!(
            "\n📊 总速度: ↓{:.1}MB/s ↑{:.1}MB/s",
            mib_per_sec(total_downspeed),
            mib_per_sec(total_upspeed),
        ));
        reports.push(msg);
    }

    reports
}

#[cfg(test)]
mod tests {
    use super::{
        describe_error, escape_html, format_duration, format_manual_complete,
        format_relogin_summary, format_status_failure, render,
    };
    use crate::api::types::SrunApiError;
    use crate::error::OtMonError;
    use crate::monitor::relogin::{ReloginError, ReloginSummary};
    use crate::notify::events::{DisconnectedLine, NotifyMessage};
    use crate::test_support::TestServer;
    use std::time::Duration;
    use tokio::net::TcpListener;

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
        let message = format_manual_complete(&[summary(2, 0, true, None)]);
        assert!(message.contains("手动重拨完成"));
        assert!(!message.contains("每日重拨完成"));
    }

    #[test]
    fn disconnect_alert_lists_each_line_with_its_streak() {
        let message = render(&NotifyMessage::LineDisconnected {
            device_name: "device <A>".to_string(),
            lines: vec![DisconnectedLine {
                key: "wan<1>".to_string(),
                macaddr: "00:00:00:00:00:01".to_string(),
                ipaddr: "10.0.0.2".to_string(),
                status: "disconnected".to_string(),
                consecutive_disconnects: 3,
            }],
        });
        assert_eq!(
            message,
            "🔴 <b>device &lt;A&gt;</b>: 检测到 1 条线路断线\n  wan&lt;1&gt; (00:00:00:00:00:01) [10.0.0.2]: disconnected (连续断线 3次)"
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

        let refused = client
            .get(closed_port_url().await)
            .send()
            .await
            .unwrap_err();
        assert_eq!(
            describe_error(&device_api(refused)),
            "设备连接失败 (连接被拒绝)"
        );
        let refused = client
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
    fn alerts_explain_why_a_device_could_not_be_read() {
        assert_eq!(
            render(&NotifyMessage::DeviceUnreachable {
                device_name: "设备1".to_string(),
                error: device_rejected(10016, "登录过期，请重新登录"),
            }),
            "🔴 <b>设备1</b>: 设备不可达\n原因: 设备返回错误 <code>10016</code>: 登录过期，请重新登录"
        );
        assert_eq!(
            format_status_failure("设备 <1>", &device_rejected(10016, "登录过期")),
            "⚠️ <b>设备 &lt;1&gt;</b>: 获取状态失败\n原因: 设备返回错误 <code>10016</code>: 登录过期"
        );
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
        let message = format_manual_complete(&[summary(0, 0, false, Some(status))]);
        assert!(
            message
                .contains("\n  错误: 获取线路状态失败，设备返回错误 <code>10016</code>: 登录过期")
        );

        let dry = format_relogin_summary(&summary(0, 0, false, Some(ReloginError::Dry)));
        assert!(dry.contains("\n错误: 设备为 dry 模式，不执行重拨"));
        let empty = format_relogin_summary(&summary(0, 0, false, Some(ReloginError::NoLines)));
        assert!(empty.contains("\n错误: 设备没有线路"));
    }
}
