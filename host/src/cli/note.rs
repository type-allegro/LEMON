//! `lemonade-host note --key <k> --value <v> [--why <w>] [--paths <p>,…]` (docs/extension.md
//! section 5.9). It checks its arguments and says what it noted; it writes nothing. The host
//! reads the agent's command event and records the assumption (`journal/note.rs`).
use lemonade_host::journal::{NOTE_USAGE, note_confirmation, parse_note};
use std::{ffi::OsString, io::Write};

/// Exit code for arguments that are not valid.
const BAD_ARGUMENTS: i32 = 2;

pub fn note(args: impl Iterator<Item = OsString>) -> i32 {
    let args: Option<Vec<String>> = args.map(|arg| arg.into_string().ok()).collect();
    match args.as_deref().and_then(parse_note) {
        Some(note) => {
            let _ = writeln!(std::io::stdout(), "{}", note_confirmation(&note));
            0
        }
        None => {
            let _ = writeln!(std::io::stderr(), "{NOTE_USAGE}");
            BAD_ARGUMENTS
        }
    }
}
