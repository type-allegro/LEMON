//! Before a tool call of Claude Code (docs/desktop.md section 4.4): the pause and the stop of the person
//! hold here (docs/inside.md section 3). It records nothing and asks no host.
use super::event::Event;
use crate::{app::callfile, journal::answer};
use serde_json::json;
use std::path::Path;

/// The denial while the person holds the conversation, else nothing. That this hook ran says that a
/// pause holds in the conversation.
pub fn before(root: &Path, event: &Event) -> Option<String> {
    let _ = callfile::set_holds(root, event.agent, &event.conversation);
    let payload = json!({ "session_id": event.conversation });
    answer(root, event.agent, &payload).map(|(denial, _)| denial + "\n")
}
