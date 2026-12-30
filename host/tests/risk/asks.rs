//! A request for a risky command (docs/extension.md sections 8.1, 8.4 and 16.3): it waits though a
//! rule or a Tools choice matches, the signals its pre-tool hook stored learn the request, so that
//! one event is one notification, and it says in plain words what the command does here.
//! Synthetic data only.
use super::{
    local::{Local, now, process},
    support::SESSION,
};
use lemonade_host::journal::SpoolDoc;
use serde_json::{Value, json};
use std::fs;

/// Commands no rule of section 16.1 knew before: writers by their options, and programs.
const WRITES_OUTSIDE: &[&str] = &[
    "sed -i s/a/b/ ../out/x.txt",
    "perl -pi -e s/a/b/ ../out/x.txt",
    "dd if=README.md of=../out/x.txt",
    "patch ../out/x.txt a.diff",
    "tar -xzf a.tgz -C ../out",
    "git -C ../out commit -m x",
    "chmod 600 ../out/x.txt",
    "node -e \"require('fs').writeFileSync('../out/x.txt', 'x')\"",
    "python3 -c \"open('../out/x.txt', 'w').write('x')\"",
];

fn bash(local: &Local, session: i64, command: &str, call: &str) -> Value {
    local.ask_claude(session, "Bash", json!({ "command": command }), call)["approval"].clone()
}

fn kinds(approval: &Value) -> Vec<&str> {
    let risk = approval["risk"].as_array().unwrap();
    risk.iter().filter_map(|s| s["kind"].as_str()).collect()
}

fn does(approval: &Value) -> Vec<&str> {
    let does = approval["detail"]["does"].as_array().expect("does");
    does.iter().filter_map(|s| s["text"].as_str()).collect()
}

#[test]
fn a_rule_and_a_tools_choice_ask_again_for_a_write_outside() {
    let local = Local::new();
    let person = local.session("claude-code", None);
    let tools = json!({"edit": "allow", "bash": "allow", "web": "ask"});
    let driven = local.session("claude-code", Some(process(&local.repo, tools)));
    for (at, command) in WRITES_OUTSIDE.iter().enumerate() {
        let program = command.split(' ').next().unwrap();
        local.save_rule(
            json!({"agent": "claude-code", "toolName": "Bash",
                   "match": {"commandPrefix": [program]}, "session": person, "risk": []}),
            &format!("rule-{at}"),
        );
        for (session, how) in [(person, "rule"), (driven, "tools")] {
            let asked = bash(&local, session, command, &format!("{how}-{at}"));
            assert_eq!(asked["state"], "pending", "{how}: {command}");
            assert!(kinds(&asked).contains(&"outside-write"), "{how}: {command}");
        }
        // The same rule and the same choice let the command through inside the repository.
        let inside = command.replace("../out", "src");
        for (session, how) in [(person, "rule"), (driven, "tools")] {
            let asked = bash(&local, session, &inside, &format!("{how}-in-{at}"));
            assert_eq!(asked["state"], "approved", "{how}: {inside}: {asked}");
        }
    }
}

/// A program with a rule, a call of it that writes outside, and one that stays inside.
const WAYS_OUT: &[(&str, &str, &str)] = &[
    (
        "ln",
        "ln -s ../out link && ln -s x link/a",
        "ln -s src link && ln -s x link/a",
    ),
    (
        "tee",
        "ln -s ../out link; tee link/a",
        "ln -s src link; tee link/a",
    ),
];
#[cfg(windows)]
const WAYS_OUT_OF_WINDOWS: &[(&str, &str, &str)] = &[
    ("touch", "touch D:notes.txt", "touch src/notes.txt"),
    (
        "Set-Content",
        "Set-Content FileSystem::C:\\notes.txt x",
        "Set-Content src/notes.txt x",
    ),
    (
        "Set-ItemProperty",
        "Set-ItemProperty HKCU:\\Software\\Demo a 1",
        "Set-ItemProperty src/f.txt IsReadOnly 0",
    ),
    (
        "reg",
        "reg add 'HKCU\\Software\\Demo' /f",
        "reg query 'HKCU\\Software\\Demo'",
    ),
    (
        "robocopy",
        "robocopy src /c/out",
        "robocopy src out /e /log:src/a.log",
    ),
    (
        "cmd",
        "cmd //c 'mklink //J link C:\\out & copy a.txt link'",
        "cmd //c 'mklink //J link src & copy a.txt link'",
    ),
];

