//! One plan over two computers (docs/inside.md section 9.3), as one host sees it: the tools for a
//! conversation of another computer, where the plan of a repository lives, and a plan that gives way.
//! How a call goes there and back is tested with two hosts in `tests/app/far.test.mjs`.
use crate::rig::Rig;
use lemonade_host::{
    rpc::Host,
    transport::{Peer, Service},
    wire::{Role, ref_of},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::Command,
    thread,
    time::{Duration, Instant},
};

/// The other computer, and a third one.
const LAPTOP: &str = "h-00000000000000aa";
const STUDIO: &str = "h-00000000000000bb";

/// Runs git in `folder` with no configuration of this computer.
fn git(folder: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=Person",
            "-c",
            "user.email=person@localhost",
        ])
        .args(args)
        .current_dir(folder)
        .env("GIT_CONFIG_GLOBAL", folder.join("no-config"))
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// The first commit of a new repository in `folder`.
fn begin(folder: &Path) -> String {
    git(folder, &["init", "-q", "-b", "main"]);
    git(folder, &["commit", "-q", "--allow-empty", "-m", "First"]);
    git(folder, &["rev-parse", "HEAD"])
}

fn sized(id: &str, size: u32) -> Value {
    json!({ "id": id, "name": id, "size": size })
}

fn plan(title: &str) -> Value {
    let steps = [sized("one", 1), sized("two", 1), sized("three", 2)];
    json!({ "title": title, "features": [{ "name": "Dates", "steps": steps }] })
}

impl Rig {
    /// The person pairs this computer with `computer`, or removes it.
    fn pairs(&self, computer: &str, on: bool) {
        let folder = self.root.join("hosts");
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join(format!("{computer}.json"));
        if on {
            fs::write(file, "{}").unwrap();
        } else {
            fs::remove_file(file).unwrap();
        }
    }

    /// A tool of the plan for the conversation `c-1` of the laptop.
    fn far(&self, repo: &str, tool: &str, args: Value, change: &str) -> Value {
        self.rpc("plan.far", there(repo, tool, args, change))
    }

    /// The window that asks sees the plan of `repo` on `computer`.
    fn lives(&self, repo: &str, computer: &str, name: &str) {
        let plans = json!([{ "repo": repo, "computer": computer, "name": name }]);
        let given = self.ok("plan.carry", json!({ "plans": plans }));
        assert_eq!(given, json!({ "calls": [] }));
    }

    /// Whether the plan is taken for one of another computer: the call waits, and then it says so.
    fn is_elsewhere(&self) -> bool {
        let error = self.tool("claude-code/a", "get_plan", json!({}))["error"].clone();
        error
            .as_str()
            .is_some_and(|said| said.starts_with("The plan of this project is on "))
    }
}

fn there(repo: &str, tool: &str, args: Value, change: &str) -> Value {
    json!({ "repo": repo, "tool": tool, "args": args, "change": change,
        "from": { "agent": "codex", "conversation": "c-1", "title": "Dates",
            "computer": LAPTOP, "name": "laptop" } })
}

fn code(reply: &Value) -> &str {
    reply["error"]["data"]["coded"]["code"]
        .as_str()
        .unwrap_or_else(|| panic!("not refused with a sentence: {reply}"))
}

