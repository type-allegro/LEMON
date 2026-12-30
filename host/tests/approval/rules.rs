//! A6 to A9 and A16 (docs/extension.md sections 8.4 and 8.8): LEMON rules, and the rule methods.
use super::local::{Local, command_request, now, process};
use lemonade_host::{
    approval::{self, Approvals},
    journal::Shared,
};
use serde_json::{Value, json};
use std::fs;

const COMMAND: &str = "item/commandExecution/requestApproval";

fn asking() -> Value {
    json!({"edit": "ask", "bash": "ask", "web": "ask"})
}

fn bash(local: &Local, session: i64, command: &str, call: &str) -> Value {
    local.ask_claude(session, "Bash", json!({ "command": command }), call)
}

#[test]
fn a6_a_command_prefix_rule_approves_its_commands_and_no_other() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let rule = local.save_rule(
        json!({"agent": "claude-code", "toolName": "Bash",
               "match": {"commandPrefix": ["npm", "test"]}, "session": null, "risk": []}),
        "a6-rule",
    );
    assert!(rule["id"].as_str().unwrap().starts_with("r-"));
    let first = bash(&local, session, "npm test", "c1");
    assert_eq!(
        first["decided"],
        json!({"decision": "allow", "message": ""})
    );
    assert_eq!(first["approval"]["state"], "approved");
    assert_eq!(first["approval"]["decidedBy"], "rule");
    assert_eq!(first["approval"]["rule"], rule["id"]);
    let second = bash(&local, session, "npm test -- -u", "c2");
    assert_eq!(second["approval"]["decidedBy"], "rule");
    let third = bash(&local, session, "npm install", "c3");
    assert!(third["decided"].is_null());
    assert_eq!(third["approval"]["state"], "pending");
    // A compound command is not one simple command: it asks.
    let fourth = bash(&local, session, "npm test && rm -rf src", "c4");
    assert_eq!(fourth["approval"]["state"], "pending");
    let summaries: Vec<String> = local
        .events()
        .iter()
        .filter(|e| e["kind"] == "approval" && e["detail"]["phase"] == "decided")
        .filter_map(|e| e["summary"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(
        summaries,
        ["Allowed by rule: npm test", "Allowed by rule: npm test"]
    );
}

/// A rule of a glob is said in words, not as `**` (section 8.4).
#[test]
fn the_timeline_says_in_words_what_a_rule_for_files_allowed() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    local.save_rule(
        json!({"agent": "claude-code", "toolName": "Edit",
               "match": {"pathGlob": "**"}, "session": null, "risk": []}),
        "every-folder",
    );
    let input =
        json!({"file_path": local.repo.join("src/a.ts"), "old_string": "1", "new_string": "2"});
    let answer = local.ask_claude(session, "Edit", input, "c1");
    assert_eq!(answer["approval"]["decidedBy"], "rule");
    let decided = local
        .events()
        .into_iter()
        .find(|e| e["kind"] == "approval" && e["detail"]["phase"] == "decided")
        .unwrap();
    assert_eq!(decided["summary"], "Allowed by rule: Edits in every folder");
    assert_eq!(decided["summaryCode"]["code"], "approval.event.rule");
    assert_eq!(
        decided["summaryCode"]["args"]["match"],
        json!({"code": "approval.match.editAny", "args": {}, "text": "Edits in every folder"})
    );
}

