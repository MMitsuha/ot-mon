use super::{send_html, send_text};
use crate::config::{Config, DeviceConfig};
use crate::context::AppContext;
use crate::monitor::relogin::{self, ReloginScope, ReloginTrigger};
use crate::notify::events::{Notifier, NotifyMessage};
use crate::notify::messages::{self, StatusRow};
use futures::future::join_all;
use std::sync::Arc;
use std::time::Duration;
use teloxide::prelude::*;
use teloxide::types::{BotCommand, BotCommandScope, Recipient};
use teloxide::utils::command::{BotCommands, ParseError};

/// Longest wait between attempts to publish the command menu.
const MENU_RETRY_MAX_DELAY: Duration = Duration::from_secs(10 * 60);

/// Shared runtime context held by every command handler.
pub struct BotState {
    pub allowed_chat_id: ChatId,
    pub app: Arc<AppContext>,
    /// Lets command handlers hand their results to the chat feed, which
    /// replaces the command's start message with them.
    pub notifier: Notifier,
}

#[derive(BotCommands, Clone)]
#[command(rename_rule = "lowercase", description = "可用命令:")]
pub enum Command {
    #[command(description = "显示帮助信息")]
    Help,
    #[command(description = "查看所有设备当前 PPPoE 状态")]
    Status,
    #[command(
        description = "手动重拨断线, 用法: /relogin [设备名](省略=全部设备)",
        parse_with = parse_device_name
    )]
    Relogin(String),
    #[command(
        description = "手动触发全量重拨, 用法: /reloginall [设备名](省略=全部设备)",
        parse_with = parse_device_name
    )]
    ReloginAll(String),
}

// Avoids teloxide-macros' `Infallible::into()` unreachable_code warning on `String`.
fn parse_device_name(input: String) -> Result<(String,), ParseError> {
    Ok((input,))
}

