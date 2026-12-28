//! C11 to C13: listing and importing past sessions (docs/extension.md section 11.5).
use super::support::*;
use serde_json::json;
use std::fs;

fn list(
    rig: &Rig,
    t: &lemonade_host::transcript::Transcripts,
    tool: &str,
) -> Vec<serde_json::Value> {
    rig.rpc(
        t,
        "transcript.list",
        json!({"workspace": rig.workspace, "tool": tool}),
    )
    .unwrap()["sessions"]
        .as_array()
        .unwrap()
        .clone()
}

#[test]
fn c11_the_list_has_the_sessions_of_the_workspace_only() {
    let rig = Rig::new();
    let t = rig.transcripts();
    fs::write(rig.claude_file("c-1"), claude_text(&rig.repo, "c-1")).unwrap();
    // A session of another folder is not listed.
    let other = rig.env.claude_dir.join("projects").join("-somewhere-else");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("c-2.jsonl"), claude_text(&rig.repo, "c-2")).unwrap();
    codex_rollout(&rig);
    // A rollout whose folder is outside the workspace.
    let outside = rig
        .env
        .codex_home
        .join("sessions/2026/12/16/rollout-2026-12-16T09-00-00-11111111-2222-3333-4444-555555555555.jsonl");
    fs::create_dir_all(outside.parent().unwrap()).unwrap();
    fs::write(
        &outside,
        r#"{"timestamp":"2026-12-16T09:00:00.000Z","type":"session_meta","payload":{"id":"11111111-2222-3333-4444-555555555555","cwd":"/elsewhere/project"}}
"#,
    )
    .unwrap();
    cursor_transcript(&rig, "cur-1", None);

    let claude = list(&rig, &t, "claude-code");
    assert_eq!(claude.len(), 1);
    assert_eq!(claude[0]["session"], "c-1");
    assert_eq!(claude[0]["imported"], false);
    assert_eq!(claude[0]["prompts"], 2);
    assert_eq!(claude[0]["title"], "Add a kelvin helper");
    assert!(claude[0]["size"].as_u64().unwrap() > 0);

    let codex = list(&rig, &t, "codex");
    assert_eq!(codex.len(), 1, "{codex:?}");
    assert_eq!(codex[0]["session"], "01a28553-3c3f-7b30-a599-52ef3a1b38fb");
    assert_eq!(codex[0]["imported"], false);

    let cursor = list(&rig, &t, "cursor");
    assert_eq!(cursor.len(), 1, "{cursor:?}");
    assert_eq!(cursor[0]["session"], "cur-1");
    assert_eq!(cursor[0]["appChat"], false);
    assert!(cursor[0]["prompts"].as_i64().unwrap() >= 1);

    assert!(
        rig.rpc(
            &t,
            "transcript.list",
            json!({"workspace": rig.workspace, "tool": "vim"})
        )
        .is_err()
    );
}