/// The words the host gives the card are those of a rule that answers this very command the next
/// time (section 8.4); a command no rule of words answers has none, and no rule is made of it.
#[test]
fn a28_the_words_of_always_allow_answer_the_same_command_again_or_there_are_none() {
    let cases: &[(&str, Option<&[&str]>)] = &[
        ("npm test", Some(&["npm", "test"])),
        ("cd web && npm test", Some(&["npm", "test"])),
        ("CI=1 npm test -- -u", Some(&["npm", "test"])),
        (
            "/usr/bin/zsh -lc \"cargo build\"",
            Some(&["cargo", "build"]),
        ),
        ("touch \"a; b\"", Some(&["touch"])),
        ("npm test; git status --short", None),
        ("npm test 2>&1; echo \"EXIT=$?\"", None),
        ("npm test 2>&1 | tail", None),
        ("cd web && npm test && npm run lint", None),
        ("bash -lc \"npm test | tail\"", None),
        ("npm test &", None),
        ("npm test\ngit status", None),
        ("cat a > b", None),
        ("echo $(date)", None),
    ];
    for (at, (command, words)) in cases.iter().enumerate() {
        let local = Local::new();
        let claude = local.session("claude-code", None);
        let codex = local.session("codex", Some(process(&local.repo, asking())));
        let ask = |session: i64, turn: usize| {
            if session == claude {
                bash(&local, session, command, &format!("c-{turn}"))["approval"].clone()
            } else {
                let asked = command_request(
                    &local.repo,
                    &format!("item-{turn}"),
                    command,
                    "unknown",
                    None,
                );
                local.ask_codex(session, i64::try_from(turn).unwrap(), COMMAND, asked)
            }
        };
        for session in [claude, codex] {
            let first = ask(session, 1);
            assert_eq!(first["state"], "pending", "{command}");
            assert_eq!(first["detail"]["words"], json!(words), "{command}");
            let id = first["id"].as_str().unwrap();
            // As a client that sends no rule of its own does.
            for decision in ["allowSession", "allowAlways"] {
                if words.is_some() {
                    continue;
                }
                let (kind, _) = local.refused(
                    "approval.decide",
                    json!({"approval": id, "decision": decision, "change": format!("{decision}-{at}-{session}")}),
                );
                assert_eq!(kind, "invalid", "{command}: a rule for every command");
                assert_eq!(local.get(id)["state"], "pending", "{command}");
            }
            local.decide(
                id,
                if words.is_some() {
                    "allowAlways"
                } else {
                    "allow"
                },
                None,
                &format!("a28-{at}-{session}"),
            );
            let again = ask(session, 2);
            assert_eq!(
                again["decidedBy"],
                if words.is_some() {
                    json!("rule")
                } else {
                    Value::Null
                },
                "{command}: {again}"
            );
        }
    }
}

/// A rule for a program covers what the program does, not a file the shell writes for it nor
/// another program behind a pipe (section 8.4), from Claude Code and from Codex alike.
#[test]
fn a6_a_rule_for_a_program_does_not_cover_what_the_shell_writes_for_it() {
    let local = Local::new();
    let claude = local.session("claude-code", None);
    let codex = local.session("codex", Some(process(&local.repo, asking())));
    for tool in ["Bash", "command"] {
        local.save_rule(
            json!({"agent": "*", "toolName": tool, "match": {"commandPrefix": ["cat"]},
                   "session": null, "risk": []}),
            &format!("a6-cat-{tool}"),
        );
    }
    let covered = ["cat a", "cat a > /dev/null", "cat 'a > b'"];
    let asked = [
        "cat a > b",
        "cat a >> b",
        "cat a >| b",
        "cat a 2> b",
        "cat a &> b",
        "cat a | tee b",
        "cat a && rm b",
    ];
    for (at, command) in covered.iter().chain(&asked).enumerate() {
        let writes = command.contains(" b") && command.contains('>') && !command.contains('\'');
        let state = if at < covered.len() {
            "approved"
        } else {
            "pending"
        };
        let one = bash(&local, claude, command, &format!("claude-{at}"));
        assert_eq!(one["approval"]["state"], state, "Claude Code: {command}");
        assert_eq!(
            one["approval"]["detail"]["writes"] == true,
            writes,
            "{command}"
        );
        // Codex proposes a rule of its own for the first program of the line only.
        let mut params = command_request(
            &local.repo,
            &format!("codex-{at}"),
            "SCRIPT",
            "unknown",
            None,
        );
        params["command"] = json!(format!("/usr/bin/zsh -lc \"{command}\""));
        params["commandActions"] = json!([]);
        params["proposedExecpolicyAmendment"] = json!(["cat", "a"]);
        let other = local.ask_codex(codex, 100 + at as i64, COMMAND, params);
        assert_eq!(other["state"], state, "Codex: {command}");
        assert_eq!(other["detail"]["writes"] == true, writes, "{command}");
    }
}

