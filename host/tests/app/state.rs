//! `app.state`, `call.list` and what the look tells the window (sections 5.8, 6.2, 6.6 and 9.1).
use crate::support::{Rig, running, text};
use lemonade_host::{
    app::callfile::{self, CallFile},
    plan,
};
use serde_json::{Value, json};
use std::fs;

fn after(rig: &Rig, seq: &Value) -> Value {
    rig.ok("app.state", json!({ "after": seq }))
}

/// The parts of an answer, by name.
fn parts(state: &Value) -> Vec<&str> {
    ["projects", "calls", "requests", "plan"]
        .into_iter()
        .filter(|part| state.get(part).is_some())
        .collect()
}

#[test]
fn a_part_that_did_not_change_is_left_out() {
    let rig = Rig::new();
    let empty = rig.ok("app.state", json!({}));
    assert_eq!(parts(&empty), ["projects", "calls", "requests"]);
    let file = rig.file("claude-code", "c-1", &rig.repo("shop"));
    let project = rig.call(&file)["project"]["id"].clone();
    let state = after(&rig, &empty["seq"]);
    assert_eq!(parts(&state), ["projects", "calls"]);
    assert_eq!(parts(&after(&rig, &state["seq"])), [""; 0]);
    let whole = rig.ok("app.state", json!({ "project": project }));
    assert_eq!(parts(&whole), ["projects", "calls", "requests", "plan"]);
    assert_eq!(whole["plan"], Value::Null);
    let same = rig.ok(
        "app.state",
        json!({ "project": project, "after": whole["seq"] }),
    );
    assert_eq!(parts(&same), [""; 0]);

    // A prompt changes tables of the engine only, and the call gets its title.
    rig.later(1_000);
    rig.hook(
        &file,
        "UserPromptSubmit",
        json!({ "prompt": "Add a cart\nwith a total" }),
    );
    let titled = after(&rig, &whole["seq"]);
    assert_eq!(parts(&titled), ["calls"]);
    assert_eq!(titled["calls"][0]["title"], "Add a cart");
    // So does the end of the turn.
    rig.later(1_000);
    rig.hook(&file, "Stop", json!({}));
    let idle = after(&rig, &titled["seq"]);
    assert_eq!(parts(&idle), ["calls"]);
    assert_eq!(idle["calls"][0]["state"], "idle");
    // Who asks from an earlier time gets it too.
    assert_eq!(parts(&after(&rig, &whole["seq"])), ["calls"]);
}

/// The program asks for all projects beside the page that shows one.
#[test]
fn a_plan_that_changed_is_told_after_an_answer_without_its_project() {
    let rig = Rig::new();
    let file = rig.file("claude-code", "c-1", &rig.repo("shop"));
    let project = rig.call(&file)["project"]["id"].clone();
    let of = |after: &Value| rig.ok("app.state", json!({ "project": project, "after": after }));
    let first = rig.ok("app.state", json!({ "project": project }));
    let list = json!([{ "id": "one", "name": "One", "size": 1 }]);
    let set = json!({ "agent": file.agent, "conversation": file.conversation, "change": rig.change(),
                      "plan": { "title": "Dates", "features": [{ "name": "Dates", "steps": list }] } });
    plan::call_method(&rig.journal, "plan.set", &set, rig.later(1_000)).unwrap();
    assert!(rig.ok("app.state", json!({})).get("plan").is_none());
    let told = of(&first["seq"]);
    assert_eq!(told["plan"]["title"], "Dates");
    assert!(of(&told["seq"]).get("plan").is_none());
}

#[test]
fn a_call_is_named_after_its_agent_until_it_has_a_title() {
    let rig = Rig::new();
    let folder = rig.folder("work");
    for (agent, name) in [
        ("claude-code", "Claude Code"),
        ("codex", "Codex"),
        ("cursor", "Cursor"),
    ] {
        rig.call(&rig.file(agent, agent, &folder));
        assert_eq!(rig.listed(agent)["title"], name);
    }
}

#[test]
fn a_title_is_what_was_asked_for_without_the_call() {
    let rig = Rig::new();
    let folder = rig.folder("work");
    for (agent, prompts, title) in [
        (
            "claude-code",
            &["/lemon app Add a cart\nwith a total"][..],
            "Add a cart",
        ),
        (
            "codex",
            &["[$lemon](/a/SKILL.md) app Add a cart"],
            "Add a cart",
        ),
        // Whoever only called has not said yet what they want.
        (
            "cursor",
            &["/lemon app", "/lemon app", "Add a cart"],
            "Add a cart",
        ),
    ] {
        let file = rig.file(agent, agent, &folder);
        rig.call(&file);
        for (i, prompt) in prompts.iter().enumerate() {
            rig.later(1_000);
            let event = match agent {
                "cursor" => "beforeSubmitPrompt",
                _ => "UserPromptSubmit",
            };
            let more = json!({ "prompt": prompt, "conversation_id": agent, "turn_id": i });
            rig.hook(&file, event, more);
            if i + 1 < prompts.len() {
                assert_eq!(rig.listed(agent)["title"], "Cursor");
            }
        }
        assert_eq!(rig.listed(agent)["title"], title, "{agent}");
    }
}

