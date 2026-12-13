use super::{edit_html, send_html};
use crate::monitor::relogin::ReloginSummary;
use crate::notify::events::NotifyMessage;
use crate::notify::messages;
use std::collections::HashMap;
use teloxide::prelude::*;
use teloxide::types::MessageId;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// The chat feed: delivers notifications as one live message per incident.
///
/// Alerts arrive as pairs — a problem, then its resolution — so the feed
/// edits the problem's message into the resolution instead of posting a
/// second one: a disconnect alert becomes its relogin summary, an outage
/// alert becomes the recovery, the daily report replaces its own start
/// message, and a command's start message becomes its result. The chat
/// therefore holds one message per open incident, and each device's latest
/// failed relogin message is deleted once the device next succeeds.
///
/// Which messages are open lives in the [`Ledger`], in memory only: a
/// restart forgets them, like the relogin cooldown, and simply starts new
/// messages.
pub struct Feed {
    bot: Bot,
    chat: ChatId,
    ledger: Ledger,
}

/// The messages the feed has open in the chat, by incident.
#[derive(Default)]
struct Ledger {
    /// Each device's open disconnect alert.
    lines: HashMap<String, MessageId>,
    /// Each device's open outage message.
    unreachable: HashMap<String, MessageId>,
    /// The running daily relogin's message.
    daily: Option<MessageId>,
    /// Each device's latest unresolved failed relogin message, deleted when
    /// the device next succeeds.
    failed: HashMap<String, MessageId>,
    /// The latest daily relogin report that was not a full success.
    failed_daily: Option<MessageId>,
}

impl Feed {
    pub fn new(bot: Bot, chat: ChatId) -> Self {
        Self {
            bot,
            chat,
            ledger: Ledger::default(),
        }
    }

