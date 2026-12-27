use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::path::Path;

#[derive(Debug, Deserialize, Clone)]
pub struct Config {
    #[serde(default)]
    pub monitor: MonitorConfig,
    pub srun: SrunConfig,
    pub telegram: TelegramConfig,
    #[serde(default)]
    pub devices: Vec<DeviceConfig>,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(default)]
pub struct MonitorConfig {
    pub poll_interval_secs: u64,
    pub daily_relogin_time: Option<String>,
    pub log_level: String,
    /// 连续检测到断线多少次后才触发重拨（防止网络波动误触发）
    pub disconnect_threshold: u32,
    /// 已连接线路的实时上行速率低于该值 (字节/秒) 时开始累计低速时长;
    /// 连续低速达到 `dead_line_low_speed_secs` 后才 SSH 上机做出网探测,
    /// 探测查不到公网 IP 才按断线处理。`0` 关闭该检查; 设备没有上报
    /// `upspeed` 时不判定。
    pub dead_line_upspeed_bytes_per_sec: u64,
    /// 已连接线路连续低速多久 (秒) 后才做一次出网探测。同一设备两次探测
    /// 至少间隔这么久, 避免频繁连接设备。默认 600 (10 分钟)。
    pub dead_line_low_speed_secs: u64,
    /// SSH 出网探测配置; 未配置或 `enabled = false` 时只累计低速, 不判定。
    pub probe: ProbeConfig,
    /// 同一设备在 `relogin_window_secs` 内最多自动重拨 (断线重拨、每日重拨) 多少次;
    /// 达到后暂停该设备的自动重拨 `relogin_cooldown_secs` 秒。省略则不限制。
    /// 手动重拨既不计数, 也不受冷却限制。
    pub relogin_limit: Option<u32>,
    pub relogin_window_secs: u64,
    pub relogin_cooldown_secs: u64,
}

impl Default for MonitorConfig {
    fn default() -> Self {
        Self {
            poll_interval_secs: 60,
            daily_relogin_time: None,
            log_level: "info".to_string(),
            disconnect_threshold: 1,
            dead_line_upspeed_bytes_per_sec: 10 * 1024,
            dead_line_low_speed_secs: 10 * 60,
            probe: ProbeConfig::default(),
            relogin_limit: None,
            relogin_window_secs: 60 * 60,
            relogin_cooldown_secs: 60 * 60,
        }
    }
}

/// SSH 出网探测: 登录设备后从每条线路接口访问公网 IP 查询服务。
#[derive(Debug, Deserialize, Clone)]
#[serde(default)]
pub struct ProbeConfig {
    /// 启用后, 持续低速的已连接线路才会被探测并可能重拨。
    pub enabled: bool,
    pub port: u16,
    pub username: String,
    pub password: String,
    /// 公网 IP 查询服务, 按顺序尝试。
    pub echo_services: Vec<String>,
    /// 单台设备的探测超时 (秒), 包含 SSH 连接与远端命令。
    pub timeout_secs: u64,
}

impl Default for ProbeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 22,
            username: String::new(),
            password: String::new(),
            echo_services: vec![
                "http://myip.ipip.net".to_string(),
                "http://cip.cc".to_string(),
            ],
            timeout_secs: 30,
        }
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct SrunConfig {
    pub url: String,
    pub parent_interface: String,
    /// 对应 srun-auto-dial 的 server.api_key。保留旧版无认证服务的兼容性。
    #[serde(default)]
    pub api_key: Option<String>,
    /// 仅供拨号服务 HTTPS 客户端信任的额外 PEM 证书。
    #[serde(default)]
    pub ca_pem: Option<String>,
}

/// The daemon's MongoDB connection. Not part of `config.toml`: the Compose
/// stack pins both containers to its bundled MongoDB service through the
/// `MONGODB_URI` / `MONGODB_DATABASE` environment variables it sets, and a
/// bare-metal run uses the localhost defaults. Empty environment values
/// count as unset.
#[derive(Debug, Clone)]
pub struct MongoConfig {
    pub uri: String,
    pub database: String,
}

