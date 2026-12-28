//! What the default rule for read-only commands lets through (docs/extension.md section 8.4). LEMON
//! reads the command line itself: the `commandActions` of Codex are a summary for a person that leaves
//! parts of the line out (`ls | xargs rm` is `listFiles`), so they never decide alone.
//!
//! The reader knows a small part of what a POSIX shell does. A line with anything else in it is not
//! read-only, and the person is asked.
use super::rules::{SHELLS, harmless, shell_script, system_wrapped};
use std::{iter::Peekable, str::Chars};

/// One word of a command, with its quotes undone.
#[derive(Debug, Default)]
struct Word {
    text: String,
    /// The shell puts file names in its place, and a file name can start with a dash.
    open: bool,
}

/// Does a command line only read?
pub fn line(line: &str) -> bool {
    script(line, 0)
}

/// Does a command only read, whichever shell runs it?
pub fn only(command: &str) -> bool {
    line(command) || powershell(command)
}

/// The one command of a Claude Code request, `words` as the rules read it. Claude Code runs most
/// reads without asking, so the list is short.
pub fn one(words: &[String], whole: &str) -> bool {
    let known = match words.first().map(String::as_str) {
        Some(
            "cat" | "du" | "file" | "find" | "grep" | "head" | "ls" | "pwd" | "rg" | "stat"
            | "tail" | "tree" | "wc" | "which",
        ) => true,
        Some("git") => matches!(
            words.get(1).map(String::as_str),
            Some("diff" | "log" | "show" | "status")
        ),
        _ => false,
    };
    known && line(whole)
}

/// The same for a program and its arguments, which no shell reads.
pub fn argv(argv: &[String]) -> bool {
    let words: Vec<Word> = argv
        .iter()
        .map(|text| Word {
            text: text.clone(),
            open: false,
        })
        .collect();
    reads(&words, false, 0)
}

fn script(line: &str, depth: usize) -> bool {
    let Some(commands) = commands(line) else {
        return false;
    };
    let mut moved = false;
    !commands.is_empty()
        && commands.iter().all(|words| {
            let only = reads(words, moved, depth);
            moved |= words[0].text == "cd";
            only
        })
}

/// The commands of a line in their order, joined by `|`, `&&`, `||`, `;` and line breaks. `None` for
/// anything a shell could read in another way than this does.
fn commands(line: &str) -> Option<Vec<Vec<Word>>> {
    let mut all: Vec<Vec<Word>> = Vec::new();
    let mut words: Vec<Word> = Vec::new();
    let mut word: Option<Word> = None;
    // `|`, `&&` and `||` need a command after them.
    let mut owed = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ' ' | '\t' => words.extend(word.take()),
            '\n' | ';' | '|' | '&' => {
                words.extend(word.take());
                let twice = matches!(c, '|' | '&') && chars.next_if_eq(&c).is_some();
                if c == '&' && !twice || c == '|' && chars.peek() == Some(&'&') {
                    return None;
                }
                if words.is_empty() {
                    if c == '\n' {
                        continue;
                    }
                    return None;
                }
                all.push(std::mem::take(&mut words));
                owed = matches!(c, '|' | '&');
            }
            '\'' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '\'' => break,
                        c => word.text.push(c),
                    }
                }
            }
            '"' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '"' => break,
                        '`' => return None,
                        '\\' => match chars.next()? {
                            '\n' => {}
                            c => {
                                if !matches!(c, '"' | '\\' | '$' | '`') {
                                    word.text.push('\\');
                                }
                                word.text.push(c);
                            }
                        },
                        '$' => dollar(&mut chars, &mut word.text, true)?,
                        c => word.text.push(c),
                    }
                }
            }
            '\\' => match chars.next()? {
                '\n' => {}
                c => word.get_or_insert_default().text.push(c),
            },
            '$' => dollar(&mut chars, &mut word.get_or_insert_default().text, false)?,
            '`' | '(' | ')' | '<' | '>' => return None,
            '#' | '=' if word.is_none() => return None,
            '~' if word.is_none()
                && !chars
                    .peek()
                    .is_none_or(|c| matches!(c, '/' | ' ' | '\t' | '\n')) =>
            {
                return None;
            }
            '{' if !(word.as_ref().is_some_and(|w| w.text.ends_with('@')) && reference(&chars)) => {
                return None;
            }
            '*' | '?' | '[' | '^' => {
                let word = word.get_or_insert_default();
                if word.text.is_empty() {
                    word.open = true;
                } else if c != '^' && word.text.starts_with('-') {
                    return None;
                }
                word.text.push(c);
            }
            c if c.is_control() || c.is_whitespace() => return None,
            c => word.get_or_insert_default().text.push(c),
        }
    }
    words.extend(word);
    if !words.is_empty() {
        all.push(words);
    } else if owed {
        return None;
    }
    Some(all)
}