#[test]
fn a7_with_always_ask_on_a_rule_approves_a_risky_call_only_when_made_for_that_risk() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let plain = local.save_rule(
        json!({"agent": "claude-code", "toolName": "Bash",
               "match": {"commandPrefix": ["git", "push"]}, "session": null, "risk": []}),
        "a7-plain",
    );
    let pushed = bash(&local, session, "git push --force", "p1");
    assert_eq!(pushed["approval"]["state"], "pending");
    let kinds: Vec<&str> = pushed["approval"]["risk"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["kind"].as_str())
        .collect();
    assert!(kinds.contains(&"force"), "{kinds:?}");
    // The kind of section 16.1 for a forced push is `force`.
    local.ok(
        "approval.removeRule",
        json!({"rule": plain["id"], "change": "a7-rm"}),
    );
    local.save_rule(
        json!({"agent": "claude-code", "toolName": "Bash",
               "match": {"commandPrefix": ["git", "push"]}, "session": null, "risk": ["force"]}),
        "a7-force",
    );
    let again = bash(&local, session, "git push --force", "p2");
    assert_eq!(again["approval"]["decidedBy"], "rule");
    // With the setting off, any matching rule approves.
    let setting = local.ok(
        "approval.configure",
        json!({"alwaysAsk": false, "change": "off-1"}),
    );
    assert_eq!(setting, json!({"alwaysAsk": false}));
    let stored: Value =
        serde_json::from_str(&fs::read_to_string(local.root.join("settings.json")).unwrap())
            .unwrap();
    assert_eq!(stored, json!({"v": 1, "risk": {"alwaysAsk": false}}));
    local.save_rule(
        json!({"agent": "claude-code", "toolName": "Bash",
               "match": {"commandPrefix": ["curl"]}, "session": null, "risk": []}),
        "a7-curl",
    );
    let fetched = bash(&local, session, "curl https://example.invalid/x", "p3");
    assert_eq!(fetched["approval"]["decidedBy"], "rule");
    // The same change again returns the stored result; other content is a conflict.
    assert_eq!(
        local.ok(
            "approval.configure",
            json!({"alwaysAsk": false, "change": "off-1"})
        ),
        json!({"alwaysAsk": false})
    );
    assert_eq!(
        local
            .refused(
                "approval.configure",
                json!({"alwaysAsk": true, "change": "off-1"})
            )
            .0,
        "conflict"
    );
    local.ok(
        "approval.configure",
        json!({"alwaysAsk": true, "change": "on-1"}),
    );
    let risky = bash(&local, session, "curl https://example.invalid/y", "p4");
    assert_eq!(risky["approval"]["state"], "pending");
}

#[test]
fn a8_a_paused_session_asks_even_when_a_rule_matches() {
    let local = Local::new();
    let session = local.session("claude-code", Some(process(&local.repo, asking())));
    local.save_rule(
        json!({"agent": "*", "toolName": "Bash", "match": {"commandPrefix": ["npm", "test"]},
               "session": null, "risk": []}),
        "a8-rule",
    );
    local.set_state(session, "paused");
    let asked = bash(&local, session, "npm test", "a8");
    assert_eq!(asked["approval"]["state"], "pending");
    local.set_state(session, "running");
    let running = bash(&local, session, "npm test", "a8b");
    assert_eq!(running["approval"]["decidedBy"], "rule");
    // Held at its hooks (section 4.13): it reads as paused whatever its agent does underneath.
    let held = local
        .journal
        .with(|j| j.control_record(session, "pause", None, 1));
    held.unwrap();
    let asked = bash(&local, session, "npm test", "a8c");
    assert_eq!(asked["approval"]["state"], "pending");
}

