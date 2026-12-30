//! How LEMON reaches a conversation (docs/inside.md section 3), told from what the engine knows of its
//! session: the screens say it before the person sends, and `session.send`, `session.pause` and
//! `session.stop` then do it.
use super::model::{Hold, Reach, ReachBy, ReachSend};
use crate::{
    api::ApiError,
    session::{SessionBrief, refusal},
};
use serde_json::Value;
use std::path::PathBuf;

/// `session` is `None` for a call whose session the engine does not have, and `over` says that it
/// worked for a Run that has ended.
pub fn reach(session: Option<&SessionBrief>, over: bool, now: i64) -> Reach {
    let Some(brief) = session else {
        return never(refusal::unknown());
    };
    let state = brief.led().then(|| process(brief, "state")).flatten();
    let by = match brief.control.as_deref() {
        Some("driven") => ReachBy::Lemon,
        Some("attached") => ReachBy::Daemon,
        _ => ReachBy::None,
    };
    let said = match (by, brief.actor.as_str()) {
        _ if over => never(refusal::work_over()),
        (ReachBy::Daemon, _) => sends(ReachSend::Now),
        // One whose program has ended is opened again.
        (ReachBy::Lemon, _) if matches!(state, None | Some("ended" | "failed" | "interrupted")) => {
            sends(ReachSend::Takes)
        }
        (ReachBy::Lemon, _) => sends(ReachSend::Now),
        (_, "claude-code" | "codex") if brief.turn_over(now) => sends(ReachSend::Takes),
        (_, "claude-code" | "codex") => sends(ReachSend::Turn),
        (_, "cursor") => never(refusal::cursor()),
        _ => never(refusal::no_messages()),
    };
    let hold = match (brief.hold.as_deref(), state) {
        (Some("pause"), _) | (_, Some("pausing" | "paused")) => Some(Hold::Pause),
        (Some("stop"), _) | (_, Some("stopping")) => Some(Hold::Stop),
        _ => None,
    };
    Reach { by, hold, ..said }
}

/// What the files beside the store add: a hook of LEMON runs before each tool call (`holds`), and LEMON
/// opens no conversation again whose folder is gone.
pub fn beside(reach: Reach, brief: &SessionBrief, holds: bool) -> Reach {
    let by = match reach.by {
        ReachBy::None if holds => ReachBy::Hooks,
        by => by,
    };
    if matches!(reach.send, ReachSend::Takes | ReachSend::Turn) {
        let folder = process(brief, "cwd").map_or_else(|| brief.cwd.clone(), PathBuf::from);
        if !folder.is_dir() {
            return Reach {
                by,
                hold: reach.hold,
                ..never(refusal::no_folder(&folder))
            };
        }
    }
    Reach { by, ..reach }
}

fn process<'a>(brief: &'a SessionBrief, member: &str) -> Option<&'a str> {
    brief.process.as_ref()?.get(member).and_then(Value::as_str)
}

fn sends(send: ReachSend) -> Reach {
    Reach {
        by: ReachBy::None,
        send,
        why: None,
        hold: None,
    }
}