#[test]
fn c12_an_import_stores_one_episode_per_prompt_and_versions_with_confidence() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let path = rig.claude_file("c-1");
    fs::write(&path, claude_text(&rig.repo, "c-1")).unwrap();
    let result = rig
        .rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": path.to_string_lossy(), "change": "imp-1"}),
        )
        .unwrap();
    let session = result["session"].as_i64().unwrap();
    assert_eq!(result["episodes"], 2);
    assert_eq!(result["edits"], 2);
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM sessions WHERE id={session} AND origin='import' AND control='observed' AND state='ended'"
        )),
        1
    );
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM episodes WHERE session={session}"
        )),
        2
    );
    // The Write has its version; the Edit is a patch with no version (section 11.5).
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM versions v JOIN events e ON e.id=v.event WHERE e.session={session} AND v.path LIKE '%kelvin.js'"
        )),
        1
    );
    let confidences: Vec<(String, Option<String>)> = rig.query(|c| {
        c.prepare(&format!(
            "SELECT summary, confidence FROM events WHERE session={session} AND kind='edit' ORDER BY id"
        ))
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .flatten()
        .collect()
    });
    assert_eq!(confidences.len(), 2);
    let write: serde_json::Value =
        serde_json::from_str(confidences[0].1.as_deref().unwrap()).unwrap();
    assert!(confidences[0].0.contains("kelvin.js"));
    assert_eq!(write["level"], "likely");
    for (summary, confidence) in &confidences {
        let confidence = confidence.as_deref().expect(summary);
        let value: serde_json::Value = serde_json::from_str(confidence).unwrap();
        assert!(
            matches!(value["level"].as_str(), Some("likely" | "unattributed")),
            "{summary}: {confidence}"
        );
    }
    // The content lookup hits: the lines of the patch are indexed.
    assert!(rig.count("SELECT COUNT(*) FROM line_events") > 0);
    // Usage was counted once per message.
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM usage_events WHERE session={session}"
        )),
        3
    );
    // The transcript's cursor is stored: the live reader does not take the lines again.
    t.pass(&rig.shared, true);
    assert_eq!(
        rig.count(&format!(
            "SELECT COUNT(*) FROM usage_events WHERE session={session}"
        )),
        3
    );

    // The recorded Codex and Cursor transcripts import too.
    let (codex, _) = codex_rollout(&rig);
    let r = rig
        .rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": codex.to_string_lossy(), "change": "imp-2"}),
        )
        .unwrap();
    assert!(r["episodes"].as_i64().unwrap() >= 1, "{r}");
    let cursor = cursor_transcript(&rig, "cur-1", None);
    let r = rig
        .rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": cursor.to_string_lossy(), "change": "imp-3"}),
        )
        .unwrap();
    assert!(r["episodes"].as_i64().unwrap() >= 1, "{r}");
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM sessions WHERE origin='import'"),
        3
    );
    // A listed session now says so.
    assert_eq!(list(&rig, &t, "claude-code")[0]["imported"], true);
}

#[test]
fn c13_importing_the_same_file_twice_makes_one_session() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let path = rig.claude_file("c-1");
    fs::write(&path, claude_text(&rig.repo, "c-1")).unwrap();
    let call = |change: &str| {
        rig.rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": path.to_string_lossy(), "change": change}),
        )
        .unwrap()
    };
    let first = call("a");
    let events = rig.count("SELECT COUNT(*) FROM events");
    let usage = rig.count("SELECT COUNT(*) FROM usage_events");
    let second = call("b");
    assert_eq!(first["session"], second["session"]);
    assert_eq!(rig.count("SELECT COUNT(*) FROM sessions"), 1);
    assert_eq!(rig.count("SELECT COUNT(*) FROM events"), events);
    assert_eq!(rig.count("SELECT COUNT(*) FROM usage_events"), usage);
    assert_eq!(rig.count("SELECT COUNT(*) FROM episodes"), 2);
    // The same change ID with the same request answers with the stored result.
    assert_eq!(call("a"), first);
    // The same change ID for another file is refused.
    let other = rig.claude_file("c-3");
    fs::write(&other, claude_text(&rig.repo, "c-3")).unwrap();
    assert!(
        rig.rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": other.to_string_lossy(), "change": "a"}),
        )
        .is_err()
    );
    // A path outside the tools' folders is refused.
    let stray = rig.dir.path().join("stray.jsonl");
    fs::write(&stray, "{}\n").unwrap();
    assert!(
        rig.rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": stray.to_string_lossy(), "change": "c"}),
        )
        .is_err()
    );
}

/// The first line of a rollout is read to its end, and a file that says nothing is counted.
#[test]
fn c11_a_rollout_is_listed_whatever_the_length_of_its_first_line() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let dir = rig.env.codex_home.join("sessions/2026/12/17");
    fs::create_dir_all(&dir).unwrap();
    let write = |n: u32, pad: usize| {
        let id = format!("{n:08}-2222-3333-4444-555555555555");
        let meta = json!({"timestamp": "2026-12-17T09:00:00.000Z", "type": "session_meta",
            "payload": {"id": id, "cwd": rig.repo.to_string_lossy(),
                        "base_instructions": {"text": "i".repeat(pad)}}});
        fs::write(
            dir.join(format!("rollout-2026-12-17T09-00-00-{id}.jsonl")),
            format!("{meta}\n"),
        )
        .unwrap();
    };
    for (n, pad) in [(1, 100), (2, 9_000), (3, 30_000), (4, 900_000)] {
        write(n, pad);
    }
    let codex = list(&rig, &t, "codex");
    assert_eq!(codex.len(), 4, "{codex:?}");
    let all = |t: &lemonade_host::transcript::Transcripts| {
        rig.rpc(
            t,
            "transcript.list",
            json!({"workspace": rig.workspace, "tool": "codex"}),
        )
        .unwrap()
    };
    // One Codex is writing right now: its first line has no end yet.
    fs::write(
        dir.join("rollout-2026-12-17T09-00-00-00000007-2222-3333-4444-555555555555.jsonl"),
        "{\"timestamp\":\"2026-12-17T09:00:00.000Z\",\"type\":\"session_meta\",\"payl",
    )
    .unwrap();
    assert_eq!(all(&t)["sessions"].as_array().unwrap().len(), 4);
    assert_eq!(all(&t).get("unread"), None, "nothing is missing");
    // A first line above 1 MiB, and one that is no JSON: which folder they are of is not known.
    write(5, 1_200_000);
    fs::write(
        dir.join("rollout-2026-12-17T09-00-00-00000006-2222-3333-4444-555555555555.jsonl"),
        "not json\n",
    )
    .unwrap();
    let found = all(&t);
    assert_eq!(found["sessions"].as_array().unwrap().len(), 4);
    assert_eq!(found["unread"], 2);
}

