use super::{send_html, send_text};
use crate::context::AppContext;
use crate::monitor::relogin::{self, ReloginScope, ReloginTrigger};
use crate::notify::messages;
use crate::notify::telegram::state::BotState;
use std::sync::Arc;
use std::time::Duration;
use teloxide::prelude::*;
use teloxide::types::{BotCommand, BotCommandScope, Recipient};
use teloxide::utils::command::BotCommands;

/// Longest wait between attempts to publish the command menu.
const MENU_RETRY_MAX_DELAY: Duration = Duration::from_secs(10 * 60);

#[derive(BotCommands, Clone)]
#[command(rename_rule = "lowercase", description = "可用命令:")]
pub enum Command {
    #[command(description = "显示帮助信息")]
    Help,
    #[command(description = "查看所有设备当前 PPPoE 状态")]
    Status,
    #[command(description = "手动重拨断线, 用法: /relogin [设备名](省略=全部设备)")]
    Relogin(String),
    #[command(description = "手动触发全量重拨, 用法: /reloginall [设备名](省略=全部设备)")]
    ReloginAll(String),
}

/// Publishes the commands as the allowed chat's command menu, the "/" list
/// Telegram clients show beside the message box. Other chats get no menu
/// because the bot ignores their commands. Telegram keeps the menu once it is
/// set, so this only has to succeed once; it backs off while Telegram is
/// unreachable.
pub async fn register_menu(bot: Bot, chat: ChatId, retry_delay: Duration) {
    let mut delay = retry_delay;
    loop {
        let result = bot
            .set_my_commands(menu_commands())
            .scope(BotCommandScope::Chat {
                chat_id: Recipient::Id(chat),
            })
            .await;
        match result {
            Ok(_) => {
                tracing::info!("✅ Telegram 命令菜单已更新");
                return;
            }
            Err(error) => tracing::warn!(
                %error,
                retry_in_secs = delay.as_secs(),
                "⚠️ 更新 Telegram 命令菜单失败，稍后重试"
            ),
        }

        tokio::time::sleep(delay).await;
        delay = (delay * 2).min(MENU_RETRY_MAX_DELAY);
    }
}

/// The commands in Bot API form. teloxide's `bot_commands()` keeps the "/"
/// prefix, but the API only allows lowercase letters, digits and underscores.
fn menu_commands() -> Vec<BotCommand> {
    Command::bot_commands()
        .into_iter()
        .map(|item| BotCommand::new(item.command.trim_start_matches('/'), item.description))
        .collect()
}

pub async fn dispatch(
    bot: Bot,
    msg: Message,
    cmd: Command,
    state: Arc<BotState>,
) -> Result<(), teloxide::RequestError> {
    let chat = msg.chat.id;
    if !chat_is_authorized(chat, state.allowed_chat_id) {
        tracing::warn!(
            chat_id = chat.0,
            allowed_chat_id = state.allowed_chat_id.0,
            "⚠️ 忽略来自未授权会话的 Telegram 命令"
        );
        return Ok(());
    }

    match cmd {
        Command::Help => {
            bot.send_message(chat, Command::descriptions().to_string())
                .await?;
        }
        Command::Status => handle_status(&bot, chat, &state.app).await,
        Command::Relogin(name) => {
            handle_relogin(&bot, chat, &state.app, ReloginScope::Disconnected, &name).await
        }
        Command::ReloginAll(name) => {
            handle_relogin(&bot, chat, &state.app, ReloginScope::All, &name).await
        }
    }
    Ok(())
}

fn chat_is_authorized(chat: ChatId, allowed_chat: ChatId) -> bool {
    chat == allowed_chat
}

async fn handle_status(bot: &Bot, chat: ChatId, app: &AppContext) {
    let mut statuses = Vec::new();
    for device in &app.config.devices {
        match app.device_client.get_pppoe_status(&device.ip).await {
            Ok(status) => statuses.push((device.name.clone(), status)),
            Err(error) => {
                send_html(
                    bot,
                    chat,
                    messages::format_status_failure(&device.name, &error),
                )
                .await
            }
        }
    }
    if !statuses.is_empty() {
        for report in messages::format_status_report(&statuses) {
            send_html(bot, chat, report).await;
        }
    }
}