/// Publishes the commands as the allowed chat's command menu, the "/" list
/// Telegram clients show beside the message box. Other chats get no menu
/// because the bot ignores their commands. Telegram keeps the menu once it is
/// set, so this only has to succeed once; it backs off while Telegram is
/// unreachable.
pub async fn register_menu(bot: Bot, chat: ChatId, retry_delay: Duration) {
    // teloxide's `bot_commands()` keeps the "/" prefix, while the Bot API
    // only allows lowercase letters, digits and underscores.
    let commands: Vec<_> = Command::bot_commands()
        .into_iter()
        .map(|item| BotCommand::new(item.command.trim_start_matches('/'), item.description))
        .collect();
    let mut delay = retry_delay;
    loop {
        let result = bot
            .set_my_commands(commands.clone())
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

pub async fn dispatch(
    bot: Bot,
    msg: Message,
    cmd: Command,
    state: Arc<BotState>,
) -> Result<(), teloxide::RequestError> {
    let chat = msg.chat.id;
    if chat != state.allowed_chat_id {
        tracing::warn!(
            chat_id = chat.0,
            allowed_chat_id = state.allowed_chat_id.0,
            "⚠️ 忽略来自未授权会话的 Telegram 命令"
        );
        return Ok(());
    }

    match cmd {
        Command::Help => {
            send_text(&bot, chat, Command::descriptions().to_string()).await;
        }
        Command::Status => handle_status(&bot, chat, &state.app).await,
        Command::Relogin(name) => {
            handle_relogin(&bot, chat, &state, ReloginScope::Disconnected, &name).await
        }
        Command::ReloginAll(name) => {
            handle_relogin(&bot, chat, &state, ReloginScope::All, &name).await
        }
    }
    Ok(())
}

/// Replies with one message covering every device. The monitored devices are
/// queried at once, so an unreachable one delays the reply by its timeout
/// only once, and each shows any relogin cooldown left; disabled devices are
/// listed without being queried.
async fn handle_status(bot: &Bot, chat: ChatId, app: &AppContext) {
    let (disabled, monitored): (Vec<_>, Vec<_>) =
        app.config.devices.iter().partition(|device| device.disable);
    let report = join_all(monitored.into_iter().map(|device| async {
        StatusRow {
            name: &device.name,
            status: app.device_client.get_pppoe_status(&device.ip).await,
            cooldown_remaining: app.relogin_cooldown.remaining(&device.ip),
        }
    }))
    .await;
    let disabled: Vec<_> = disabled
        .into_iter()
        .map(|device| device.name.as_str())
        .collect();
    send_html(
        bot,
        chat,
        messages::format_status_report(&report, &disabled),
    )
    .await;
}

/// Relogins one named device, or every device that is neither dry nor
/// disabled when no name is given. A disabled device is refused by name. A
/// manual relogin ignores the relogin cooldown and does not count toward it.
/// The start message is handed to the chat feed with the results, which
/// replaces it, so the command answers with a single message.
async fn handle_relogin(
    bot: &Bot,
    chat: ChatId,
    state: &BotState,
    scope: ReloginScope<'_>,
    device_name: &str,
) {
    let app = &state.app;
    let device = match relogin_target(&app.config, device_name.trim()) {
        Ok(device) => device,
        Err(reply) => {
            send_text(bot, chat, reply).await;
            return;
        }
    };

    let start = send_text(
        bot,
        chat,
        start_message(scope, device.map(|d| d.name.as_str())),
    )
    .await;
    let summaries = match device {
        Some(device) => {
            vec![relogin::relogin_device(app, device, scope, ReloginTrigger::Manual).await]
        }
        None => relogin::relogin_fleet(app, scope, ReloginTrigger::Manual).await,
    };
    state
        .notifier
        .send(NotifyMessage::ManualReloginComplete { summaries, start });
}

/// An empty name targets the fleet. A named device must allow relogins.
fn relogin_target<'a>(config: &'a Config, name: &str) -> Result<Option<&'a DeviceConfig>, String> {
    if name.is_empty() {
        return Ok(None);
    }
    match config.devices.iter().find(|device| device.name == name) {
        Some(device) if device.disable => Err(format!(
            "⏸️ 设备 \"{name}\" 已禁用 (disable)，不支持手动重拨"
        )),
        Some(device) if !device.dry => Ok(Some(device)),
        _ => {
            let names: Vec<_> = config
                .relogin_devices()
                .map(|device| device.name.as_str())
                .collect();
            Err(format!("未找到设备 \"{name}\"，可用: {}", names.join(", ")))
        }
    }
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
    use super::super::tests::{SEND_MESSAGE, sent_message_json, test_bot};
    use super::{
        BotState, Command, dispatch, handle_relogin, handle_status, register_menu, start_message,
    };
    use crate::config::DeviceConfig;
    use crate::monitor::relogin::ReloginScope;
    use crate::notify::events::{Notifier, NotifyMessage};
    use crate::test_support::{
        LOGIN_INFO_PATH, PPPOE_STATUS_PATH, TestServer, app_context, fake_device, fake_srun,
        hourly_cooldown, ok,
    };
    use serde_json::json;
    use std::sync::Arc;
    use std::time::Duration;
    use teloxide::types::{ChatId, Message};
    use teloxide::utils::command::BotCommands;
    use tokio::time::timeout;

    const ACCEPTED: &str = r#"{"ok":true,"result":true}"#;

    fn device(name: &str, ip: &str, disable: bool) -> DeviceConfig {
        DeviceConfig {
            name: name.to_string(),
            ip: ip.to_string(),
            dry: false,
            disable,
            userinfo_path: None,
        }
    }

    /// The texts of the messages the bot sent, in order.
    fn sent_texts(telegram_api: &TestServer) -> Vec<String> {
        telegram_api
            .requests()
            .iter()
            .map(|request| request.json()["text"].as_str().unwrap().to_string())
            .collect()
    }

    #[tokio::test]
    async fn publishes_the_menu_for_the_allowed_chat_only() {
        let telegram_api = TestServer::sequence(vec![("200 OK", ACCEPTED.to_string())]).await;

        let registration = register_menu(test_bot(&telegram_api), ChatId(-100123), Duration::ZERO);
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

    #[test]
    fn relogin_commands_accept_an_empty_or_multiword_device_name() {
        for (suffix, expected) in [("", ""), (" 设备 A", "设备 A")] {
            assert!(matches!(
                Command::parse(&format!("/relogin{suffix}"), "ot_mon_bot"),
                Ok(Command::Relogin(name)) if name == expected
            ));
            assert!(matches!(
                Command::parse(&format!("/reloginall{suffix}"), "ot_mon_bot"),
                Ok(Command::ReloginAll(name)) if name == expected
            ));
        }
    }

    // Two virtual hosts on one fixture, independent of concurrent request order.
    async fn status_device_api() -> TestServer {
        TestServer::start(|request| match request.path.as_str() {
            LOGIN_INFO_PATH => ok(r#"{"code":0,"result":{"sn":"SN-0001"}}"#),
            PPPOE_STATUS_PATH
                if request
                    .header("host")
                    .is_some_and(|h| h.starts_with("localhost:")) =>
            {
                ok(json!({"multidial": [{"tag": "wan1", "status": "connected",
                    "macaddr": "02:00:00:00:00:01", "downspeed": 1_048_576}]})
                .to_string())
            }
            PPPOE_STATUS_PATH => ("503 Service Unavailable", "{}".to_string()),
            _ => ("404 Not Found", "{}".to_string()),
        })
        .await
    }

    #[tokio::test]
    async fn status_replies_with_one_message_for_the_whole_fleet() {
        let device_api = status_device_api().await;
        let srun_api = fake_srun().await;
        let devices = vec![
            device("设备1", "localhost", false),
            device("设备2", "127.0.0.1", false),
        ];
        let app = app_context(&device_api, &srun_api, devices).await;
        let telegram_api = TestServer::start(|_| ok(sent_message_json(1))).await;

        handle_status(&test_bot(&telegram_api), ChatId(42), &app).await;

        let requests = telegram_api.requests();
        assert_eq!(
            requests.len(),
            1,
            "/status must answer with a single message"
        );
        assert_eq!(requests[0].path, SEND_MESSAGE);
        let body = requests[0].json();
        assert_eq!(body["chat_id"], 42);
        assert_eq!(body["parse_mode"], "HTML");
        assert_eq!(
            body["text"],
            "📊 <b>PPPoE 状态总览</b>\n1/2 台设备可达 · 1/1 条线路在线 · ↓ 1.0 MB/s ↑ 0.0 KB/s\n\n\
             🟢 <b>设备1</b> · 1/1 在线 · ↓ 1.0 MB/s ↑ 0.0 KB/s\n\
             🔴 <b>设备2</b> · 无法获取状态\n  原因: 设备返回 HTTP 503"
        );
    }

    #[tokio::test]
    async fn status_lists_disabled_devices_without_querying_them() {
        let device_api = status_device_api().await;
        let srun_api = fake_srun().await;
        let devices = vec![
            device("设备1", "localhost", true),
            device("设备2", "127.0.0.1", false),
        ];
        let app = app_context(&device_api, &srun_api, devices).await;
        let telegram_api = TestServer::start(|_| ok(sent_message_json(1))).await;

        handle_status(&test_bot(&telegram_api), ChatId(42), &app).await;

        let monitored_host = format!("127.0.0.1:{}", device_api.port);
        assert_eq!(device_api.requests_to(PPPOE_STATUS_PATH).len(), 1);
        for request in device_api.requests() {
            assert_eq!(request.header("host"), Some(monitored_host.as_str()));
        }
        assert_eq!(
            sent_texts(&telegram_api),
            ["📊 <b>PPPoE 状态总览</b>\n\
              0/1 台设备可达 (另有 1 台已禁用) · 0/0 条线路在线 · ↓ 0.0 KB/s ↑ 0.0 KB/s\n\n\
              🔴 <b>设备2</b> · 无法获取状态\n  原因: 设备返回 HTTP 503\n\
              ⏸️ <b>设备1</b> · 已禁用 (disable)"]
        );
    }

    #[tokio::test]
    async fn status_shows_how_long_a_paused_device_waits() {
        let device_api = fake_device(
            json!([{"tag": "wan1", "status": "disconnected", "macaddr": "02:00:00:00:00:01"}]),
            ok("{}"),
        )
        .await;
        let srun_api = fake_srun().await;
        let devices = vec![device("设备1", "127.0.0.1", false)];
        let mut app = app_context(&device_api, &srun_api, devices).await;
        app.relogin_cooldown = hourly_cooldown(1);
        app.relogin_cooldown.record("127.0.0.1");
        let telegram_api = TestServer::start(|_| ok(sent_message_json(1))).await;

        handle_status(&test_bot(&telegram_api), ChatId(42), &app).await;

        // How much is left depends on the clock; `messages` tests its wording.
        let text = sent_texts(&telegram_api).remove(0);
        let device_rows = text.split_once("\n\n").unwrap().1;
        assert!(
            device_rows.starts_with(
                "🔴 <b>设备1</b> · 0/1 在线\n  🔴 wan1 断线 <code>02:00:00:00:00:01</code>\n  \
                 ⏸️ 自动重拨冷却中，剩余 "
            ),
            "{device_rows}"
        );
    }

    #[tokio::test]
    async fn relogin_commands_never_touch_a_disabled_device() {
        let device_api = fake_device(
            json!([{"tag": "wan1", "status": "disconnected", "macaddr": "02:00:00:00:00:01"}]),
            ok(r#"{"code":0}"#),
        )
        .await;
        let srun_api = fake_srun().await;
        let devices = vec![device("设备1", "127.0.0.1", true)];
        let app = app_context(&device_api, &srun_api, devices).await;
        let telegram_api = TestServer::start(|_| ok(sent_message_json(1))).await;
        let (notifier, mut notify_rx) = Notifier::channel(16);
        let state = BotState {
            allowed_chat_id: ChatId(42),
            app: Arc::new(app),
            notifier,
        };
        let bot = test_bot(&telegram_api);

        for scope in [ReloginScope::Disconnected, ReloginScope::All] {
            handle_relogin(&bot, ChatId(42), &state, scope, " 设备1 ").await;
        }
        // Without a name the fleet relogin leaves it out as well.
        handle_relogin(&bot, ChatId(42), &state, ReloginScope::All, "").await;

        // The two named attempts are refused outright; the fleet attempt
        // only starts — its (empty) result goes to the chat feed, which
        // replaces the start message with it.
        assert_eq!(
            sent_texts(&telegram_api),
            [
                "⏸️ 设备 \"设备1\" 已禁用 (disable)，不支持手动重拨",
                "⏸️ 设备 \"设备1\" 已禁用 (disable)，不支持手动重拨",
                "🔄 开始全量重拨...",
            ]
        );
        let NotifyMessage::ManualReloginComplete { summaries, start } =
            notify_rx.try_recv().unwrap()
        else {
            panic!("the fleet result should go to the chat feed");
        };
        assert!(summaries.is_empty());
        assert!(start.is_some());
        assert!(device_api.requests().is_empty());
        assert!(srun_api.requests().is_empty());
    }

    #[tokio::test]
    async fn retries_until_telegram_accepts_the_menu() {
        let telegram_api = TestServer::sequence(vec![
            ("200 OK", "<html>proxy error</html>".to_string()),
            ("200 OK", ACCEPTED.to_string()),
        ])
        .await;

        let registration = register_menu(
            test_bot(&telegram_api),
            ChatId(1),
            Duration::from_millis(10),
        );
        timeout(Duration::from_secs(5), registration)
            .await
            .expect("registration should finish once Telegram accepts the menu");
        assert_eq!(telegram_api.requests().len(), 2);
    }

    #[tokio::test]
    async fn only_the_configured_chat_can_issue_commands() {
        let device_api = fake_device(json!([]), ok("{}")).await;
        let srun_api = fake_srun().await;
        let telegram_api = TestServer::start(|_| ok(sent_message_json(1))).await;
        let (notifier, _notify_rx) = Notifier::channel(16);
        let state = Arc::new(BotState {
            allowed_chat_id: ChatId(-100123),
            app: Arc::new(app_context(&device_api, &srun_api, Vec::new()).await),
            notifier,
        });
        let help_from = |chat_id: i64| -> Message {
            serde_json::from_value(json!({
                "message_id": 1,
                "date": 0,
                "chat": {"id": chat_id, "type": "private", "first_name": "ops"},
                "text": "/help"
            }))
            .unwrap()
        };

        dispatch(
            test_bot(&telegram_api),
            help_from(123),
            Command::Help,
            state.clone(),
        )
        .await
        .unwrap();
        assert!(telegram_api.requests().is_empty());

        dispatch(
            test_bot(&telegram_api),
            help_from(-100123),
            Command::Help,
            state,
        )
        .await
        .unwrap();
        assert_eq!(telegram_api.requests_to(SEND_MESSAGE).len(), 1);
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