/// A file of the folder that holds no line LEMON can read is counted, not listed without a name.
#[test]
fn c11_a_transcript_without_a_readable_line_is_counted_not_listed() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let all = || {
        rig.rpc(
            &t,
            "transcript.list",
            json!({"workspace": rig.workspace, "tool": "claude-code"}),
        )
        .unwrap()
    };
    fs::write(rig.claude_file("c-good"), claude_text(&rig.repo, "c-good")).unwrap();
    // One Claude Code opened and has written nothing to, and one whose first line has no end yet.
    fs::write(rig.claude_file("c-empty"), "").unwrap();
    fs::write(rig.claude_file("c-begun"), "{\"type\":\"user\",\"uu").unwrap();
    let found = all();
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1, "{found}");
    assert_eq!(found.get("unread"), None, "nothing is missing");
    let broken = rig.claude_file("c-broken");
    fs::write(&broken, "This is not a transcript.\n").unwrap();
    let found = all();
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1, "{found}");
    assert_eq!(found["sessions"][0]["session"], "c-good");
    assert_eq!(found["unread"], 1);
    let refused = rig
        .rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": broken.to_string_lossy(), "change": "b"}),
        )
        .unwrap_err();
    assert!(
        format!("{refused:?}").contains("could not read this transcript"),
        "{refused:?}"
    );
}

/// A long transcript is not read whole for the list: its title and its times are at its ends.
#[test]
fn c11_a_long_transcript_is_listed_by_its_first_and_last_lines() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let filler = |n: i64| {
        let line = json!({"type": "assistant", "uuid": format!("f{n}"), "timestamp": ts(n),
            "message": {"id": format!("msg_f{n}"), "role": "assistant", "content": [
                {"type": "text", "text": "word ".repeat(20_000)}]}});
        format!("{line}\n")
    };
    let mut text = claude_text(&rig.repo, "c-long");
    text.extend((40..60).map(filler));
    fs::write(rig.claude_file("c-long"), &text).unwrap();
    let listed = list(&rig, &t, "claude-code");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["session"], "c-long");
    assert_eq!(listed[0]["title"], "Add a kelvin helper");
    assert!(listed[0]["prompts"].is_null(), "not counted: {}", listed[0]);
    assert_eq!(listed[0]["size"], text.len());
    let started = listed[0]["started"].as_i64().unwrap();
    assert!(started < listed[0]["updated"].as_i64().unwrap());
    // The title Claude Code gave it stands near its end.
    text += "{\"type\":\"ai-title\",\"aiTitle\":\"Kelvin helper with docs\",\"sessionId\":\"c-long\"}\n";
    fs::write(rig.claude_file("c-long"), &text).unwrap();
    let listed = list(&rig, &t, "claude-code");
    assert_eq!(listed[0]["title"], "Kelvin helper with docs");
    assert_eq!(listed[0]["started"], started);
    // The import reads it whole.
    let done = rig
        .rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": listed[0]["path"], "change": "long-1"}),
        )
        .unwrap();
    assert_eq!(done["episodes"], 2);
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM events WHERE kind='message'"),
        22
    );
    assert_eq!(list(&rig, &t, "claude-code")[0]["imported"], true);
}

