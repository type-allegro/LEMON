//! What the Now strip states as a Fact is only what LEMON saw (docs/extension.md sections 6.4
//! and 9.1): the DOING line of a recorded Claude Code session that went idle after its last
//! message is that message, the agent's own words, so its provenance is `claim`; the lines LEMON
//! saw itself (a running command or edit, an idle turn with no message, the end of the session
//! at its time) are `fact`. Synthetic data only.
use super::support::*;
use serde_json::{Value, json};
use std::fs;

const SESSION: &str = "7a1e2c3d-4b5f-6a7b-8c9d-0e1f2a3b4c5d";
const MESSAGE: &str = "The payment mock answers after the 2 s client timeout. I now retry on timeout only.\n\nTests pass.";

/// The Now record of the workspace's only session at `now`.
fn now_of(rig: &Rig, workspace: &str, now: i64) -> (Value, Option<i64>) {
    let sessions = rig
        .journal
        .sessions(workspace, 10, None, None, now)
        .unwrap();
    assert_eq!(sessions.len(), 1);
    let session = &sessions[0];
    (session.now.clone().expect("a Now record"), session.ended)
}

#[test]
fn a_recorded_sessions_last_message_is_an_agent_claim_and_its_end_is_a_fact() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let file = cwd.join("src/retry.ts");
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        SESSION,
        "SessionStart",
        json!({"source": "startup"}),
    );
    post(
        j,
        T0 + 10,
        &cwd,
        SESSION,
        "UserPromptSubmit",
        json!({"prompt": "Retry the payment call on timeout only"}),
    );
    write_tool(
        j,
        T0 + 20,
        &cwd,
        SESSION,
        &file,
        None,
        "export const retry = 1;\n",
    );
    // While it works, DOING states the edit LEMON recorded: a fact.
    let (now, _) = now_of(&rig, &ws.id, T0 + 25);
    assert_eq!(now["activity"], "edit", "{now}");
    assert_eq!(now["provenance"], "fact", "{now}");
    let j = &mut rig.journal;
    post(
        j,
        T0 + 30,
        &cwd,
        SESSION,
        "PostToolUse",
        json!({"tool_name": "Bash", "tool_input": {"command": "npm test"},
               "tool_response": {"exit_code": 0, "stdout": "", "stderr": ""}}),
    );
    post(
        j,
        T0 + 40,
        &cwd,
        SESSION,
        "Stop",
        json!({"stop_hook_active": false, "last_assistant_message": MESSAGE}),
    );
    // Idle after its last message: DOING is that message, so it is the agent's claim.
    let (now, _) = now_of(&rig, &ws.id, T0 + 60_000);
    assert_eq!(now["activity"], "idle", "{now}");
    assert_eq!(now["text"]["code"], "now.done", "{now}");
    assert_eq!(
        now["text"]["args"]["text"],
        "The payment mock answers after the 2 s client timeout. I now retry on timeout only."
    );
    assert_eq!(now["provenance"], "claim", "{now}");
    // The prompt in WHY is the person's own words, which LEMON recorded: a fact.
    assert_eq!(now["why"]["provenance"], "fact", "{now}");
    // The session ends: DOING states what LEMON saw, the end, at the time it saw it.
    let j = &mut rig.journal;
    post(
        j,
        T0 + 50,
        &cwd,
        SESSION,
        "SessionEnd",
        json!({"reason": "exit"}),
    );
    let (now, ended) = now_of(&rig, &ws.id, T0 + 120_000);
    assert_eq!(now["activity"], "ended", "{now}");
    assert_eq!(now["text"]["code"], "now.ended", "{now}");
    assert_eq!(now["provenance"], "fact", "{now}");
    assert_eq!(now["since"].as_i64(), ended, "{now}");
    assert!(ended.is_some());
}

#[test]
fn an_idle_turn_without_a_message_is_a_fact() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let j = &mut rig.journal;
    post(
        j,
        T0,
        &cwd,
        SESSION,
        "SessionStart",
        json!({"source": "startup"}),
    );
    post(
        j,
        T0 + 10,
        &cwd,
        SESSION,
        "UserPromptSubmit",
        json!({"prompt": "Look at the retry"}),
    );
    post(
        j,
        T0 + 20,
        &cwd,
        SESSION,
        "Stop",
        json!({"stop_hook_active": false}),
    );
    let (now, _) = now_of(&rig, &ws.id, T0 + 60_000);
    assert_eq!(now["activity"], "idle", "{now}");
    assert_eq!(now["text"]["code"], "now.idle", "{now}");
    assert_eq!(now["provenance"], "fact", "{now}");
}

