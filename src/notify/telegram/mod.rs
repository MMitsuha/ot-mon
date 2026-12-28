mod commands;
mod feed;

use crate::context::AppContext;
use crate::notify::events::{Notifier, NotifyMessage};
use commands::{BotState, Command};
use std::sync::Arc;
use std::time::Duration;
use teloxide::prelude::*;
use teloxide::requests::Request;
use teloxide::types::{MessageId, ParseMode};
use teloxide::update_listeners;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// Wait before retrying after Telegram could not be reached.
const RECONNECT_DELAY: Duration = Duration::from_secs(30);

pub async fn run(
    app: Arc<AppContext>,
    notifier: Notifier,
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
        notifier,
    });

    // 通知投递任务: 单次发送失败只记日志、不退出 (见 feed.rs),
    // 因此 Telegram 不可达时它会持续重试后续通知。
    let notify_handle =
        tokio::spawn(feed::Feed::new(bot.clone(), chat_id).run(notify_rx, cancel.clone()));

    // 命令菜单 (客户端输入框旁的 "/" 列表): 在后台发布, Telegram 不可达时退避重试。
    let menu_handle = tokio::spawn(commands::register_menu(
        bot.clone(),
        chat_id,
        RECONNECT_DELAY,
    ));

    // 命令处理: 连不上 Telegram 时在后台退避重试, 直到收到取消信号,
    // 因此绝不会让本任务返回, 也就不会拖垮整个守护进程。
    serve_commands(bot, state, RECONNECT_DELAY, &cancel).await;

    notify_handle.abort();
    menu_handle.abort();
    tracing::info!("ℹ️ Telegram bot 已停止");
}

/// Answers commands until `cancel` fires. teloxide retries failed polls by
/// itself; a dispatcher that cannot start (Telegram unreachable, the token
/// rejected) or that stops is rebuilt after `retry_delay`, so commands come
/// back on their own once Telegram does.
async fn serve_commands(
    bot: Bot,
    state: Arc<BotState>,
    retry_delay: Duration,
    cancel: &CancellationToken,
) {
    while !cancel.is_cancelled() {
        let handler = Update::filter_message()
            .filter_command::<Command>()
            .endpoint(commands::dispatch);

        let mut dispatcher = Dispatcher::builder(bot.clone(), handler)
            .dependencies(dptree::deps![state.clone()])
            .default_handler(|_| async {})
            .build();
        let shutdown = dispatcher.shutdown_token();

        // `Dispatcher::dispatch`, except that its first request (`getMe`)
        // failing comes back as an error: `dispatch` panics on it.
        let dispatching = async {
            let listener = update_listeners::polling_default(bot.clone()).await;
            let error_handler =
                LoggingErrorHandler::with_custom_text("An error from the update listener");
            dispatcher
                .try_dispatch_with_listener(listener, error_handler)
                .await
        };
        tokio::pin!(dispatching);

        let result = tokio::select! {
            result = &mut dispatching => result,
            _ = cancel.cancelled() => {
                // A running dispatcher stops polling and finishes the commands
                // it has started; one still connecting has nothing to finish.
                if shutdown.shutdown().is_ok() {
                    let _ = dispatching.await;
                }
                break;
            }
        };
        let retry_in_secs = retry_delay.as_secs();
        match result {
            Ok(()) => {
                tracing::warn!(
                    retry_in_secs,
                    "⚠️ Telegram dispatcher 退出，将在后台重试重连"
                );
            }
            Err(error) => {
                tracing::warn!(%error, retry_in_secs, "⚠️ 连接 Telegram 失败，将在后台重试重连");
            }
        }

        // 退避等待, 可被取消信号立即打断
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(retry_delay) => {}
        }
    }
}

/// Retry only connection establishment (including TLS). After a request has
/// been sent, a lost response can mean the message already exists in chat.
async fn retry_connect<T, F>(mut send: impl FnMut() -> F) -> ResponseResult<T>
where
    F: Future<Output = ResponseResult<T>>,
{
    for retry_in_secs in [1, 5] {
        match send().await {
            Err(teloxide::RequestError::Network(error)) if error.is_connect() => {
                tracing::warn!(retry_in_secs, "⚠️ 建立 Telegram 连接失败，稍后重试");
                tokio::time::sleep(Duration::from_secs(retry_in_secs)).await;
            }
            result => return result,
        }
    }
    send().await
}