/// What the person can cause is refused with a code (section 22.1).
#[test]
fn c12_an_import_that_cannot_start_says_why_with_a_code() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let path = rig.claude_file("c-1");
    let refused = |change: &str| {
        lemonade_host::transcript::call_method(
            &t,
            &rig.shared,
            "transcript.import",
            &json!({"workspace": rig.workspace, "path": path, "change": change}),
            now(),
        )
        .unwrap_err()
    };
    let gone = refused("gone-1");
    assert_eq!(gone.coded.unwrap().code, "import.refused.gone");
    fs::File::create(&path)
        .unwrap()
        .set_len(600 * 1024 * 1024)
        .unwrap();
    let large = refused("large-1").coded.unwrap();
    assert_eq!(large.code, "import.refused.size");
    assert_eq!(large.args, json!({"limit": 512}));
}

#[test]
fn c12_a_long_title_ends_at_a_word_with_a_sign_and_an_older_one_is_still_the_prompts() {
    let prompt = "Add a helper that converts a temperature from Celsius to Kelvin, and document it in the README with an example";
    let title = "Add a helper that converts a temperature from Celsius to Kelvin, and document…";
    let rig = Rig::new();
    let t = rig.transcripts();
    let text = claude_text(&rig.repo, "c-1").replace("Add a kelvin helper", prompt);
    let path = rig.claude_file("c-1");
    fs::write(&path, &text).unwrap();
    assert_eq!(list(&rig, &t, "claude-code")[0]["title"], title);
    let import = |change: &str| {
        rig.rpc(
            &t,
            "transcript.import",
            json!({"workspace": rig.workspace, "path": path, "change": change}),
        )
        .unwrap()
    };
    import("title-1");
    let titles = |table: &str| -> String {
        rig.query(|c| {
            c.query_row(
                &format!("SELECT title FROM {table} ORDER BY id LIMIT 1"),
                [],
                |r| r.get(0),
            )
            .unwrap()
        })
    };
    assert_eq!(titles("sessions"), title);
    assert_eq!(titles("episodes"), title);
    // A journal of an older LEMON has the title cut at 80 characters: a title the agent gives
    // still takes its place.
    let old: String = prompt.chars().take(80).collect();
    rig.query(|c| c.execute("UPDATE sessions SET title=?1", [&old]).unwrap());
    fs::write(
        &path,
        format!(
            "{text}{{\"type\":\"ai-title\",\"aiTitle\":\"Kelvin helper\",\"sessionId\":\"c-1\"}}\n"
        ),
    )
    .unwrap();
    import("title-2");
    assert_eq!(titles("sessions"), "Kelvin helper");
}