#[test]
fn a_session_that_is_silent_for_long_is_idle_and_not_ended() {
    let rig = Rig::new();
    let file = CallFile {
        process: Some(running()),
        ..rig.file("codex", "c-1", &rig.folder("work"))
    };
    rig.call(&file);
    rig.later(7 * 3_600_000);
    let call = rig.listed("c-1");
    assert_eq!(
        (&call["state"], &call["ended"]),
        (&json!("idle"), &Value::Null)
    );
}

#[test]
fn the_command_that_goes_on_names_the_settings_folder() {
    let rig = Rig::new();
    let folder = rig.folder("work");
    let own = text(&rig.folder("it's mine"));
    let file = CallFile {
        config: Some(own.clone()),
        ..rig.file("claude-code", "c-1", &folder)
    };
    rig.call(&file);
    rig.call(&rig.file("codex", "c-2", &folder));
    rig.call(&rig.file("cursor", "c-3", &folder));
    let expected = if cfg!(windows) {
        format!(
            "$env:CLAUDE_CONFIG_DIR='{}'; claude --resume c-1",
            own.replace('\'', "''")
        )
    } else {
        format!(
            "CLAUDE_CONFIG_DIR='{}' claude --resume c-1",
            own.replace('\'', r"'\''")
        )
    };
    assert_eq!(rig.listed("c-1")["resume"], expected);
    assert_eq!(rig.listed("c-2")["resume"], "codex resume c-2");
    assert_eq!(rig.listed("c-3")["resume"], Value::Null);
}

#[test]
fn projects_are_listed_by_their_last_call_and_told_apart_by_the_folder_above() {
    let rig = Rig::new();
    for (conversation, folder) in [("c-1", "one/app"), ("c-2", "two/app"), ("c-3", "shop")] {
        rig.later(10);
        rig.call(&rig.file("codex", conversation, &rig.folder(folder)));
    }
    rig.later(10);
    let again = rig.file("codex", "c-4", &rig.base.join("one/app"));
    rig.call(&again);
    let seen: Vec<_> = rig
        .projects()
        .iter()
        .map(|p| (p["name"].clone(), p["above"].clone(), p["called"].clone()))
        .collect();
    let at = |past: i64| json!(rig.now.get() - past);
    assert_eq!(
        seen,
        [
            (json!("app"), json!("one"), at(0)),
            (json!("shop"), Value::Null, at(10)),
            (json!("app"), json!("two"), at(20)),
        ]
    );
}

/// Section 12.10: `Open a folder…` lists the project of a folder as a call from it does.
#[test]
fn a_folder_that_was_chosen_is_a_project_of_the_menu() {
    let rig = Rig::new();
    rig.call(&rig.file("codex", "c-1", &rig.repo("shop")));
    let repo = rig.repo("notes");
    fs::create_dir_all(repo.join("src")).unwrap();
    rig.later(10);
    let open =
        |root: &str, change: &str| rig.rpc("app.open", json!({ "root": root, "change": change }));
    let inside = text(&repo.join("src"));
    let first = open(&inside, "a").unwrap();
    let projects = rig.projects();
    assert_eq!(projects.len(), 2);
    assert_eq!(projects[0]["id"], first["project"]);
    assert_eq!(
        (&projects[0]["name"], &projects[0]["git"]),
        (&json!("notes"), &json!(true))
    );
    // The same answer to the same change, and one project whichever of its folders is chosen.
    rig.later(10);
    assert_eq!(open(&inside, "a").unwrap(), first);
    assert_eq!(rig.projects()[0]["called"], projects[0]["called"]);
    assert_eq!(open(&text(&repo), "b").unwrap(), first);
    assert_eq!(rig.projects().len(), 2);
    // It has no conversation. A folder that is not there is refused.
    assert_eq!(rig.calls().len(), 1);
    assert!(open(&text(&repo.join("gone")), "c").is_err());
    assert!(open("src", "d").is_err());
}

#[test]
fn a_project_whose_folder_is_gone_stays_in_the_list() {
    let rig = Rig::new();
    let repo = rig.repo("shop");
    rig.call(&rig.file("codex", "c-1", &repo));
    fs::remove_dir_all(&repo).unwrap();
    let project = &rig.projects()[0];
    assert_eq!(project["name"], "shop");
    assert_eq!(
        (&project["git"], &project["branch"]),
        (&json!(false), &Value::Null)
    );
}

fn attach(rig: &Rig) {
    rig.ok(
        "app.attach",
        json!({ "pid": 1, "version": "0.1.0", "visible": true }),
    );
}

fn beat(rig: &Rig, project: &Value) {
    rig.ok(
        "app.beat",
        json!({ "visible": true, "focused": true, "project": project }),
    );
}

