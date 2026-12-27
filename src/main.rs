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
use std::time::Duration;
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

const NOTIFY_QUEUE_CAPACITY: usize = 256;
const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // 加载配置
    let config_path = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("config.toml"));
    let config = Config::load(&config_path)?;

    let monitor = &config.monitor;
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new(&monitor.log_level)),
        )
        .init();

    tracing::info!(
        devices = config.devices.len(),
        poll_interval = monitor.poll_interval_secs,
        daily_scheduler_enabled = monitor.daily_relogin_time.is_some(),
        daily_time = %monitor.daily_relogin_time.as_deref().unwrap_or("disabled"),
        "ℹ️ ot-mon 启动"
    );
    if monitor.probe.enabled {
        tracing::info!(
            slow_window = %format_duration(Duration::from_secs(monitor.dead_line_low_speed_secs)),
            "ℹ️ 低速线路出网探测已启用"
        );
    } else {
        tracing::info!("ℹ️ 未启用出网探测，持续低速线路不会被自动判定为重拨");
    }
    match CooldownPolicy::from_config(monitor) {
        Some(policy) => tracing::info!(
            limit = policy.limit,
            window = %format_duration(policy.window),
            cooldown = %format_duration(policy.cooldown),
            "ℹ️ 自动重拨冷却已启用"
        ),
        None => tracing::info!("ℹ️ relogin_limit 未配置，自动重拨不限次数"),
    }
    for device in config.disabled_devices() {
        tracing::info!(device = %device.name, "ℹ️ 设备已禁用，不监控也不重拨");
    }
    if config.srun.api_key.is_none() && config.relogin_devices().next().is_some() {
        tracing::warn!("⚠️ 未配置 srun.api_key，新版 srun-auto-dial 将拒绝重拨请求");
    }

    // 连接 MongoDB。连接方式不在 config.toml 里: Compose 栈通过
    // MONGODB_URI / MONGODB_DATABASE 环境变量把它固定到栈内自带的服务,
    // 本机直接运行时使用 localhost 默认值。
    let mongo = MongoStore::connect(&MongoConfig::from_env()).await?;
    let app = Arc::new(AppContext::new(config, mongo)?);
    app.mongo.ensure_indexes().await?;
    // Web 从这里得知各设备的设置, 包括不写入任何状态的已禁用设备。
    // 同步失败只影响 Web 展示, 不影响监控本身, 因此只记日志。
    if let Err(error) = app.mongo.sync_devices(&app.config.devices).await {
        tracing::error!(%error, "❌ 同步设备列表到 MongoDB 失败");
    }

    let (notifier, notify_rx) = Notifier::channel(NOTIFY_QUEUE_CAPACITY);
    let cancel = CancellationToken::new();

    let mut core = JoinSet::new();
    let polling = poller::run(app.clone(), notifier.clone(), cancel.clone());
    core.spawn(async move {
        polling.await;
        "轮询任务"
    });
    let scheduling = scheduler::run(app.clone(), notifier.clone(), cancel.clone());
    core.spawn(async move {
        scheduling.await;
        "调度器"
    });

    // Telegram 不参与核心任务的退出判定。
    let bot = tokio::spawn(telegram::run(app, notifier, notify_rx, cancel.clone()));
    supervise(core, bot, cancel, tokio::signal::ctrl_c()).await
}

async fn supervise(
    mut core: JoinSet<&'static str>,
    mut bot: JoinHandle<()>,
    cancel: CancellationToken,
    shutdown: impl Future<Output = std::io::Result<()>>,
) -> anyhow::Result<()> {
    let result = tokio::select! {
        biased;
        Some(exit) = core.join_next() => {
            tracing::error!(result = ?exit, "❌ 核心任务异常退出");
            match exit {
                Ok(name) => Err(anyhow::anyhow!("{name}异常退出")),
                Err(error) => Err(error.into()),
            }
        }
        signal = shutdown => {
            tracing::info!(result = ?signal, "ℹ️ 正在关闭...");
            signal.map_err(anyhow::Error::from)
        }
    };

    cancel.cancel();
    let drain = async {
        while core.join_next().await.is_some() {}
        let _ = (&mut bot).await;
    };
    if timeout(SHUTDOWN_GRACE, drain).await.is_err() {
        tracing::warn!("⚠️ 等待任务关闭超时，强制停止剩余任务");
        bot.abort();
        core.abort_all();
    }
    tracing::info!("ℹ️ ot-mon 已关闭");
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::{pending, ready};

    #[tokio::test]
    async fn early_core_exit_is_fatal_and_waits_for_the_other_tasks() {
        let cancel = CancellationToken::new();
        let mut core = JoinSet::new();
        core.spawn(async { "调度器" });
        let token = cancel.clone();
        let other = core.spawn(async move {
            token.cancelled().await;
            "轮询任务"
        });
        let bot = tokio::spawn(cancel.clone().cancelled_owned());
        let error = supervise(core, bot, cancel, pending()).await.unwrap_err();
        assert!(error.to_string().contains("调度器"));
        assert!(other.is_finished());
    }

    #[tokio::test]
    async fn normal_shutdown_succeeds_even_if_telegram_has_stopped() {
        let cancel = CancellationToken::new();
        let mut core = JoinSet::new();
        let token = cancel.clone();
        core.spawn(async move {
            token.cancelled().await;
            "轮询任务"
        });
        let bot = tokio::spawn(async {});
        supervise(core, bot, cancel.clone(), ready(Ok(())))
            .await
            .unwrap();
        assert!(cancel.is_cancelled());
    }
}
