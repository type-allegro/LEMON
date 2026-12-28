//! Integration tests of Transcript readers, import and Codex attach (docs/extension.md section 11).
//! Synthetic data and committed fixtures only; HOME, CODEX_HOME and the Claude folder are
//! temporary folders handed to the host's `Env`, never the real ones.
mod attach;
mod called;
mod claude_merge;
mod cursor_anew;
mod cursor_merge;
mod cursor_reply;
mod cursor_turns;
mod edit_then_check;
mod import;
mod late;
mod long;
mod new_rollouts;
mod opening;
mod own_lines;
mod reply;
mod steps;
mod stopped;
mod subagents;
mod support;
mod tail;
mod told_edits;
mod turn_end;
mod versions;
