//! What stands behind a quoted text in a command line is read (docs/extension.md section 16.1, K20):
//! an apostrophe, a bracket or a backquote in a commit message, a here-document, a comment or a
//! `$'…'` hides nothing that comes after it.
use lemonade_host::risk::{Scope, classify_command};
use std::fs;

/// The kinds a command raises, sorted, each once.
fn kinds(scope: &Scope, command: &str) -> Vec<&'static str> {
    let found = classify_command(scope, command);
    let mut kinds: Vec<&str> = found.iter().map(|f| f.kind().as_str()).collect();
    kinds.sort_unstable();
    kinds
}

fn world() -> (tempfile::TempDir, Scope) {
    let dir = tempfile::tempdir().unwrap();
    let base = fs::canonicalize(dir.path()).unwrap();
    let (repo, home, temp) = (base.join("repo"), base.join("home"), base.join("tmp"));
    for d in [&repo, &home, &temp] {
        fs::create_dir_all(d).unwrap();
    }
    let scope = Scope::new(std::slice::from_ref(&repo), &repo, Some(home), Some(temp));
    (dir, scope)
}

/// What a body can hold that a shell does not read there.
const BODIES: &[&str] = &[
    "fix: do not fail",
    "fix: don't fail",
    "fix: it (part 1",
    "fix: it) part 1",
    "fix: a \"quote",
    "use `a, not b",
    "it's (a `b \"c",
    "a \\",
    "cost: $5 # it's",
];