impl MongoConfig {
    pub fn from_env() -> Self {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Self {
        let non_empty = |key: &str| lookup(key).filter(|value| !value.trim().is_empty());
        Self {
            uri: non_empty("MONGODB_URI").unwrap_or_else(|| "mongodb://localhost:27017".into()),
            database: non_empty("MONGODB_DATABASE").unwrap_or_else(|| "ot_mon".into()),
        }
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct TelegramConfig {
    pub bot_token: String,
    pub chat_id: String,
}

fn is_blank_or_padded(value: &str) -> bool {
    value.is_empty() || value != value.trim()
}

impl TelegramConfig {
    pub fn parsed_chat_id(&self) -> Result<i64> {
        let chat_id = self
            .chat_id
            .parse::<i64>()
            .context("telegram.chat_id 必须是非零整数")?;
        ensure!(chat_id != 0, "telegram.chat_id 必须是非零整数");
        Ok(chat_id)
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            !is_blank_or_padded(&self.bot_token),
            "telegram.bot_token 不能为空或包含首尾空白"
        );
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
    /// srun-auto-dial 已登记的凭据池 ID。省略时选择默认池 userinfo.json。
    #[serde(default)]
    pub userinfo_path: Option<String>,
}

pub(crate) fn daily_relogin_cron(time: &str) -> Result<String> {
    let Some((hour, minute)) = time.split_once(':').filter(|(h, m)| {
        h.len() == 2 && m.len() == 2 && h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit())
    }) else {
        bail!("时间格式错误，需要 HH:MM，实际: {time}");
    };
    let hour: u32 = hour.parse()?;
    let minute: u32 = minute.parse()?;
    ensure!(hour <= 23 && minute <= 59, "时间范围错误: {time}");
    // tokio-cron-scheduler 格式: sec min hour day month day-of-week
    Ok(format!("0 {minute} {hour} * * *"))
}

fn ensure_positive(field: &str, value: u64) -> Result<()> {
    ensure!(value > 0, "{field} 必须大于 0");
    Ok(())
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let content =
            std::fs::read_to_string(path).with_context(|| format!("读取配置文件失败: {path:?}"))?;
        let config: Config = toml::from_str(&content).context("解析配置文件失败")?;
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

    /// Devices marked `disable`, neither monitored nor relogged.
    pub fn disabled_devices(&self) -> impl Iterator<Item = &DeviceConfig> {
        self.devices.iter().filter(|device| device.disable)
    }

    fn validate(&self) -> Result<()> {
        ensure!(!self.devices.is_empty(), "配置文件中没有设备");
        self.monitor.validate()?;
        self.srun.validate()?;
        validate_devices(&self.devices)?;
        self.telegram.validate()
    }
}

impl MonitorConfig {
    fn validate(&self) -> Result<()> {
        for (field, value) in [
            ("monitor.poll_interval_secs", self.poll_interval_secs),
            (
                "monitor.disconnect_threshold",
                u64::from(self.disconnect_threshold),
            ),
            (
                "monitor.dead_line_low_speed_secs",
                self.dead_line_low_speed_secs,
            ),
            ("monitor.relogin_window_secs", self.relogin_window_secs),
            ("monitor.relogin_cooldown_secs", self.relogin_cooldown_secs),
        ] {
            ensure_positive(field, value)?;
        }
        ensure!(
            self.relogin_limit != Some(0),
            "monitor.relogin_limit 配置后必须大于 0"
        );
        self.probe.validate()?;
        if let Some(time) = self.daily_relogin_time.as_deref() {
            daily_relogin_cron(time)
                .with_context(|| format!("monitor.daily_relogin_time 配置无效: {time}"))?;
        }
        Ok(())
    }
}

impl ProbeConfig {
    fn validate(&self) -> Result<()> {
        if !self.enabled {
            return Ok(());
        }
        ensure!(
            !is_blank_or_padded(&self.username),
            "monitor.probe.username 启用探测后不能为空或包含首尾空白"
        );
        ensure!(
            !self.password.is_empty(),
            "monitor.probe.password 启用探测后不能为空"
        );
        ensure_positive("monitor.probe.port", u64::from(self.port))?;
        ensure_positive("monitor.probe.timeout_secs", self.timeout_secs)?;
        ensure!(
            !self.echo_services.is_empty(),
            "monitor.probe.echo_services 启用探测后不能为空"
        );
        for service in &self.echo_services {
            ensure!(
                (service.starts_with("http://") || service.starts_with("https://"))
                    && !service.chars().any(char::is_whitespace),
                "monitor.probe.echo_services 中的地址必须是 http(s) URL: {service}"
            );
        }
        Ok(())
    }
}

impl SrunConfig {
    fn validate(&self) -> Result<()> {
        let url = reqwest::Url::parse(&self.url).context("srun.url 必须是有效的绝对 URL")?;
        ensure!(
            matches!(url.scheme(), "http" | "https") && url.host_str().is_some(),
            "srun.url 必须是带主机名的 http 或 https URL"
        );
        ensure!(
            url.path() == "/" && url.query().is_none() && url.fragment().is_none(),
            "srun.url 只能包含服务根地址，不能包含路径、查询参数或片段"
        );
        ensure!(
            self.ca_pem.is_none() || url.scheme() == "https",
            "配置 srun.ca_pem 时 srun.url 必须使用 https"
        );

        let interface = &self.parent_interface;
        ensure!(
            !is_blank_or_padded(interface) && interface.len() <= 15 && !interface.contains('\0'),
            "srun.parent_interface 不是有效的 Linux 接口名"
        );
        if let Some(api_key) = self.api_key.as_deref() {
            ensure!(
                !api_key.is_empty() && api_key.bytes().all(|b| b.is_ascii_graphic()),
                "srun.api_key 必须是非空、无空格的可见 ASCII 字符串"
            );
        }
        Ok(())
    }
}

fn validate_devices(devices: &[DeviceConfig]) -> Result<()> {
    let mut device_names = HashSet::with_capacity(devices.len());
    let mut device_ips = HashSet::with_capacity(devices.len());
    for (index, device) in devices.iter().enumerate() {
        if let Some(id) = device.userinfo_path.as_deref() {
            ensure!(
                !matches!(id, "" | "." | "..")
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
                "devices[{index}].userinfo_path 请填写已登记的凭据池 ID，只允许英文字母、数字、点、下划线和短横线，不能是 . 或 .."
            );
        }
        ensure!(
            !is_blank_or_padded(&device.name),
            "devices[{index}].name 不能为空或包含首尾空白"
        );
        ensure!(
            device.ip.parse::<Ipv4Addr>().is_ok(),
            "devices[{index}].ip 必须是合法的 IPv4 地址"
        );
        ensure!(
            device_names.insert(device.name.as_str()),
            "devices[].name 不能重复: {}",
            device.name
        );
        ensure!(
            device_ips.insert(device.ip.as_str()),
            "devices[].ip 不能重复: {}",
            device.ip
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        Config, DeviceConfig, MongoConfig, MonitorConfig, ProbeConfig, SrunConfig,
        daily_relogin_cron,
    };
    use crate::test_support::test_device;

    fn assert_invalid(mutate: impl FnOnce(&mut Config), expected_err: &str) {
        let mut config = valid_config();
        mutate(&mut config);
        let err = config.validate().unwrap_err().to_string();
        assert!(
            err.contains(expected_err),
            "expected error containing {expected_err:?}, got {err:?}"
        );
    }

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
    fn dead_line_defaults_match_the_ten_minute_probe_window() {
        let config = MonitorConfig::default();
        assert_eq!(config.dead_line_upspeed_bytes_per_sec, 10 * 1024);
        assert_eq!(config.dead_line_low_speed_secs, 10 * 60);
        assert!(!config.probe.enabled);
        assert_eq!(config.probe.port, 22);
        assert_eq!(config.probe.timeout_secs, 30);
        assert_eq!(
            config.probe.echo_services,
            ["http://myip.ipip.net", "http://cip.cc"]
        );

        let config: MonitorConfig = toml::from_str("dead_line_upspeed_bytes_per_sec = 0").unwrap();
        assert_eq!(config.dead_line_upspeed_bytes_per_sec, 0);

        let config: MonitorConfig =
            toml::from_str("dead_line_upspeed_bytes_per_sec = 2048\ndead_line_low_speed_secs = 60")
                .unwrap();
        assert_eq!(config.dead_line_upspeed_bytes_per_sec, 2048);
        assert_eq!(config.dead_line_low_speed_secs, 60);
    }

    #[test]
    fn full_config_nests_the_probe_under_monitor() {
        let config: Config = toml::from_str(
            r#"
                [monitor.probe]
                enabled = true
                username = "probe-user"
                password = "probe-pass"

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
        .unwrap();

        let monitor = &config.monitor;
        assert!(monitor.probe.enabled);
        assert_eq!(monitor.probe.username, "probe-user");
        assert_eq!(monitor.probe.port, 22);
        assert_eq!(monitor.probe.timeout_secs, 30);
        assert_eq!(
            monitor.probe.echo_services,
            ["http://myip.ipip.net", "http://cip.cc"]
        );
        assert_eq!(monitor.poll_interval_secs, 60);
        assert_eq!(monitor.disconnect_threshold, 1);
        assert_eq!(monitor.log_level, "info");
        assert_eq!(monitor.dead_line_low_speed_secs, 600);
        assert_eq!(monitor.relogin_limit, None);
        config.validate().unwrap();
    }

    #[test]
    fn probe_config_parses_and_validates_only_when_enabled() {
        let config: MonitorConfig = toml::from_str(
            r#"
                [probe]
                enabled = true
                username = "xyuser"
                password = "secret"
                port = 2222
                timeout_secs = 45
                echo_services = ["http://myip.ipip.net"]
            "#,
        )
        .unwrap();
        assert!(config.probe.enabled);
        assert_eq!(config.probe.username, "xyuser");
        assert_eq!(config.probe.password, "secret");
        assert_eq!(config.probe.port, 2222);
        assert_eq!(config.probe.timeout_secs, 45);
        assert_eq!(config.probe.echo_services, ["http://myip.ipip.net"]);

        // A disabled probe may keep placeholder credentials.
        let config: MonitorConfig = toml::from_str("[probe]\nenabled = false").unwrap();
        assert!(config.probe.username.is_empty());
    }

    #[test]
    fn config_rejects_invalid_slow_line_and_probe_settings() {
        let assert_invalid_probe = |mutate: fn(&mut ProbeConfig), expected_err: &str| {
            assert_invalid(
                |config| {
                    let mut probe = ProbeConfig {
                        enabled: true,
                        username: "xyuser".to_string(),
                        password: "secret".to_string(),
                        ..ProbeConfig::default()
                    };
                    mutate(&mut probe);
                    config.monitor.probe = probe;
                },
                expected_err,
            );
        };

        assert_invalid(
            |c| c.monitor.dead_line_low_speed_secs = 0,
            "dead_line_low_speed_secs",
        );
        assert_invalid_probe(|p| p.username = " ".to_string(), "username");
        assert_invalid_probe(|p| p.password.clear(), "password");
        assert_invalid_probe(|p| p.port = 0, "port");
        assert_invalid_probe(|p| p.timeout_secs = 0, "timeout_secs");
        assert_invalid_probe(|p| p.echo_services.clear(), "echo_services");
        assert_invalid_probe(
            |p| p.echo_services = vec!["ftp://example.com".to_string()],
            "http",
        );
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
    fn example_config_passes_validation() {
        let config: Config = toml::from_str(include_str!("../config.example.toml")).unwrap();
        config.validate().unwrap();
    }

    #[test]
    fn valid_config_passes_validation() {
        valid_config().validate().unwrap();
    }

    #[test]
    fn config_rejects_zero_monitor_limits() {
        assert_invalid(|c| c.monitor.poll_interval_secs = 0, "poll_interval_secs");
        assert_invalid(
            |c| c.monitor.disconnect_threshold = 0,
            "disconnect_threshold",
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

        assert_invalid(|c| c.monitor.relogin_limit = Some(0), "relogin_limit");
        assert_invalid(|c| c.monitor.relogin_window_secs = 0, "relogin_window_secs");
        assert_invalid(
            |c| c.monitor.relogin_cooldown_secs = 0,
            "relogin_cooldown_secs",
        );
    }

    #[test]
    fn config_rejects_invalid_srun_settings() {
        assert_invalid(
            |c| c.srun.url = "http://127.0.0.1:3000/api".to_string(),
            "srun.url",
        );
        assert_invalid(
            |c| c.srun.parent_interface = " eth0".to_string(),
            "parent_interface",
        );
        for key in [
            "",
            "   ",
            "invalid\nkey",
            "two words",
            " key",
            "key ",
            "密钥",
        ] {
            assert_invalid(|c| c.srun.api_key = Some(key.to_string()), "api_key");
        }
    }

    #[test]
    fn srun_rejects_private_trust_over_plain_http() {
        let config: SrunConfig = toml::from_str(
            r#"
                url = "http://example.test:8080"
                parent_interface = "eth0"
                ca_pem = "certificate"
            "#,
        )
        .unwrap();
        assert!(config.validate().unwrap_err().to_string().contains("https"));
    }

    #[test]
    fn userinfo_path_selects_a_pool_id_without_directory_components() {
        for id in [
            "",
            " ",
            ".",
            "..",
            "dir/pool",
            "/etc/srun/line.json",
            "a\\b",
            "a b",
            "中文",
        ] {
            assert_invalid(
                |c| c.devices[0].userinfo_path = Some(id.to_string()),
                "userinfo_path",
            );
        }
        for id in ["userinfo.json", "userinfo-ltdb.json", "Line_A.2"] {
            let mut config = valid_config();
            config.devices[0].userinfo_path = Some(id.to_string());
            config.validate().unwrap();
        }
    }

    #[test]
    fn config_rejects_invalid_or_ambiguous_devices() {
        assert_invalid(|c| c.devices[0].ip = "router.example".to_string(), "IPv4");
        assert_invalid(
            |c| {
                let name = c.devices[0].name.clone();
                c.devices.push(test_device(&name, "192.0.2.2"));
            },
            "name",
        );
        assert_invalid(
            |c| {
                let ip = c.devices[0].ip.clone();
                c.devices.push(test_device("second-device", &ip));
            },
            "ip",
        );
    }

    #[test]
    fn config_rejects_invalid_telegram_destination() {
        assert_invalid(|c| c.telegram.chat_id = "not-a-chat".to_string(), "chat_id");
        assert_invalid(|c| c.telegram.chat_id = "0".to_string(), "chat_id");
        assert_invalid(|c| c.telegram.bot_token = " ".to_string(), "bot_token");
    }

    #[test]
    fn relogin_devices_exclude_dry_and_disabled_devices() {
        let mut config = valid_config();
        config.devices = vec![
            DeviceConfig {
                dry: true,
                ..test_device("dry-device", "192.0.2.1")
            },
            test_device("relogin-device", "192.0.2.2"),
            DeviceConfig {
                disable: true,
                ..test_device("disabled-device", "192.0.2.3")
            },
            DeviceConfig {
                dry: true,
                disable: true,
                ..test_device("disabled-dry-device", "192.0.2.4")
            },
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
        let disabled: Vec<_> = config
            .disabled_devices()
            .map(|device| device.name.as_str())
            .collect();
        assert_eq!(disabled, ["disabled-device", "disabled-dry-device"]);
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

        assert_invalid(
            |c| c.monitor.daily_relogin_time = Some("24:00".to_string()),
            "daily_relogin_time",
        );
    }

    #[test]
    fn mongodb_config_comes_from_the_environment_with_defaults() {
        let config = MongoConfig::from_lookup(|_| None);
        assert_eq!(config.uri, "mongodb://localhost:27017");
        assert_eq!(config.database, "ot_mon");

        let config = MongoConfig::from_lookup(|key| match key {
            "MONGODB_URI" => Some("mongodb://mongo-service:27017".into()),
            "MONGODB_DATABASE" => Some("ot_mon_prod".into()),
            _ => None,
        });
        assert_eq!(config.uri, "mongodb://mongo-service:27017");
        assert_eq!(config.database, "ot_mon_prod");

        // Empty values are treated as unset.
        let config = MongoConfig::from_lookup(|key| match key {
            "MONGODB_URI" => Some("  ".into()),
            _ => Some(String::new()),
        });
        assert_eq!(config.uri, "mongodb://localhost:27017");
        assert_eq!(config.database, "ot_mon");
    }
}
