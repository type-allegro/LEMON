//! The plan and the agents of work that was started in the app (docs/desktop.md sections 8.5 and
//! 12.10): they report like a called conversation, also before Codex has named its thread.
use crate::rig::{Rig, ids, row, step};
use lemonade_host::{
    journal::Shared,
    plan::{NOT_CALLED, store},
    session::{DrivenSession, ProcessUpdate},
};
use rusqlite::TransactionBehavior;
use serde_json::{Value, json};

const AT: i64 = 1_800_000_000_000;

impl Rig {
    /// A connection of its own to the store, for what the host does when it starts an agent.
    fn journal(&self) -> Shared {
        let journal = Shared::open(&self.root);
        journal.open_existing();
        journal
    }

    /// LEMON starts an agent in the project; Codex has no name for its thread yet.
    pub fn start(&self, agent: &str, name: Option<&str>) -> i64 {
        let started = DrivenSession {
            cwd: &self.main,
            actor: agent,
            agent_session: name,
            title: String::new(),
            model: None,
            process: json!({ "state": "running", "cwd": self.main }),
            run: None,
            at: AT,
        };
        let journal = self.journal();
        journal.with(|j| j.driven_create(&started)).unwrap()
    }

    fn name(&self, session: i64, thread: &str) {
        let update = ProcessUpdate {
            at: AT + 1_000,
            process: json!({ "state": "running" }),
            state: "running",
            phase: None,
            agent_session: Some(thread.to_owned()),
            model: None,
            episode_end: None,
        };
        let journal = self.journal();
        journal
            .with(|j| j.driven_process(session, &update))
            .unwrap();
    }

    /// A tool of the MCP server that LEMON gave the agent of `session`.
    fn own_tool(&self, session: i64, tool: &str, arguments: Value) -> String {
        let client = json!({ "name": "codex", "version": "1" });
        let link =
            json!({ "ancestry": [], "cwd": self.main, "client": client, "session": session });
        let params =
            json!({ "tool": tool, "arguments": arguments, "client": client, "link": link });
        let answer = self.ok("mcp.call", params);
        let text = answer["text"].as_str();
        text.unwrap_or_else(|| panic!("{tool}: {answer}"))
            .to_owned()
    }
}

#[test]
fn an_agent_that_was_started_in_the_app_gets_the_plan_of_its_project() {
    let rig = Rig::new();
    rig.set("claude-code/a", row(&[("read", 1), ("write", 3)]));
    let session = rig.start("claude-code", Some("own-1"));
    let done = rig.report("claude-code/own-1", json!([{"op": "done", "step": "read"}]));
    assert_eq!(ids(&done), ["read", "write"], "the plan that was there");
    assert_eq!(step(&done, "read")["owners"], json!(["claude-code/own-1"]));
    // Codex has the name of its session until it names its thread.
    let codex = rig.start("codex", None);
    let unnamed = format!("codex/session-{codex}");
    let begun = rig.report(&unnamed, json!([{"op": "start", "step": "write"}]));
    assert_eq!(step(&begun, "write")["owners"], json!([unnamed]));
    // A conversation nobody knows stays out, also one with the number of another agent's session.
    let changes = json!([{"op": "done", "step": "write"}]);
    let before = rig.rows();
    for unknown in [
        "codex/own-1",
        "claude-code/none",
        &format!("codex/session-{session}"),
    ] {
        let (said, kind) = rig.refused(unknown, "changes", changes.clone());
        assert_eq!(
            (said.as_str(), kind.as_str()),
            (NOT_CALLED, "not_found"),
            "{unknown}"
        );
    }
    assert_eq!(rig.rows(), before);
}

#[test]
fn what_codex_reported_before_its_thread_had_a_name_belongs_to_the_thread() {
    let rig = Rig::with_window(true);
    let codex = rig.start("codex", None);
    let plan = row(&[("read", 1), ("write", 3)]);
    assert!(
        rig.own_tool(codex, "set_plan", plan)
            .starts_with("Stored the plan")
    );
    let start = json!({"changes": [{"op": "start", "step": "read"}]});
    rig.own_tool(codex, "report_progress", start);
    let unnamed = format!("codex/session-{codex}");
    let before = rig.show();
    assert_eq!(step(&before, "read")["owners"], json!([unnamed]));

    rig.name(codex, "thread-1");
    let more = json!({"changes": [{"op": "now", "step": "read", "text": "Months"}]});
    rig.own_tool(codex, "report_progress", more);
    let after = rig.show();
    assert_eq!(step(&after, "read")["owners"], json!(["codex/thread-1"]));
    assert_eq!(
        step(&after, "write")["by"]["conversation"],
        "codex/thread-1"
    );
    assert!(!rig.rows().contains(&unnamed), "{}", rig.rows());
    // One conversation, so one agent in the list of changes.
    for change in rig.changes(&after) {
        assert_eq!(change["conversation"], "codex/thread-1");
    }
}

#[test]
fn a_new_name_moves_the_plan_only_when_it_stood_in_it() {
    let rig = Rig::new();
    rig.set("claude-code/a", row(&[("read", 1), ("write", 3)]));
    let codex = rig.start("codex", None);
    let unnamed = format!("codex/session-{codex}");
    let rename = |was: &str| {
        let mut db = rig.db();
        // As the journal begins its own: what reads first and writes then is refused when another one wrote
        // in between.
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let renamed = store::rename(&tx, &rig.workspace, was, "codex/x").unwrap();
        tx.commit().unwrap();
        renamed
    };
    let before = (rig.show(), rig.rows());
    assert!(!rename(&unnamed));
    assert_eq!((rig.show(), rig.rows()), before, "nothing of it was there");

    // Both names worked on the step: one owner stays, in its place.
    for who in ["claude-code/a", &unnamed, "codex/x"] {
        rig.report(who, json!([{"op": "start", "step": "read"}]));
    }
    rig.report(&unnamed, json!([{"op": "start", "step": "write"}]));
    let before = rig.show();
    assert_eq!(
        step(&before, "read")["owners"],
        json!(["claude-code/a", unnamed, "codex/x"])
    );
    assert!(rename(&unnamed));
    let after = rig.show();
    assert_eq!(
        step(&after, "read")["owners"],
        json!(["claude-code/a", "codex/x"])
    );
    assert_eq!(step(&after, "write")["owners"], json!(["codex/x"]));
    assert!(
        after["seq"].as_i64() > before["seq"].as_i64(),
        "the page reads it again"
    );
    assert_eq!(after["percent"], before["percent"]);
    let rows = rig.rows();
    assert!(!rename(&unnamed), "a second time there is nothing to do");
    assert_eq!(rig.rows(), rows);
}
