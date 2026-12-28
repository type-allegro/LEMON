//! The Tools choice of a driven session (docs/extension.md sections 7.4 and 8.4): `session.tools`
//! stores the choice as `process.tools` and makes the session rules agree, removing one of those
//! rules sets its choice to `ask`, a running session's state changes keep the stored choice, and a
//! resumed session starts with it. Synthetic data only: the stand-in Claude Code of section 7.9
//! through a served host, and the session and approval modules in this process.
use super::local::{Local, process};
use super::support::{Client, Rig, wait_for};
use lemonade_host::session::{self, Sessions};
use serde_json::{Value, json};
use std::time::Duration;

const SECOND: Duration = Duration::from_secs(1);

fn choice(edit: &str, bash: &str, web: &str) -> Value {
    json!({"edit": edit, "bash": bash, "web": web})
}

/// The rules of the workspace limited to `session` whose tool family is `tool_name`'s.
fn session_rules(
    client: &mut Client,
    workspace: &str,
    session: i64,
    tool_name: &str,
) -> Vec<Value> {
    client.ok("approval.rules", json!({"workspace": workspace}))["rules"]
        .as_array()
        .cloned()
        .unwrap()
        .into_iter()
        .filter(|r| r["session"] == json!(session) && r["toolName"] == tool_name)
        .collect()
}

/// The one Bash rule of the Tools choice of `session` (section 7.4: any command).
fn bash_rule(client: &mut Client, workspace: &str, session: i64) -> Option<Value> {
    let rules = session_rules(client, workspace, session, "Bash");
    assert!(rules.len() <= 1, "one Bash rule at most: {rules:?}");
    let rule = rules.into_iter().next()?;
    assert_eq!(rule["match"], json!({"any": true}), "{rule}");
    assert_eq!(rule["agent"], "claude-code", "{rule}");
    Some(rule)
}

fn tools_of(client: &mut Client, session: i64) -> Value {
    client.show(session)["session"]["process"]["tools"].clone()
}

/// The approvals of `session`, oldest first.
fn approvals_of(client: &mut Client, session: i64) -> Vec<Value> {
    let mut list: Vec<Value> = client.ok("approval.list", json!({}))["approvals"]
        .as_array()
        .cloned()
        .unwrap()
        .into_iter()
        .filter(|a| a["session"] == json!(session))
        .collect();
    list.reverse();
    list
}

fn pending_of(client: &mut Client, session: i64) -> Value {
    wait_for(20 * SECOND, "the stand-in's pending approval", || {
        approvals_of(client, session)
            .into_iter()
            .find(|a| a["state"] == "pending")
    })
}

/// A served host with the stand-in Claude Code playing `scenario`, and a session it started with
/// `tools`, idle after its first turn.
fn started(rig: &mut Rig, scenario: Value, tools: Value, change: &str) -> (Client, String, i64) {
    rig.scenario("claude", scenario);
    let mut client = rig.serve();
    let workspace = rig.workspace(&mut client);
    let started = client.ok(
        "session.start",
        json!({"workspace": workspace, "tool": "claude-code", "mode": "direct",
               "prompt": "Get ready", "tools": tools, "change": change}),
    );
    let session = started["session"].as_i64().unwrap();
    client.wait_state(session, "idle", 20 * SECOND);
    (client, workspace, session)
}

/// A turn of the stand-in that runs `touch <file>` after asking for Bash.
fn bash_turn(file: &str, result: &str) -> [Value; 4] {
    [
        json!({"expect": "user"}),
        json!({"approve": {"tool": "Bash"}}),
        json!({"run": format!("touch {file}")}),
        json!({"result": result}),
    ]
}