#[test]
fn a_conversation_of_another_computer_works_in_the_plan_here_as_itself() {
    let rig = Rig::new();
    let repo = begin(&rig.main);
    let start = |step: &str| json!({ "changes": [{ "op": "start", "step": step }] });
    let none = rig.far(&repo, "report_progress", start("one"), "early");
    assert_eq!(
        code(&none),
        "plan.refused.farNone",
        "a project without a plan"
    );
    rig.set("claude-code/a", plan("Export dates"));
    let other = "0".repeat(40);
    let none = rig.far(&other, "report_progress", start("one"), "other");
    assert_eq!(code(&none), "plan.refused.farNone", "another repository");

    let mine = format!("codex/c-1@{LAPTOP}");
    let said = rig.far(&repo, "report_progress", start("one"), "first");
    let text = "Stored: start one. The plan is at 0%.";
    assert_eq!(said["result"], json!({ "text": text }));
    let shown = rig.show();
    assert_eq!(shown["steps"][0]["owners"], json!([mine]));
    assert_eq!(shown["steps"][0]["by"]["kind"], "claim");
    assert_eq!(shown["steps"][0]["by"]["conversation"], json!(mine));
    let changes = rig.changes(&shown);
    assert_eq!(changes[0]["conversation"], json!(mine));
    // Once more under the same ID, and under it with other content.
    let again = rig.far(&repo, "report_progress", start("one"), "first");
    assert_eq!(again, said);
    assert_eq!(rig.changes(&rig.show()).len(), changes.len());
    let other = rig.far(&repo, "report_progress", start("two"), "first");
    assert_eq!(
        other["result"]["error"],
        "The change ID was used with different content."
    );
    // The same ID of a conversation here is another one.
    rig.called("codex", "c-1");
    rig.report("codex/c-1", json!([{ "op": "start", "step": "two" }]));
    let shown = rig.show();
    assert_eq!(shown["steps"][1]["owners"], json!(["codex/c-1"]));

    let read = rig.far(&repo, "get_plan", json!({}), "read");
    assert_eq!(read["result"]["plan"], shown);
    let text = read["result"]["text"].as_str().unwrap();
    assert!(text.contains("one [1] doing by you: "), "{text}");
    assert!(text.contains("two [1] doing by codex/c-1: "), "{text}");
    let here = rig.tool("claude-code/a", "get_plan", json!({}));
    let text = here["text"].as_str().unwrap();
    assert!(
        text.contains("one [1] doing by codex/c-1 on laptop: "),
        "{text}"
    );
}

#[test]
fn a_plan_of_another_computer_follows_the_rules_of_the_one_here_and_asks_nobody() {
    let rig = Rig::new();
    let repo = begin(&rig.main);
    rig.set("claude-code/a", plan("Export dates"));
    rig.report("claude-code/a", json!([{ "op": "start", "step": "one" }]));
    let in_the_way = rig.far(&repo, "set_plan", plan("Other"), "other");
    let (there, _) = rig.refused("claude-code/b", "plan", plan("Other"));
    assert_eq!(in_the_way["result"], json!({ "error": there }));

    let mut asks = plan("Other");
    asks["replace"] = json!("The person wants another one");
    asks["ask"] = json!(true);
    let stored = rig.far(&repo, "set_plan", asks, "asks");
    let text = stored["result"]["text"].as_str().unwrap();
    assert!(text.starts_with("Stored the plan \"Other\""), "{text}");
    assert!(text.contains("Nobody was asked, because the plan is on another computer."));
    assert_eq!(stored["result"].get("approval"), None);
    assert_eq!(rig.show()["state"], "proposed");
    let requests = rig.ok("app.state", json!({}))["requests"].clone();
    assert_eq!(requests, json!([]));
}

#[test]
fn what_is_no_call_of_another_computer_is_refused() {
    let rig = Rig::new();
    let repo = begin(&rig.main);
    rig.set("claude-code/a", plan("Export dates"));
    let before = rig.rows();
    let done = json!({ "changes": [{ "op": "done", "step": "one" }] });
    let good = there(&repo, "report_progress", done, "good");
    let with = |place: &str, value: Value| {
        let mut params = good.clone();
        *params.pointer_mut(place).unwrap() = value;
        params
    };
    let long = "x".repeat(4_001);
    for (params, named) in [
        (with("/repo", json!("HEAD")), "repo"),
        (with("/repo", json!(repo.to_uppercase())), "repo"),
        (with("/tool", json!("why_line")), "tool"),
        (with("/change", json!("../x")), "change"),
        (with("/from/agent", json!("person")), "from"),
        (with("/from/conversation", json!("a/b")), "from"),
        (with("/from/conversation", json!("a@h-1")), "from"),
        (with("/from/title", json!(long)), "from"),
        (with("/from/computer", json!("laptop")), "computer"),
        (with("/from/computer", json!("h-../../x")), "computer"),
        (with("/from/name", json!("")), "name"),
        (with("/from/name", json!("a\nb")), "name"),
    ] {
        let reply = rig.rpc("plan.far", params.clone());
        assert_eq!(reply["error"]["data"]["kind"], "invalid", "{params}");
        let said = reply["error"]["message"].as_str().unwrap();
        assert!(said.contains(named), "{named}: {said}");
    }
    assert_eq!(rig.rows(), before, "nothing was stored");
    for plans in [
        json!([{ "repo": "x", "computer": LAPTOP, "name": "laptop" }]),
        json!([{ "repo": repo, "computer": "c-00000000000000aa", "name": "laptop" }]),
        json!([{ "repo": repo, "computer": LAPTOP, "name": " " }]),
        json!(vec![
            json!({ "repo": repo, "computer": LAPTOP, "name": "laptop" });
            1001
        ]),
    ] {
        let reply = rig.rpc("plan.carry", json!({ "plans": plans }));
        assert_eq!(reply["error"]["data"]["kind"], "invalid");
    }
    for answer in [
        json!({ "result": "Stored." }),
        json!({ "result": {} }),
        json!({}),
    ] {
        let reply = rig.rpc("plan.carried", json!({ "id": "x", "answer": answer }));
        assert_eq!(reply["error"]["data"]["kind"], "invalid", "{answer}");
    }
}