/// A worktree of the rig's repository beside it, as `git worktree add ../wt` makes one.
fn worktree(rig: &Rig) -> std::path::PathBuf {
    let wt = rig.repo.parent().unwrap().join("wt");
    let admin = rig.repo.join(".git/worktrees/wt");
    fs::create_dir_all(&admin).unwrap();
    fs::write(admin.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
    fs::create_dir_all(&wt).unwrap();
    fs::write(wt.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
    wt
}

/// `transcript.import` of a Claude Code transcript of `folder`: the tree of the session it made, or
/// the refusal.
fn import_of(
    rig: &Rig,
    folder: &std::path::Path,
    id: &str,
) -> Result<String, lemonade_host::api::ApiError> {
    let path = rig.claude_file(id);
    fs::write(&path, claude_text(folder, id)).unwrap();
    let done = lemonade_host::transcript::call_method(
        &rig.transcripts(),
        &rig.shared,
        "transcript.import",
        &json!({"workspace": rig.workspace, "path": path, "change": format!("imp-{id}")}),
        now(),
    )?;
    Ok(rig.query(|c| {
        c.query_row(
            "SELECT tree FROM sessions WHERE id=?1 AND workspace=?2",
            rusqlite::params![done["session"].as_i64().unwrap(), rig.workspace],
            |r| r.get(0),
        )
        .unwrap()
    }))
}

#[test]
fn c40_a_transcript_of_another_folder_that_is_there_is_refused_and_stores_nothing() {
    let rig = Rig::new();
    let base = rig.repo.parent().unwrap();
    // A plain folder, a repository of its own, one whose name begins as the workspace's does, and
    // the folder the workspace is in.
    let (plain, repo, near) = (
        base.join("notes"),
        base.join("other"),
        base.join("repo-old"),
    );
    fs::create_dir_all(&plain).unwrap();
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::create_dir_all(&near).unwrap();
    for (n, folder) in [plain.as_path(), &repo, &near, base]
        .into_iter()
        .enumerate()
    {
        let error = import_of(&rig, folder, &format!("other-{n}")).unwrap_err();
        let said = error.coded.expect("the refusal has a code");
        assert_eq!(said.code, "import.refused.folder");
        assert_eq!(said.args, json!({ "path": folder }));
        assert_eq!(
            said.text,
            format!(
                "This transcript is of another folder, {}. Open that folder to import it.",
                folder.display()
            )
        );
    }
    // The first line of a Codex rollout names its folder as well.
    let (path, _) = codex_rollout(&rig);
    let text = fs::read_to_string(&path).unwrap();
    fs::write(
        &path,
        text.replace(&json_inner(&rig.repo), &json_inner(&plain)),
    )
    .unwrap();
    let refused = rig
        .rpc(
            &rig.transcripts(),
            "transcript.import",
            json!({"workspace": rig.workspace, "path": path, "change": "imp-codex"}),
        )
        .unwrap_err();
    assert!(refused.contains("import.refused.folder"), "{refused}");
    assert_eq!(rig.count("SELECT COUNT(*) FROM sessions"), 0);
    assert_eq!(rig.count("SELECT COUNT(*) FROM imports"), 0);
    // The folder is removed or renamed: nobody can open it, and its history is still of use.
    fs::remove_dir_all(&plain).unwrap();
    assert_eq!(import_of(&rig, &plain, "other-0").unwrap(), "");
}

#[test]
fn c40_a_transcript_of_the_workspaces_folder_or_of_one_of_its_trees_is_imported() {
    let rig = Rig::new();
    let inner = rig.repo.join("src");
    // The one LEMON has not seen yet belongs to the repository too.
    let wt = worktree(&rig);
    assert_eq!(import_of(&rig, &rig.repo, "main").unwrap(), "");
    assert_eq!(import_of(&rig, &inner, "inner").unwrap(), "");
    assert_eq!(import_of(&rig, &wt, "wt-new").unwrap(), "../wt");
    // Now the journal knows it.
    assert_eq!(
        rig.count("SELECT COUNT(*) FROM trees WHERE path='../wt'"),
        1
    );
    assert_eq!(import_of(&rig, &wt, "wt-known").unwrap(), "../wt");
}

#[test]
fn c11_the_list_has_the_sessions_of_a_worktree_beside_the_repository() {
    let rig = Rig::new();
    let t = rig.transcripts();
    let wt = worktree(&rig);
    rig.shared
        .with(|j| j.open_workspace(wt.to_str().unwrap()))
        .unwrap();
    let dir = rig
        .env
        .claude_dir
        .join("projects")
        .join(lemonade_host::transcript::claude_slug(
            &wt.to_string_lossy(),
        ));
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("c-wt.jsonl"), claude_text(&wt, "c-wt")).unwrap();
    let listed = list(&rig, &t, "claude-code");
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0]["session"], "c-wt");
}

/// Windows names one folder in many ways: the case of its letters, `/` or `\`, and the `\\?\` form.
#[cfg(windows)]
#[test]
fn c40_a_windows_path_is_known_however_it_is_written() {
    let rig = Rig::new();
    let shown = rig.repo.to_string_lossy().into_owned();
    for (n, spelling) in [
        shown.to_uppercase(),
        shown.to_lowercase().replace('\\', "/"),
        format!("{shown}\\"),
        format!(r"\\?\{shown}"),
        format!(r"{shown}\src\..\src"),
    ]
    .iter()
    .enumerate()
    {
        let tree = import_of(&rig, std::path::Path::new(spelling), &format!("same-{n}"));
        assert_eq!(tree.unwrap(), "", "{spelling}");
    }
    let other = rig.repo.parent().unwrap().join("Other");
    fs::create_dir_all(&other).unwrap();
    for (n, spelling) in [
        other.to_string_lossy().to_uppercase(),
        other.to_string_lossy().replace('\\', "/"),
    ]
    .iter()
    .enumerate()
    {
        let error = import_of(&rig, std::path::Path::new(spelling), &format!("far-{n}"));
        let said = error.unwrap_err().coded.unwrap();
        // The path as the transcript has it.
        assert_eq!(said.args, json!({ "path": spelling }));
    }
}