#[test]
fn a9_the_default_read_only_rule_approves_a_codex_read() {
    let local = Local::new();
    let session = local.session("codex", Some(process(&local.repo, asking())));
    let rules = local.rules();
    let defaults: Vec<&Value> = rules
        .iter()
        .filter(|r| r["match"] == json!({"readOnly": true}))
        .collect();
    assert_eq!(defaults.len(), 2, "one per agent: {rules:?}");
    assert!(
        defaults
            .iter()
            .any(|r| r["agent"] == "codex" && r["toolName"] == "command")
    );
    assert!(
        defaults
            .iter()
            .any(|r| r["agent"] == "claude-code" && r["toolName"] == "Bash")
    );
    let read = local.ask_codex(
        session,
        5,
        COMMAND,
        command_request(&local.repo, "item-a9", "cat README.md", "read", None),
    );
    assert_eq!(read["state"], "approved");
    assert_eq!(read["decidedBy"], "rule");
    assert_eq!(
        local.driven.answers(),
        vec![(session, json!(5), json!({"decision": "accept"}))]
    );
    let write = local.ask_codex(
        session,
        6,
        COMMAND,
        command_request(&local.repo, "item-a9b", "touch x.txt", "unknown", None),
    );
    assert_eq!(write["state"], "pending");
    // A removed default is not made again.
    let codex_default = defaults.iter().find(|r| r["agent"] == "codex").unwrap();
    local.ok(
        "approval.removeRule",
        json!({"rule": codex_default["id"], "change": "a9-rm"}),
    );
    assert!(local.rules().iter().all(|r| r["id"] != codex_default["id"]));
}

#[test]
fn a16_a_path_glob_rule_for_all_agents_limited_to_one_session() {
    let local = Local::new();
    let mine = local.session("claude-code", None);
    let other = local.session("claude-code", None);
    local.save_rule(
        json!({"agent": "*", "toolName": "Edit", "match": {"pathGlob": "src/**"},
               "session": mine, "risk": []}),
        "a16-rule",
    );
    let edit = |session: i64, path: &str, call: &str| {
        local.ask_claude(
            session,
            "Write",
            json!({"file_path": local.repo.join(path), "content": "x\n"}),
            call,
        )
    };
    assert_eq!(
        edit(mine, "src/a.ts", "e1")["approval"]["decidedBy"],
        "rule"
    );
    assert_eq!(
        edit(mine, "test/b.ts", "e2")["approval"]["state"],
        "pending"
    );
    assert_eq!(
        edit(other, "src/a.ts", "e3")["approval"]["state"],
        "pending"
    );
    // Rules live in LEMON: no agent settings file was written.
    for path in [".claude", ".codex", ".cursor"] {
        assert!(!local.repo.join(path).exists(), "{path}");
    }
}

