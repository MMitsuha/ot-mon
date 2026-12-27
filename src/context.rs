use crate::api::device::DeviceClient;
use crate::api::probe::{OutboundProbe, ProbeClient};
use crate::api::srun::SrunClient;
use crate::config::Config;
use crate::db::mongo::MongoStore;
use crate::monitor::cooldown::{CooldownPolicy, ReloginCooldown};
use std::sync::Arc;

/// Configuration, clients and relogin cooldowns shared by the poller, the
/// daily scheduler and the Telegram bot.
pub struct AppContext {
    pub config: Config,
    pub device_client: DeviceClient,
    pub srun: SrunClient,
    pub mongo: MongoStore,
    pub relogin_cooldown: ReloginCooldown,
    /// 低速线路的 SSH 出网探测; 未启用时 `enabled()` 为 false。
    pub outbound_probe: Arc<dyn ProbeClient>,
}

impl AppContext {
    pub fn new(config: Config, mongo: MongoStore) -> anyhow::Result<Self> {
        let outbound_probe = Arc::new(OutboundProbe::new(config.monitor.probe.clone()));
        Ok(Self {
            device_client: DeviceClient::new(),
            srun: SrunClient::new(&config.srun)?,
            mongo,
            relogin_cooldown: ReloginCooldown::new(CooldownPolicy::from_config(&config.monitor)),
            outbound_probe,
            config,
        })
    }
}