#[test]
fn session_tools_makes_the_bash_rule_ask_removes_it_and_allow_makes_it_again() {
    let mut rig = Rig::new();
    let mut steps = vec![json!({"expect": "user"}), json!({"result": "Ready."})];
    steps.extend(bash_turn("first.txt", "One."));
    steps.extend(bash_turn("second.txt", "Two."));
    steps.extend(bash_turn("third.txt", "Three."));
    let (mut client, workspace, session) = started(
        &mut rig,
        json!(steps),
        choice("allow", "ask", "ask"),
        "tools-start",
    );
    assert!(bash_rule(&mut client, &workspace, session).is_none());
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "ask", "ask")
    );

    // Allow: the session rule of section 7.4, and the choice in `process.tools`.
    let params = json!({"session": session, "tools": choice("allow", "allow", "ask"),
                        "change": "tools-allow"});
    let allowed = client.ok("session.tools", params.clone());
    assert_eq!(allowed["id"], json!(session), "{allowed}");
    assert_eq!(allowed["process"]["tools"], choice("allow", "allow", "ask"));
    let rule = bash_rule(&mut client, &workspace, session).expect("the Bash rule of the choice");
    // The same change again returns the stored result; other params with it are a conflict.
    assert_eq!(client.ok("session.tools", params), allowed);
    let (kind, _) = client.refused(
        "session.tools",
        json!({"session": session, "tools": choice("ask", "ask", "ask"), "change": "tools-allow"}),
    );
    assert_eq!(kind, "conflict");

    // A Bash request of the session is approved by that rule, and the driver's state changes
    // (it started with bash ask) keep the stored choice.
    client.ok(
        "session.send",
        json!({"session": session, "text": "first", "change": "send-1"}),
    );
    wait_for(20 * SECOND, "first.txt", || {
        rig.repo.join("first.txt").exists().then_some(())
    });
    client.wait_state(session, "idle", 20 * SECOND);
    let first = approvals_of(&mut client, session);
    assert_eq!(first.len(), 1, "{first:?}");
    assert_eq!(first[0]["state"], "approved");
    assert_eq!(first[0]["decidedBy"], "rule");
    assert_eq!(first[0]["rule"], rule["id"]);
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "allow", "ask")
    );

    // Back to ask: the rule goes, and the next Bash request waits for the person.
    let asked = client.ok(
        "session.tools",
        json!({"session": session, "tools": choice("allow", "ask", "ask"), "change": "tools-ask"}),
    );
    assert_eq!(asked["process"]["tools"], choice("allow", "ask", "ask"));
    assert!(bash_rule(&mut client, &workspace, session).is_none());
    client.ok(
        "session.send",
        json!({"session": session, "text": "second", "change": "send-2"}),
    );
    let waiting = pending_of(&mut client, session);
    assert_eq!(waiting["title"]["text"], "Run touch second.txt");
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "ask", "ask")
    );
    client.ok(
        "approval.decide",
        json!({"approval": waiting["id"], "decision": "deny", "change": "deny-2"}),
    );
    client.wait_state(session, "idle", 20 * SECOND);
    assert!(!rig.repo.join("second.txt").exists());

    // Allow again: the removed rule is made again, with the same ID.
    client.ok(
        "session.tools",
        json!({"session": session, "tools": choice("allow", "allow", "ask"),
               "change": "tools-again"}),
    );
    let again = bash_rule(&mut client, &workspace, session).expect("the rule made again");
    assert_eq!(again["id"], rule["id"]);
    client.ok(
        "session.send",
        json!({"session": session, "text": "third", "change": "send-3"}),
    );
    wait_for(20 * SECOND, "third.txt", || {
        rig.repo.join("third.txt").exists().then_some(())
    });
    client.wait_state(session, "idle", 20 * SECOND);
    let third = approvals_of(&mut client, session).pop().unwrap();
    assert_eq!(third["decidedBy"], "rule");
    assert_eq!(third["rule"], rule["id"]);
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "allow", "ask")
    );
    rig.stop_host();
}

#[test]
fn removing_a_tools_rule_sets_its_choice_to_ask_and_the_running_session_keeps_it() {
    let mut rig = Rig::new();
    let mut steps = vec![json!({"expect": "user"}), json!({"result": "Ready."})];
    steps.extend(bash_turn("next.txt", "Next."));
    let (mut client, workspace, session) = started(
        &mut rig,
        json!(steps),
        choice("allow", "allow", "ask"),
        "rm-start",
    );
    let rule = bash_rule(&mut client, &workspace, session).expect("the Bash rule of the choice");
    client.ok(
        "approval.removeRule",
        json!({"rule": rule["id"], "change": "rm-bash"}),
    );
    assert!(bash_rule(&mut client, &workspace, session).is_none());
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "ask", "ask")
    );
    // The driver started with bash allow: its next state changes keep the stored ask.
    client.ok(
        "session.send",
        json!({"session": session, "text": "next", "change": "rm-send"}),
    );
    let waiting = pending_of(&mut client, session);
    assert_eq!(waiting["title"]["text"], "Run touch next.txt");
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "ask", "ask")
    );
    client.ok(
        "approval.decide",
        json!({"approval": waiting["id"], "decision": "allow", "change": "rm-allow"}),
    );
    wait_for(20 * SECOND, "next.txt", || {
        rig.repo.join("next.txt").exists().then_some(())
    });
    client.wait_state(session, "idle", 20 * SECOND);
    assert_eq!(
        tools_of(&mut client, session),
        choice("allow", "ask", "ask")
    );
    // The picker's allow makes the removed rule again.
    client.ok(
        "session.tools",
        json!({"session": session, "tools": choice("allow", "allow", "ask"),
               "change": "rm-tools-allow"}),
    );
    let again = bash_rule(&mut client, &workspace, session).expect("the rule made again");
    assert_eq!(again["id"], rule["id"]);
    rig.stop_host();
}

