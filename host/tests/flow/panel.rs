//! The side panel of a node read from the contract 2 journal (docs/extension.md sections 12.7,
//! 12.8 and 22.2): sessions, episodes, events with their IDs, changes as `changes.list` builds
//! them, decisions with their session, and the rows that steps, Runs and approvals put in their
//! tables, written here the way those tables hold them.
use super::support::{Rig, T0};
use serde_json::{Value, json};

fn kinds(node: &Value) -> Vec<&str> {
    node["overlays"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["kind"].as_str().unwrap())
        .collect()
}

fn overlay<'a>(node: &'a Value, kind: &str) -> &'a Value {
    node["overlays"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["kind"] == kind)
        .unwrap_or_else(|| panic!("no {kind} overlay in {node}"))
}

/// The person holds the session in its own terminal (section 4.13): its hooks still say that its turn
/// runs, but it edits nothing until Continue.
#[test]
fn a_session_the_person_paused_draws_no_ring() {
    let rig = Rig::new(&[("src/util.js", "export function util() {}\n")]);
    rig.commit("base");
    rig.start("s1", T0);
    rig.prompt("s1", T0 + 500, "Make util return 1");
    let after = "export function util() { return 1; }\n";
    rig.edit("s1", T0 + 1_000, "src/util.js", after);
    let now = T0 + 3_000;
    rig.refresh(now);
    let shown = |at: i64| {
        let node = rig.call("flow.node", json!({"node": "f:src/util.js"}), at);
        kinds(&node).contains(&"editing")
    };
    assert!(shown(now));
    rig.sql(
        "INSERT INTO controls(session, action, text, state, at, delivered, seq)
         SELECT id, 'pause', NULL, 'active', ?1, NULL, 900001 FROM sessions WHERE agent_session='s1'",
        [now],
    );
    assert!(!shown(now + 1));
    rig.sql("UPDATE controls SET state='done', seq=?1", [900_002]);
    assert!(shown(now + 2));
}

#[test]
fn the_panel_reads_sessions_episodes_events_changes_and_decisions() {
    let rig = Rig::new(&[
        (
            "package.json",
            r#"{"name":"w","type":"module","bin":{"w":"src/main.js"}}"#,
        ),
        (
            "src/main.js",
            "import { util } from './util.js';\nutil();\n",
        ),
        ("src/util.js", "export function util() {}\n"),
    ]);
    rig.commit("base");
    rig.start("s1", T0);
    rig.prompt("s1", T0 + 500, "Make util return 1");
    rig.edit(
        "s1",
        T0 + 1_000,
        "src/util.js",
        "export function util() { return 1; }\n",
    );
    rig.command("s1", T0 + 2_000, "npm test", false, "ok 1 src/util.js");
    let session = rig.number("SELECT id FROM sessions WHERE agent_session='s1'", []);
    let event = rig.number(
        "SELECT id FROM events WHERE session=?1 AND kind='edit'",
        [session],
    );
    let episode = rig.number("SELECT episode FROM events WHERE id=?1", [event]);
    rig.sql(
        "INSERT INTO decisions(number, workspace, key, value, status, actor, episode, event,
           rationale, paths, supersedes, replaced_by, created, confirmed, seq, session)
         VALUES (1, ?1, 'util', 'util returns 1', 'assumption', 'agent', NULL, ?2, NULL,
           '[\"src/util.js\"]', NULL, NULL, ?3, NULL, 900001, ?4)",
        rusqlite::params![rig.ws, event, T0 + 1_500, session],
    );
    let now = T0 + 3_000;
    rig.refresh(now);
    let node = rig.call("flow.node", json!({"node": "f:src/util.js"}), now);
    // Overlays name the session, its tool and its episode.
    let editing = overlay(&node, "editing");
    assert_eq!(editing["session"], session);
    assert_eq!(editing["episode"], episode);
    assert_eq!(editing["tool"], "claude-code");
    assert_eq!(editing["text"]["code"], "flow.overlay.editing");
    assert_eq!(editing["text"]["text"], "Claude Code editing src/util.js");
    let check = overlay(&node, "check");
    assert_eq!(check["session"], session);
    assert_eq!(check["text"]["code"], "flow.overlay.checksPassed");
    // Changes are the ChangeFiles of changes.list: the edit by its stable event ID.
    let changes = node["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1, "{node}");
    let change = &changes[0];
    assert_eq!(change["path"], "src/util.js");
    assert_eq!(change["tree"], "");
    assert_eq!(change["status"], "modified", "{change}");
    assert!(
        change["base"].is_i64() && change["head"].is_i64(),
        "{change}"
    );
    assert_eq!(change["edits"][0]["event"], event);
    assert_eq!(change["edits"][0]["session"], session);
    assert_eq!(change["edits"][0]["episode"], episode);
    // Why: the episode of section 22.2 and the assumption with its session and episode.
    let why = &node["why"];
    assert_eq!(why["episodes"][0]["id"], episode, "{why}");
    assert_eq!(why["episodes"][0]["session"], session, "{why}");
    assert_eq!(why["decisions"][0]["session"], session, "{why}");
    assert_eq!(why["decisions"][0]["episode"], episode, "{why}");
    assert_eq!(why["decisions"][0]["status"], "assumption");
    // No slice wrote steps yet: none.
    assert_eq!(why["steps"], json!([]));
    // A file the session did not touch has none of it.
    let main = rig.call("flow.node", json!({"node": "f:src/main.js"}), now);
    assert!(kinds(&main).is_empty(), "{main}");
    assert_eq!(main["changes"], json!([]));
    assert_eq!(main["why"]["episodes"], json!([]));
}

