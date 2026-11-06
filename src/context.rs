use crate::api::device::DeviceClient;
use crate::api::srun::SrunClient;
use crate::config::Config;
use crate::db::mongo::MongoStore;
use crate::monitor::cooldown::{CooldownPolicy, ReloginCooldown};

/// Configuration, clients and relogin cooldowns shared by the poller, the
/// daily scheduler and the Telegram bot.
pub struct AppContext {
    pub config: Config,
    pub device_client: DeviceClient,
    pub srun: SrunClient,
    pub mongo: MongoStore,
    pub relogin_cooldown: ReloginCooldown,
}

impl AppContext {
    pub fn new(config: Config, mongo: MongoStore) -> Self {
        Self {
            device_client: DeviceClient::new(),
            srun: SrunClient::new(&config.srun),
            mongo,
            relogin_cooldown: ReloginCooldown::new(CooldownPolicy::from_config(&config.monitor)),
            config,
        }
    }
}