/// WHERE says what the newest edit does to the flow: the import it added (section 6.4). The edits
/// LEMON records hold a version and no patch, so the text comes from their versions.
#[test]
fn where_names_the_import_a_recorded_edit_added() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let file = cwd.join("src/commands/add.ts");
    let j = &mut rig.journal;
    let prompt = json!({"prompt": "Check the limit"});
    post(j, T0, &cwd, SESSION, "UserPromptSubmit", prompt);
    let one = "import { cents } from \"../core/money.ts\";\n\nexport const add = 1;\n";
    write_tool(
        j,
        T0 + 10,
        &cwd,
        SESSION,
        &file,
        Some(one),
        &format!("{one}// note\n"),
    );
    // An import that was there before is not one the edit added.
    let (now, _) = now_of(&rig, &ws.id, T0 + 12);
    assert_eq!(
        now["where"],
        json!({"path": "src/commands/add.ts", "adds": null, "lines": [4, 4]})
    );
    let with = format!("import {{ checkLimit }} from \"../budget/limits.ts\";\n{one}// note\n");
    let j = &mut rig.journal;
    write_tool(
        j,
        T0 + 20,
        &cwd,
        SESSION,
        &file,
        Some(&format!("{one}// note\n")),
        &with,
    );
    let (now, _) = now_of(&rig, &ws.id, T0 + 22);
    assert_eq!(
        now["where"],
        json!({"path": "src/commands/add.ts", "adds": "src/budget/limits.ts", "lines": [1, 1]})
    );
    // An import that only moved was there before too.
    let moved = "import { cents } from \"../core/money.ts\";\nimport { checkLimit } from \"../budget/limits.ts\";\n\nexport const add = 1;\n// note\n";
    let j = &mut rig.journal;
    write_tool(j, T0 + 30, &cwd, SESSION, &file, Some(&with), moved);
    let (now, _) = now_of(&rig, &ws.id, T0 + 32);
    assert_eq!(now["where"]["adds"], Value::Null, "{now}");
    // A file that is read has no lines of an edit, and names no import.
    let j = &mut rig.journal;
    let read = json!({"tool_name": "Read", "tool_input": {"file_path": file}});
    post(j, T0 + 40, &cwd, SESSION, "PostToolUse", read);
    let (now, _) = now_of(&rig, &ws.id, T0 + 42);
    assert_eq!(
        now["where"],
        json!({"path": "src/commands/add.ts", "adds": null})
    );
}

/// A transcript can report an edit before the hook that has its text: the edit then keeps the patch
/// of the transcript beside the version it got. The version counts, as in the window's diff.
#[test]
fn where_reads_the_version_of_an_edit_that_holds_a_patch_too() {
    let mut rig = Rig::new();
    let ws = rig.workspace();
    let cwd = rig.main.clone();
    let file = cwd.join("src/add.ts");
    let j = &mut rig.journal;
    let prompt = json!({"prompt": "Check the limit"});
    post(j, T0, &cwd, SESSION, "UserPromptSubmit", prompt);
    let one = "export const add = 1;\n";
    let with = format!("import {{ checkLimit }} from \"./limits.ts\";\n{one}");
    write_tool(j, T0 + 10, &cwd, SESSION, &file, Some(one), &with);
    j.db_for_tests()
        .execute(
            "UPDATE events SET detail=json_set(detail, '$.patch', '+// checked') WHERE kind='edit'",
            [],
        )
        .unwrap();
    let run =
        json!({"tool_name": "Bash", "tool_input": {"command": "npm test"}, "tool_use_id": "t9"});
    post(j, T0 + 20, &cwd, SESSION, "PreToolUse", run);
    let (now, _) = now_of(&rig, &ws.id, T0 + 22);
    assert_eq!(
        now["where"],
        json!({"path": "src/add.ts", "adds": "src/limits.ts", "lines": [1, 1]})
    );
}
