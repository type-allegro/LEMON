//! A git that takes longer than a refresh waits for it (docs/extension.md section 12.5, "File
//! list"): the map never draws the files `.gitignore` leaves out. It keeps the last list, and
//! says that it is still reading while there is none.
use super::support::{MIN, Rig, T0, edges, node_ids};
use lemonade_host::{api::ErrorKind, flow::files::Lister};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

const FILES: [&str; 4] = [".gitignore", "package.json", "src/main.js", "src/util.js"];

/// A workspace with ignored files, whose host lists it as the product does.
fn ignoring() -> Rig {
    Rig::as_shipped().with(&[
        (".gitignore", "gen/\n"),
        (
            "package.json",
            r#"{"name":"w","type":"module","main":"src/main.js"}"#,
        ),
        (
            "src/main.js",
            "import { util } from './util.js';\nutil();\n",
        ),
        ("src/util.js", "export function util() {}\n"),
        ("gen/client.js", "export const client = 1;\n"),
    ])
}

/// The same workspace, whose git answers when the test sends its list.
fn slow() -> (Rig, mpsc::Sender<Vec<&'static str>>) {
    let rig = ignoring();
    let (answer, answers) = mpsc::channel::<Vec<&str>>();
    let answers = Mutex::new(answers);
    let git: Lister = Arc::new(move |_: &Path| {
        let found = answers.lock().unwrap().recv().ok()?;
        Some(found.into_iter().map(str::to_owned).collect())
    });
    rig.flow.list_with(git, Duration::from_millis(50));
    (rig, answer)
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn graph(rig: &Rig, now: i64) -> Value {
    rig.call("flow.graph", json!({"level": "file"}), now)
}

/// The product's own way, with the real git and the host's own limit: whether git answers within it
/// or later, the map draws the folder without being asked again, and no ignored file.
#[test]
fn the_real_git_lists_the_folder_within_the_hosts_own_limit_or_after_it() {
    let rig = ignoring();
    until("the map is drawn", || {
        !graph(&rig, T0)["nodes"].as_array().unwrap().is_empty()
    });
    let files = || rig.call("flow.status", json!({}), T0)["files"].clone();
    assert_eq!(files(), 2);
    let ids = node_ids(&graph(&rig, T0));
    assert!(ids.contains(&"f:src/main.js".to_owned()), "{ids:?}");
    assert!(!ids.iter().any(|id| id.contains("gen")), "{ids:?}");

    // A file more: this refresh lists it, or the host takes the late list by itself.
    rig.put("src/extra.js", "export const extra = 1;\n");
    rig.refresh(T0 + MIN);
    until("the new file is listed", || files() == 3);
}

#[test]
fn a_first_list_that_is_late_is_waited_for_and_no_ignored_file_is_drawn() {
    let (rig, answer) = slow();
    for _ in 0..3 {
        let shown = graph(&rig, T0);
        assert_eq!(shown["nodes"], json!([]));
        assert_eq!(shown["indexing"], json!({"done": 0, "total": 0}));
        let status = rig.call("flow.status", json!({}), T0);
        assert!(status["indexing"].is_object(), "{status}");
    }
    // Neither a refresh nor a question about a file reads the folder without git's list.
    assert_eq!(rig.refresh(T0)["changed"], 0);
    let refused = rig
        .try_call("flow.impact", json!({"paths": ["src/util.js"]}), T0)
        .unwrap_err();
    assert_eq!(refused.kind, ErrorKind::NotFound);
    assert!(
        refused
            .message
            .starts_with("LEMON is still reading this folder"),
        "{}",
        refused.message
    );
    assert_eq!(refused.coded.unwrap().code, "flow.folder.reading");
    assert!(graph(&rig, T0)["indexing"].is_object());

    answer.send(FILES.to_vec()).unwrap();
    until("the map is drawn once git answered", || {
        !graph(&rig, T0)["nodes"].as_array().unwrap().is_empty()
    });
    let shown = graph(&rig, T0);
    assert_eq!(shown["indexing"], Value::Null);
    let ids = node_ids(&shown);
    assert!(ids.contains(&"f:src/main.js".to_owned()), "{ids:?}");
    assert!(!ids.iter().any(|id| id.contains("gen")), "{ids:?}");
}

#[test]
fn the_last_list_stands_while_git_is_slow_and_a_late_answer_is_taken_by_itself() {
    let (rig, answer) = slow();
    answer.send(FILES.to_vec()).unwrap();
    until("the first list", || {
        !graph(&rig, T0)["nodes"].as_array().unwrap().is_empty()
    });
    let files = || rig.call("flow.status", json!({}), T0)["files"].clone();
    assert_eq!(files(), 2);

    // The agent adds a file; git does not answer. The map stays, reads the edit of a file it
    // knows, and draws nothing that git did not name.
    rig.put("src/extra.js", "export const extra = 1;\n");
    rig.put(
        "src/util.js",
        "export function util() {}\nexport function two() {}\n",
    );
    rig.refresh(T0 + MIN);
    let shown = graph(&rig, T0 + MIN);
    assert_eq!(shown["indexing"], Value::Null);
    let ids = node_ids(&shown);
    assert!(ids.contains(&"f:src/util.js".to_owned()), "{ids:?}");
    assert!(
        !ids.iter()
            .any(|id| id.contains("gen") || id.contains("extra")),
        "{ids:?}"
    );
    assert_eq!(
        edges(&shown),
        vec![(
            "f:src/main.js".to_owned(),
            "f:src/util.js".to_owned(),
            vec!["import".to_owned()]
        )]
    );

    // git answers: the index takes the list without being asked for a refresh.
    let with_extra = [FILES.as_slice(), ["src/extra.js"].as_slice()].concat();
    answer.send(with_extra.clone()).unwrap();
    until("the late list is taken", || files() == 3);
    let _ = answer.send(with_extra);
}