// Sending is best effort: a failure is logged rather than aborting the caller,
// and a later message may well get through. The senders return the message's
// ID so callers can edit that message in place afterwards.

async fn send(
    bot: &Bot,
    chat: ChatId,
    text: impl Into<String>,
    parse_mode: Option<ParseMode>,
) -> Option<MessageId> {
    let mut request = bot.send_message(chat, text);
    if let Some(mode) = parse_mode {
        request = request.parse_mode(mode);
    }
    match retry_connect(|| request.send_ref()).await {
        Ok(message) => {
            tracing::info!(message_id = message.id.0, "✅ Telegram 消息已发送");
            Some(message.id)
        }
        Err(error) => {
            tracing::error!(%error, "❌ 发送 Telegram 消息失败");
            None
        }
    }
}

/// Sends a plain-text message; returns its ID, or `None` when it failed.
async fn send_text(bot: &Bot, chat: ChatId, text: impl Into<String>) -> Option<MessageId> {
    send(bot, chat, text, None).await
}

/// Sends a message rendered as Telegram HTML; returns its ID.
async fn send_html(bot: &Bot, chat: ChatId, text: impl Into<String>) -> Option<MessageId> {
    send(bot, chat, text, Some(ParseMode::Html)).await
}

#[cfg(test)]
mod tests {
    use super::commands::BotState;
    use super::serve_commands;
    use crate::notify::events::Notifier;
    use crate::test_support::{TestServer, app_context, fake_device, fake_srun, ok};
    use serde_json::json;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;
    use teloxide::Bot;
    use teloxide::requests::{Request, Requester};
    use teloxide::types::ChatId;
    use tokio::time::{sleep, timeout};
    use tokio_util::sync::CancellationToken;

    /// How long a test waits for the bot before it fails.
    const PATIENCE: Duration = Duration::from_secs(10);
    const GET_ME: &str = "/bottest-token/GetMe";
    pub(super) const SEND_MESSAGE: &str = "/bottest-token/SendMessage";

    pub(super) fn test_bot(telegram_api: &TestServer) -> Bot {
        Bot::new("test-token").set_api_url(telegram_api.url.parse().unwrap())
    }