#[test]
fn a_commit_message_hides_nothing_behind_it() {
    let (_dir, scope) = world();
    let mut wrong = Vec::new();
    for body in BODIES {
        // The end word in each spelling, and what the message stands in.
        for (start, end) in [
            ("<<EOF", "EOF"),
            ("<<'EOF'", "EOF"),
            ("<<\"EOF\"", "EOF"),
            ("<<\\EOF", "EOF"),
            ("<< 'EOF'", "EOF"),
            ("<<-EOF", "\t\tEOF"),
            ("<<-'EOF'", "\tEOF"),
        ] {
            if start.ends_with("EOF") && !start.contains('\\') && body.contains(['`', '$']) {
                // An open backquote in a body the shell expands is an error there.
                continue;
            }
            let messages = [
                format!("git commit -m \"$(cat {start}\n{body}\n{end}\n)\""),
                format!("git commit -m \"$(cat {start}\n{body}\n{end})\""),
                format!("git commit -m $(cat {start}\n{body}\n{end}\n)"),
                format!("git commit -F - {start}\n{body}\n{end}\n"),
                format!("(cat {start}\n{body}\n{end}\n)"),
            ];
            for (i, message) in messages.iter().enumerate() {
                for behind in [" && ", "; ", " | cat; ", " || ", "\n"] {
                    if i == 3 && behind != "\n" {
                        continue;
                    }
                    let command = format!("{message}{behind}git push --force origin main");
                    if kinds(&scope, &command) != ["force", "network"] {
                        wrong.push(command);
                    }
                }
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} hide: {:#?}",
        wrong.len(),
        &wrong[..wrong.len().min(12)]
    );
}

#[test]
fn every_kind_is_found_behind_a_message() {
    let (_dir, scope) = world();
    let message = "git add -A && git commit -m \"$(cat <<'EOF'\nfix: don't fail (yet\nEOF\n)\"";
    for (behind, expected) in [
        ("rm -rf ../out", &["force", "outside-write"][..]),
        ("echo x > ../a.txt", &["outside-write"]),
        ("cat .env", &["secret"]),
        ("npm install zod", &["dependencies", "network"]),
        ("git status", &[]),
    ] {
        assert_eq!(
            kinds(&scope, &format!("{message} && {behind}")),
            expected,
            "{behind}"
        );
    }
}

#[test]
fn a_body_is_text_and_an_unquoted_one_runs_its_substitutions() {
    let (_dir, scope) = world();
    for (command, expected) in [
        // Text: nothing of it runs.
        ("cat <<'EOF'\n$(rm -rf ../out)\nEOF", &[][..]),
        ("cat <<\"EOF\"\n`rm -rf ../out`\nEOF", &[]),
        ("cat <<\\EOF\n$(rm -rf ../out)\nEOF", &[]),
        ("cat <<EOF\nrm -rf ../out\nEOF", &[]),
        ("cat <<EOF\n\\$(rm -rf ../out) \\`rm ../a\\`\nEOF", &[]),
        (
            "git commit -m \"$(cat <<'EOF'\n$(rm -rf ../out)\nEOF\n)\"",
            &[],
        ),
        // It runs.
        (
            "cat <<EOF\nit's $(rm -rf ../out)\nEOF",
            &["force", "outside-write"],
        ),
        ("cat <<EOF\na `rm ../a` b\nEOF", &["outside-write"]),
        ("cat <<-EOF\n\t$(rm ../a)\n\tEOF", &["outside-write"]),
        (
            "git commit -m \"$(cat <<EOF\nit's $(rm ../a)\nEOF\n)\"",
            &["outside-write"],
        ),
    ] {
        assert_eq!(kinds(&scope, command), expected, "{command}");
    }
}

#[test]
fn two_here_documents_of_one_line_end_each_at_its_own_word() {
    let (_dir, scope) = world();
    for (command, expected) in [
        (
            "cat <<A <<'B'\ndon't\nB\nA\nit's\nB\nrm ../a",
            &["outside-write"][..],
        ),
        (
            "cat <<'A' > a.txt; cat <<'B' > b.txt\ndon't\nA\nit's (\nB\nrm ../a",
            &["outside-write"],
        ),
        ("cat <<'A'; bash <<'B'\nrm ../a\nA\nls\nB\n", &[]),
        (
            "cat <<'A'; bash <<'B'\nls\nA\nrm ../a\nB\n",
            &["outside-write"],
        ),
        (
            "x=\"$(cat <<'A' <<'B'\ndon't\nA\nit's\nB\n)\" && rm ../a",
            &["outside-write"],
        ),
    ] {
        assert_eq!(kinds(&scope, command), expected, "{command}");
    }
}

#[test]
fn no_other_text_hides_what_follows_it() {
    let (_dir, scope) = world();
    for command in [
        // `$'…'`, where `\'` is a letter of the text.
        "echo $'don\\'t' && rm ../a",
        "x=\"$(echo $'don\\'t )')\" && rm ../a",
        "rm $'../a'",
        // Here-strings.
        "cat <<< \"don't\" && rm ../a",
        "x=\"$(cat <<< \"don't (\")\" && rm ../a",
        // A comment with an apostrophe or a bracket.
        "ls # don't\nrm ../a",
        "x=$(ls # don't )\n) && rm ../a",
        "x=\"$(ls # it's (\n)\" && rm ../a",
        "ls # cat <<EOF\nrm ../a",
        // A substitution in quotes in a substitution.
        "echo \"$(echo \"$(echo ')')\")\" && rm ../a",
        // A shift is no here-document.
        "echo $((1<<2))\nrm ../a",
        "x=$(echo $((1<<2))\n) && rm ../a",
        "((a = 1 << 2))\nrm ../a",
        "echo $(( $(rm ../a) << 2 ))",
    ] {
        assert_eq!(kinds(&scope, command), ["outside-write"], "{command}");
    }
}

#[test]
fn a_comment_runs_nothing() {
    let (_dir, scope) = world();
    for command in [
        "ls # && rm ../a",
        "# rm -rf ../out",
        "npm test # git push --force",
        "bash -c 'ls # ; rm ../a'",
    ] {
        assert_eq!(kinds(&scope, command), [""; 0], "{command}");
    }
    // A `#` inside a word is a letter, and `cmd` knows no such comment.
    assert_eq!(kinds(&scope, "rm ../a#b"), ["outside-write"]);
    assert_eq!(
        kinds(&scope, "cmd /c \"echo # & del ..\\a\""),
        ["outside-write"]
    );
}