/// What follows a `$`: the home folder (`$HOME`, `${HOME}`) before a slash or the end of the word, or
/// nothing that a shell expands, as at the end of a pattern (`"foo$"`).
fn dollar(chars: &mut Peekable<Chars<'_>>, text: &mut String, quoted: bool) -> Option<()> {
    let mut ahead = chars.clone();
    let braces = ahead.next_if_eq(&'{').is_some();
    let mut name = String::new();
    while let Some(c) = ahead.next_if(|c| c.is_ascii_alphanumeric() || *c == '_') {
        name.push(c);
    }
    if name == "HOME" && (!braces || ahead.next_if_eq(&'}').is_some()) {
        let ends = ahead
            .peek()
            .is_none_or(|c| matches!(c, '/' | '"' | ' ' | '\t' | '\n' | ';' | '|' | '&'));
        *chars = ahead;
        text.push_str("$HOME");
        return ends.then_some(());
    }
    let itself = !braces
        && name.is_empty()
        && ahead.peek().is_none_or(|c| {
            if quoted {
                matches!(c, '"' | ' ' | '|' | ')' | '\\' | '/' | '.' | ',')
            } else {
                matches!(c, ' ' | '\t' | '\n' | ';' | '|' | '&')
            }
        });
    text.push('$');
    itself.then_some(())
}

/// The braces of git's `@{u}` and `HEAD@{1}`, the only ones a shell leaves as they are.
fn reference(rest: &Peekable<Chars<'_>>) -> bool {
    rest.clone()
        .find(|c| !(c.is_ascii_alphanumeric() || *c == '-'))
        == Some('}')
}

/// Does one command only read? A program is here with the options that make it write a file or run
/// another program left out; one that is not here is asked about.
fn reads(words: &[Word], moved: bool, depth: usize) -> bool {
    let from = words.iter().take_while(|w| harmless(&w.text)).count();
    let Some((name, rest)) = words[from..].split_first() else {
        return false;
    };
    if name.open {
        return false;
    }
    let all: Vec<String> = words[from..].iter().map(|w| w.text.clone()).collect();
    if let Some(inside) = shell_script(&all) {
        return depth < 2 && shell(&all, inside, depth);
    }
    let args: Vec<&str> = rest.iter().map(|w| w.text.as_str()).collect();
    if cfg!(windows)
        && args
            .iter()
            .any(|a| a.starts_with("//") || a.starts_with("\\\\"))
    {
        // The share of another computer.
        return false;
    }
    let long = |starts: &[&str]| args.iter().any(|a| starts.iter().any(|s| a.starts_with(s)));
    let short = |letters: &str| {
        args.iter().any(|a| {
            a.starts_with('-') && !a.starts_with("--") && a.contains(|c| letters.contains(c))
        })
    };
    match name.text.as_str() {
        // No option of these writes a file or runs a program.
        "cat" | "cd" | "column" | "cut" | "du" | "echo" | "head" | "ls" | "nl" | "pwd" | "stat"
        | "tail" | "tr" | "true" | "wc" | "which" => true,
        "printf" => !args.first().is_some_and(|a| a.starts_with('-')),
        // What a pattern finds could be one of the options below.
        _ if rest.iter().any(|w| w.open) => false,
        "egrep" | "fgrep" | "grep" => !long(&[
            "--config",
            "--filter",
            "--pager",
            "--save-config",
            "--view",
            "---",
        ]),
        "rg" => !args.contains(&"--pre") && !long(&["--pre=", "--hostname-bin"]),
        "find" => !long(&["-delete", "-exec", "-fls", "-fprint", "-ok", "-rm"]),
        "fd" | "fdfind" => !short("xX") && !long(&["--exec"]),
        "tree" => !short("oR") && !long(&["--output"]),
        "file" => !short("C") && !long(&["--c"]),
        "sort" => args.iter().all(|a| sort_option(a)),
        // The second name is the file it writes.
        "uniq" => {
            let names = args.iter().filter(|a| **a == "-" || !a.starts_with('-'));
            !args.contains(&"--") && names.count() < 2
        }
        "sed" => sed(&args),
        // A folder of the project can hold a repository whose settings run a program.
        "git" => !moved && git(&args),
        _ => false,
    }
}