#[test]
fn rules_are_saved_edited_listed_and_removed_once_per_change() {
    let local = Local::new();
    let session = local.session("codex", None);
    let saved = local.save_rule(
        json!({"agent": "codex", "toolName": "command", "match": {"commandPrefix": ["cargo", "test"]},
               "session": null, "risk": []}),
        "save-1",
    );
    let again = local.save_rule(
        json!({"agent": "codex", "toolName": "command", "match": {"commandPrefix": ["cargo", "test"]},
               "session": null, "risk": []}),
        "save-1",
    );
    assert_eq!(saved, again, "the same change returns the stored rule");
    let (kind, _) = local.refused(
        "approval.saveRule",
        json!({"rule": {"workspace": local.workspace, "agent": "*", "toolName": "Bash",
                        "match": {"any": true}, "session": null, "risk": []}, "change": "save-1"}),
    );
    assert_eq!(kind, "conflict");
    let edited = local.save_rule(
        json!({"id": saved["id"], "agent": "*", "toolName": "command",
               "match": {"commandPrefix": ["cargo"]}, "session": session, "risk": ["network"],
               "created": saved["created"], "seq": saved["seq"]}),
        "edit-1",
    );
    assert_eq!(edited["id"], saved["id"]);
    assert_eq!(edited["created"], saved["created"]);
    assert_eq!(edited["agent"], "*");
    assert_eq!(edited["match"], json!({"commandPrefix": ["cargo"]}));
    assert_eq!(edited["session"], json!(session));
    assert_eq!(edited["risk"], json!(["network"]));
    assert!(edited["seq"].as_i64() > saved["seq"].as_i64());
    let listed = local.rules();
    assert!(listed.iter().any(|r| r == &edited));
    for (bad, change) in [
        (
            json!({"agent": "gemini", "toolName": "Bash", "match": {"any": true}}),
            "b1",
        ),
        (
            json!({"agent": "*", "toolName": "", "match": {"any": true}}),
            "b2",
        ),
        (
            json!({"agent": "*", "toolName": "Bash", "match": {"pathGlob": "/etc/**"}}),
            "b3",
        ),
        (
            json!({"agent": "*", "toolName": "Bash", "match": {"any": true}, "risk": ["git-force"]}),
            "b4",
        ),
    ] {
        let mut rule = bad;
        rule["workspace"] = json!(local.workspace);
        let (kind, _) = local.refused("approval.saveRule", json!({"rule": rule, "change": change}));
        assert_eq!(kind, "invalid", "{change}");
    }
    let removed = local.ok(
        "approval.removeRule",
        json!({"rule": saved["id"], "change": "rm-1"}),
    );
    assert_eq!(removed, json!({"removed": true}));
    assert_eq!(
        local.ok(
            "approval.removeRule",
            json!({"rule": saved["id"], "change": "rm-1"})
        ),
        json!({"removed": true})
    );
    assert!(local.rules().iter().all(|r| r["id"] != saved["id"]));
    let (kind, _) = local.refused(
        "approval.saveRule",
        json!({"rule": {"id": saved["id"], "workspace": local.workspace, "agent": "*",
                        "toolName": "Bash", "match": {"any": true}, "session": null, "risk": []},
               "change": "edit-removed"}),
    );
    assert_eq!(kind, "not_found");
    let (kind, _) = local.refused(
        "approval.removeRule",
        json!({"rule": "r-nothing", "change": "rm-2"}),
    );
    assert_eq!(kind, "not_found");
    let (kind, _) = local.refused("approval.rules", json!({"workspace": "w-nothing"}));
    assert_eq!(kind, "not_found");
}

#[test]
fn always_allow_saves_the_prefilled_rule_and_only_for_this_session_limits_it() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let first = bash(&local, session, "CI=1 npm install date-fns@4", "aa1");
    let id = first["approval"]["id"].as_str().unwrap();
    local.decide(id, "allowAlways", None, "aa1-allow");
    let rule = local
        .rules()
        .into_iter()
        .find(|r| r["match"] == json!({"commandPrefix": ["npm", "install"]}))
        .expect("the prefilled rule");
    assert_eq!(rule["agent"], "claude-code");
    assert_eq!(rule["toolName"], "Bash");
    assert!(rule["session"].is_null());
    // The risk kinds of the request: `npm install` reaches the network and changes package.json
    // and package-lock.json (section 16).
    assert_eq!(rule["risk"], json!(["network", "dependencies"]));
    let next = bash(&local, session, "npm install left-pad", "aa2");
    assert_eq!(next["approval"]["decidedBy"], "rule");
    let edit = local.ask_claude(
        session,
        "Write",
        json!({"file_path": local.repo.join("src/x/new.ts"), "content": "x\n"}),
        "aa3",
    );
    local.decide(
        edit["approval"]["id"].as_str().unwrap(),
        "allowSession",
        None,
        "aa3-allow",
    );
    let scoped = local
        .rules()
        .into_iter()
        .find(|r| r["match"] == json!({"pathGlob": "src/x/**"}))
        .expect("the session rule");
    assert_eq!(scoped["session"], json!(session));
    // A rule sent with the decision is the one saved.
    let web = local.ask_claude(
        session,
        "WebFetch",
        json!({"url": "https://example.invalid"}),
        "aa4",
    );
    local.ok(
        "approval.decide",
        json!({"approval": web["approval"]["id"], "decision": "allowAlways", "change": "aa4-allow",
               "rule": {"match": {"any": true}, "agent": "*", "session": null, "risk": ["network"]}}),
    );
    assert!(local.rules().iter().any(|r| r["toolName"] == "WebFetch"
        && r["agent"] == "*"
        && r["risk"] == json!(["network"])));
}