/// Relogins one named device, or every non-dry device when no name is given.
async fn handle_relogin(
    bot: &Bot,
    chat: ChatId,
    app: &AppContext,
    scope: ReloginScope<'_>,
    device_name: &str,
) {
    let device_name = device_name.trim();

    if device_name.is_empty() {
        send_text(bot, chat, start_message(scope, None)).await;
        let summaries = relogin::relogin_fleet(app, scope, ReloginTrigger::Manual).await;
        send_html(bot, chat, messages::format_manual_complete(&summaries)).await;
        return;
    }

    let Some(device) = app
        .config
        .relogin_devices()
        .find(|device| device.name == device_name)
    else {
        let names: Vec<_> = app
            .config
            .relogin_devices()
            .map(|device| device.name.as_str())
            .collect();
        let reply = format!("未找到设备 \"{device_name}\"，可用: {}", names.join(", "));
        send_text(bot, chat, reply).await;
        return;
    };

    send_text(bot, chat, start_message(scope, Some(&device.name))).await;
    let summary = relogin::relogin_device(app, device, scope, ReloginTrigger::Manual).await;
    send_html(bot, chat, messages::format_relogin_summary(&summary)).await;
}

fn start_message(scope: ReloginScope<'_>, device_name: Option<&str>) -> String {
    match (scope, device_name) {
        (ReloginScope::All, Some(name)) => format!("🔄 开始全量重拨 {name}..."),
        (ReloginScope::All, None) => "🔄 开始全量重拨...".to_string(),
        (_, Some(name)) => format!("🔄 开始重拨 {name} 的断线..."),
        (_, None) => "🔄 开始扫描所有设备的断线...".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::{chat_is_authorized, register_menu, start_message};
    use crate::monitor::relogin::ReloginScope;
    use crate::test_support::TestServer;
    use serde_json::json;
    use std::time::Duration;
    use teloxide::Bot;
    use teloxide::types::ChatId;
    use tokio::time::timeout;

    const ACCEPTED: &str = r#"{"ok":true,"result":true}"#;

    fn bot(telegram_api: &TestServer) -> Bot {
        Bot::new("test-token").set_api_url(telegram_api.url.parse().unwrap())
    }

    #[tokio::test]
    async fn publishes_the_menu_for_the_allowed_chat_only() {
        let telegram_api = TestServer::sequence(vec![("200 OK", ACCEPTED.to_string())]).await;

        let registration = register_menu(bot(&telegram_api), ChatId(-100123), Duration::ZERO);
        timeout(Duration::from_secs(5), registration).await.unwrap();

        let request = telegram_api.requests().remove(0);
        assert_eq!(request.path, "/bottest-token/SetMyCommands");
        let body = request.json();
        assert_eq!(body["scope"], json!({"type": "chat", "chat_id": -100123}));
        assert_eq!(
            body["commands"],
            json!([
                {"command": "help", "description": "显示帮助信息"},
                {"command": "status", "description": "查看所有设备当前 PPPoE 状态"},
                {"command": "relogin",
                 "description": "手动重拨断线, 用法: /relogin [设备名](省略=全部设备)"},
                {"command": "reloginall",
                 "description": "手动触发全量重拨, 用法: /reloginall [设备名](省略=全部设备)"},
            ])
        );
    }

    #[tokio::test]
    async fn retries_until_telegram_accepts_the_menu() {
        let telegram_api = TestServer::sequence(vec![
            ("200 OK", "<html>proxy error</html>".to_string()),
            ("200 OK", ACCEPTED.to_string()),
        ])
        .await;

        let registration = register_menu(bot(&telegram_api), ChatId(1), Duration::from_millis(10));
        timeout(Duration::from_secs(5), registration)
            .await
            .expect("registration should finish once Telegram accepts the menu");
        assert_eq!(telegram_api.requests().len(), 2);
    }

    #[test]
    fn only_the_configured_chat_can_issue_commands() {
        assert!(chat_is_authorized(ChatId(-100123), ChatId(-100123)));
        assert!(!chat_is_authorized(ChatId(123), ChatId(-100123)));
    }

    #[test]
    fn start_messages_name_the_relogin_kind_and_target() {
        assert_eq!(
            start_message(ReloginScope::Disconnected, Some("设备1")),
            "🔄 开始重拨 设备1 的断线..."
        );
        assert_eq!(
            start_message(ReloginScope::Disconnected, None),
            "🔄 开始扫描所有设备的断线..."
        );
        assert_eq!(
            start_message(ReloginScope::All, Some("设备1")),
            "🔄 开始全量重拨 设备1..."
        );
        assert_eq!(start_message(ReloginScope::All, None), "🔄 开始全量重拨...");
    }
}