/// The script a shell runs. `fish` has quotes of its own and an interactive shell other rules.
fn shell(all: &[String], inside: &str, depth: usize) -> bool {
    let name = all[0].rsplit(['/', '\\']).next().unwrap_or_default();
    if SHELLS.contains(&name) {
        return name != "fish"
            && matches!(all[1].as_str(), "-c" | "-lc")
            && system_wrapped(all).is_some()
            && script(inside, depth + 1);
    }
    let path = all[0].to_ascii_lowercase().replace('\\', "/");
    let installed = !path.contains(['/', ':'])
        || !path.contains("..")
            && path.split_once(':').is_some_and(|(_, path)| {
                path.starts_with("/windows/")
                    || path.starts_with("/program files/")
                    || path.starts_with("/users/")
                        && path.contains("/appdata/local/microsoft/windowsapps/")
            });
    installed && !path.contains("cmd") && powershell(inside)
}

/// One `Get-Content` of PowerShell with nothing in it but the letters of a path.
fn powershell(script: &str) -> bool {
    let first = script.trim_start().split(' ').next().unwrap_or_default();
    script
        .chars()
        .all(|c| c.is_alphanumeric() || " ./\\_:-'\"".contains(c))
        && !script.contains("\\\\")
        && !script.contains("//")
        && ["Get-Content", "gc", "cat", "type"]
            .iter()
            .any(|name| first.eq_ignore_ascii_case(name))
}

fn git(args: &[&str]) -> bool {
    let Some((command, rest)) = args.split_first() else {
        return false;
    };
    matches!(
        *command,
        "diff" | "grep" | "log" | "ls-files" | "show" | "status"
    ) && !rest.iter().any(|a| {
        ["--ext", "--op", "--ou"].iter().any(|o| a.starts_with(o))
            || *command == "grep" && a.starts_with('-') && !a.starts_with("--") && a.contains('O')
    })
}

/// `-o`, `-T` and the long options are not among these.
fn sort_option(arg: &str) -> bool {
    let Some(letters) = arg.strip_prefix('-').filter(|l| !l.is_empty()) else {
        return true;
    };
    letters
        .chars()
        .all(|c| c.is_ascii_digit() || ".,bcdfghikMmnRrsuVz".contains(c))
        || letters
            .strip_prefix('t')
            .is_some_and(|mark| mark.chars().count() < 2)
}

/// `sed` that prints lines (`-n '1,200p;$p'`) or replaces text in what it prints (`'s/a/b/g'`).
fn sed(args: &[&str]) -> bool {
    let mut scripts = Vec::new();
    let mut names = Vec::new();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match *arg {
            "-n" | "-E" | "-r" | "-nE" | "-En" | "-nr" => {}
            "-e" | "-ne" => match rest.next() {
                Some(script) => scripts.push(*script),
                None => return false,
            },
            a if a.starts_with('-') && a.len() > 1 => return false,
            a => names.push(a),
        }
    }
    if scripts.is_empty() {
        scripts.extend(names.first());
    }
    !scripts.is_empty() && scripts.iter().all(|script| sed_script(script))
}

fn sed_script(script: &str) -> bool {
    if let Some(rest) = script.strip_prefix('s') {
        let Some(mark) = rest.chars().next().filter(char::is_ascii_punctuation) else {
            return false;
        };
        let parts: Vec<&str> = rest[1..].split(mark).collect();
        return mark != '\\'
            && !rest.contains('\n')
            && !parts.iter().any(|part| part.ends_with('\\'))
            && matches!(parts[..], [_, _, flags]
                if flags.chars().all(|c| c.is_ascii_digit() || "gIip".contains(c)));
    }
    script.split([';', '\n']).map(str::trim).all(|one| {
        one.is_empty()
            || one
                .strip_suffix(['p', 'q', 'd', '='])
                .is_some_and(|at| at.split(',').all(address))
    })
}