#[test]
fn steps_runs_and_approvals_come_from_their_tables() {
    let rig = Rig::new(&[
        ("package.json", r#"{"name":"w","type":"module"}"#),
        ("src/util.js", "export function util() {}\n"),
    ]);
    rig.commit("base");
    rig.start("s1", T0);
    rig.prompt("s1", T0 + 500, "Make util return 1");
    rig.edit(
        "s1",
        T0 + 1_000,
        "src/util.js",
        "export function util() { return 1; }\n",
    );
    let session = rig.number("SELECT id FROM sessions WHERE agent_session='s1'", []);
    let event = rig.number(
        "SELECT id FROM events WHERE session=?1 AND kind='edit'",
        [session],
    );
    let episode = rig.number("SELECT episode FROM events WHERE id=?1", [event]);
    // A step the edit belongs to (slice S6).
    rig.sql(
        "INSERT INTO steps(workspace, session, episode, at, kind, text, text_code, provenance,
           source, kind_by, status, items, events, supersedes, seq)
         VALUES (?1, ?2, ?3, ?4, 'edit', 'Make util return 1', NULL,
           'claim', 'claude-code', 'agent', 'completed', '[]', ?5, NULL, 900001)",
        rusqlite::params![rig.ws, session, episode, T0 + 900, format!("[{event}]")],
    );
    let step = rig.number("SELECT id FROM steps WHERE session=?1", [session]);
    rig.sql("UPDATE events SET step=?1 WHERE id=?2", [step, event]);
    // The session is an agent of Run #7 (slice S11).
    rig.sql(
        "INSERT INTO coderuns(id, number, workspace, title, task, task_sha256, base, verify, state,
           stage, block, hold, interrupted, merge, verification, disposition, applied, successor,
           created_at, updated_at, last_event, seq)
         VALUES ('run-a', 7, ?1, 'Run', 'task', 'sha', 'base', NULL, 'running', 'agents', NULL,
           0, 0, '{}', NULL, NULL, NULL, NULL, ?2, ?2, 0, 900002)",
        rusqlite::params![rig.ws, T0],
    );
    rig.sql("UPDATE sessions SET run='run-a' WHERE id=?1", [session]);
    // A pending approval that names the file (section 8).
    rig.sql(
        "INSERT INTO approvals(id, workspace, session, episode, tool, kind, tool_name, call, link,
           title, detail, risk, state, decision, reason, rule, requested, decided, decided_by, seq)
         VALUES ('ap-1', ?1, ?2, ?3, 'claude-code', 'edit', 'Write', NULL, NULL,
           '{\"code\":\"approval.edit\",\"args\":{},\"text\":\"Edit src/util.js\"}',
           '{\"files\":[{\"path\":\"src/util.js\",\"added\":1,\"removed\":1}]}', '[]', 'pending',
           NULL, NULL, NULL, ?4, NULL, NULL, 900003)",
        rusqlite::params![rig.ws, session, episode, T0 + 1_200],
    );
    let now = T0 + 2_000;
    rig.refresh(now);
    let node = rig.call("flow.node", json!({"node": "f:src/util.js"}), now);
    let run = overlay(&node, "run");
    assert_eq!(run["session"], session);
    assert_eq!(run["text"]["code"], "flow.overlay.runEditing");
    assert_eq!(run["text"]["args"]["run"], 7);
    assert_eq!(
        run["text"]["text"],
        "Claude Code is editing src/util.js in a copy"
    );
    assert!(
        !kinds(&node).contains(&"editing"),
        "the Run overlay stands for it"
    );
    let approval = overlay(&node, "approval");
    assert_eq!(approval["session"], session);
    assert_eq!(approval["episode"], episode);
    assert_eq!(approval["text"]["code"], "flow.overlay.approval");
    assert_eq!(
        approval["text"]["text"],
        "Claude Code waits for your approval"
    );
    let steps = node["why"]["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 1, "{node}");
    assert_eq!(steps[0]["id"], step);
    assert_eq!(steps[0]["kindBy"], "agent");
    assert_eq!(steps[0]["events"], json!([event]));
    // The panel marks it `Agent claim` by this word; without one it would read `Fact`.
    assert_eq!(steps[0]["provenance"], "claim");
    // Once decided, the approval no longer shows.
    rig.sql("UPDATE approvals SET state='approved' WHERE id='ap-1'", []);
    let after = rig.call("flow.node", json!({"node": "f:src/util.js"}), now);
    assert!(!kinds(&after).contains(&"approval"), "{after}");
}

#[test]
fn a_read_that_was_not_let_through_is_not_shown_as_reading() {
    let rig = Rig::new(&[("src/util.js", "export const util = 1;\n")]);
    rig.start("one", T0);
    rig.prompt("one", T0 + 500, "Look");
    let session = rig.number("SELECT id FROM sessions LIMIT 1", []);
    let episode = rig.number("SELECT id FROM episodes LIMIT 1", []);
    rig.sql(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary, files,
           detail)
         VALUES (900001, 900001, ?1, ?2, ?3, ?4, 'claude-code', 'read', 'Read src/util.js',
           '[\"src/util.js\"]', '{\"kind\":\"read\",\"paths\":[\"src/util.js\"]}')",
        rusqlite::params![rig.ws, session, episode, T0 + 1_000],
    );
    rig.refresh(T0 + 2_000);
    let node = |now: i64| rig.call("flow.node", json!({"node": "f:src/util.js"}), now);
    assert!(kinds(&node(T0 + 2_000)).contains(&"reading"));
    rig.sql(
        "UPDATE events SET seq=900002, detail=json_set(detail, '$.notRead', json('true'))
         WHERE id=900001",
        [],
    );
    let after = node(T0 + 2_001);
    assert!(!kinds(&after).contains(&"reading"), "{after}");
}
