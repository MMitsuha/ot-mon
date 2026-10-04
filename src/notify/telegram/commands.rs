use super::{send_html, send_text};
use crate::context::AppContext;
use crate::monitor::relogin::{self, ReloginScope, ReloginTrigger};
use crate::notify::messages;
use crate::notify::telegram::state::BotState;
use std::sync::Arc;
use teloxide::prelude::*;
use teloxide::utils::command::BotCommands;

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
    use super::{chat_is_authorized, start_message};
    use crate::monitor::relogin::ReloginScope;
    use teloxide::types::ChatId;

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