#[test]
fn of_two_clones_here_the_one_with_the_plan_in_progress_takes_the_report() {
    let rig = Rig::new();
    let repo = begin(&rig.main);
    let clone = rig.main.with_file_name("clone");
    let source = rig.main.to_string_lossy().into_owned();
    let folder = rig.main.parent().unwrap();
    git(folder, &["clone", "-q", &source, "clone"]);
    let other = rig.ok("journal.open", json!({ "root": clone }))["id"].clone();
    rig.set("claude-code/a", plan("Export dates"));
    let steps = ["one", "two", "three"].map(|step| json!({ "op": "done", "step": step }));
    rig.report("claude-code/a", json!(steps));
    assert_eq!(rig.show()["state"], "done");
    // The clone has none yet: the finished one takes a report.
    let add = json!({ "op": "add", "feature": "Dates", "step": "four", "name": "Four", "size": 1,
        "reason": "One more format" });
    let said = rig.far(
        &repo,
        "report_progress",
        json!({ "changes": [add] }),
        "four",
    );
    assert!(said["result"]["text"].is_string(), "{said}");
    rig.report("claude-code/a", json!([{ "op": "done", "step": "four" }]));

    rig.db()
        .execute(
            "UPDATE called SET workspace=?1 WHERE conversation='b'",
            [other.as_str()],
        )
        .unwrap();
    rig.set("claude-code/b", plan("Import dates"));
    let read = rig.far(&repo, "get_plan", json!({}), "read");
    assert_eq!(read["result"]["plan"]["title"], "Import dates");
}

#[test]
fn a_plan_lives_elsewhere_only_while_there_is_none_here_and_its_computer_counts() {
    let mut rig = Rig::new();
    let repo = begin(&rig.main);
    rig.pairs(LAPTOP, true);
    assert!(!rig.is_elsewhere(), "nobody knows of another plan");
    rig.lives(&repo, LAPTOP, "laptop");
    assert!(rig.is_elsewhere());
    // A window that does not see it now says nothing of it.
    rig.ok("plan.carry", json!({ "plans": [] }));
    rig.restart(|_| {});
    assert!(rig.is_elsewhere(), "it is kept");
    // The person removes the computer, and pairs with it again.
    rig.pairs(LAPTOP, false);
    assert!(!rig.is_elsewhere());
    rig.pairs(LAPTOP, true);
    assert!(rig.is_elsewhere());
    // The window of a third computer sees it on one that this one never met.
    rig.lives(&repo, STUDIO, "studio");
    let said = rig.tool("claude-code/a", "get_plan", json!({}));
    assert!(said["error"].as_str().unwrap().contains(" is on studio, "));
    // Or here, where it is a project without a plan.
    let own = lemonade_host::wire::Identity::open(&rig.root)
        .unwrap()
        .public;
    let own = lemonade_host::wire::ref_of(lemonade_host::wire::Role::Host, &own);
    rig.lives(&repo, &own, "desktop");
    assert!(!rig.is_elsewhere());
    // A plan of its own counts whatever a window says.
    rig.tool("claude-code/a", "set_plan", plan("Export dates"));
    rig.lives(&repo, LAPTOP, "laptop");
    assert!(!rig.is_elsewhere());
    assert_eq!(rig.show()["title"], "Export dates");
}