/// Section 7.9 of docs/desktop.md: a rule of the person lets no such command through.
#[test]
fn a_rule_covers_no_way_out_of_the_project_that_only_looks_like_one_inside() {
    let local = Local::new();
    let person = local.session("claude-code", None);
    #[allow(unused_mut)]
    let mut ways = WAYS_OUT.to_vec();
    #[cfg(windows)]
    ways.extend(WAYS_OUT_OF_WINDOWS);
    for (at, (program, outside, inside)) in ways.into_iter().enumerate() {
        local.save_rule(
            json!({"agent": "claude-code", "toolName": "Bash",
                   "match": {"commandPrefix": [program]}, "session": person, "risk": []}),
            &format!("rule-{at}"),
        );
        let asked = bash(&local, person, outside, &format!("out-{at}"));
        assert_eq!(asked["state"], "pending", "{outside}");
        assert_eq!(kinds(&asked), ["outside-write"], "{outside}");
        let asked = bash(&local, person, inside, &format!("in-{at}"));
        assert!(kinds(&asked).is_empty(), "{inside}: {asked}");
        // A rule of words answers one command, not two in a row.
        if !inside.contains(';') && !inside.contains("&&") {
            assert_eq!(asked["state"], "approved", "{inside}");
        }
    }
}

/// The pre-tool hook of a Bash call, as the spool holds it.
fn hook(local: &Local, command: &str, id: &str) {
    let doc = SpoolDoc {
        v: 1,
        source: "claude-code".to_owned(),
        phase: "pre".to_owned(),
        at: now(),
        cwd: local.repo.to_string_lossy().into_owned(),
        pid: 1,
        payload: json!({"session_id": SESSION, "hook_event_name": "PreToolUse",
            "cwd": local.repo, "tool_name": "Bash", "tool_use_id": id,
            "tool_input": {"command": command}}),
        files: vec![],
    };
    local
        .journal
        .with(|j| {
            j.ingest_document(&doc, None).unwrap();
            Ok(())
        })
        .unwrap();
}

/// A Bash call that ran, as the spool holds it: the event of the call.
fn ran(local: &Local, command: &str, id: &str) {
    let doc = SpoolDoc {
        v: 1,
        source: "claude-code".to_owned(),
        phase: "post".to_owned(),
        at: now(),
        cwd: local.repo.to_string_lossy().into_owned(),
        pid: 1,
        payload: json!({"session_id": SESSION, "hook_event_name": "PostToolUse",
            "cwd": local.repo, "tool_name": "Bash", "tool_use_id": id,
            "tool_input": {"command": command},
            "tool_response": {"stdout": "", "stderr": "", "interrupted": false}}),
        files: vec![],
    };
    local
        .journal
        .with(|j| {
            j.ingest_document(&doc, None).unwrap();
            Ok(())
        })
        .unwrap();
}

fn risk_events(local: &Local) -> Vec<Value> {
    let events = local.events().into_iter();
    events.filter(|e| e["kind"] == "risk").collect()
}

/// A session the hooks report, with files enough for a mass delete.
fn hooked() -> (Local, i64) {
    let local = Local::new();
    for i in 0..20 {
        fs::write(local.repo.join(format!("src/f{i}.txt")), "x").unwrap();
    }
    let session = local.session("claude-code", None);
    local
        .journal
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "UPDATE sessions SET agent_session=?2 WHERE id=?1",
                    rusqlite::params![session, SESSION],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    (local, session)
}

#[test]
fn the_signals_of_a_hook_learn_the_request_of_the_same_call_while_it_waits() {
    let (local, session) = hooked();
    hook(&local, "rm -r src", "toolu_1");
    let before = risk_events(&local);
    assert_eq!(before.len(), 1, "{before:?}");
    assert!(before[0]["detail"]["signal"]["approval"].is_null());
    let asked = bash(&local, session, "rm -r src", "toolu_1");
    assert_eq!(asked["state"], "pending");
    assert_eq!(kinds(&asked), ["mass-delete"]);
    // One signal, and its event says that the request names it: `seq` went on, so clients read it.
    let after = risk_events(&local);
    assert_eq!(after.len(), 1, "{after:?}");
    assert_eq!(after[0]["detail"]["signal"]["approval"], asked["id"]);
    assert!(after[0]["seq"].as_i64() > before[0]["seq"].as_i64());
}

#[test]
fn a_hook_that_is_read_after_the_request_names_it_from_the_start() {
    let (local, session) = hooked();
    let asked = bash(&local, session, "rm -r src", "toolu_1");
    hook(&local, "rm -r src", "toolu_1");
    let events = risk_events(&local);
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(events[0]["detail"]["signal"]["approval"], asked["id"]);
}

/// The request and the event of its call come on two ways, and either may be read first.
#[test]
fn an_event_that_is_read_after_the_request_names_it_from_the_start() {
    let (local, session) = hooked();
    let asked = bash(&local, session, "rm -r src", "toolu_1");
    assert_eq!(asked["state"], "pending");
    ran(&local, "rm -r src", "toolu_1");
    let events = risk_events(&local);
    assert_eq!(events.len(), 1, "{events:?}");
    let signal = &events[0]["detail"]["signal"];
    assert!(signal["event"].is_number(), "{signal}");
    assert_eq!(signal["approval"], asked["id"]);
}

