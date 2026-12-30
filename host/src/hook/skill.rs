//! The skill file of an agent, by which `/lemon` and `$lemon` exist (docs/desktop.md section 2.4).
use super::{event, files};
use crate::transcript::Env;
use std::{
    borrow::Cow,
    fs, io,
    path::{Path, PathBuf},
};

/// The text every conversation that called LEMON gets (section 5.4).
pub const GUIDE: &str = include_str!("../../../texts/guide.md");
const SKILL: &str = include_str!("../../../texts/skill.md");
const SKILL_CURSOR: &str = include_str!("../../../texts/skill-cursor.md");
/// The program of the app's own hooks, in every form of its path.
const PROGRAM: &str = "lemonade-host";
/// Where the guide goes in a text for Cursor, whose hooks cannot add one.
pub const PLACE: &str = "{guide}";

/// The settings folder of the agent. `None` when it cannot be told.
fn folder(agent: &str) -> Option<PathBuf> {
    let env = Env::current();
    let folder = match agent {
        event::CLAUDE => env.claude_dir,
        event::CODEX => env.codex_home,
        _ => env.home.join(".cursor"),
    };
    folder.is_absolute().then_some(folder)
}

fn text(agent: &str) -> Cow<'static, str> {
    if agent == event::CURSOR {
        SKILL_CURSOR.replace(PLACE, GUIDE).into()
    } else {
        SKILL.into()
    }
}

fn place(agent: &str) -> Option<PathBuf> {
    Some(folder(agent)?.join("skills").join("lemon").join("SKILL.md"))
}

/// Whether the skill file is a text of the app, byte for byte.
pub fn is_ours(agent: &str) -> bool {
    place(agent)
        .and_then(|path| fs::read(path).ok())
        .is_some_and(|bytes| bytes == text(agent).as_bytes())
}

/// Writes the skill file again when the app is connected and somebody took the file away. A file
/// that is there stays, whoever wrote it.
pub fn restore(agent: &str) -> bool {
    let Some(path) = place(agent) else {
        return false;
    };
    let gone =
        fs::symlink_metadata(&path).is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
    gone && folder(agent).is_some_and(|folder| is_connected(agent, &folder))
        && files::create(&path, &text(agent)).is_ok()
}

/// Whether the agent's settings still name the hook of the app (section 4.1). That this hook runs does
/// not say so: an agent goes on with the hooks it read at its start.
fn is_connected(agent: &str, folder: &Path) -> bool {
    let hooks = match agent {
        event::CLAUDE => "settings.json",
        _ => "hooks.json",
    };
    fs::read_to_string(folder.join(hooks)).is_ok_and(|text| text.contains(PROGRAM))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guide_leaves_room_for_a_plan_and_names_what_it_must() {
        assert!(GUIDE.chars().count() < 5000, "a plan stands beside it");
        for word in [
            "get_plan",
            "set_plan",
            "report_progress",
            "ask_decision",
            "note_assumption",
            "typed by the person",
            "from 1 (small) to 5 (large)",
            "estimated end",
            "person's language",
            "it begins now",
        ] {
            assert!(GUIDE.contains(word), "{word}");
        }
        assert!(!GUIDE.contains(PLACE));
    }

    #[test]
    fn the_texts_for_cursor_hold_the_guide_once() {
        assert_eq!(text(event::CURSOR).matches(GUIDE).count(), 1);
        assert!(!text(event::CURSOR).contains(PLACE));
        assert!(!text(event::CODEX).contains(PLACE));
        assert_eq!(text(event::CLAUDE), text(event::CODEX));
    }
}
