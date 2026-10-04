use crate::config::daily_relogin_cron;
use crate::context::AppContext;
use crate::monitor::relogin::{self, ReloginScope, ReloginTrigger};
use crate::notify::events::{Notifier, NotifyMessage};
use std::sync::Arc;
use tokio_cron_scheduler::{Job, JobScheduler, JobSchedulerError};
use tokio_util::sync::CancellationToken;

pub async fn run(app: Arc<AppContext>, notifier: Notifier, cancel: CancellationToken) {
    let Some(time) = app.config.monitor.daily_relogin_time.as_deref() else {
        tracing::info!("ℹ️ daily_relogin_time 未配置，每日重拨调度器已禁用");
        cancel.cancelled().await;
        tracing::info!("ℹ️ 每日重拨调度器已停止");
        return;
    };

    // 解析 "HH:MM" -> cron "0 MM HH * * *"
    let cron_expr = match daily_relogin_cron(time) {
        Ok(expr) => expr,
        Err(error) => {
            tracing::error!(%error, "❌ 解析 daily_relogin_time 失败，每日重拨调度器未启动");
            return;
        }
    };

    tracing::info!(time = %time, cron = %cron_expr, "ℹ️ 每日重拨调度器启动");

    let mut scheduler = match start_scheduler(&cron_expr, app, notifier).await {
        Ok(scheduler) => scheduler,
        Err(error) => {
            tracing::error!(%error, "❌ 启动每日重拨调度器失败");
            return;
        }
    };

    cancel.cancelled().await;
    tracing::info!("ℹ️ 每日重拨调度器已停止");
    if let Err(error) = scheduler.shutdown().await {
        tracing::warn!(%error, "⚠️ 关闭调度器失败");
    }
}

async fn start_scheduler(
    cron_expr: &str,
    app: Arc<AppContext>,
    notifier: Notifier,
) -> Result<JobScheduler, JobSchedulerError> {
    let scheduler = JobScheduler::new().await?;
    let job = Job::new_async_tz(cron_expr, chrono::Local, move |_uuid, _lock| {
        let app = app.clone();
        let notifier = notifier.clone();
        Box::pin(async move { run_daily_relogin(&app, &notifier).await })
    })?;
    scheduler.add(job).await?;
    scheduler.start().await?;
    Ok(scheduler)
}

async fn run_daily_relogin(app: &AppContext, notifier: &Notifier) {
    tracing::info!("🔄 每日定时重拨开始");
    notifier.send(NotifyMessage::DailyReloginStart).await;

    let summaries =
        relogin::relogin_fleet(app, ReloginScope::All, ReloginTrigger::DailySchedule).await;

    notifier
        .send(NotifyMessage::DailyReloginComplete { summaries })
        .await;
}