/// A request names what it listed: a risk that only the event of its call shows is one of its own.
#[test]
fn an_event_names_no_request_that_did_not_list_its_risk() {
    let (local, session) = hooked();
    let asked = bash(&local, session, "ls src", "toolu_1");
    assert!(kinds(&asked).is_empty(), "{asked}");
    ran(&local, "rm -r src", "toolu_1");
    let events = risk_events(&local);
    assert_eq!(events.len(), 1, "{events:?}");
    assert!(
        events[0]["detail"]["signal"]["approval"].is_null(),
        "{events:?}"
    );
}

#[test]
fn a_request_without_a_call_id_takes_the_signal_of_its_hook_and_no_second_one() {
    let (local, session) = hooked();
    hook(&local, "rm -r src", "toolu_1");
    let asked = local.ok(
        "approval.request",
        json!({"tool": "claude-code",
               "link": {"session": session, "ancestry": [], "cwd": local.repo,
                        "client": {"name": "claude-code", "version": "2.1"}},
               "request": {"toolName": "Bash", "input": {"command": "rm -r src"}}}),
    )["approval"]
        .clone();
    let events = risk_events(&local);
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(events[0]["detail"]["signal"]["approval"], asked["id"]);
    local.ok(
        "approval.decide",
        json!({"approval": asked["id"], "decision": "deny", "change": "no"}),
    );
    assert_eq!(risk_events(&local).len(), 1);
    // Another call of the same command is a signal of its own.
    hook(&local, "rm -r src", "toolu_2");
    let events = risk_events(&local);
    assert_eq!(events.len(), 2, "{events:?}");
    assert!(events[1]["detail"]["signal"]["approval"].is_null());
}

#[test]
fn a_request_says_what_its_command_does_inside_the_repository() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    for name in ["src/a.txt", "src/b.txt", "src/c.txt", "one.txt"] {
        fs::write(local.repo.join(name), "x\n").unwrap();
    }
    let mut wrong = Vec::new();
    for (at, (command, expected)) in [
        // Below the limit of a mass delete there is no signal, and the card still says it.
        ("rm -r src", vec!["Deletes the folder src"]),
        ("rm one.txt", vec!["Deletes one.txt"]),
        ("rm src/a.txt one.txt", vec!["Deletes src/a.txt and 1 more"]),
        ("git rm -r src", vec!["Deletes files in src"]),
        (
            "find src -name '*.txt' -delete",
            vec!["Deletes files in src"],
        ),
        (
            "rm \"$FILE\"",
            vec!["Deletes files the command does not name"],
        ),
        (
            "cat list | xargs rm",
            vec!["Deletes files the command does not name"],
        ),
        (
            "mv one.txt two.txt",
            vec!["Moves one.txt", "Creates two.txt"],
        ),
        (
            "mv one.txt src/a.txt",
            vec!["Moves one.txt", "Overwrites src/a.txt"],
        ),
        ("cp one.txt src/a.txt", vec!["Overwrites src/a.txt"]),
        ("cp src/a.txt src/b.txt .", vec![]),
        ("cp /srv/one.txt .", vec!["Overwrites one.txt"]),
        ("echo x > one.txt", vec!["Overwrites one.txt"]),
        ("echo x >> one.txt", vec!["Changes one.txt"]),
        ("echo x > new.txt", vec!["Creates new.txt"]),
        ("git checkout -- src/a.txt", vec!["Overwrites src/a.txt"]),
        ("sed -i s/x/y/ src/a.txt", vec!["Changes src/a.txt"]),
        (
            "node -e \"require('fs').rmSync('src', { recursive: true })\"",
            vec!["Deletes the folder src"],
        ),
        // Only reads, and a command no rule knows: nothing is said of the second.
        ("cat one.txt", vec!["Only reads"]),
        ("git status", vec!["Only reads"]),
        ("./build.sh", vec![]),
        ("npm test", vec![]),
    ]
    .iter()
    .enumerate()
    {
        let asked = bash(&local, session, command, &format!("does-{at}"));
        let got = does(&asked);
        if &got != expected || !kinds(&asked).is_empty() {
            wrong.push(format!("{command}: {got:?}, {:?}", kinds(&asked)));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    // Only a command is described so.
    let edit = local.ask_claude(
        session,
        "Write",
        json!({"file_path": "one.txt", "content": "y"}),
        "edit-1",
    );
    assert!(edit["approval"]["detail"].get("does").is_none());
}
