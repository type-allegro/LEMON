//! Incremental derivation stores what one derivation over the same events stores (docs/
//! extension.md section 9.4). The committed fixtures are imported, one transaction per stored
//! item with the rules run after each, and then the rules' steps of each episode are derived again
//! in one pass over all its events; both store the same steps.
use lemonade_host::{
    journal::Shared,
    steps,
    transcript::{self, Env, Options, Transcripts, claude_slug},
};
use rusqlite::Connection;
use serde_json::json;
use std::{fs, path::PathBuf};

const MANIFEST: &str = env!("CARGO_MANIFEST_DIR");

/// The rules' steps of a session, as they compare: everything but the ID and the sequence number.
type Row = (
    Option<i64>,
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
);

fn rule_steps(c: &Connection, session: i64) -> Vec<Row> {
    let mut rows: Vec<Row> = c
        .prepare(
            "SELECT episode, kind, text, provenance, source, items, events, text_code FROM steps
             WHERE session=?1 AND (source='event' OR source LIKE 'rule:%')",
        )
        .unwrap()
        .query_map([session], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
            ))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect();
    rows.sort();
    rows
}

/// The rules' steps of every episode of `session`, derived again in one pass each.
fn derived_once(c: &Connection, session: i64) -> Vec<Row> {
    let mine = "SELECT id FROM steps WHERE session=?1 AND (source='event' OR source LIKE 'rule:%')";
    c.execute(
        &format!("UPDATE events SET step=NULL WHERE step IN ({mine})"),
        [session],
    )
    .unwrap();
    c.execute(
        "DELETE FROM steps WHERE session=?1 AND (source='event' OR source LIKE 'rule:%')",
        [session],
    )
    .unwrap();
    let episodes: Vec<i64> = c
        .prepare("SELECT id FROM episodes WHERE session=?1 ORDER BY id")
        .unwrap()
        .query_map([session], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for episode in episodes {
        steps::rules::run(c, episode).unwrap();
    }
    rule_steps(c, session)
}

struct Place {
    _dir: tempfile::TempDir,
    root: PathBuf,
    repo: PathBuf,
    env: Env,
    shared: Shared,
    workspace: String,
}

fn place() -> Place {
    let dir = tempfile::Builder::new()
        .prefix("lemon-steps-fixtures-")
        .tempdir()
        .unwrap();
    let base = fs::canonicalize(dir.path()).unwrap();
    let (root, home, repo) = (base.join("root"), base.join("home"), base.join("repo"));
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::create_dir_all(&home).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let env = Env {
        codex_home: home.join(".codex"),
        claude_dir: home.join(".claude"),
        home,
    };
    let shared = Shared::open(&root);
    let workspace = shared
        .with(|j| j.open_workspace(repo.to_str().unwrap()))
        .unwrap()
        .id;
    Place {
        _dir: dir,
        root,
        repo,
        env,
        shared,
        workspace,
    }
}

/// Imports a committed recording, its folder rewritten to the workspace, and compares.
fn compare(fixture: &str, file_of: impl FnOnce(&Place) -> PathBuf) -> usize {
    let p = place();
    let text = fs::read_to_string(format!("{MANIFEST}/tests/{fixture}")).unwrap();
    let quoted = serde_json::to_string(&p.repo.to_string_lossy()).unwrap();
    let text = text.replace("/work/repo", &quoted[1..quoted.len() - 1]);
    let path = file_of(&p);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, text).unwrap();
    let t = Transcripts::with_env(
        &p.root,
        Options {
            probe_billing: false,
            attach: false,
        },
        p.env.clone(),
    );
    let imported = transcript::call_method(
        &t,
        &p.shared,
        "transcript.import",
        &json!({"workspace": p.workspace, "path": path.to_string_lossy(), "change": "fixtures"}),
        transcript::now_ms(),
    )
    .unwrap();
    let session = imported["session"].as_i64().unwrap();
    let (incremental, once) = p
        .shared
        .with(|j| {
            let c = j.db_for_tests();
            let incremental = rule_steps(c, session);
            Ok((incremental, derived_once(c, session)))
        })
        .unwrap();
    assert_eq!(incremental, once, "{fixture}");
    incremental.len()
}

#[test]
fn incremental_and_one_shot_derivation_store_the_same_steps_on_the_committed_fixtures() {
    let claude = compare("fixtures/steps/claude-transcript.jsonl", |p| {
        p.env
            .claude_dir
            .join("projects")
            .join(claude_slug(&p.repo.to_string_lossy()))
            .join("6f1c2a40-5d3e-4b7a-9c21-0e8f7a6b5c4d.jsonl")
    });
    assert!(claude >= 2, "the declined call and the unverified edit");
    compare("fixtures/steps/codex-rollout.jsonl", |p| {
        p.env.codex_home.join(
            "sessions/2026/12/17/rollout-2026-12-17T11-00-00-01a28600-0000-7000-8000-000000000001.jsonl",
        )
    });
    let recorded = compare("journal/fixtures/codex-0.177.4-rollout.jsonl", |p| {
        p.env.codex_home.join(
            "sessions/2026/12/17/rollout-2026-12-17T18-45-55-01a28553-3c3f-7b30-a599-52ef3a1b38fb.jsonl",
        )
    });
    assert!(
        recorded >= 1,
        "the recorded rollout's commands and edits give rule steps"
    );
}