    pub(super) fn sent_message_json(id: i32) -> String {
        format!(
            r#"{{"ok":true,"result":{{"message_id":{id},"date":0,
                "chat":{{"id":42,"type":"private","first_name":"ops"}},"text":"ok"}}}}"#
        )
    }

    #[tokio::test]
    async fn notification_survives_a_connection_failure() {
        let api = TestServer::sequence(vec![ok(sent_message_json(7))]).await;
        let offline = Bot::new("test-token").set_api_url("http://127.0.0.1:0".parse().unwrap());
        let online = test_bot(&api);
        let mut first = true;
        let delivery = super::retry_connect(|| {
            let bot = if std::mem::take(&mut first) {
                &offline
            } else {
                &online
            };
            bot.send_message(ChatId(42), "alert").send()
        });
        let message = timeout(PATIENCE, delivery).await.unwrap().unwrap();
        assert_eq!(message.id.0, 7);
        assert_eq!(api.requests_to(SEND_MESSAGE).len(), 1);
    }

    #[tokio::test]
    async fn notification_gives_up_after_two_connection_retries() {
        let bot = Bot::new("test-token").set_api_url("http://127.0.0.1:0".parse().unwrap());
        let mut attempts = 0;
        let delivery = super::retry_connect(|| {
            attempts += 1;
            bot.send_message(ChatId(42), "alert").send()
        });
        assert!(timeout(PATIENCE, delivery).await.unwrap().is_err());
        assert_eq!(attempts, 3);
    }

    #[tokio::test]
    async fn notification_is_not_replayed_after_an_ambiguous_response() {
        // Telegram might already have accepted the message.
        let api = TestServer::sequence(vec![ok("broken response"), ok(sent_message_json(8))]).await;
        let id = super::send_text(&test_bot(&api), ChatId(42), "alert").await;
        assert_eq!(id, None);
        assert_eq!(api.requests_to(SEND_MESSAGE).len(), 1);
    }

    const ME: &str = r#"{"ok":true,"result":{"id":1,"is_bot":true,"first_name":"ot-mon",
        "username":"ot_mon_bot","can_join_groups":false,
        "can_read_all_group_messages":false,"supports_inline_queries":false}}"#;
    const NO_WEBHOOK: &str = r#"{"ok":true,"result":{"url":"",
        "has_custom_certificate":false,"pending_update_count":0}}"#;
    /// One `/help` from chat 42.
    const HELP: &str = r#"{"ok":true,"result":[{"update_id":1,"message":{"message_id":1,
        "date":0,"chat":{"id":42,"type":"private","first_name":"ops"},
        "from":{"id":42,"is_bot":false,"first_name":"ops"},"text":"/help",
        "entities":[{"type":"bot_command","offset":0,"length":5}]}}]}"#;
    const NO_UPDATES: &str = r#"{"ok":true,"result":[]}"#;

    /// A Bot API that answers like a proxy in front of an unreachable Telegram
    /// until `reachable` is set, then like Telegram with one `/help` waiting.
    async fn telegram_api(reachable: Arc<AtomicBool>) -> TestServer {
        let help_delivered = AtomicBool::new(false);
        TestServer::start(move |request| {
            if !reachable.load(Ordering::SeqCst) {
                return ok("<html>proxy error</html>");
            }
            match request.path.as_str() {
                GET_ME => ok(ME),
                "/bottest-token/GetWebhookInfo" => ok(NO_WEBHOOK),
                "/bottest-token/GetUpdates" if !help_delivered.swap(true, Ordering::SeqCst) => {
                    ok(HELP)
                }
                "/bottest-token/GetUpdates" => ok(NO_UPDATES),
                SEND_MESSAGE => ok(sent_message_json(2)),
                _ => ("404 Not Found", "{}".to_string()),
            }
        })
        .await
    }

    /// Serves commands for chat 42 through `telegram_api` until `cancel`.
    async fn serve(telegram_api: &TestServer, cancel: &CancellationToken) {
        let device_api = fake_device(json!([]), ok("{}")).await;
        let srun_api = fake_srun().await;
        let (notifier, _notify_rx) = Notifier::channel(16);
        let state = Arc::new(BotState {
            allowed_chat_id: ChatId(42),
            app: Arc::new(app_context(&device_api, &srun_api, Vec::new()).await),
            notifier,
        });
        serve_commands(
            test_bot(telegram_api),
            state,
            Duration::from_millis(10),
            cancel,
        )
        .await;
    }

    async fn until_requested(telegram_api: &TestServer, path: &str, count: usize) {
        while telegram_api.requests_to(path).len() < count {
            sleep(Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn retries_while_telegram_is_unreachable_until_cancelled() {
        let telegram_api = telegram_api(Arc::new(AtomicBool::new(false))).await;
        let cancel = CancellationToken::new();

        // `Dispatcher::dispatch` used to panic on the first failed getMe.
        let watch = async {
            until_requested(&telegram_api, GET_ME, 3).await;
            cancel.cancel();
        };
        timeout(PATIENCE, async {
            tokio::join!(serve(&telegram_api, &cancel), watch)
        })
        .await
        .expect("the bot should keep retrying, then stop once cancelled");
        assert!(telegram_api.requests_to(SEND_MESSAGE).is_empty());
    }

    #[tokio::test]
    async fn answers_commands_once_telegram_is_back() {
        let reachable = Arc::new(AtomicBool::new(false));
        let telegram_api = telegram_api(reachable.clone()).await;
        let cancel = CancellationToken::new();

        let watch = async {
            until_requested(&telegram_api, GET_ME, 1).await;
            reachable.store(true, Ordering::SeqCst);
            until_requested(&telegram_api, SEND_MESSAGE, 1).await;
            // Cancelling a running dispatcher must not hang.
            cancel.cancel();
        };
        timeout(PATIENCE, async {
            tokio::join!(serve(&telegram_api, &cancel), watch)
        })
        .await
        .expect("the bot should answer /help once Telegram is back, then stop");

        let reply = telegram_api.requests_to(SEND_MESSAGE).remove(0).json();
        assert_eq!(reply["chat_id"], 42);
        assert!(reply["text"].as_str().unwrap().starts_with("可用命令:"));
    }
}