/// With the sentence of the engine.
fn never(refused: ApiError) -> Reach {
    Reach {
        why: refused.coded.map(|said| *said),
        ..sends(ReachSend::Never)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::ENDED_AFTER;
    use serde_json::json;

    const NOW: i64 = 100 * ENDED_AFTER;

    /// A session in a folder that is there.
    fn session(actor: &str, state: &str) -> SessionBrief {
        SessionBrief {
            id: 1,
            workspace: "w-1".to_owned(),
            root: std::env::temp_dir(),
            cwd: std::env::temp_dir(),
            actor: actor.to_owned(),
            agent_session: Some("c-1".to_owned()),
            control: Some("observed".to_owned()),
            process: None,
            state: state.to_owned(),
            updated: NOW,
            hooked: false,
            hooks_missing: false,
            hold: None,
        }
    }

    /// One whose process LEMON or the daemon tells.
    fn led(control: &str, state: &str) -> SessionBrief {
        SessionBrief {
            control: Some(control.to_owned()),
            process: Some(json!({ "state": state, "cwd": std::env::temp_dir() })),
            ..session("codex", "running")
        }
    }

    /// `by`, `send`, the code of `why` and `hold`, as they go over the wire.
    fn is(reach: &Reach, by: &str, send: &str, why: Option<&str>, hold: Option<&str>) {
        let said = serde_json::to_value(reach).unwrap();
        assert_eq!(
            json!([said["by"], said["send"], said["why"]["code"], said["hold"]]),
            json!([by, send, why, hold])
        );
    }

    fn of(brief: &SessionBrief, holds: bool) -> Reach {
        beside(reach(Some(brief), false, NOW), brief, holds)
    }

    #[test]
    fn what_lemon_runs_takes_a_message_at_once() {
        for state in ["starting", "running", "waiting", "idle"] {
            is(
                &of(&led("driven", state), false),
                "lemon",
                "now",
                None,
                None,
            );
        }
        for (state, hold) in [
            ("pausing", "pause"),
            ("paused", "pause"),
            ("stopping", "stop"),
        ] {
            let reach = of(&led("driven", state), false);
            is(&reach, "lemon", "now", None, Some(hold));
        }
        for state in ["ended", "failed", "interrupted"] {
            is(
                &of(&led("driven", state), true),
                "lemon",
                "takes",
                None,
                None,
            );
        }
    }

    #[test]
    fn an_agent_of_a_run_that_is_over_takes_none() {
        let brief = led("driven", "ended");
        let reach = beside(reach(Some(&brief), true, NOW), &brief, false);
        is(&reach, "lemon", "never", Some("run.refused.ended"), None);
    }

    #[test]
    fn the_daemon_takes_a_message_at_once() {
        for state in ["running", "waiting", "idle"] {
            is(
                &of(&led("attached", state), false),
                "daemon",
                "now",
                None,
                None,
            );
        }
        let paused = of(&led("attached", "paused"), false);
        is(&paused, "daemon", "now", None, Some("pause"));
        // It was held at its hooks before the daemon had it.
        let held = SessionBrief {
            hold: Some("pause".to_owned()),
            ..led("attached", "running")
        };
        is(&of(&held, true), "daemon", "now", None, Some("pause"));
    }

    #[test]
    fn a_turn_in_a_program_of_its_own_ends_first() {
        for actor in ["claude-code", "codex"] {
            is(
                &of(&session(actor, "running"), false),
                "none",
                "turn",
                None,
                None,
            );
        }
        for hold in ["pause", "stop"] {
            let held = SessionBrief {
                hold: Some(hold.to_owned()),
                ..session("claude-code", "running")
            };
            is(&of(&held, true), "hooks", "turn", None, Some(hold));
        }
    }

    #[test]
    fn lemon_goes_on_with_a_conversation_at_rest() {
        for actor in ["claude-code", "codex"] {
            for state in ["idle", "ended"] {
                is(
                    &of(&session(actor, state), false),
                    "none",
                    "takes",
                    None,
                    None,
                );
            }
            let silent = SessionBrief {
                updated: NOW - ENDED_AFTER,
                ..session(actor, "running")
            };
            is(&of(&silent, false), "none", "takes", None, None);
        }
        is(
            &of(&session("claude-code", "idle"), true),
            "hooks",
            "takes",
            None,
            None,
        );
    }

    #[test]
    fn cursor_takes_none_whatever_it_does() {
        for (holds, by) in [(false, "none"), (true, "hooks")] {
            for state in ["running", "idle", "ended"] {
                let reach = of(&session("cursor", state), holds);
                is(&reach, by, "never", Some("session.refused.cursor"), None);
            }
        }
    }

    #[test]
    fn a_call_without_a_session_is_out_of_reach() {
        let reach = reach(None, false, NOW);
        is(
            &reach,
            "none",
            "never",
            Some("session.refused.unknown"),
            None,
        );
    }

    #[test]
    fn a_conversation_is_not_opened_again_without_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        for state in ["idle", "running"] {
            let brief = SessionBrief {
                cwd: gone.clone(),
                ..session("claude-code", state)
            };
            let reach = of(&brief, true);
            is(
                &reach,
                "hooks",
                "never",
                Some("session.refused.noFolder"),
                None,
            );
        }
        // LEMON opens one that it ran where it ran.
        let ran = |state| SessionBrief {
            process: Some(json!({ "state": state, "cwd": gone })),
            ..led("driven", state)
        };
        let reach = of(&ran("ended"), false);
        is(
            &reach,
            "lemon",
            "never",
            Some("session.refused.noFolder"),
            None,
        );
        is(&of(&ran("running"), false), "lemon", "now", None, None);
    }
}
