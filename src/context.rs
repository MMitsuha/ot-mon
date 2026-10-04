use crate::api::device::DeviceClient;
use crate::api::srun::SrunClient;
use crate::config::Config;
use crate::db::mongo::MongoStore;

/// Configuration and clients shared by the poller, the daily scheduler and the
/// Telegram bot.
pub struct AppContext {
    pub config: Config,
    pub device_client: DeviceClient,
    pub srun: SrunClient,
    pub mongo: MongoStore,
}

impl AppContext {
    pub fn new(config: Config, mongo: MongoStore) -> Self {
        Self {
            device_client: DeviceClient::new(),
            srun: SrunClient::new(&config.srun),
            mongo,
            config,
        }
    }
}