#[test]
fn reading_the_rules_twice_leaves_the_journal_seq_where_it_was() {
    let local = Local::new();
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
    // The first read stores the default rules of the workspace: that is a change.
    let first = local.rules();
    assert!(!first.is_empty(), "the default rules are listed");
    let after_first = seq();
    // Reading again stores nothing, so nothing moves the seq that `journal.wait` watches.
    let second = local.rules();
    assert_eq!(first, second);
    assert_eq!(
        seq(),
        after_first,
        "a second approval.rules moved the journal seq"
    );
    local.rules();
    assert_eq!(
        seq(),
        after_first,
        "a third approval.rules moved the journal seq"
    );
}

/// \`kind:severity\` and the sentence of each signal of a request's \`risk\`, in order.
fn risk_of(asked: &Value) -> Vec<(String, String)> {
    asked["approval"]["risk"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                format!(
                    "{}:{}",
                    s["kind"].as_str().unwrap(),
                    s["severity"].as_str().unwrap()
                ),
                s["text"]["text"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[test]
fn a_request_lists_the_dependency_manifests_it_changes_and_a_rule_needs_that_risk_too() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let asked = bash(&local, session, "npm install date-fns@4", "dep1");
    assert_eq!(asked["approval"]["state"], "pending");
    assert_eq!(
        risk_of(&asked),
        [
            (
                "network:warn".to_owned(),
                "Network command: npm install".to_owned()
            ),
            (
                "dependencies:warn".to_owned(),
                "Changes package.json and package-lock.json".to_owned()
            ),
        ]
    );
    let deps = &asked["approval"]["risk"][1];
    assert_eq!(
        deps["text"],
        json!({"code": "risk.dependencies.two",
               "args": {"file": "package.json", "other": "package-lock.json"},
               "text": "Changes package.json and package-lock.json"})
    );
    assert_eq!(deps["command"], "npm install date-fns@4");
    assert_eq!(deps["approval"], asked["approval"]["id"]);
    assert!(deps["event"].is_null());
    // Each package manager names its own files; an edit names the edited file.
    for (command, text) in [
        ("pnpm add zod", "Changes package.json and pnpm-lock.yaml"),
        ("yarn remove react", "Changes package.json and yarn.lock"),
        ("cargo add serde", "Changes Cargo.toml and Cargo.lock"),
        ("go mod tidy", "Changes go.mod and go.sum"),
    ] {
        let asked = bash(&local, session, command, &format!("dep-{}", command.len()));
        let found: Vec<String> = risk_of(&asked)
            .into_iter()
            .filter(|(kind, _)| kind == "dependencies:warn")
            .map(|(_, text)| text)
            .collect();
        assert_eq!(found, [text], "{command}");
    }
    fs::write(local.repo.join("Cargo.toml"), "a\n").unwrap();
    let edit = local.ask_claude(
        session,
        "Edit",
        json!({"file_path": local.repo.join("Cargo.toml"), "old_string": "a", "new_string": "b"}),
        "dep-edit",
    );
    assert_eq!(
        risk_of(&edit),
        [(
            "dependencies:warn".to_owned(),
            "Changes Cargo.toml".to_owned()
        )]
    );
    // Only network, and nothing.
    let curl = bash(
        &local,
        session,
        "curl -s https://example.invalid/x",
        "dep-curl",
    );
    assert_eq!(
        risk_of(&curl)
            .into_iter()
            .map(|(kind, _)| kind)
            .collect::<Vec<_>>(),
        ["network:warn"]
    );
    let source = local.ask_claude(
        session,
        "Write",
        json!({"file_path": local.repo.join("src/dep.ts"), "content": "x\n"}),
        "dep-src",
    );
    assert!(risk_of(&source).is_empty());
    // With lemon.risk.alwaysAsk on, a rule made for network alone does not approve it; one made
    // for both kinds does (sections 8.4 and 16.1).
    local.save_rule(
        json!({"agent": "claude-code", "toolName": "Bash",
               "match": {"commandPrefix": ["npm", "install"]}, "session": null,
               "risk": ["network"]}),
        "dep-rule-net",
    );
    let again = bash(&local, session, "npm install left-pad", "dep2");
    assert_eq!(again["approval"]["state"], "pending");
    local.save_rule(
        json!({"agent": "claude-code", "toolName": "Bash",
               "match": {"commandPrefix": ["npm", "install"]}, "session": null,
               "risk": ["network", "dependencies"]}),
        "dep-rule-both",
    );
    let third = bash(&local, session, "npm install left-pad", "dep3");
    assert_eq!(third["approval"]["decidedBy"], "rule");
    // The kind is one of section 16: a rule may list it, and an unknown kind is refused.
    let (kind, message) = local.refused(
        "approval.saveRule",
        json!({"rule": {"workspace": local.workspace, "agent": "*", "toolName": "Bash",
                        "match": {"commandPrefix": ["cargo", "add"]}, "session": null,
                        "risk": ["packages"]},
               "change": "dep-rule-bad"}),
    );
    assert_eq!(kind, "invalid");
    assert!(message.contains("dependencies"), "{message}");
}

/// Where a rule from `allowAlways` counts is the person's choice; the rest of one for all projects is
/// what the host offers, for work of the app as for a hook (docs/inside.md section 6).
#[test]
fn a_rule_for_all_projects_is_one_that_the_request_offers() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let asked = bash(&local, session, "git push origin main", "all-1");
    let decide = |decision: &str, change: &str, more: Value| {
        let mut rule = json!({"match": {"commandPrefix": ["git", "push"]}, "agent": "*",
                              "session": null, "risk": ["network"], "everywhere": true});
        for (name, value) in more.as_object().unwrap() {
            rule[name] = value.clone();
        }
        json!({"approval": asked["approval"]["id"], "decision": decision, "change": change,
               "rule": rule})
    };
    for (change, decision, more) in [
        (
            "words",
            "allowAlways",
            json!({"match": {"commandPrefix": ["git"]}}),
        ),
        ("every", "allowAlways", json!({"match": {"any": true}})),
        ("risk", "allowAlways", json!({"risk": ["network", "force"]})),
        ("session", "allowAlways", json!({"session": session})),
        ("once", "allowSession", json!({})),
    ] {
        let (kind, _) = local.refused("approval.decide", decide(decision, change, more));
        assert_eq!(kind, "invalid", "{change}");
    }
    let everywhere = || {
        let listed = local.ok("approval.rules", json!({"workspace": "*"}));
        listed["rules"].as_array().unwrap().clone()
    };
    assert!(everywhere().is_empty());
    local.ok("approval.decide", decide("allowAlways", "kept", json!({})));
    let [rule] = &everywhere()[..] else {
        panic!("not one rule: {:?}", everywhere());
    };
    assert_eq!(rule["workspace"], "*");
    assert_eq!(rule["risk"], json!(["network"]));
    assert!(local.rules().contains(rule), "the list of a project has it");
    let next = bash(&local, session, "git push origin dev", "all-2");
    assert_eq!(next["approval"]["rule"], rule["id"]);
    let force = bash(&local, session, "git push --force", "all-3");
    assert_eq!(force["approval"]["state"], "pending");
}

/// A rule of all projects that was removed is saved again as it was listed. It is one of no session.
#[test]
fn a_rule_of_all_projects_is_saved_again_and_never_for_one_session() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let rule = json!({"workspace": "*", "agent": "*", "toolName": "Bash",
                      "match": {"commandPrefix": ["touch"]}, "session": null, "risk": [],
                      "used": 7, "last": 5});
    let saved = local.ok(
        "approval.saveRule",
        json!({"rule": rule, "change": "again"}),
    );
    assert_eq!(
        [&saved["workspace"], &saved["used"]],
        [&json!("*"), &json!(0)]
    );
    assert_eq!(saved["last"], Value::Null);
    let mut of_one = rule;
    of_one["session"] = json!(session);
    let (kind, _) = local.refused(
        "approval.saveRule",
        json!({"rule": of_one, "change": "of-one"}),
    );
    assert_eq!(kind, "invalid");
}

