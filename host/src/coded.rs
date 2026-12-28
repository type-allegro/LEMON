//! Host sentences the UI shows, as `{ code, args, text }` (docs/extension.md sections 6.13 and
//! 22.1). `text` is the English sentence; the app shows the entry of `code` in `ui/l10n/host.json` in
//! the person's language with `args` filled in, and `text` when it has none.
//!
//! Every such sentence is built with `Coded::new` or the `coded!` macro, whose first argument is
//! the code as a string literal, so that `scripts/check-l10n.mjs` finds each code and requires its
//! entry in `ui/l10n/host.json`, in English and in Korean. Codes match
//! `^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$`.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Coded {
    pub code: String,
    pub args: Value,
    pub text: String,
}

impl Coded {
    pub fn new(code: &'static str, args: Value, text: impl Into<String>) -> Coded {
        Coded {
            code: code.to_owned(),
            args,
            text: text.into(),
        }
    }
}

/// A coded sentence: the code (a string literal), its arguments and the English text, for
/// example the code `session.paused` with the argument `tool` and the text "Codex is paused.".
#[macro_export]
macro_rules! coded {
    ($code:literal, $args:expr, $text:expr) => {
        $crate::coded::Coded::new($code, $args, $text)
    };
}

/// The English text of a count: `1 file`, `3 files`, `0 files`. Every count the host writes in
/// an English sentence takes the singular noun for exactly one (docs/extension.md section 4.8);
/// the catalogs say it with the `#one` and `#other` forms of the message format.
pub fn counted(count: i64, one: &str, other: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { other })
}

#[cfg(test)]
mod tests {
    use super::counted;

    #[test]
    fn a_count_takes_the_singular_for_one_only() {
        assert_eq!(counted(1, "file", "files"), "1 file");
        assert_eq!(counted(0, "file", "files"), "0 files");
        assert_eq!(counted(2, "entry", "entries"), "2 entries");
        assert_eq!(counted(-1, "line", "lines"), "-1 lines");
    }
}