#[test]
fn a_project_keeps_when_a_window_showed_it_last() {
    let rig = Rig::new();
    let a = rig.call(&rig.file("codex", "c-1", &rig.folder("a")))["project"]["id"].clone();
    let b = rig.call(&rig.file("codex", "c-2", &rig.folder("b")))["project"]["id"].clone();
    let opened = |id: &Value| {
        let of = |p: &&Value| p["id"] == *id;
        rig.projects().iter().find(of).unwrap()["opened"].clone()
    };
    attach(&rig);
    assert_eq!(
        rig.call(&rig.file("codex", "c-1", &rig.base.join("a")))["window"],
        true
    );
    assert_eq!(opened(&a), Value::Null);
    rig.later(1_000);
    beat(&rig, &a);
    let first = rig.now.get();
    assert_eq!(opened(&a), first);
    let seq = rig.number("SELECT value FROM meta WHERE key='seq'");
    rig.later(1_000);
    beat(&rig, &a);
    assert_eq!(
        rig.number("SELECT value FROM meta WHERE key='seq'"),
        seq,
        "not each second"
    );
    rig.later(1_000);
    beat(&rig, &b);
    assert_eq!(opened(&a), rig.now.get(), "it was on screen until now");
    assert_eq!(opened(&b), rig.now.get());
}

#[test]
fn another_branch_wakes_the_window() {
    let rig = Rig::new();
    let repo = rig.repo("shop");
    let project = rig.call(&rig.file("codex", "c-1", &repo))["project"]["id"].clone();
    attach(&rig);
    beat(&rig, &project);
    let state = rig.ok("app.state", json!({}));
    rig.look();
    assert_eq!(parts(&after(&rig, &state["seq"])), [""; 0]);
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/cart\n").unwrap();
    rig.look();
    assert!(rig.number("SELECT value FROM meta WHERE key='seq'") > state["seq"].as_i64().unwrap());
    let changed = after(&rig, &state["seq"]);
    assert_eq!(parts(&changed), ["projects"]);
    assert_eq!(changed["projects"][0]["branch"], "cart");
}

#[test]
fn the_first_lines_are_shown_as_a_part_until_they_were_read_once() {
    let rig = Rig::new();
    let transcript = rig.base.join("c-1.jsonl");
    fs::write(&transcript, "x".repeat(1_000)).unwrap();
    let file = CallFile {
        transcript: Some(text(&transcript)),
        ..rig.file("claude-code", "c-1", &rig.repo("shop"))
    };
    rig.call(&file);
    attach(&rig);
    let state = rig.ok("app.state", json!({}));
    assert_eq!(state["calls"][0]["reading"], 0.0);
    let read = |to: i64| {
        rig.sql(|db| {
            db.execute(
                "INSERT OR REPLACE INTO transcripts(path, session, tool, offset, lines, updated)
                 SELECT ?1, id, 'claude-code', ?2, 1, 1 FROM sessions",
                rusqlite::params![text(&transcript), to],
            )
        })
    };
    // The place moves without a row that has a sequence number: the look tells the window.
    read(250);
    rig.look();
    let quarter = after(&rig, &state["seq"]);
    assert_eq!(quarter["calls"][0]["reading"], 0.25);
    read(1_000);
    rig.look();
    let whole = after(&rig, &quarter["seq"]);
    assert_eq!(whole["calls"][0]["reading"], Value::Null);
    fs::write(&transcript, "x".repeat(5_000)).unwrap();
    assert_eq!(rig.listed("c-1")["reading"], Value::Null);
}

#[test]
fn a_forgotten_project_is_listed_again_by_the_next_call_with_what_is_there() {
    let rig = Rig::new();
    let repo = rig.repo("shop");
    let file = rig.file("claude-code", "c-1", &repo);
    let project = rig.call(&file)["project"]["id"].clone();
    rig.hook(&file, "UserPromptSubmit", json!({ "prompt": "Add a cart" }));
    rig.call(&rig.file("codex", "c-2", &repo));
    rig.call(&rig.file("codex", "other", &rig.folder("other")));
    rig.approval("a-1", &file);
    let change = rig.change();
    let forget = json!({ "project": project, "change": change });
    assert_eq!(rig.ok("call.forget", forget.clone()), json!({}));
    assert_eq!(rig.ok("call.forget", forget), json!({}), "asked again");
    assert_eq!(rig.projects().len(), 1);
    assert_eq!(rig.calls().len(), 1);
    assert!(!callfile::is_called(&rig.root, "claude-code", "c-1"));
    assert!(callfile::is_called(&rig.root, "codex", "other"));
    let waits = "SELECT count(*) FROM approvals WHERE state='pending'";
    assert_eq!(rig.number(waits), 0, "nobody answers it here any more");
    assert_eq!(
        rig.number("SELECT count(*) FROM events WHERE kind='prompt'"),
        1
    );
    rig.look();
    assert_eq!(rig.projects().len(), 1, "the look brings nothing back");

    rig.later(1_000);
    rig.call(&rig.file("claude-code", "c-1", &repo));
    assert_eq!(rig.projects().len(), 2);
    assert_eq!(rig.listed("c-1")["title"], "Add a cart");
    let unknown = json!({ "call": "claude-code/none", "change": rig.change() });
    let refused = rig.refused("call.forget", unknown);
    assert_eq!(refused.coded.unwrap().code, "call.refused.unknown");
}
