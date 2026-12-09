mod api;
mod config;
mod context;
mod crypto;
mod db;
mod error;
mod monitor;
mod notify;
#[cfg(test)]
mod test_support;

use crate::config::{Config, MongoConfig};
use crate::context::AppContext;
use crate::db::mongo::MongoStore;
use crate::monitor::cooldown::CooldownPolicy;
use crate::monitor::{poller, scheduler};
use crate::notify::events::Notifier;
use crate::notify::messages::format_duration;
use crate::notify::telegram;
use std::path::PathBuf;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

const NOTIFY_QUEUE_CAPACITY: usize = 256;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // 加载配置
    let config_path = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("config.toml"));
    let config = Config::load(&config_path)?;

    // 初始化日志
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new(&config.monitor.log_level)),
        )
        .init();

    tracing::info!(
        devices = config.devices.len(),
        poll_interval = config.monitor.poll_interval_secs,
        daily_scheduler_enabled = config.monitor.daily_relogin_time.is_some(),
        daily_time = %config
            .monitor
            .daily_relogin_time
            .as_deref()
            .unwrap_or("disabled"),
        "ℹ️ ot-mon 启动"
    );
    if config.monitor.probe.enabled {
        tracing::info!(
            slow_window = %format_duration(std::time::Duration::from_secs(
                config.monitor.dead_line_low_speed_secs
            )),
            "ℹ️ 低速线路出网探测已启用"
        );
    } else {
        tracing::info!("ℹ️ 未启用出网探测，持续低速线路不会被自动判定为重拨");
    }
    match CooldownPolicy::from_config(&config.monitor) {
        Some(policy) => tracing::info!(
            limit = policy.limit,
            window = %format_duration(policy.window),
            cooldown = %format_duration(policy.cooldown),
            "ℹ️ 自动重拨冷却已启用"
        ),
        None => tracing::info!("ℹ️ relogin_limit 未配置，自动重拨不限次数"),
    }
    for device in config.devices.iter().filter(|device| device.disable) {
        tracing::info!(device = %device.name, "ℹ️ 设备已禁用，不监控也不重拨");
    }

    // 连接 MongoDB。连接方式不在 config.toml 里: Compose 栈通过
    // MONGODB_URI / MONGODB_DATABASE 环境变量把它固定到栈内自带的服务,
    // 本机直接运行时使用 localhost 默认值。
    let mongo = MongoStore::connect(&MongoConfig::from_env()).await?;
    mongo.ensure_indexes().await?;
    // Web 从这里得知各设备的设置, 包括不写入任何状态的已禁用设备。
    // 同步失败只影响 Web 展示, 不影响监控本身, 因此只记日志。
    if let Err(error) = mongo.sync_devices(&config.devices).await {
        tracing::error!(%error, "❌ 同步设备列表到 MongoDB 失败");
    }

    let app = Arc::new(AppContext::new(config, mongo));
    let (notifier, notify_rx) = Notifier::channel(NOTIFY_QUEUE_CAPACITY);
    let cancel = CancellationToken::new();

    // Task 1: 状态轮询 + 自动重拨
    let poller_handle = tokio::spawn(poller::run(app.clone(), notifier.clone(), cancel.clone()));

    // Task 2: 每日定时重拨
    let scheduler_handle = tokio::spawn(scheduler::run(
        app.clone(),
        notifier.clone(),
        cancel.clone(),
    ));

    // Task 3: Telegram bot (后台运行, 不影响其余功能)
    // 连不上 Telegram 时它只会在后台持续重连, 因此特意不纳入下面的"致命退出"
    // select —— 监控轮询、每日调度与 Mongo 数据采集 (web 展示的数据源) 照常运行。
    let _bot_handle = tokio::spawn(telegram::run(app, notifier, notify_rx, cancel.clone()));

    // 等待 Ctrl+C 或核心任务 (轮询/调度) 异常退出
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {
            tracing::info!("ℹ️ 收到 Ctrl+C，正在关闭...");
        }
        r = poller_handle => {
            tracing::error!(result = ?r, "❌ 轮询任务异常退出");
        }
        r = scheduler_handle => {
            tracing::error!(result = ?r, "❌ 调度器任务异常退出");
        }
    }

    cancel.cancel();
    tracing::info!("ℹ️ ot-mon 已关闭");
    Ok(())
}