#[test]
fn a_resumed_session_starts_with_the_stored_choice() {
    let mut rig = Rig::new();
    let (mut client, workspace, session) = started(
        &mut rig,
        json!([{"expect": "user"}, {"result": "Ready."}]),
        choice("allow", "ask", "ask"),
        "resume-start",
    );
    client.ok(
        "session.tools",
        json!({"session": session, "tools": choice("ask", "allow", "allow"),
               "change": "resume-tools"}),
    );
    client.ok(
        "session.stop",
        json!({"session": session, "change": "resume-stop"}),
    );
    client.wait_state(session, "ended", 20 * SECOND);
    assert_eq!(
        tools_of(&mut client, session),
        choice("ask", "allow", "allow")
    );
    rig.scenario("claude", json!(bash_turn("resumed.txt", "Resumed.")));
    let resumed = client.ok(
        "session.resume",
        json!({"session": session, "change": "resume-1"}),
    );
    assert_eq!(resumed["process"]["tools"], choice("ask", "allow", "allow"));
    wait_for(20 * SECOND, "resumed.txt", || {
        rig.repo.join("resumed.txt").exists().then_some(())
    });
    client.wait_state(session, "idle", 20 * SECOND);
    let approval = approvals_of(&mut client, session).pop().unwrap();
    assert_eq!(approval["decidedBy"], "rule", "{approval}");
    assert_eq!(
        tools_of(&mut client, session),
        choice("ask", "allow", "allow")
    );
    assert!(session_rules(&mut client, &workspace, session, "Edit").is_empty());
    assert_eq!(
        session_rules(&mut client, &workspace, session, "WebFetch").len(),
        1
    );
    rig.stop_host();
}

// ---------------------------------------------------------------------------- in this process

/// `session.*` of the session module in this process, on the journal of `local`.
fn session_call(
    local: &Local,
    sessions: &Sessions,
    method: &str,
    params: Value,
) -> Result<Value, (String, String)> {
    session::call_method(
        sessions,
        &local.journal,
        method,
        &params,
        super::local::now(),
    )
    .map_err(|e| (e.kind.as_str().to_owned(), e.message))
}

