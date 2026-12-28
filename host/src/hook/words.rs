//! The words that call LEMON (docs/desktop.md section 5.1).
use std::ops::Range;

/// The command without its sign.
pub const NAME: &str = "lemon";
const APP: &str = "app";

/// What stands behind the command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Word {
    App,
    /// Nothing.
    Alone,
    /// Another word, or the command is not there at all.
    Other,
}

/// The first word of a command's arguments.
pub fn first(args: &str) -> Word {
    match args.split_whitespace().next() {
        None => Word::Alone,
        Some(word) if word.eq_ignore_ascii_case(APP) => Word::App,
        Some(_) => Word::Other,
    }
}

/// What a prompt says behind `<sign>lemon`, which may stand anywhere as a word of its own, also in
/// the link form `[<sign>lemon](…)`. White space alone ends a word: a command in quotation marks is
/// spoken about, not given. Of several commands one with `app` counts.
pub fn typed(prompt: &str, sign: char) -> Word {
    let mut found = Word::Other;
    for (_, word) in commands(prompt, sign) {
        match word {
            Word::App => return Word::App,
            Word::Alone => found = Word::Alone,
            Word::Other => {}
        }
    }
    found
}

/// What a prompt asks for beside calling LEMON: its words without the call it begins or ends with
/// (section 6.3). `None` when it does nothing but call.
pub fn beside<'p>(prompt: &'p str, agent: &str) -> Option<&'p str> {
    let sign = sign_of(agent);
    let mut text = prompt.trim();
    if let Some((at, word)) = commands(text, sign).next()
        && word != Word::Other
        && at.start == 0
    {
        text = text[at.end..].trim_start();
    }
    if let Some((at, word)) = commands(text, sign).last()
        && word != Word::Other
        && at.end == text.len()
    {
        text = text[..at.start].trim_end();
    }
    (!text.is_empty()).then_some(text)
}

/// The sign an agent's commands begin with.
pub fn sign_of(agent: &str) -> char {
    if agent == "codex" { '$' } else { '/' }
}

/// Each command of LEMON in a prompt: where it stands, with the word `app` when that follows, and
/// what stands behind it.
fn commands(prompt: &str, sign: char) -> impl Iterator<Item = (Range<usize>, Word)> {
    let mut before = ' ';
    prompt.char_indices().filter_map(move |(at, c)| {
        let begins = before.is_whitespace();
        before = c;
        if !begins || (c != sign && c != '[') {
            return None;
        }
        let rest = behind(&prompt[at..], sign)?;
        if !rest.chars().next().is_none_or(char::is_whitespace) {
            return None;
        }
        let word = first(rest);
        let mut end = prompt.len() - rest.len();
        if word == Word::App {
            end = prompt.len() - rest.trim_start().len() + APP.len();
        }
        Some((at..end, word))
    })
}

/// What follows the command `text` begins with, in either form.
fn behind(text: &str, sign: char) -> Option<&str> {
    let Some(link) = text.strip_prefix('[') else {
        return text.strip_prefix(sign)?.strip_prefix(NAME);
    };
    let target = link
        .strip_prefix(sign)?
        .strip_prefix(NAME)?
        .strip_prefix("](")?;
    // The path of a link can hold brackets of its own.
    let mut open = 1;
    for (at, c) in target.char_indices() {
        match c {
            '\n' => return None,
            '(' => open += 1,
            ')' => open -= 1,
            _ => {}
        }
        if open == 0 {
            return Some(&target[at + 1..]);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_word_decides_without_regard_to_case() {
        for (args, word) in [
            ("app", Word::App),
            ("APP go", Word::App),
            (" \n App\tgo", Word::App),
            ("", Word::Alone),
            ("  ", Word::Alone),
            ("vscode", Word::Other),
            ("apps", Word::Other),
            ("app, go", Word::Other),
            ("앱", Word::Other),
        ] {
            assert_eq!(first(args), word, "{args:?}");
        }
    }

    #[test]
    fn a_command_counts_anywhere_as_a_word_of_its_own() {
        for (prompt, word) in [
            ("$lemon app", Word::App),
            ("날짜를 읽어줘 $lemon app", Word::App),
            ("a\u{3000}$lemon\u{3000}app", Word::App),
            ("$lemon", Word::Alone),
            ("go on\n$lemon\n", Word::Alone),
            ("$lemon and later $lemon app", Word::App),
            ("$lemon vscode or $lemon", Word::Alone),
            ("$$lemon app", Word::Other),
            ("$lemon-app", Word::Other),
            ("$LEMON app", Word::Other),
            ("lemon app", Word::Other),
            ("\"$lemon app\"", Word::Other),
            ("", Word::Other),
        ] {
            assert_eq!(typed(prompt, '$'), word, "{prompt:?}");
        }
        assert_eq!(typed("/lemon app", '/'), Word::App);
        assert_eq!(typed("/lemon app", '$'), Word::Other);
    }

    #[test]
    fn an_instruction_is_what_is_said_beside_the_call() {
        for (prompt, text) in [
            ("$lemon app Build a cart", Some("Build a cart")),
            (
                " $lemon  APP\nBuild a cart\nwith tests ",
                Some("Build a cart\nwith tests"),
            ),
            (
                "[$lemon](/a (1)/SKILL.md) app 날짜를 읽어줘",
                Some("날짜를 읽어줘"),
            ),
            ("날짜를 읽어줘 $lemon app", Some("날짜를 읽어줘")),
            ("$lemon app Fix it $lemon app", Some("Fix it")),
            // Spoken about, or another word: all of it is the instruction.
            ("What does $lemon app do?", Some("What does $lemon app do?")),
            ("$lemon vscode go", Some("$lemon vscode go")),
            ("/lemon app go", Some("/lemon app go")),
            ("Go on", Some("Go on")),
            ("$lemon app", None),
            ("$lemon", None),
            (" [$lemon](/a) app ", None),
            ("", None),
        ] {
            assert_eq!(beside(prompt, "codex"), text, "{prompt:?}");
        }
        assert_eq!(beside("/lemon app go", "claude-code"), Some("go"));
        assert_eq!(beside("/lemon app", "cursor"), None);
    }

    #[test]
    fn a_link_counts_with_the_word_behind_it() {
        for (prompt, word) in [
            ("[$lemon](/a b/SKILL.md) app", Word::App),
            ("[$lemon](/a (1)/SKILL.md) app", Word::App),
            ("[$lemon](/가/SKILL.md)", Word::Alone),
            ("[$lemon](x)app", Word::Other),
            ("[$lemon](x app", Word::Other),
            ("[$lemon](x\n) app", Word::Other),
            ("[$lemon] app", Word::Other),
            ("[$lemons](x) app", Word::Other),
            ("![$lemon](x) app", Word::Other),
        ] {
            assert_eq!(typed(prompt, '$'), word, "{prompt:?}");
        }
    }
}
