//! Section 8.4: what the default rule for read-only commands lets through, and what only looks as if
//! it read (A9).
use super::local::{Local, command_request, process};
use serde_json::json;

const COMMAND: &str = "item/commandExecution/requestApproval";

#[test]
fn a_command_that_writes_or_runs_a_program_asks_whatever_its_actions_say() {
    let claude = [
        "GIT_EXTERNAL_DIFF=./x.sh git diff",
        "LD_PRELOAD=./x.so ls",
        "PATH=.:/usr/bin ls",
        "rg --pre ./x.sh foo",
        "rg --hostname-bin ./x.sh foo",
        "tree -o out.txt",
        "tree -R -L 1 -H .",
        "file -C -m magic",
        "git diff --output=src/a.ts",
        "git log -p --output src/a.ts",
        "find . {-exec,touch,x,\\;}",
        "find . $'-delete'",
        "find . -del\\\nete",
        "cat $['$(touch x)']",
        "cat ${X@P}",
        "cat a # it's\nrm a #'",
        "ls && rm a",
    ];
    let codex = [
        ("ls | xargs rm", "listFiles"),
        ("cat README.md | tee src/a.ts", "read"),
        (
            "cat README.md | awk 'BEGIN { system(\"touch x\") }'",
            "read",
        ),
        ("cat README.md | sort -o src/a.ts", "read"),
        ("cat README.md | sed 's/a/touch x/e'", "read"),
        ("sed -n '/a\\/,/w b/p' README.md", "read"),
        ("find . -type f -delete", "listFiles"),
        ("find . -name '*.ts' -exec touch x +", "search"),
        ("rg --pre ./x.sh foo", "search"),
        ("fd -x touch x", "listFiles"),
        ("git grep -Otouch foo", "search"),
        ("tree -o src/a.ts", "listFiles"),
        (
            "python3 -c \"import os; os.listdir('.'); os.remove('a')\"",
            "listFiles",
        ),
    ];
    for always in [true, false] {
        let local = Local::new();
        local.ok(
            "approval.configure",
            json!({"alwaysAsk": always, "change": "reads"}),
        );
        let session = local.session("claude-code", None);
        for (at, command) in claude.iter().enumerate() {
            let input = json!({"command": command});
            let asked = local.ask_claude(session, "Bash", input, &format!("c{at}"));
            assert_eq!(asked["approval"]["state"], "pending", "{command}");
        }
        let ask = json!({"edit": "ask", "bash": "ask", "web": "ask"});
        let session = local.session("codex", Some(process(&local.repo, ask)));
        for (at, (command, action)) in codex.iter().enumerate() {
            let params = command_request(&local.repo, &format!("i{at}"), command, action, None);
            let asked = local.ask_codex(session, 10 + at as i64, COMMAND, params);
            assert_eq!(asked["state"], "pending", "{command}");
        }
    }
}

#[test]
fn a_command_that_only_reads_needs_no_question() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    for (at, command) in ["cat README.md", "LC_ALL=C rg -n 'a|b' src", "git log -5"]
        .iter()
        .enumerate()
    {
        let input = json!({"command": command});
        let asked = local.ask_claude(session, "Bash", input, &format!("c{at}"));
        assert_eq!(asked["approval"]["decidedBy"], "rule", "{command}");
    }
    let session = local.session("codex", None);
    for (at, (command, action)) in [
        ("cat README.md", "read"),
        ("sed -n '1,200p' src/a.ts && sed -n '5,9p' src/b.ts", "read"),
        ("rg --files -g '!dist' | head -50", "listFiles"),
        ("rg -n \"foo$|bar\" src", "search"),
    ]
    .iter()
    .enumerate()
    {
        let params = command_request(&local.repo, &format!("i{at}"), command, action, None);
        let asked = local.ask_codex(session, 10 + at as i64, COMMAND, params);
        assert_eq!(asked["decidedBy"], "rule", "{command}");
    }
}
