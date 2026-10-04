mod commands;
mod sender;
mod state;

use crate::context::AppContext;
use crate::notify::events::NotifyMessage;
use commands::Command;
use state::BotState;
use std::sync::Arc;
use std::time::Duration;
use teloxide::prelude::*;
use teloxide::types::ParseMode;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// Wait before retrying after Telegram could not be reached.
const RECONNECT_DELAY: Duration = Duration::from_secs(30);

pub async fn run(
    app: Arc<AppContext>,
    notify_rx: mpsc::Receiver<NotifyMessage>,
    cancel: CancellationToken,
) {
    let bot = Bot::new(&app.config.telegram.bot_token);
    let chat_id = match app.config.telegram.parsed_chat_id() {
        Ok(chat_id) => ChatId(chat_id),
        Err(error) => {
            // Config::load validates this before startup. Keep the task
            // fail-closed if a future caller constructs Config directly.
            tracing::error!(%error, "❌ telegram.chat_id 无效，Telegram bot 未启动");
            return;
        }
    };

    tracing::info!("ℹ️ Telegram bot 启动");

    let state = Arc::new(BotState {
        allowed_chat_id: chat_id,
        app,
    });

    // 通知发送任务: 单次发送失败只记日志、不退出 (见 sender::run),
    // 因此 Telegram 不可达时它会持续重试后续通知。
    let notify_handle = tokio::spawn(sender::run(bot.clone(), chat_id, notify_rx, cancel.clone()));

    // 命令菜单 (客户端输入框旁的 "/" 列表): 在后台发布, Telegram 不可达时退避重试。
    let menu_handle = tokio::spawn(commands::register_menu(
        bot.clone(),
        chat_id,
        RECONNECT_DELAY,
    ));

    // 命令处理: 用重试循环兜底。teloxide 内部对轮询网络错误会自行重试,
    // 万一 dispatch() 整体退出 (连接彻底中断、token 暂时无效等), 这里等待退避后
    // 重建 dispatcher 继续在后台尝试重连, 永不放弃, 直到收到取消信号。
    // 这样"连不上 Telegram"绝不会让本任务返回, 也就不会拖垮整个守护进程。
    while !cancel.is_cancelled() {
        let handler = Update::filter_message()
            .filter_command::<Command>()
            .endpoint(commands::dispatch);

        let mut dispatcher = Dispatcher::builder(bot.clone(), handler)
            .dependencies(dptree::deps![state.clone()])
            .default_handler(|_| async {})
            .build();

        tokio::select! {
            _ = cancel.cancelled() => {
                // dispatcher 可能正在运行, 也可能刚好已退出; 后者 shutdown() 返回 Err,
                // 此时直接结束即可, 不必 panic。
                if let Ok(fut) = dispatcher.shutdown_token().shutdown() {
                    fut.await;
                }
                break;
            }
            _ = dispatcher.dispatch() => {
                tracing::warn!(
                    retry_in_secs = RECONNECT_DELAY.as_secs(),
                    "⚠️ Telegram dispatcher 退出，将在后台重试重连"
                );
            }
        }

        // 退避等待, 可被取消信号立即打断
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(RECONNECT_DELAY) => {}
        }
    }

    notify_handle.abort();
    menu_handle.abort();
    tracing::info!("ℹ️ Telegram bot 已停止");
}

// Sending is best effort: a failure is logged rather than aborting the caller,
// and a later message may well get through.

async fn send_text(bot: &Bot, chat: ChatId, text: impl Into<String>) {
    log_send_failure(bot.send_message(chat, text).await);
}

async fn send_html(bot: &Bot, chat: ChatId, text: impl Into<String>) {
    log_send_failure(
        bot.send_message(chat, text)
            .parse_mode(ParseMode::Html)
            .await,
    );
}

fn log_send_failure(result: Result<Message, teloxide::RequestError>) {
    if let Err(error) = result {
        tracing::error!(%error, "❌ 发送 Telegram 消息失败");
    }
}