/// The use of a rule is a change of its request. The rule keeps its `seq`, else one use of a rule of
/// all projects would have every project read again.
#[test]
fn each_request_a_rule_answers_is_counted_and_an_edit_keeps_the_count() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let rule = local.save_rule(
        json!({"agent": "*", "toolName": "Bash", "match": {"commandPrefix": ["touch"]},
               "session": null, "risk": []}),
        "count",
    );
    let find = || {
        let found = local.rules().into_iter().find(|r| r["id"] == rule["id"]);
        found.unwrap()
    };
    assert_eq!(
        [&find()["used"], &find()["last"]],
        [&json!(0), &Value::Null]
    );
    let mut decided = Value::Null;
    for call in 1..=3 {
        let asked = bash(&local, session, "touch a", &format!("count-{call}"));
        decided = asked["approval"]["decided"].clone();
        assert_eq!([&find()["used"], &find()["last"]], [&json!(call), &decided]);
    }
    assert_eq!(find()["seq"], rule["seq"]);
    let mut wider = find();
    wider["match"] = json!({"commandPrefix": ["touch", "a"]});
    let edited = local.save_rule(wider, "count-edit");
    assert_eq!([&edited["used"], &edited["last"]], [&json!(3), &decided]);
}

/// A store from before the counting: the requests it has say how often each rule was used.
#[test]
fn the_rules_of_an_older_store_begin_with_the_requests_they_answered() {
    let local = Local::new();
    let session = local.session("claude-code", None);
    let rule = local.save_rule(
        json!({"agent": "*", "toolName": "Bash", "match": {"commandPrefix": ["touch"]},
               "session": null, "risk": []}),
        "older",
    );
    for call in ["older-1", "older-2"] {
        bash(&local, session, "touch a", call);
    }
    let asked = bash(&local, session, "mkdir a", "older-3");
    let id = asked["approval"]["id"].as_str().unwrap();
    local.decide(id, "allow", None, "older-allow");
    let before = local.rules();
    local
        .journal
        .with(|j| {
            j.db_for_tests()
                .execute_batch(
                    "ALTER TABLE approval_rules DROP COLUMN used;
                     ALTER TABLE approval_rules DROP COLUMN last;",
                )
                .unwrap();
            Ok(())
        })
        .unwrap();
    let next = Shared::open(&local.root);
    let listed = approval::call_method(
        &Approvals::new(&local.root),
        &next,
        "approval.rules",
        &json!({"workspace": local.workspace}),
        now(),
    )
    .unwrap();
    assert_eq!(listed["rules"], json!(before));
    let used = before.iter().find(|r| r["id"] == rule["id"]).unwrap();
    assert_eq!(used["used"], 2);
}