/// A line number, `$`, `+5`, `/pattern/` or nothing.
fn address(at: &str) -> bool {
    let number = at.strip_prefix('+').unwrap_or(at);
    at == "$"
        || number.chars().all(|c| c.is_ascii_digit())
        || at
            .strip_prefix('/')
            .and_then(|at| at.strip_suffix('/'))
            .is_some_and(|pattern| !pattern.contains('/') && !pattern.ends_with('\\'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_reads_need_no_question() {
        for command in [
            "ls",
            "ls -la src",
            "cat README.md",
            "cat 'a > b' \"$HOME/notes.md\" ~/x",
            "cd web && cat a.ts",
            "sed -n '1,200p' src/a.ts && sed -n '5,9p;12p;$p' src/b.ts",
            "sed -n '/^fn a/,/^}/p' src/a.rs",
            "nl -ba src/a.ts | sed -n '1,80p'",
            "cat a | sed -E 's/a+/b/g' | cut -c1-80",
            "rg -n \"foo$|bar\" src -g '*.ts' --max-columns 200 | head -50",
            "rg --files -g '!dist' | sort -u | wc -l",
            "grep -rn 'a => b' src --include='*.ts'",
            "find . -name '*.ts' -type f -print",
            "fd -e rs flow src",
            "tree -L 2 -I node_modules",
            "git status --short",
            "git log --oneline -5 HEAD@{1}",
            "git diff HEAD~1 -- src/a.ts",
            "git show HEAD:src/a.ts | head -n 20",
            "cat a; printf '%s\\n' --; tail -n 5 b",
            "LC_ALL=C sort -k2,2nr -t, a.csv | uniq -c",
            "/usr/bin/zsh -lc 'cat README.md'",
            "bash -lc \"rg -n 'a b' src | tail -5\"",
            "cat a \\\n  b",
            "ls *.md",
        ] {
            assert!(line(command), "{command}");
        }
    }

    #[test]
    fn what_writes_or_runs_is_asked_about() {
        for command in [
            "",
            "ls | xargs rm",
            "cat a | tee b",
            "cat a | awk 'BEGIN { system(\"touch x\") }'",
            "cat a | sort -o b",
            "cat a | sort -uo b",
            "sort --compress-program=./x.sh a",
            "uniq a b",
            "uniq - b",
            "uniq -- -a b",
            "sed -i 's/a/b/' a",
            "sed -n '1p' a -i",
            "sed 's/a/touch x/e' a",
            "sed -n 'w b' a",
            "sed 's/a/b/;w b' a",
            "sed -n '/a/w/p' a",
            "sed -n '/a\\/,/w b/p' a",
            "sed -f x.sed a",
            "find . -type f -delete",
            "find . -name '*.ts' -exec touch x +",
            "find . {-exec,touch,x,\\;}",
            "find . $'-delete'",
            "find . $\"-delete\"",
            "find . -del\\\nete",
            "find . -del*",
            "find *",
            "find . -fprintf b '%p'",
            "echo -delete && find . $_",
            "rg --pre ./x.sh foo",
            "rg --pre=./x.sh foo",
            "rg --hostname-bin ./x.sh foo",
            "rg foo *",
            "fd -x touch x",
            "fd -Hx touch x",
            "fd --exec-batch touch x",
            "grep --filter='*:./x.sh' foo a",
            "git grep -Otouch foo",
            "git grep -nOtouch foo",
            "git grep --open-files-in-pager=touch foo",
            "git diff --output=src/a.ts",
            "git log -p --output src/a.ts",
            "git show --ext-diff HEAD",
            "git push",
            "git -c core.pager=./x.sh log",
            "git",
            "cd vendor/bare && git status",
            "tree -o b",
            "tree -aR -L 1",
            "file -C -m magic",
            "printf -v X y",
            "python3 -c \"import os; os.listdir('.')\"",
            "GIT_EXTERNAL_DIFF=./x.sh git diff",
            "LD_PRELOAD=./x.so ls",
            "PATH=.:/usr/bin ls",
            "LC_ALL=../x ls",
            "./ls",
            "cat a > b",
            "cat < a",
            "cat <(touch x)",
            "cat $(touch x)",
            "cat `touch x`",
            "cat \"`touch x`\"",
            "cat $['$(touch x)']",
            "cat ${X@P}",
            "cat \"${X:-$(touch x)}\"",
            "cat $X",
            "ls & rm a",
            "ls &",
            "ls |& cat",
            "ls |",
            "ls ;; rm a",
            "ls # it's\nrm a\n# '",
            "ls\nrm a",
            "ls\u{a0}-la",
            "ls 'a",
            "./tools/bash -lc 'ls'",
            "bash -ic 'ls'",
            "fish -c 'ls'",
            "bash -lc 'ls | xargs rm'",
            "env ls",
            "sudo ls",
        ] {
            assert!(!line(command), "{command}");
        }
    }

    #[test]
    fn powershell_reads_one_file() {
        let of = |script: &str| {
            let shell = r"C:\Program Files\PowerShell\7\pwsh.exe";
            argv(&[shell, "-NoProfile", "-Command", script].map(str::to_owned))
        };
        assert!(of("Get-Content src/a.ts"));
        assert!(of("Get-Content -Raw 'src\\my file.ts'"));
        for script in [
            "Get-Content a; rm b",
            "Get-Content a | iex",
            "Get-Content $x",
            "Get-Content (rm b)",
            "Get-Content \\\\server\\share\\a",
            "Get-Content a\nrm b",
            "Get-Content \u{2018}a\u{2019}",
            "rm a",
        ] {
            assert!(!of(script), "{script}");
        }
        let own = [r"C:\work\tools\pwsh.exe", "-Command", "Get-Content a"];
        assert!(!argv(&own.map(str::to_owned)));
        assert!(!argv(&["cmd", "/c", "type a"].map(str::to_owned)));
    }
}
