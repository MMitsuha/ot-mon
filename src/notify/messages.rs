use crate::api::types::PppoeStatusResponse;
use crate::monitor::relogin::ReloginSummary;
use std::time::Duration;

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn format_disconnect(device_name: &str, line_count: usize, details: &str) -> String {
    let device_name = escape_html(device_name);
    let details = escape_html(details);
    format!(
        "🔴 <b>{device_name}</b>: 检测到 {line_count} 条线路断线\n\
         {details}"
    )
}

pub fn format_device_unreachable(device_name: &str, error: &str) -> String {
    let device_name = escape_html(device_name);
    let error = escape_html(error);
    format!("🔴 <b>{device_name}</b>: 设备不可达\n{error}")
}

pub fn format_device_recovered(device_name: &str, outage: Duration) -> String {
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

    let status_icon = if s.is_successful() {
        "✅"
    } else if s.config_uploaded {
        "⚠️"
    } else {
        "❌"
    };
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
        msg.push_str(&format!("\n错误: {}", escape_html(err)));
    }

    if !s.new_macs.is_empty() {
        msg.push_str("\n新MAC:");
        for mac in &s.new_macs {
            msg.push_str(&format!("\n  <code>{}</code>", escape_html(mac)));
        }
    }

    msg
}

pub fn format_daily_start() -> String {
    "🔄 <b>每日定时重拨开始</b>".to_string()
}

pub fn format_daily_complete(summaries: &[ReloginSummary]) -> String {
    format_batch_relogin_complete("每日重拨完成", summaries)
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
        let icon = if s.is_noop() {
            "ℹ️"
        } else if s.is_successful() {
            "✅"
        } else if s.config_uploaded {
            "⚠️"
        } else {
            "❌"
        };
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
            msg.push_str(&format!("\n  错误: {}", escape_html(err)));
        }
    }

    msg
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
                    line.downspeed as f64 / 1_048_576.0,
                    line.upspeed as f64 / 1_048_576.0,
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
            total_downspeed as f64 / 1_048_576.0,
            total_upspeed as f64 / 1_048_576.0,
        ));
        reports.push(msg);
    }

    reports
}

#[cfg(test)]
mod tests {
    use super::{
        escape_html, format_daily_complete, format_duration, format_manual_complete,
        format_relogin_summary,
    };
    use crate::monitor::relogin::ReloginSummary;
    use std::time::Duration;

    fn summary(
        replaced_count: usize,
        failed_logins: usize,
        config_uploaded: bool,
        error: Option<&str>,
    ) -> ReloginSummary {
        ReloginSummary {
            device_name: "test-device".to_string(),
            total_lines: 2,
            replaced_count,
            new_macs: Vec::new(),
            failed_logins,
            config_uploaded,
            error: error.map(str::to_string),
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
        let message = format_daily_complete(&[summary(1, 1, true, None)]);
        assert!(message.contains("部分失败"));
        assert!(message.contains("登录失败: 1 条"));
        assert!(!message.contains("全部成功"));
    }

    #[test]
    fn empty_daily_summary_reports_no_eligible_devices() {
        let message = format_daily_complete(&[]);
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
    fn telegram_html_values_are_escaped() {
        assert_eq!(escape_html("line<&>"), "line&lt;&amp;&gt;");

        let mut value = summary(1, 0, false, Some("upload <failed> & retry"));
        value.device_name = "device <A>".to_string();
        value.new_macs = vec!["02:11:22:33:44:55<&".to_string()];
        let message = format_relogin_summary(&value);
        assert!(message.contains("device &lt;A&gt;"));
        assert!(message.contains("upload &lt;failed&gt; &amp; retry"));
        assert!(message.contains("02:11:22:33:44:55&lt;&amp;"));
    }
}