#[test]
fn a_plan_gives_way_once_and_its_request_ends_with_it() {
    let rig = Rig::new();
    let to = json!({ "computer": LAPTOP, "name": "laptop" });
    let give = |project: &str, change: &str| {
        rig.rpc(
            "plan.yield",
            json!({ "project": project, "to": to, "change": change }),
        )
    };
    let own = rig.workspace.clone();
    assert_eq!(code(&give("0000000000000000", "a")), "plan.refused.project");
    assert_eq!(code(&give(&own, "b")), "plan.refused.farNoRepository");
    begin(&rig.main);
    assert_eq!(code(&give(&own, "c")), "plan.refused.farUnpaired");
    // An older plan that is done does not come back in the place of the one that gave way.
    let steps = ["one", "two", "three"].map(|step| json!({ "op": "done", "step": step }));
    rig.set("claude-code/a", plan("Older"));
    rig.report("claude-code/a", json!(steps));
    rig.set("claude-code/a", plan("Export dates"));
    rig.report("claude-code/a", json!([{ "op": "start", "step": "one" }]));
    let before = rig.show();
    rig.pairs(LAPTOP, true);
    assert_eq!(give(&own, "d")["result"], json!({}));
    let shown = rig.show();
    assert_eq!(
        (&shown["id"], &shown["state"]),
        (&before["id"], &json!("replaced"))
    );
    assert_eq!(shown["steps"], before["steps"]);
    assert_eq!(rig.changes(&shown).len(), rig.changes(&before).len());
    let state = rig.ok("app.state", json!({ "project": own }));
    assert_eq!(state["plan"], Value::Null);
    let rows = rig.rows();
    // Again with another ID: there is nothing left that could give way.
    assert_eq!(give(&own, "e")["result"], json!({}));
    assert_eq!(rig.rows(), rows);
    // An answer that was lost is given again, also when the computer was removed since.
    rig.pairs(LAPTOP, false);
    assert_eq!(give(&own, "d")["result"], json!({}));
    // Then it is a project without a plan: a new one is its next.
    let said = rig.tool("claude-code/a", "get_plan", json!({}));
    assert_eq!(
        said["text"],
        "The project has no plan yet. Make one with set_plan."
    );
    rig.tool("claude-code/a", "set_plan", plan("Anew"));
    let shown = rig.show();
    assert_eq!(
        (&shown["number"], &shown["state"]),
        (&json!(3), &json!("active"))
    );
}

#[test]
fn a_question_waits_for_a_call_as_long_as_it_may() {
    let rig = Rig::new();
    let repo = begin(&rig.main);
    rig.lives(&repo, LAPTOP, "laptop");
    let plans = json!([{ "repo": repo, "computer": LAPTOP, "name": "laptop" }]);
    let ask = json!({ "plans": plans, "wait": 700 });
    let (none, took) = rig.timed("plan.carry", ask.clone());
    assert_eq!(none["result"], json!({ "calls": [] }));
    assert!(took >= Duration::from_millis(690), "{took:?}");
    // Another computer says that the plan lives there, and this one says it again: the newest word
    // counts. A call goes where its plan lives when it comes, so both have spoken before it does.
    let other = json!([{ "repo": repo, "computer": STUDIO, "name": "studio" }]);
    rig.ok("plan.carry", json!({ "plans": other, "wait": 0 }));
    rig.ok("plan.carry", json!({ "plans": plans, "wait": 0 }));
    // It hears of a call at once.
    thread::scope(|scope| {
        let agent =
            scope.spawn(|| rig.tool("claude-code/a", "get_plan", json!({ "feature": "Dates" })));
        let (given, took) = rig.timed("plan.carry", json!({ "plans": plans, "wait": 4000 }));
        let calls = given["result"]["calls"].as_array().unwrap();
        assert_eq!(calls.len(), 1, "{given}");
        assert!(took < Duration::from_secs(3), "{took:?}");
        assert_eq!(calls[0]["args"], json!({ "feature": "Dates" }));
        let none = rig.ok("plan.carry", json!({ "plans": plans, "wait": 300 }));
        assert_eq!(none, json!({ "calls": [] }), "it was given out");
        // What is not the answer of a plan tool stays here.
        let said = json!({ "text": "The plan", "plan": null, "approval": "a-1", "link": {} });
        let answer = json!({ "id": calls[0]["id"], "answer": { "result": said } });
        assert_eq!(rig.ok("plan.carried", answer), json!({}));
        let got = agent.join().unwrap();
        assert_eq!(got, json!({ "text": "The plan", "plan": null }));
    });
}