/// The rules of `session`, by tool name.
fn rules_of(local: &Local, session: i64) -> Vec<(String, Value)> {
    let mut found: Vec<(String, Value)> = local
        .rules()
        .into_iter()
        .filter(|r| r["session"] == json!(session))
        .map(|r| {
            (
                r["toolName"].as_str().unwrap().to_owned(),
                r["match"].clone(),
            )
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

fn stored_tools(local: &Local, session: i64) -> Value {
    local
        .journal
        .with(|j| {
            let text: String = j
                .db_for_tests()
                .query_row("SELECT process FROM sessions WHERE id=?1", [session], |r| {
                    r.get(0)
                })
                .unwrap();
            Ok(serde_json::from_str::<Value>(&text).unwrap()["tools"].clone())
        })
        .unwrap()
}

#[test]
fn a_codex_session_gets_the_three_session_rules_and_each_removal_asks_again() {
    let local = Local::new();
    let sessions = Sessions::new(&local.root);
    let session = local.session(
        "codex",
        Some(process(&local.repo, choice("ask", "ask", "ask"))),
    );
    let changed = session_call(
        &local,
        &sessions,
        "session.tools",
        json!({"session": session, "tools": choice("allow", "allow", "allow"), "change": "c-all"}),
    )
    .unwrap();
    assert_eq!(
        changed["process"]["tools"],
        choice("allow", "allow", "allow")
    );
    assert_eq!(
        rules_of(&local, session),
        vec![
            ("Edit".to_owned(), json!({"pathGlob": "**"})),
            ("WebFetch".to_owned(), json!({"any": true})),
            ("command".to_owned(), json!({"any": true})),
        ]
    );
    // Each removal from a Rules list sets that choice, and only that one, to ask.
    for (tool_name, expected) in [
        ("command", choice("allow", "ask", "allow")),
        ("Edit", choice("ask", "ask", "allow")),
        ("WebFetch", choice("ask", "ask", "ask")),
    ] {
        let rule = local
            .rules()
            .into_iter()
            .find(|r| r["session"] == json!(session) && r["toolName"] == tool_name)
            .unwrap();
        local.ok(
            "approval.removeRule",
            json!({"rule": rule["id"], "change": format!("rm-{tool_name}")}),
        );
        assert_eq!(stored_tools(&local, session), expected, "{tool_name}");
    }
    assert!(rules_of(&local, session).is_empty());
    // The same choice again, with a new change, stores nothing: the journal `seq` stays.
    let seq = || {
        local
            .journal
            .with(|j| {
                Ok(j.db_for_tests()
                    .query_row("SELECT value FROM meta WHERE key='seq'", [], |r| {
                        r.get::<_, i64>(0)
                    })
                    .unwrap())
            })
            .unwrap()
    };
    let before = seq();
    session_call(
        &local,
        &sessions,
        "session.tools",
        json!({"session": session, "tools": choice("ask", "ask", "ask"), "change": "c-same"}),
    )
    .unwrap();
    assert_eq!(seq(), before, "an unchanged choice moved the journal seq");
    // A rule that the person made for the session is not a Tools rule: removing it changes no
    // choice.
    session_call(
        &local,
        &sessions,
        "session.tools",
        json!({"session": session, "tools": choice("ask", "allow", "ask"), "change": "c-bash"}),
    )
    .unwrap();
    let own = local.save_rule(
        json!({"agent": "codex", "toolName": "command", "match": {"commandPrefix": ["npm"]},
               "session": session, "risk": []}),
        "own-rule",
    );
    local.ok(
        "approval.removeRule",
        json!({"rule": own["id"], "change": "rm-own"}),
    );
    assert_eq!(stored_tools(&local, session), choice("ask", "allow", "ask"));
}

#[test]
fn only_a_driven_session_has_a_tools_choice() {
    let local = Local::new();
    let sessions = Sessions::new(&local.root);
    let observed = local.session("claude-code", None);
    let attached = local.session(
        "codex",
        Some(process(&local.repo, choice("ask", "ask", "ask"))),
    );
    local
        .journal
        .with(|j| {
            j.db_for_tests()
                .execute(
                    "UPDATE sessions SET control='attached' WHERE id=?1",
                    [attached],
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    for (session, change) in [(observed, "o-1"), (attached, "a-1")] {
        let refused = session_call(
            &local,
            &sessions,
            "session.tools",
            json!({"session": session, "tools": choice("allow", "allow", "allow"),
                   "change": change}),
        )
        .unwrap_err();
        assert_eq!(
            refused,
            (
                "invalid".to_owned(),
                "Tools can be chosen only for work that was started in LEMON.".to_owned()
            ),
            "{session}"
        );
    }
    assert!(rules_of(&local, attached).is_empty());
    assert_eq!(stored_tools(&local, attached), choice("ask", "ask", "ask"));
    let (kind, _) = session_call(
        &local,
        &sessions,
        "session.tools",
        json!({"session": 999_999, "tools": choice("allow", "ask", "ask"), "change": "n-1"}),
    )
    .unwrap_err();
    assert_eq!(kind, "not_found");
    let driven = local.session(
        "claude-code",
        Some(process(&local.repo, choice("ask", "ask", "ask"))),
    );
    let (kind, message) = session_call(
        &local,
        &sessions,
        "session.tools",
        json!({"session": driven, "tools": {"edit": "maybe", "bash": "ask", "web": "ask"},
               "change": "b-1"}),
    )
    .unwrap_err();
    assert_eq!(
        (kind.as_str(), message.as_str()),
        ("invalid", "Each tool choice must be allow or ask.")
    );
    let (kind, message) = session_call(
        &local,
        &sessions,
        "session.tools",
        json!({"session": driven, "tools": choice("ask", "ask", "ask"), "change": "b-2",
               "extra": 1}),
    )
    .unwrap_err();
    assert_eq!(kind, "invalid");
    assert!(message.contains("unknown field `extra`"), "{message}");
}
