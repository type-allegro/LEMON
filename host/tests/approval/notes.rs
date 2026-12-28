//! Section 8.4: the default LEMON notes rules and the titles of requests that still ask.
use super::local::{Local, command_request, now};
use lemonade_host::{
    approval::{self, Approvals},
    journal::Shared,
};
use serde_json::{Value, json};

const COMMAND: &str = "item/commandExecution/requestApproval";

/// The program LEMON gives the agents to write a note with (section 4.9).
fn own(local: &Local) -> String {
    let path = local.root.join("bin").join("lemonade-host");
    path.display().to_string().replace('\\', "/")
}

fn note(local: &Local) -> String {
    format!(r#""{}" note --key port --value 8080"#, own(local))
}

fn claude(local: &Local, session: i64, command: &str, id: &str) -> Value {
    local.ask_claude(session, "Bash", json!({"command": command}), id)["approval"].clone()
}

#[test]
fn notes_defaults_for_an_existing_workspace_and_removed_default_stays_removed() {
    let local = Local::new();
    let _ = local.rules();
    // Simulate a workspace that already had the original read-only defaults, before the upgrade.
    local
        .journal
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "DELETE FROM approval_rules WHERE match=?1",
                    [r#"{"lemonNotes":true}"#],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    let rules = local.rules();
    let notes: Vec<_> = rules
        .iter()
        .filter(|r| r["match"] == json!({"lemonNotes": true}))
        .collect();
    assert_eq!(notes.len(), 2);
    assert!(
        notes
            .iter()
            .any(|r| r["agent"] == "codex" && r["toolName"] == "command")
    );
    let claude_rule = notes
        .iter()
        .find(|r| r["agent"] == "claude-code" && r["toolName"] == "Bash")
        .unwrap();
    assert_eq!(
        rules
            .iter()
            .filter(|r| r["match"] == json!({"readOnly": true}))
            .count(),
        2
    );
    local.ok(
        "approval.removeRule",
        json!({"rule": claude_rule["id"], "change": "note-rm"}),
    );
    let reopened = Shared::open(&local.root);
    let approvals = Approvals::new(&local.root);
    let listed = approval::call_method(
        &approvals,
        &reopened,
        "approval.rules",
        &json!({"workspace": local.workspace}),
        now(),
    )
    .unwrap();
    let rules = listed["rules"].as_array().unwrap();
    assert_eq!(rules.len(), 3);
    assert!(rules.iter().all(|r| r["id"] != claude_rule["id"]));
}

#[test]
fn claude_note_only_rule_accepts_one_invocation_and_no_shell_work() {
    let local = Local::new();
    let note = note(&local);
    let own = own(&local);
    let session = local.session("claude-code", None);
    local.ok(
        "approval.configure",
        json!({"alwaysAsk": false, "change": "note-risk-off"}),
    );
    let forbidden = [
        format!("{note} && rm -rf x"),
        format!("{note} || echo x"),
        format!("{note}; echo x"),
        format!("{note} | cat"),
        format!("{note} &"),
        format!("{note} > f"),
        format!("{note}<f"),
        format!("{note} <<EOF\nbody\nEOF"),
        format!("{note}\necho x"),
        format!("{note}\r\necho x"),
        format!("{note}\n"),
        "lemonade-host note --key k --value $(echo x)".into(),
        r#"lemonade-host note --key k --value "$(echo x)""#.into(),
        "lemonade-host note --key k --value `echo x`".into(),
        format!("/bin/sh -lc '{note} > f'"),
        format!("cd /work > f && {note}"),
        "lemonade-host-extra note --key k --value v".into(),
        "lemonade-host serve".into(),
        // A program of that name which is not this host's.
        "./lemonade note --key k --value v".into(),
        "bin/lemonade-host note --key k --value v".into(),
        r#""/work/lemonade-host" note --key k --value v"#.into(),
        r#"C:\tools\lemonade-host.exe note --key k --value v"#.into(),
        r#""C:\Program Files\LEMON\lemon.exe" note --key k --value v"#.into(),
        "PATH=.:/usr/bin lemonade note --key k --value v".into(),
        "lemonade note --key k --value v # it's\nrm -rf x #'".into(),
    ];
    for (i, command) in forbidden.iter().enumerate() {
        assert_eq!(
            claude(&local, session, command, &format!("bad-{i}"))["state"],
            "pending",
            "{command}"
        );
    }
    let after_cd = format!("cd /work && CI=1 {own} note --key k --value v");
    for (i, command) in [
        note.as_str(),
        "lemonade-host note --key k --value v",
        "lemonade note --key k --value v",
        "lemonade.exe note --key k --value v",
        "lemonade-host.exe note --key k --value v",
        &after_cd,
        r#"/bin/sh -lc 'lemonade-host note --key k --value "two words"'"#,
        r#"lemonade-host note --key k --value 'a && b > c'"#,
    ]
    .iter()
    .enumerate()
    {
        let approval = claude(&local, session, command, &format!("ok-{i}"));
        assert_eq!(approval["decidedBy"], "rule", "{command}: {approval}");
    }
    assert!(
        local
            .events()
            .iter()
            .any(|e| e["summaryCode"]["code"] == "approval.event.lemonNotes"
                && e["summary"] == "Allowed by rule: LEMON notes")
    );
    local.ok(
        "approval.configure",
        json!({"alwaysAsk": true, "change": "note-risk-on"}),
    );
    assert_eq!(
        claude(&local, session, &note, "default-risk")["decidedBy"],
        "rule"
    );
}

#[test]
fn codex_note_rule_checks_the_entire_command_even_with_an_amendment() {
    let local = Local::new();
    let note = note(&local);
    let own = own(&local);
    let session = local.session("codex", None);
    local.ok(
        "approval.configure",
        json!({"alwaysAsk": false, "change": "note-risk-off"}),
    );
    let unsafe_commands = [
        format!("{note} && rm -rf x"),
        format!("{note} || echo x"),
        format!("{note}; echo x"),
        format!("{note} > f"),
        format!("{note} | cat"),
        format!("{note} &"),
        format!("{note} <<EOF\nbody\nEOF"),
        format!("{note}\necho x"),
        "lemonade-host note --key k --value $(echo x)".into(),
        r#"& "C:/work/lemonade-host.exe" note --key k --value "a\"; echo x; echo \"b""#.into(),
    ];
    for (i, command) in unsafe_commands.iter().enumerate() {
        let mut params =
            command_request(&local.repo, &format!("bad-{i}"), command, "unknown", None);
        // Codex's prefix suggestion need not describe the entire script.
        params["proposedExecpolicyAmendment"] = json!([own, "note"]);
        if command.starts_with('&') {
            params["command"] = json!(command);
        }
        assert_eq!(
            local.ask_codex(session, i as i64 + 1, COMMAND, params)["state"],
            "pending",
            "{command}"
        );
    }
    local.ok(
        "approval.configure",
        json!({"alwaysAsk": true, "change": "note-risk-on"}),
    );
    let called = format!(r#"& "{own}" note --key k --value v"#);
    for (i, command) in [&note, &called].into_iter().enumerate() {
        let mut params = command_request(&local.repo, &format!("ok-{i}"), command, "unknown", None);
        if command.starts_with('&') {
            params["command"] = json!(command);
        }
        let approval = local.ask_codex(session, i as i64 + 20, COMMAND, params);
        assert_eq!(approval["decidedBy"], "rule", "{command}: {approval}");
    }
}

#[test]
fn notes_that_ask_have_titles_from_their_arguments() {
    let local = Local::new();
    let note = note(&local);
    let session = local.session("claude-code", None);
    local.set_state(session, "paused");
    let single = claude(&local, session, &note, "paused");
    assert_eq!(single["state"], "pending");
    assert_eq!(
        single["title"],
        json!({"code": "approval.title.note", "args": {"key": "port", "value": "8080"}, "text": "Note assumption: port = 8080"})
    );
    let command = "lemonade-host note --key k1 --value v1 && lemonade note --key k2 --value v2; lemonade-host.exe note --key k3 --value v3";
    let several = claude(&local, session, command, "many");
    assert_eq!(several["state"], "pending");
    assert_eq!(
        several["title"],
        json!({"code": "approval.title.notes", "args": {"count": 3, "keys": "k1, k2, k3"}, "text": "Note 3 assumptions: k1, k2, k3"})
    );
    let codex = local.session("codex", None);
    let rule = local
        .rules()
        .into_iter()
        .find(|r| r["agent"] == "codex" && r["match"] == json!({"lemonNotes": true}))
        .unwrap();
    local.ok(
        "approval.removeRule",
        json!({"rule": rule["id"], "change": "codex-note-rm"}),
    );
    let asked = local.ask_codex(
        codex,
        1,
        COMMAND,
        command_request(&local.repo, "removed", &note, "unknown", None),
    );
    assert_eq!(asked["state"], "pending");
    assert_eq!(asked["title"], single["title"]);
}
