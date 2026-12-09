use crate::context::AppContext;
use crate::notify::events::Notifier;
use std::sync::Arc;
use teloxide::types::ChatId;

/// Shared runtime context held by every command handler.
pub struct BotState {
    pub allowed_chat_id: ChatId,
    pub app: Arc<AppContext>,
    /// Lets command handlers hand their results to the chat feed, which
    /// replaces the command's start message with them.
    pub notifier: Notifier,
}