/// The window of a paired computer has one connection, which serves one request at a time (docs/remote.md
/// section 3). What its page asks can take long, and then no beat and no question for the calls comes.
#[test]
fn a_window_there_keeps_its_place_and_its_calls_while_the_host_serves_it() {
    let rig = Rig::new();
    let repo = begin(&rig.main);
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let (stop, _) = tokio::sync::watch::channel(false);
    let host = {
        let _inside = runtime.enter();
        Host::open(&rig.root, stop).unwrap()
    };
    let key = [7; 32];
    let peer = |conn: u64, key: Option<[u8; 32]>| Peer {
        conn,
        remote: key.is_some(),
        key,
    };
    let (agent, hook, there) = (peer(1, None), peer(2, None), peer(3, Some(key)));
    let ask = |from: Peer, method: &str, params: Value| -> Value {
        let frame = json!({"jsonrpc":"2.0","protocol":1,"id":"t","method":method,"params":params});
        let reply = host.request_from(frame.to_string().as_bytes(), from);
        serde_json::from_slice(&reply).unwrap()
    };
    let plans = json!([{ "repo": repo, "computer": ref_of(Role::Host, &key), "name": "laptop" }]);
    let carry = || {
        let given = ask(there, "plan.carry", json!({ "plans": plans }));
        given["result"]["calls"].as_array().unwrap().clone()
    };
    assert_eq!(carry(), [json!(null); 0]);
    let window = json!({ "pid": 1, "version": "0.1.0", "visible": true });
    ask(there, "app.attach", window);
    let command = json!({ "hook_event_name": "PermissionRequest", "session_id": "a",
        "cwd": rig.main, "tool_name": "Bash", "tool_input": { "command": "make all" } });
    let asked = ask(
        hook,
        "approval.request",
        json!({ "agent": "claude-code", "conversation": "a", "payload": command, "process": null }),
    );
    let id = asked["result"]["approval"]["id"].clone();
    assert!(id.is_string(), "{asked}");
    let let_go = |ms: u64| {
        let answer = ask(
            hook,
            "approval.wait",
            json!({ "ids": [id], "timeoutMs": ms }),
        );
        answer["result"]["leave"].clone()
    };

    thread::scope(|scope| {
        let report = scope.spawn(|| {
            let client = json!({ "name": "claude-code", "version": "1" });
            let link = json!({ "ancestry": [], "cwd": rig.main, "client": client,
                "conversation": { "agent": "claude-code", "id": "b" } });
            let call =
                json!({ "tool": "get_plan", "arguments": {}, "client": client, "link": link });
            ask(agent, "mcp.call", call)
        });
        // Longer than a place lasts without a beat, and than a call waits for somebody who asks for it.
        let began = Instant::now();
        while began.elapsed() < Duration::from_millis(5500) {
            let wait = json!({ "after": i64::MAX, "timeoutMs": 1000 });
            let news = ask(there, "journal.wait", wait);
            assert_eq!(news["result"]["changed"], json!([]), "{news}");
        }
        assert_eq!(let_go(0), json!([]), "the person can answer there still");
        let calls = carry();
        assert_eq!(calls.len(), 1, "the agent waits still");
        let answer = json!({ "result": { "text": "The plan" } });
        let carried = json!({ "id": calls[0]["id"], "answer": answer });
        ask(there, "plan.carried", carried);
        let said = report.join().unwrap();
        assert_eq!(said["result"], json!({ "text": "The plan" }), "{said}");
    });

    // One that fails is over like any other: 3 s after it the window counts as gone.
    let refused = ask(there, "app.open", json!({}));
    assert_eq!(refused["error"]["data"]["kind"], "unsupported");
    let began = Instant::now();
    assert_eq!(let_go(20_000), json!([id]));
    let took = began.elapsed();
    assert!(
        took > Duration::from_millis(2500) && took < Duration::from_secs(6),
        "{took:?}"
    );
}
