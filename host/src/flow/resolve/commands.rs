//! The commands of a `package.json` script, as far as an entry point needs them (docs/extension.md
//! section 12.4): the words of each and the folder it runs in. They are read and never run.
use crate::flow::files::join_relative;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Command {
    /// The folder it runs in, from the top of the workspace: the package's, or where a `cd` before
    /// it leads. `None` when that is outside the workspace or computed.
    pub dir: Option<String>,
    pub words: Vec<String>,
    /// Part of another command's words: `concurrently "tsc -w" "node server.js"`.
    pub nested: bool,
}

enum Piece {
    Command(Vec<String>),
    Open,
    Close,
}

/// Splits a script at its operators. A quoted text is one word, without its quotes.
fn pieces(script: &str) -> Vec<Piece> {
    fn end(word: &mut Option<String>, words: &mut Vec<String>) {
        words.extend(word.take());
    }
    let mut out = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut word: Option<String> = None;
    let mut quote: Option<char> = None;
    let mut chars = script.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) if c == q => quote = None,
            _ if c == '\\' && matches!(chars.peek(), Some('"' | '\'')) => {
                word.get_or_insert_default().extend(chars.next());
            }
            Some(_) => word.get_or_insert_default().push(c),
            None => match c {
                '"' | '\'' => {
                    quote = Some(c);
                    word.get_or_insert_default();
                }
                '&' | ';' | '|' | '\n' | '(' | ')' => {
                    end(&mut word, &mut words);
                    if !words.is_empty() {
                        out.push(Piece::Command(std::mem::take(&mut words)));
                    }
                    match c {
                        '(' => out.push(Piece::Open),
                        ')' => out.push(Piece::Close),
                        _ => {}
                    }
                }
                _ if c.is_whitespace() => end(&mut word, &mut words),
                _ => word.get_or_insert_default().push(c),
            },
        }
    }
    end(&mut word, &mut words);
    if !words.is_empty() {
        out.push(Piece::Command(words));
    }
    out
}

fn read(mut dir: Option<String>, script: &str, depth: u32, out: &mut Vec<Command>) {
    let mut outer = Vec::new();
    for piece in pieces(script) {
        let words = match piece {
            Piece::Command(words) => words,
            Piece::Open => {
                outer.push(dir.clone());
                continue;
            }
            Piece::Close => {
                dir = outer.pop().unwrap_or(dir);
                continue;
            }
        };
        if words[0] == "cd" {
            dir = dir
                .zip(words.get(1).filter(|to| is_plain(to)))
                .and_then(|(dir, to)| join_relative(&dir, to));
            continue;
        }
        if depth < 3 {
            for word in words.iter().filter(|w| w.contains(char::is_whitespace)) {
                read(dir.clone(), word, depth + 1, out);
            }
        }
        out.push(Command {
            dir: dir.clone(),
            words,
            nested: depth > 0,
        });
    }
}

/// The commands of a script of the package in `dir`.
pub fn commands(dir: &str, script: &str) -> Vec<Command> {
    let mut out = Vec::new();
    read(Some(dir.to_owned()), script, 0, &mut out);
    out
}

/// Whether a word is a path below the folder the command runs in as it stands there: no variable,
/// no pattern, nothing absolute.
pub fn is_plain(word: &str) -> bool {
    !word.is_empty()
        && !word.starts_with(['/', '~', '-'])
        && !word.contains([
            '$', '%', '`', '*', '?', '{', '}', '[', ']', '<', '>', '=', ',', ':', '\\', '"', '\'',
            ' ',
        ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(script: &str) -> Vec<String> {
        commands("web", script)
            .into_iter()
            .map(|c| {
                format!(
                    "{}{}: {}",
                    if c.nested { "+" } else { "" },
                    c.dir.as_deref().unwrap_or("?"),
                    c.words.join("|")
                )
            })
            .collect()
    }

    #[test]
    fn words_quotes_operators_and_folders() {
        assert_eq!(
            table("rm -rf dist && A=1 tsup 'src/*.ts' -d \"my out\"; node dist/a.js | cat"),
            [
                "web: rm|-rf|dist",
                "web: A=1|tsup|src/*.ts|-d|my out",
                "web: node|dist/a.js",
                "web: cat",
            ]
            .into_iter()
            // A quoted text with a space may be a command of its own.
            .flat_map(|line| match line.contains("my out") {
                true => vec!["+web: my|out", line],
                false => vec![line],
            })
            .collect::<Vec<_>>()
        );
        assert_eq!(
            table("concurrently \"tsc -w\" \"cd ../api && node a.js\" && node b.js"),
            [
                "+web: tsc|-w",
                "+api: node|a.js",
                "web: concurrently|tsc -w|cd ../api && node a.js",
                "web: node|b.js",
            ]
        );
        assert_eq!(
            table("(cd app && tsc) && node a.js; cd ../.. && node b.js; cd x; node c.js"),
            [
                "web/app: tsc",
                "web: node|a.js",
                "?: node|b.js",
                "?: node|c.js"
            ]
        );
        assert_eq!(table("cd $DIR && node a.js"), ["?: node|a.js"]);
        assert!(table(" && ; ").is_empty());
    }

    #[test]
    fn plain_paths() {
        for word in ["dist/a.js", "./a.mjs", "../b/c.js", ".husky/x.mjs"] {
            assert!(is_plain(word), "{word}");
        }
        for word in [
            "",
            "$X/a.js",
            "/a.js",
            "-r",
            "a/*.js",
            "run('a.js')",
            "C:\\a.js",
        ] {
            assert!(!is_plain(word), "{word}");
        }
    }
}
