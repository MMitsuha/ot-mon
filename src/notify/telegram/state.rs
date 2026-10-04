use crate::context::AppContext;
use std::sync::Arc;
use teloxide::types::ChatId;

/// Shared runtime context held by every command handler.
pub struct BotState {
    pub allowed_chat_id: ChatId,
    pub app: Arc<AppContext>,
}
