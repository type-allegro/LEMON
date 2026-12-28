//! Codex questions (docs/extension.md sections 7.3 and 10.3): `item/tool/requestUserInput` and an
//! `mcpServer/elicitation/request` that is not a tool call become questions of LEMON, for driven
//! Codex sessions (the stand-in Codex) and for sessions attached to the shared daemon (the
//! stand-in daemon), and the person's answer goes back in the shape of the request.
#[path = "../session/support.rs"]
mod support;

mod aside;
mod codex;
mod codex_daemon;
mod scene;
mod waiting;
