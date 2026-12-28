//! Paths outside and at the top of the session's tree (docs/extension.md sections 3.2 and 4.6): an
//! edit in another worktree of the same repository is an edit of that tree and no write outside the
//! repository, and a search over the whole tree names it `.`. Real git repositories.
use crate::support::*;
use lemonade_host::{
    journal::{Journal, JournalEvent},
    session::Fact,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use tempfile::TempDir;

const SESSION: &str = "sess-trees";

fn git(root: &Path, args: &[&str]) {
    let who = [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
    ];
    let status = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(who)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

struct Two {
    _dir: TempDir,
    base: PathBuf,
    main: PathBuf,
    side: PathBuf,
    j: Journal,
    ws: String,
}

impl Two {
    fn new() -> Two {
        let dir = tempfile::tempdir().unwrap();
        let base = canon(dir.path());
        let main = base.join("repo");
        let side = base.join("side");
        fs::create_dir_all(&main).unwrap();
        git(&main, &["init", "-q", "-b", "main"]);
        fs::write(main.join("a.txt"), "a\n").unwrap();
        fs::write(main.join("b.txt"), "b\n").unwrap();
        git(&main, &["add", "-A"]);
        git(&main, &["commit", "-q", "-m", "initial"]);
        git(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "side",
                side.to_str().unwrap(),
            ],
        );
        let mut j = Journal::memory().unwrap();
        let ws = j.open_workspace(main.to_str().unwrap()).unwrap().id;
        let extra = json!({"prompt": "Change both"});
        post(&mut j, T0, &main, SESSION, "UserPromptSubmit", extra);
        Two {
            _dir: dir,
            base,
            main,
            side,
            j,
            ws,
        }
    }

    /// The two hooks of a `Write` in a session of the main checkout.
    fn write(&mut self, at: i64, path: &Path, text: &str) {
        let before = fs::read_to_string(path).ok();
        let main = self.main.clone();
        let input = json!({"file_path": path, "content": text});
        for (phase, name) in [("pre", "PreToolUse"), ("post", "PostToolUse")] {
            let mut captured = before.clone();
            if phase == "post" {
                fs::write(path, text).unwrap();
                captured = Some(text.to_owned());
            }
            let extra = json!({"tool_name": "Write", "tool_use_id": format!("toolu_{at}"),
                "tool_input": input, "tool_response": {}});
            let payload = hook(SESSION, name, &main, extra);
            let files = vec![file(path, captured.as_deref())];
            let doc = doc(phase, T0 + at, &main, payload, files);
            self.j.ingest_document(&doc, None).unwrap();
        }
    }

    fn events(&self, kind: &str) -> Vec<JournalEvent> {
        let events = self
            .j
            .since(&self.ws, 0, 1000, T0 + 100_000)
            .unwrap()
            .events;
        events.into_iter().filter(|e| e.kind == kind).collect()
    }

    /// How many versions of `path` the journal keeps for a tree.
    fn versions(&self, tree: &str, path: &str) -> i64 {
        let db = self.j.db_for_tests();
        let sql = "SELECT COUNT(*) FROM versions WHERE tree=?1 AND path=?2";
        db.query_row(sql, [tree, path], |r| r.get(0)).unwrap()
    }
}

#[test]
fn an_edit_in_a_second_worktree_is_an_edit_of_that_tree_and_no_risk() {
    let mut t = Two::new();
    let (main, side) = (t.main.join("b.txt"), t.side.join("b.txt"));
    t.write(100, &main, "b main\n");
    t.write(200, &side, "b side\n");
    let edits = t.events("edit");
    assert_eq!(edits.len(), 2, "{edits:#?}");
    assert_eq!(
        edits[0].detail.get("tree"),
        None,
        "its own tree is not named"
    );
    let tree = edits[1].detail["tree"].as_str().unwrap().to_owned();
    assert_eq!(tree, "../side");
    assert_eq!(edits[1].detail["path"], "b.txt");
    assert_eq!(edits[1].detail["added"], 1);
    assert_eq!(edits[1].detail["removed"], 1);
    assert_eq!(edits[1].session, edits[0].session);
    assert!(t.events("tool").is_empty());
    assert!(t.events("risk").is_empty(), "{:#?}", t.events("risk"));
    assert_eq!(t.versions(&tree, "b.txt"), 2, "what it was and what it is");
    assert_eq!(t.versions("", "b.txt"), 2, "the main checkout has its own");
}

/// The row of the session window opens and reverts the file where it is (section 6.4).
#[test]
fn the_edit_the_window_shows_names_its_own_tree() {
    let mut t = Two::new();
    let (main, side) = (t.main.join("b.txt"), t.side.join("b.txt"));
    let shown = |t: &Two| {
        let session = t.events("prompt")[0].session;
        let view = t.j.session(&t.ws, session, None, None, T0 + 900).unwrap();
        serde_json::to_value(view).unwrap()["editing"].clone()
    };
    t.write(100, &main, "b main\n");
    let own = shown(&t);
    assert_eq!((&own["path"], &own["tree"]), (&json!("b.txt"), &json!("")));
    t.write(200, &side, "b side\n");
    let there = shown(&t);
    assert_eq!(
        (&there["path"], &there["tree"]),
        (&json!("b.txt"), &json!("../side"))
    );
    assert_eq!(there["diff"], "@@ -1,1 +1,1 @@\n-b\n+b side\n");
    assert_eq!(there["revertable"], true);
    // The agent goes on with the file of the main folder: WHERE names that one, the newest edit
    // of the same path is the other checkout's.
    let read = json!({"tool_name": "Read", "tool_input": {"file_path": main}});
    let cwd = t.main.clone();
    post(&mut t.j, T0 + 300, &cwd, SESSION, "PostToolUse", read);
    let again = shown(&t);
    assert_eq!(
        (&again["event"], &again["tree"]),
        (&own["event"], &json!(""))
    );
}

#[test]
fn one_call_that_edits_the_same_path_in_both_trees_is_two_edits_and_told_twice_still_two() {
    let mut t = Two::new();
    let paths = [t.main.join("b.txt"), t.side.join("b.txt")];
    for path in &paths {
        fs::write(path, "b both\n").unwrap();
    }
    let session = t.events("prompt")[0].session;
    let facts: Vec<Fact> = paths
        .iter()
        .map(|path| Fact::Edit {
            call: "call_7".to_owned(),
            name: "fileChange".to_owned(),
            path: path.to_string_lossy().into_owned(),
            file: Some(file(path, Some("b both\n"))),
            subagent: None,
        })
        .collect();
    t.j.driven_facts(session, T0 + 100, &facts).unwrap();
    t.j.transcript_facts(session, T0 + 150, &facts).unwrap();
    let trees: Vec<Value> = t
        .events("edit")
        .iter()
        .map(|e| e.detail.get("tree").cloned().unwrap_or(Value::Null))
        .collect();
    assert_eq!(trees, [Value::Null, json!("../side")]);
}

#[test]
fn a_file_of_no_checkout_of_this_repository_stays_outside() {
    let mut t = Two::new();
    let plain = t.base.join("plain");
    let other = t.base.join("other");
    let claims = t.base.join("claims");
    for folder in [&plain, &other, &claims] {
        fs::create_dir_all(folder).unwrap();
    }
    git(&other, &["init", "-q", "-b", "main"]);
    // A folder that only says it is a worktree of this repository: git does not list it.
    let admin = t.main.join(".git").join("worktrees").join("side");
    fs::write(
        claims.join(".git"),
        format!("gitdir: {}\n", admin.display()),
    )
    .unwrap();
    for (i, folder) in [plain, other, claims].iter().enumerate() {
        t.write(100 * (i as i64 + 1), &folder.join("x.txt"), "x\n");
        assert_eq!(t.events("edit").len(), 0, "{}", folder.display());
        assert_eq!(t.events("risk").len(), i + 1, "{}", folder.display());
    }
}

#[test]
fn a_search_over_the_whole_tree_names_it_with_a_dot() {
    let mut t = Two::new();
    let main = t.main.clone();
    for (i, input) in [
        json!({"pattern": "TODO", "path": main}),
        json!({"pattern": "TODO", "path": "."}),
    ]
    .into_iter()
    .enumerate()
    {
        let extra = json!({"tool_name": "Grep", "tool_use_id": format!("toolu_g{i}"),
            "tool_input": input, "tool_response": {}});
        post(
            &mut t.j,
            T0 + 100 + i as i64,
            &main,
            SESSION,
            "PostToolUse",
            extra,
        );
    }
    let reads = t.events("read");
    assert_eq!(reads.len(), 2);
    for read in reads {
        assert_eq!(read.detail["paths"], json!(["."]));
        assert_eq!(read.files, ["."]);
        assert_eq!(read.summary, "Searched for TODO in the project");
    }
}
