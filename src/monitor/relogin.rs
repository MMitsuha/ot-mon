use crate::api::device::DeviceClient;
use crate::api::srun::SrunClient;
use crate::api::types::{
    DialStatus, NetworkLineConfig, NetworkLineEntry, NetworkLineMinimal, PppoeStatusResponse,
};
use crate::config::DeviceConfig;
use crate::crypto;
use crate::db::models::ReloginEventDoc;
use crate::db::mongo::MongoStore;
use bson::DateTime;

pub struct ReloginSummary {
    pub device_name: String,
    pub total_lines: usize,
    pub replaced_count: usize,
    pub new_macs: Vec<String>,
    pub failed_logins: usize,
    pub config_uploaded: bool,
    pub error: Option<String>,
}

impl ReloginSummary {
    pub fn is_noop(&self) -> bool {
        self.replaced_count == 0 && self.failed_logins == 0 && self.error.is_none()
    }

    pub fn is_successful(&self) -> bool {
        self.is_noop() || (self.config_uploaded && self.failed_logins == 0 && self.error.is_none())
    }

    fn without_upload(
        device: &DeviceConfig,
        total_lines: usize,
        failed_logins: usize,
        error: Option<String>,
    ) -> Self {
        Self {
            device_name: device.name.clone(),
            total_lines,
            replaced_count: 0,
            new_macs: Vec::new(),
            failed_logins,
            config_uploaded: false,
            error,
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
    fn as_str(self) -> &'static str {
        match self {
            Self::AutoDisconnect => "auto_disconnect",
            Self::DailySchedule => "daily_schedule",
            Self::Manual => "manual",
        }
    }
}

fn is_disconnected_candidate(line: &DialStatus) -> bool {
    !line.is_connected() && !line.macaddr.is_empty()
}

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

fn build_relogin_event(
    device: &DeviceConfig,
    line: &DialStatus,
    mac: &str,
    trigger: ReloginTrigger,
    success: bool,
    error_msg: Option<&str>,
) -> ReloginEventDoc {
    ReloginEventDoc {
        device_ip: device.ip.clone(),
        device_name: device.name.clone(),
        macaddr: mac.to_string(),
        lineid: line.lineid,
        tag: line.line_key(),
        trigger: trigger.as_str().to_string(),
        success,
        error_msg: error_msg.map(str::to_string),
        login_data: None,
        timestamp: DateTime::now(),
    }
}

/// 断线重拨: 只替换断线的线路 MAC
pub async fn relogin_disconnected(
    device: &DeviceConfig,
    status: &PppoeStatusResponse,
    device_client: &DeviceClient,
    srun: &SrunClient,
    mongo: &MongoStore,
    trigger: ReloginTrigger,
) -> ReloginSummary {
    if device.dry {
        let error = format!("设备 {} 配置为 dry 模式，不能执行断线重拨", device.name);
        tracing::warn!(device = %device.name, %error);
        return ReloginSummary::without_upload(device, status.multidial.len(), 0, Some(error));
    }
    let disconnected_count = status
        .multidial
        .iter()
        .filter(|line| is_disconnected_candidate(line))
        .count();

    if disconnected_count == 0 {
        return ReloginSummary::without_upload(device, status.multidial.len(), 0, None);
    }

    tracing::info!(
        device = %device.name,
        disconnected = disconnected_count,
        total = status.multidial.len(),
        "开始断线重拨"
    );

    // 批量登录获取新 MAC
    let new_macs = match srun
        .login_random_until_success(
            disconnected_count as u32,
            3,
            device.userinfo_path.as_deref(),
        )
        .await
    {
        Ok(macs) => macs,
        Err(e) => {
            let msg = format!("批量登录失败: {e}");
            tracing::error!(device = %device.name, error = %msg);
            return ReloginSummary::without_upload(
                device,
                status.multidial.len(),
                disconnected_count,
                Some(msg),
            );
        }
    };

    let failed_logins = disconnected_count - new_macs.len();

    // 构建条目: 断线且分配到新 MAC 的线路使用精简格式 (设备据此重置该线路);
    // 其余线路 (在线 / 没拿到新 MAC 的断线) 用完整格式以保留原配置。
    // 与 text2.json (修改特定线路) 的格式一致。
    let entries = build_network_entries(&status.multidial, &new_macs, is_disconnected_candidate);

    // 加密并上传
    let uploaded = upload_config(device, device_client, &entries).await;
    let config_uploaded = uploaded.is_ok();
    let upload_error = uploaded.err().map(|error| error.to_string());

    // 记录事件
    for (line, mac) in status
        .multidial
        .iter()
        .filter(|line| is_disconnected_candidate(line))
        .zip(&new_macs)
    {
        let event = build_relogin_event(
            device,
            line,
            mac,
            trigger,
            config_uploaded,
            upload_error.as_deref(),
        );
        if let Err(error) = mongo.insert_relogin_event(event).await {
            tracing::error!(device = %device.name, %mac, %error, "保存重拨事件失败");
        }
    }

    ReloginSummary {
        device_name: device.name.clone(),
        total_lines: status.multidial.len(),
        replaced_count: new_macs.len(),
        new_macs,
        failed_logins,
        config_uploaded,
        error: upload_error,
    }
}

/// 全量重拨: 替换所有线路 MAC
pub async fn relogin_all(
    device: &DeviceConfig,
    device_client: &DeviceClient,
    srun: &SrunClient,
    mongo: &MongoStore,
    trigger: ReloginTrigger,
) -> ReloginSummary {
    if device.dry {
        let error = format!("设备 {} 配置为 dry 模式，不能执行全量重拨", device.name);
        tracing::warn!(device = %device.name, %error);
        return ReloginSummary::without_upload(device, 0, 0, Some(error));
    }
    // 获取当前状态
    let status = match device_client.get_pppoe_status(&device.ip).await {
        Ok(s) => s,
        Err(e) => {
            return ReloginSummary::without_upload(
                device,
                0,
                0,
                Some(format!("获取状态失败: {e}")),
            );
        }
    };

    let total = status.multidial.len();
    if total == 0 {
        return ReloginSummary::without_upload(device, 0, 0, Some("设备没有线路".to_string()));
    }

    tracing::info!(
        device = %device.name,
        total,
        "开始全量重拨"
    );

    // 批量登录获取 total 个新 MAC
    let new_macs = match srun
        .login_random_until_success(total as u32, 3, device.userinfo_path.as_deref())
        .await
    {
        Ok(macs) => macs,
        Err(e) => {
            let msg = format!("批量登录失败: {e}");
            tracing::error!(device = %device.name, error = %msg);
            return ReloginSummary::without_upload(device, total, total, Some(msg));
        }
    };

    let failed_logins = total - new_macs.len();

    // 成功获得新 MAC 的线路使用精简格式重建；如果只部分成功，其余线路用完整
    // 条目保留原配置，避免上传更短的列表导致线路被删除。
    let entries = build_network_entries(&status.multidial, &new_macs, |_| true);

    // 加密并上传
    let uploaded = upload_config(device, device_client, &entries).await;
    let config_uploaded = uploaded.is_ok();
    let upload_error = uploaded.err().map(|error| error.to_string());

    // 记录事件
    for (line, mac) in status.multidial.iter().zip(&new_macs) {
        let event = build_relogin_event(
            device,
            line,
            mac,
            trigger,
            config_uploaded,
            upload_error.as_deref(),
        );
        if let Err(error) = mongo.insert_relogin_event(event).await {
            tracing::error!(device = %device.name, %mac, %error, "保存重拨事件失败");
        }
    }

    ReloginSummary {
        device_name: device.name.clone(),
        total_lines: total,
        replaced_count: new_macs.len(),
        new_macs,
        failed_logins,
        config_uploaded,
        error: upload_error,
    }
}

/// 加密配置并上传到设备
async fn upload_config(
    device: &DeviceConfig,
    device_client: &DeviceClient,
    entries: &[NetworkLineEntry],
) -> crate::error::Result<()> {
    let encrypted = crypto::encrypt_request(entries)?;
    device_client
        .set_network_config(&device.ip, &encrypted)
        .await?;
    tracing::info!(device = %device.name, lines = entries.len(), "配置已上传");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        ReloginTrigger, build_network_entries, build_relogin_event, is_disconnected_candidate,
    };
    use crate::api::types::{DialStatus, NetworkLineEntry};
    use crate::config::DeviceConfig;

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

        let entries = build_network_entries(&lines, &macs, is_disconnected_candidate);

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
            false,
            Some("upload failed"),
        );
        assert_eq!(event.lineid, 7);
        assert_eq!(event.tag, "wan7");
        assert_eq!(event.trigger, "manual");
        assert_eq!(event.error_msg.as_deref(), Some("upload failed"));
    }
}
