use crate::api::probe::NoPublicIp;
use crate::error::OtMonError;
use crate::monitor::relogin::ReloginSummary;
use std::time::Duration;
use teloxide::types::MessageId;
use tokio::sync::mpsc;

/// Cross-module notification events. Produced by poller/scheduler and by the
/// command handlers, consumed by the Telegram bot's feed.
pub enum NotifyMessage {
    LineDisconnected {
        device_name: String,
        lines: Vec<DisconnectedLine>,
        /// Set when the device is in cooldown, so the lines are not relogged:
        /// the time left before its automatic relogins resume.
        cooldown_remaining: Option<Duration>,
    },
    ReloginComplete {
        summary: ReloginSummary,
    },
    /// A manual relogin from `/relogin` or `/reloginall` finished. The feed
    /// replaces the command's start message with the result; `start` is that
    /// message, when it was sent.
    ManualReloginComplete {
        summaries: Vec<ReloginSummary>,
        start: Option<MessageId>,
    },
    DailyReloginStart,
    DailyReloginComplete {
        summaries: Vec<ReloginSummary>,
    },
    /// Emitted once when a device transitions from reachable to unreachable.
    DeviceUnreachable {
        device_name: String,
        error: OtMonError,
    },
    /// Emitted once when a device transitions from unreachable back to reachable.
    DeviceRecovered {
        device_name: String,
        outage: Duration,
    },
}

/// A line that should be replaced: offline past its threshold, or connected
/// but confirmed by the outbound probe to have no public IP.
pub struct DisconnectedLine {
    pub key: String,
    pub macaddr: String,
    pub ipaddr: String,
    pub status: String,
    pub consecutive_disconnects: u32,
    /// Set when an outbound probe found this connected line without a public
    /// IP. `None` for a line that is simply offline.
    pub probe_failure: Option<NoPublicIp>,
}

/// Sending half of the notification channel. Delivery is best effort: if the
/// Telegram task has stopped, monitoring carries on without it.
#[derive(Clone)]
pub struct Notifier(mpsc::Sender<NotifyMessage>);

impl Notifier {
    pub fn channel(capacity: usize) -> (Self, mpsc::Receiver<NotifyMessage>) {
        let (sender, receiver) = mpsc::channel(capacity);
        (Self(sender), receiver)
    }

    pub async fn send(&self, message: NotifyMessage) {
        let _ = self.0.send(message).await;
    }
}
