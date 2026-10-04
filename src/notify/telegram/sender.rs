use crate::notify::events::NotifyMessage;
use crate::notify::messages;
use teloxide::prelude::*;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

/// Pump loop: pull notifications from the channel and forward to Telegram.
pub async fn run(
    bot: Bot,
    chat_id: ChatId,
    mut notify_rx: mpsc::Receiver<NotifyMessage>,
    cancel: CancellationToken,
) {
    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            msg = notify_rx.recv() => {
                let Some(msg) = msg else { break };
                super::send_html(&bot, chat_id, messages::render(&msg)).await;
            }
        }
    }
}