    /// Pump loop: pull notifications from the channel and deliver them. A
    /// single delivery failure is logged rather than stopping the loop (see
    /// the senders in `super`), so the feed keeps delivering later
    /// notifications while Telegram is unreachable.
    pub async fn run(
        mut self,
        mut notify_rx: mpsc::Receiver<NotifyMessage>,
        cancel: CancellationToken,
    ) {
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                msg = notify_rx.recv() => {
                    let Some(msg) = msg else { break };
                    self.deliver(&msg).await;
                }
            }
        }
    }

    /// Delivers one notification, editing the message of the incident it
    /// belongs to while that message is open.
    async fn deliver(&mut self, message: &NotifyMessage) {
        match message {
            NotifyMessage::LineDisconnected { device_name, .. } => {
                let text = messages::render(message);
                let previous = self.ledger.lines.remove(device_name);
                let message_id = self.edit_or_send(previous, &text).await;
                if let Some(message_id) = message_id {
                    self.ledger.lines.insert(device_name.clone(), message_id);
                }
            }
            NotifyMessage::ReloginComplete { summary } => {
                let device = &summary.device_name;
                let alert = self.ledger.lines.remove(device);
                let text = match (&alert, summary.is_noop()) {
                    // The lines reconnected before the relogin ran: the
                    // alert resolves with 🟢 like a recovery, instead of
                    // the ℹ️ a standalone no-op summary would use.
                    (Some(_), true) => messages::format_self_recovered(device),
                    _ => messages::format_relogin_summary(summary),
                };
                let message_id = self.edit_or_send(alert, &text).await;
                if let Some(message_id) = message_id {
                    self.note_outcome(device, message_id, summary).await;
                }
            }
            NotifyMessage::ManualReloginComplete { summaries, start } => {
                let text = messages::render(message);
                let message_id = self.edit_or_send(*start, &text).await;
                if let Some(message_id) = message_id {
                    for summary in summaries {
                        self.note_outcome(&summary.device_name, message_id, summary)
                            .await;
                    }
                }
            }
            NotifyMessage::DailyReloginStart => {
                let text = messages::render(message);
                if let Some(message_id) = self.send(&text).await {
                    self.ledger.daily = Some(message_id);
                }
            }
            NotifyMessage::DailyReloginComplete { summaries } => {
                let text = messages::render(message);
                let previous = self.ledger.daily.take();
                let message_id = self.edit_or_send(previous, &text).await;
                if let Some(message_id) = message_id {
                    let succeeded = !summaries.is_empty()
                        && summaries.iter().all(ReloginSummary::is_successful);
                    if succeeded {
                        // The failed report is stale: delete it.
                        let stale = self.ledger.failed_daily.take();
                        if let Some(stale) = stale {
                            self.delete(stale).await;
                        }
                    } else if let Some(stale) = self.ledger.failed_daily.replace(message_id) {
                        self.delete(stale).await;
                    }
                }
            }
            NotifyMessage::DeviceUnreachable { device_name, .. } => {
                // The poller cleared the device's disconnect streaks, so its
                // line alert is stale; the outage supersedes it.
                if let Some(stale) = self.ledger.lines.remove(device_name) {
                    self.delete(stale).await;
                }
                let text = messages::render(message);
                let previous = self.ledger.unreachable.remove(device_name);
                let message_id = self.edit_or_send(previous, &text).await;
                if let Some(message_id) = message_id {
                    self.ledger
                        .unreachable
                        .insert(device_name.clone(), message_id);
                }
            }
            NotifyMessage::DeviceRecovered { device_name, .. } => {
                let text = messages::render(message);
                let previous = self.ledger.unreachable.remove(device_name);
                self.edit_or_send(previous, &text).await;
                // The device is back; a remembered failed relogin of it is
                // stale too.
                self.update_failure(device_name, None).await;
            }
        }
    }

    /// Records the outcome of one relogin of `device`: a successful one
    /// deletes the device's remembered failed message; a failed one becomes
    /// the remembered one, deleting the message it replaces, so the chat
    /// holds at most one unresolved failure per device. A relogin skipped
    /// by the cooldown changes neither.
    async fn note_outcome(
        &mut self,
        device: &str,
        message_id: MessageId,
        summary: &ReloginSummary,
    ) {
        if summary.is_successful() {
            self.update_failure(device, None).await;
        } else if summary.cooldown_remaining().is_none() {
            self.update_failure(device, Some(message_id)).await;
        }
    }

    async fn update_failure(&mut self, device: &str, current: Option<MessageId>) {
        let previous = match current {
            Some(id) => self.ledger.failed.insert(device.to_string(), id),
            None => self.ledger.failed.remove(device),
        };
        // A manual fleet report can still be another device's latest failure.
        if let Some(stale) = previous
            && !self.ledger.failed.values().any(|&id| id == stale)
        {
            self.delete(stale).await;
        }
    }

    /// Replaces the message `message_id` with `text`, or sends a new one
    /// when there is no message to replace or Telegram rejected the edit.
    /// Returns the ID of the message now holding `text`.
    async fn edit_or_send(&self, message_id: Option<MessageId>, text: &str) -> Option<MessageId> {
        if let Some(message_id) = message_id
            && edit_html(&self.bot, self.chat, message_id, text).await
        {
            return Some(message_id);
        }
        self.send(text).await
    }

    async fn send(&self, text: &str) -> Option<MessageId> {
        send_html(&self.bot, self.chat, text).await
    }

    async fn delete(&self, message_id: MessageId) {
        if let Err(error) = self.bot.delete_message(self.chat, message_id).await {
            tracing::warn!(
                %error,
                message_id = message_id.0,
                "⚠️ 删除 Telegram 消息失败"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Feed;
    use crate::error::OtMonError;
    use crate::monitor::relogin::{ReloginError, ReloginSummary};
    use crate::notify::events::{DisconnectedLine, Notifier, NotifyMessage};
    use crate::notify::messages;
    use crate::test_support::{Request, TestServer, ok};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use teloxide::types::{ChatId, MessageId};
    use tokio::time::{sleep, timeout};
    use tokio_util::sync::CancellationToken;

    const SEND_MESSAGE: &str = "/bottest-token/SendMessage";
    const EDIT_MESSAGE: &str = "/bottest-token/EditMessageText";
    const DELETE_MESSAGE: &str = "/bottest-token/DeleteMessage";
    const PATIENCE: Duration = Duration::from_secs(10);

    fn message(id: i32) -> String {
        format!(
            r#"{{"ok":true,"result":{{"message_id":{id},"date":0,
                "chat":{{"id":42,"type":"private","first_name":"ops"}},"text":"ok"}}}}"#
        )
    }

    /// A Telegram API that hands out message IDs to sent messages. With
    /// `fail_edits`, every edit is rejected like Telegram rejects editing a
    /// message the operator deleted.
    async fn telegram_api(fail_edits: bool) -> TestServer {
        let next_id = AtomicUsize::new(100);
        TestServer::start(move |request| match request.path.as_str() {
            SEND_MESSAGE => ok(message(next_id.fetch_add(1, Ordering::SeqCst) as i32)),
            EDIT_MESSAGE if fail_edits => (
                "200 OK",
                r#"{"ok":false,"error_code":400,"description":"message to edit not found"}"#
                    .to_string(),
            ),
            EDIT_MESSAGE => {
                let message_id = request.json()["message_id"].as_i64().unwrap_or(0);
                ok(message(message_id as i32))
            }
            DELETE_MESSAGE => ok(r#"{"ok":true,"result":true}"#),
            _ => ("404 Not Found", "{}".to_string()),
        })
        .await
    }

    fn feed(telegram_api: &TestServer) -> Feed {
        let bot = teloxide::Bot::new("test-token").set_api_url(telegram_api.url.parse().unwrap());
        Feed::new(bot, ChatId(42))
    }

    fn disconnected(device: &str) -> NotifyMessage {
        NotifyMessage::LineDisconnected {
            device_name: device.to_string(),
            lines: vec![DisconnectedLine {
                key: "wan1".to_string(),
                macaddr: "00:00:00:00:00:01".to_string(),
                ipaddr: "10.0.0.2".to_string(),
                status: "disconnected".to_string(),
                consecutive_disconnects: 1,
                probe_failure: None,
            }],
            cooldown_remaining: None,
        }
    }

    fn summary(
        replaced_count: usize,
        config_uploaded: bool,
        error: Option<ReloginError>,
    ) -> ReloginSummary {
        ReloginSummary {
            device_name: "test-device".to_string(),
            total_lines: 2,
            replaced_count,
            new_macs: Vec::new(),
            failed_logins: 0,
            config_uploaded,
            error,
            started_cooldown: None,
        }
    }

    fn upload_rejected() -> ReloginError {
        ReloginError::Upload(OtMonError::DeviceRejected {
            device_ip: "192.0.2.1".to_string(),
            endpoint: "multpppoe/set_dhcp_conf".to_string(),
            code: 1,
            message: "rejected".to_string(),
        })
    }

    /// The `text` of each request recorded for `path`, in order.
    fn sent_texts(telegram_api: &TestServer, path: &str) -> Vec<String> {
        texts(telegram_api.requests_to(path))
    }

    fn texts(requests: Vec<Request>) -> Vec<String> {
        requests
            .iter()
            .map(|request| request.json()["text"].as_str().unwrap().to_string())
            .collect()
    }

    fn deleted_ids(telegram_api: &TestServer) -> Vec<i64> {
        telegram_api
            .requests_to(DELETE_MESSAGE)
            .iter()
            .map(|request| request.json()["message_id"].as_i64().unwrap())
            .collect()
    }

    fn edited_ids(telegram_api: &TestServer) -> Vec<i64> {
        telegram_api
            .requests_to(EDIT_MESSAGE)
            .iter()
            .map(|request| request.json()["message_id"].as_i64().unwrap())
            .collect()
    }

    #[tokio::test]
    async fn a_disconnect_alert_becomes_its_relogin_summary() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&disconnected("test-device")).await;
        let result = summary(1, true, None);
        let expected = messages::format_relogin_summary(&result);
        feed.deliver(&NotifyMessage::ReloginComplete { summary: result })
            .await;

        // One message for the incident: the alert, edited into the result.
        assert_eq!(sent_texts(&telegram_api, SEND_MESSAGE).len(), 1);
        assert_eq!(edited_ids(&telegram_api), [100]);
        assert_eq!(sent_texts(&telegram_api, EDIT_MESSAGE), [expected]);
        assert!(deleted_ids(&telegram_api).is_empty());
    }

    #[tokio::test]
    async fn a_device_with_a_still_open_alert_gets_one_message() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&disconnected("test-device")).await;

        assert_eq!(sent_texts(&telegram_api, SEND_MESSAGE).len(), 1);
        assert_eq!(edited_ids(&telegram_api), [100]);
    }

    #[tokio::test]
    async fn a_line_that_recovers_before_the_relogin_closes_its_alert_with_the_recovery() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&disconnected("test-device")).await;
        // The relogin found nothing to replace: the line reconnected on its
        // own before it ran.
        feed.deliver(&NotifyMessage::ReloginComplete {
            summary: summary(0, false, None),
        })
        .await;

        assert_eq!(edited_ids(&telegram_api), [100]);
        assert_eq!(
            sent_texts(&telegram_api, EDIT_MESSAGE),
            ["🟢 <b>test-device</b>: 线路已恢复\n无需重拨"]
        );
    }

    #[tokio::test]
    async fn an_outage_alert_becomes_its_recovery_and_clears_the_stale_line_alert() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&NotifyMessage::DeviceUnreachable {
            device_name: "test-device".to_string(),
            error: OtMonError::DeviceProtocol {
                device_ip: "192.0.2.1".to_string(),
                endpoint: "multpppoe/status".to_string(),
                message: "bad envelope".to_string(),
            },
        })
        .await;
        feed.deliver(&NotifyMessage::DeviceRecovered {
            device_name: "test-device".to_string(),
            outage: Duration::from_secs(150),
        })
        .await;

        // The stale line alert is deleted; the outage alert is edited into
        // the recovery.
        assert_eq!(deleted_ids(&telegram_api), [100]);
        assert_eq!(edited_ids(&telegram_api), [101]);
        assert!(sent_texts(&telegram_api, EDIT_MESSAGE)[0].contains("设备已恢复"));
    }

    #[tokio::test]
    async fn failed_relogin_messages_are_superseded_and_deleted_once_the_device_succeeds() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);
        let failed = || summary(0, false, Some(upload_rejected()));

        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&NotifyMessage::ReloginComplete { summary: failed() })
            .await;
        // Still broken: a new alert replaces the remembered failure.
        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&NotifyMessage::ReloginComplete { summary: failed() })
            .await;
        // Fixed: the last failure message is deleted with the success.
        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&NotifyMessage::ReloginComplete {
            summary: summary(1, true, None),
        })
        .await;

        assert_eq!(sent_texts(&telegram_api, SEND_MESSAGE).len(), 3);
        assert_eq!(edited_ids(&telegram_api), [100, 101, 102]);
        assert_eq!(deleted_ids(&telegram_api), [100, 101]);
    }

    #[tokio::test]
    async fn a_shared_failure_is_deleted_only_after_its_last_device_moves_on() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);
        let failed = || summary(0, false, Some(upload_rejected()));
        let second = ReloginSummary {
            device_name: "second".to_string(),
            ..failed()
        };
        feed.deliver(&NotifyMessage::ManualReloginComplete {
            summaries: vec![failed(), second],
            start: Some(MessageId(55)),
        })
        .await;

        feed.deliver(&NotifyMessage::ReloginComplete { summary: failed() })
            .await;
        assert!(deleted_ids(&telegram_api).is_empty());
        feed.deliver(&NotifyMessage::DeviceRecovered {
            device_name: "second".to_string(),
            outage: Duration::from_secs(60),
        })
        .await;
        assert_eq!(deleted_ids(&telegram_api), [55]);
        feed.deliver(&NotifyMessage::ReloginComplete {
            summary: summary(1, true, None),
        })
        .await;
        assert_eq!(deleted_ids(&telegram_api), [55, 100]);
    }

    #[tokio::test]
    async fn a_recovery_deletes_the_device_failed_relogin_message() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&NotifyMessage::ReloginComplete {
            summary: summary(0, false, Some(upload_rejected())),
        })
        .await;
        feed.deliver(&NotifyMessage::DeviceUnreachable {
            device_name: "test-device".to_string(),
            error: OtMonError::DeviceProtocol {
                device_ip: "192.0.2.1".to_string(),
                endpoint: "multpppoe/status".to_string(),
                message: "bad envelope".to_string(),
            },
        })
        .await;
        feed.deliver(&NotifyMessage::DeviceRecovered {
            device_name: "test-device".to_string(),
            outage: Duration::from_secs(60),
        })
        .await;

        // Message 100 (the failed relogin) is edited into the ❌ summary,
        // remembered until the device recovers, then deleted. The outage
        // alert (101) is edited into the recovery.
        assert_eq!(deleted_ids(&telegram_api), [100]);
        assert_eq!(edited_ids(&telegram_api), [100, 101]);
        assert!(
            sent_texts(&telegram_api, EDIT_MESSAGE)
                .last()
                .unwrap()
                .contains("设备已恢复")
        );
    }

    #[tokio::test]
    async fn a_command_result_replaces_its_start_message() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        let result = summary(1, true, None);
        let expected = messages::format_relogin_summary(&result);
        feed.deliver(&NotifyMessage::ManualReloginComplete {
            summaries: vec![result],
            start: Some(MessageId(55)),
        })
        .await;

        assert!(sent_texts(&telegram_api, SEND_MESSAGE).is_empty());
        assert_eq!(edited_ids(&telegram_api), [55]);
        assert_eq!(sent_texts(&telegram_api, EDIT_MESSAGE), [expected]);
    }

    #[tokio::test]
    async fn a_message_telegram_will_no_longer_edit_falls_back_to_a_new_one() {
        let telegram_api = telegram_api(true).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&disconnected("test-device")).await;
        feed.deliver(&disconnected("test-device")).await;

        // The second alert could not edit the first message: it is a new
        // message instead.
        assert_eq!(sent_texts(&telegram_api, SEND_MESSAGE).len(), 2);
        assert_eq!(edited_ids(&telegram_api), [100]);
    }

    #[tokio::test]
    async fn a_failed_daily_report_is_deleted_by_the_next_full_success() {
        let telegram_api = telegram_api(false).await;
        let mut feed = feed(&telegram_api);

        feed.deliver(&NotifyMessage::DailyReloginStart).await;
        feed.deliver(&NotifyMessage::DailyReloginComplete {
            summaries: vec![
                summary(1, true, None),
                summary(0, false, Some(upload_rejected())),
            ],
        })
        .await;
        feed.deliver(&NotifyMessage::DailyReloginStart).await;
        feed.deliver(&NotifyMessage::DailyReloginComplete {
            summaries: vec![summary(2, true, None)],
        })
        .await;

        assert_eq!(sent_texts(&telegram_api, SEND_MESSAGE).len(), 2);
        assert_eq!(edited_ids(&telegram_api), [100, 101]);
        // The partial-failure report is deleted once a report fully succeeds.
        assert_eq!(deleted_ids(&telegram_api), [100]);
    }

    #[tokio::test]
    async fn the_feed_delivers_channel_messages_until_cancelled() {
        let telegram_api = telegram_api(false).await;
        let (notifier, notify_rx) = Notifier::channel(4);
        let cancel = CancellationToken::new();
        let serving = tokio::spawn(feed(&telegram_api).run(notify_rx, cancel.clone()));

        notifier.send(disconnected("test-device"));
        while telegram_api.requests_to(SEND_MESSAGE).is_empty() {
            sleep(Duration::from_millis(5)).await;
        }
        cancel.cancel();
        timeout(PATIENCE, serving).await.unwrap().unwrap();

        assert_eq!(sent_texts(&telegram_api, SEND_MESSAGE).len(), 1);
    }
}
