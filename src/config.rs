use anyhow::{Context, Result};
use serde::Deserialize;
use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::path::Path;

#[derive(Debug, Deserialize, Clone)]
pub struct Config {
    #[serde(default)]
    pub monitor: MonitorConfig,
    pub srun: SrunConfig,
    #[serde(default)]
    pub mongodb: MongoConfig,
    pub telegram: TelegramConfig,
    #[serde(default)]
    pub devices: Vec<DeviceConfig>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct MonitorConfig {
    #[serde(default = "default_poll_interval")]
    pub poll_interval_secs: u64,
    #[serde(default)]
    pub daily_relogin_time: Option<String>,
    #[serde(default = "default_log_level")]
    pub log_level: String,
    /// 连续检测到断线多少次后才触发重拨（防止网络波动误触发）
    #[serde(default = "default_disconnect_threshold")]
    pub disconnect_threshold: u32,
    /// 同一设备在 `relogin_window_secs` 内最多自动重拨 (断线重拨、每日重拨) 多少次;
    /// 达到后暂停该设备的自动重拨 `relogin_cooldown_secs` 秒。省略则不限制。
    /// 手动重拨既不计数, 也不受冷却限制。
    #[serde(default)]
    pub relogin_limit: Option<u32>,
    #[serde(default = "default_relogin_window")]
    pub relogin_window_secs: u64,
    #[serde(default = "default_relogin_cooldown")]
    pub relogin_cooldown_secs: u64,
}

impl Default for MonitorConfig {
    fn default() -> Self {
        Self {
            poll_interval_secs: default_poll_interval(),
            daily_relogin_time: None,
            log_level: default_log_level(),
            disconnect_threshold: default_disconnect_threshold(),
            relogin_limit: None,
            relogin_window_secs: default_relogin_window(),
            relogin_cooldown_secs: default_relogin_cooldown(),
        }
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct SrunConfig {
    pub url: String,
    pub parent_interface: String,
    /// srun-auto-dial 启用 `server.api_key` 时使用；省略则不发送认证头。
    #[serde(default)]
    pub api_key: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct MongoConfig {
    #[serde(default = "default_mongo_uri")]
    pub uri: String,
    #[serde(default = "default_database")]
    pub database: String,
}

impl Default for MongoConfig {
    fn default() -> Self {
        Self {
            uri: default_mongo_uri(),
            database: default_database(),
        }
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct TelegramConfig {
    pub bot_token: String,
    pub chat_id: String,
}

impl TelegramConfig {
    pub fn parsed_chat_id(&self) -> Result<i64> {
        let chat_id = self
            .chat_id
            .parse::<i64>()
            .with_context(|| "telegram.chat_id 必须是非零整数".to_string())?;
        if chat_id == 0 {
            anyhow::bail!("telegram.chat_id 必须是非零整数");
        }
        Ok(chat_id)
    }

    fn validate(&self) -> Result<()> {
        if self.bot_token.trim().is_empty() || self.bot_token != self.bot_token.trim() {
            anyhow::bail!("telegram.bot_token 不能为空或包含首尾空白");
        }
        self.parsed_chat_id()?;
        Ok(())
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct DeviceConfig {
    pub name: String,
    pub ip: String,
    /// 仅监控, 不执行任何重拨。
    #[serde(default)]
    pub dry: bool,
    /// 禁用该设备: 不轮询状态、不执行任何自动或手动重拨, 也不在 /status 中查询;
    /// Web 和 Telegram 只把它显示为已禁用。优先于 `dry`。
    #[serde(default)]
    pub disable: bool,
    /// 该设备拨号时让 srun-auto-dial 读取的用户凭据 JSON 文件路径
    /// (例如电信线路用 `userinfo-dxdb.json`、联通用 `userinfo-ltdb.json`)。
    /// 省略时 srun-auto-dial 回落到自身配置或 `userinfo.json`。
    #[serde(default)]
    pub userinfo_path: Option<String>,
}

fn default_disconnect_threshold() -> u32 {
    1
}

fn default_relogin_window() -> u64 {
    60 * 60
}

fn default_relogin_cooldown() -> u64 {
    60 * 60
}

fn default_poll_interval() -> u64 {
    60
}
fn default_log_level() -> String {
    "info".to_string()
}
fn default_mongo_uri() -> String {
    "mongodb://localhost:27017".to_string()
}
fn default_database() -> String {
    "ot_mon".to_string()
}

pub(crate) fn daily_relogin_cron(time: &str) -> Result<String> {
    let bytes = time.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || !bytes[..2].iter().all(u8::is_ascii_digit)
        || !bytes[3..].iter().all(u8::is_ascii_digit)
    {
        anyhow::bail!("时间格式错误，需要 HH:MM，实际: {time}");
    }
    let hour: u32 = time[..2].parse()?;
    let minute: u32 = time[3..].parse()?;
    if hour > 23 || minute > 59 {
        anyhow::bail!("时间范围错误: {time}");
    }
    // tokio-cron-scheduler 格式: sec min hour day month day-of-week
    Ok(format!("0 {minute} {hour} * * *"))
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let content =
            std::fs::read_to_string(path).with_context(|| format!("读取配置文件失败: {path:?}"))?;
        let config: Config =
            toml::from_str(&content).with_context(|| "解析配置文件失败".to_string())?;
        config.validate()?;
        Ok(config)
    }

    /// Devices the daemon polls, i.e. every device not marked `disable`.
    pub fn monitored_devices(&self) -> impl Iterator<Item = &DeviceConfig> {
        self.devices.iter().filter(|device| !device.disable)
    }

    /// Devices the daemon may relogin: the monitored ones not marked `dry`.
    pub fn relogin_devices(&self) -> impl Iterator<Item = &DeviceConfig> {
        self.monitored_devices().filter(|device| !device.dry)
    }

    fn validate(&self) -> Result<()> {
        if self.devices.is_empty() {
            anyhow::bail!("配置文件中没有设备");
        }
        self.monitor.validate()?;
        self.srun.validate()?;
        validate_devices(&self.devices)?;
        self.telegram.validate()?;
        Ok(())
    }
}

impl MonitorConfig {
    fn validate(&self) -> Result<()> {
        if self.poll_interval_secs == 0 {
            anyhow::bail!("monitor.poll_interval_secs 必须大于 0");
        }
        if self.disconnect_threshold == 0 {
            anyhow::bail!("monitor.disconnect_threshold 必须大于 0");
        }
        if self.relogin_limit == Some(0) {
            anyhow::bail!("monitor.relogin_limit 配置后必须大于 0");
        }
        if self.relogin_window_secs == 0 {
            anyhow::bail!("monitor.relogin_window_secs 必须大于 0");
        }
        if self.relogin_cooldown_secs == 0 {
            anyhow::bail!("monitor.relogin_cooldown_secs 必须大于 0");
        }
        if let Some(time) = self.daily_relogin_time.as_deref() {
            daily_relogin_cron(time)
                .with_context(|| format!("monitor.daily_relogin_time 配置无效: {time}"))?;
        }
        Ok(())
    }
}

impl SrunConfig {
    fn validate(&self) -> Result<()> {
        let url = reqwest::Url::parse(&self.url)
            .with_context(|| "srun.url 必须是有效的绝对 URL".to_string())?;
        if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
            anyhow::bail!("srun.url 必须是带主机名的 http 或 https URL");
        }
        if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
            anyhow::bail!("srun.url 只能包含服务根地址，不能包含路径、查询参数或片段");
        }

        let interface = &self.parent_interface;
        if interface.is_empty()
            || interface != interface.trim()
            || interface.len() > 15
            || interface.contains('\0')
        {
            anyhow::bail!("srun.parent_interface 不是有效的 Linux 接口名");
        }
        if let Some(api_key) = self.api_key.as_deref() {
            if api_key.trim().is_empty() {
                anyhow::bail!("srun.api_key 配置后不能为空");
            }
            reqwest::header::HeaderValue::from_str(api_key)
                .with_context(|| "srun.api_key 包含不能用于 HTTP 请求头的字符".to_string())?;
        }
        Ok(())
    }
}

fn validate_devices(devices: &[DeviceConfig]) -> Result<()> {
    if devices.iter().any(|device| {
        device
            .userinfo_path
            .as_deref()
            .is_some_and(|path| path.trim().is_empty())
    }) {
        anyhow::bail!("devices[].userinfo_path 配置后不能为空");
    }

    let mut device_names = HashSet::with_capacity(devices.len());
    let mut device_ips = HashSet::with_capacity(devices.len());
    for (index, device) in devices.iter().enumerate() {
        if device.name.trim().is_empty() || device.name != device.name.trim() {
            anyhow::bail!("devices[{index}].name 不能为空或包含首尾空白");
        }
        if device.ip.parse::<Ipv4Addr>().is_err() {
            anyhow::bail!("devices[{index}].ip 必须是合法的 IPv4 地址");
        }
        if !device_names.insert(device.name.as_str()) {
            anyhow::bail!("devices[].name 不能重复: {}", device.name);
        }
        if !device_ips.insert(device.ip.as_str()) {
            anyhow::bail!("devices[].ip 不能重复: {}", device.ip);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Config, DeviceConfig, MonitorConfig, SrunConfig, daily_relogin_cron};

    fn valid_config() -> Config {
        toml::from_str(
            r#"
                [monitor]
                poll_interval_secs = 60
                disconnect_threshold = 3

                [srun]
                url = "http://127.0.0.1:3000"
                parent_interface = "eth0"

                [telegram]
                bot_token = "test-token"
                chat_id = "1234"

                [[devices]]
                name = "test-device"
                ip = "192.0.2.1"
            "#,
        )
        .unwrap()
    }

    #[test]
    fn monitor_config_defaults_daily_scheduler_to_disabled() {
        let config = MonitorConfig::default();
        assert_eq!(config.daily_relogin_time, None);
    }

    #[test]
    fn monitor_config_deserializes_missing_daily_relogin_time_as_none() {
        let config: MonitorConfig = toml::from_str("poll_interval_secs = 30").unwrap();
        assert_eq!(config.daily_relogin_time, None);
    }

    #[test]
    fn monitor_config_deserializes_daily_relogin_time_when_present() {
        let config: MonitorConfig = toml::from_str("daily_relogin_time = \"04:00\"").unwrap();
        assert_eq!(config.daily_relogin_time.as_deref(), Some("04:00"));
    }

    #[test]
    fn srun_config_defaults_api_key_to_none() {
        let config: SrunConfig =
            toml::from_str("url = \"http://127.0.0.1:3000\"\nparent_interface = \"eth0\"").unwrap();
        assert_eq!(config.api_key, None);
    }

    #[test]
    fn srun_config_deserializes_api_key() {
        let config: SrunConfig = toml::from_str(
            "url = \"http://127.0.0.1:3000\"\nparent_interface = \"eth0\"\napi_key = \"secret\"",
        )
        .unwrap();
        assert_eq!(config.api_key.as_deref(), Some("secret"));
    }

    #[test]
    fn valid_config_passes_validation() {
        valid_config().validate().unwrap();
    }

    #[test]
    fn config_rejects_zero_monitor_limits() {
        let mut config = valid_config();
        config.monitor.poll_interval_secs = 0;
        assert!(
            config
                .validate()
                .unwrap_err()
                .to_string()
                .contains("poll_interval_secs")
        );

        let mut config = valid_config();
        config.monitor.disconnect_threshold = 0;
        assert!(
            config
                .validate()
                .unwrap_err()
                .to_string()
                .contains("disconnect_threshold")
        );
    }

    #[test]
    fn relogin_cooldown_is_off_unless_a_limit_is_set() {
        let config = MonitorConfig::default();
        assert_eq!(config.relogin_limit, None);
        assert_eq!(config.relogin_window_secs, 3600);
        assert_eq!(config.relogin_cooldown_secs, 3600);

        let config: MonitorConfig = toml::from_str(
            "relogin_limit = 5\nrelogin_window_secs = 1800\nrelogin_cooldown_secs = 7200",
        )
        .unwrap();
        assert_eq!(config.relogin_limit, Some(5));
        assert_eq!(config.relogin_window_secs, 1800);
        assert_eq!(config.relogin_cooldown_secs, 7200);
    }

    #[test]
    fn config_rejects_zero_relogin_cooldown_settings() {
        let mut config = valid_config();
        config.monitor.relogin_limit = Some(1);
        config.validate().unwrap();

        let rejection = |config: Config| config.validate().unwrap_err().to_string();

        let mut config = valid_config();
        config.monitor.relogin_limit = Some(0);
        assert!(rejection(config).contains("relogin_limit"));

        let mut config = valid_config();
        config.monitor.relogin_window_secs = 0;
        assert!(rejection(config).contains("relogin_window_secs"));

        let mut config = valid_config();
        config.monitor.relogin_cooldown_secs = 0;
        assert!(rejection(config).contains("relogin_cooldown_secs"));
    }

    #[test]
    fn config_rejects_invalid_srun_settings() {
        let mut config = valid_config();
        config.srun.url = "http://127.0.0.1:3000/api".to_string();
        assert!(config.validate().is_err());

        let mut config = valid_config();
        config.srun.parent_interface = " eth0".to_string();
        assert!(config.validate().is_err());

        let mut config = valid_config();
        config.srun.api_key = Some("   ".to_string());
        assert!(config.validate().is_err());

        let mut config = valid_config();
        config.srun.api_key = Some("invalid\nkey".to_string());
        assert!(config.validate().is_err());
    }

    #[test]
    fn config_rejects_blank_device_userinfo_path() {
        let mut config = valid_config();
        config.devices[0].userinfo_path = Some(" ".to_string());
        assert!(config.validate().is_err());
    }

    #[test]
    fn config_rejects_invalid_or_ambiguous_devices() {
        let mut config = valid_config();
        config.devices[0].ip = "router.example".to_string();
        assert!(config.validate().unwrap_err().to_string().contains("IPv4"));

        let mut config = valid_config();
        config.devices.push(DeviceConfig {
            name: config.devices[0].name.clone(),
            ip: "192.0.2.2".to_string(),
            dry: false,
            disable: false,
            userinfo_path: None,
        });
        assert!(config.validate().unwrap_err().to_string().contains("name"));

        let mut config = valid_config();
        config.devices.push(DeviceConfig {
            name: "second-device".to_string(),
            ip: config.devices[0].ip.clone(),
            dry: false,
            disable: false,
            userinfo_path: None,
        });
        assert!(config.validate().unwrap_err().to_string().contains("ip"));
    }

    #[test]
    fn config_rejects_invalid_telegram_destination() {
        let mut config = valid_config();
        config.telegram.chat_id = "not-a-chat".to_string();
        assert!(
            config
                .validate()
                .unwrap_err()
                .to_string()
                .contains("chat_id")
        );

        let mut config = valid_config();
        config.telegram.chat_id = "0".to_string();
        assert!(
            config
                .validate()
                .unwrap_err()
                .to_string()
                .contains("chat_id")
        );

        let mut config = valid_config();
        config.telegram.bot_token = " ".to_string();
        assert!(
            config
                .validate()
                .unwrap_err()
                .to_string()
                .contains("bot_token")
        );
    }

    #[test]
    fn relogin_devices_exclude_dry_and_disabled_devices() {
        let device = |name: &str, ip: &str, dry: bool, disable: bool| DeviceConfig {
            name: name.to_string(),
            ip: ip.to_string(),
            dry,
            disable,
            userinfo_path: None,
        };
        let mut config = valid_config();
        config.devices = vec![
            device("dry-device", "192.0.2.1", true, false),
            device("relogin-device", "192.0.2.2", false, false),
            device("disabled-device", "192.0.2.3", false, true),
            device("disabled-dry-device", "192.0.2.4", true, true),
        ];
        config.validate().unwrap();

        let monitored: Vec<_> = config
            .monitored_devices()
            .map(|device| device.name.as_str())
            .collect();
        assert_eq!(monitored, ["dry-device", "relogin-device"]);
        let relogin: Vec<_> = config
            .relogin_devices()
            .map(|device| device.name.as_str())
            .collect();
        assert_eq!(relogin, ["relogin-device"]);
    }

    #[test]
    fn device_flags_default_to_off_and_parse_when_set() {
        let device = &valid_config().devices[0];
        assert!(!device.dry, "dry defaults to false");
        assert!(!device.disable, "disable defaults to false");

        let device: DeviceConfig =
            toml::from_str("name = \"设备1\"\nip = \"192.0.2.1\"\ndisable = true").unwrap();
        assert!(device.disable);
    }

    #[test]
    fn daily_relogin_time_converts_to_cron() {
        assert_eq!(daily_relogin_cron("04:00").unwrap(), "0 0 4 * * *");
    }

    #[test]
    fn daily_relogin_time_rejects_invalid_values() {
        for value in ["4:0", "0400", "04:00:00", "24:00", "04:60"] {
            assert!(daily_relogin_cron(value).is_err(), "{value} should fail");
        }

        let mut config = valid_config();
        config.monitor.daily_relogin_time = Some("24:00".to_string());
        assert!(config.validate().is_err());
    }
}
