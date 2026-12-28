//! What LEMON sees of a command after it ran (docs/extension.md section 16.1): a named path outside
//! the repository that changed, was made or was deleted while the command ran, whatever wrote it.
//! These tests run on the real clock, because a file has its times from it. Synthetic data only.
use super::support::{Repo, SESSION};
use lemonade_host::journal::{JournalEvent, SpoolDoc};
use serde_json::{Value, json};
use std::{fs, path::Path, thread::sleep, time::Duration};

fn now() -> i64 {
    super::local::now()
}

/// Past the resolution of the file times, so that before and after are told apart.
fn wait() {
    sleep(Duration::from_millis(60));
}

struct Run {
    r: Repo,
}

impl Run {
    fn new() -> Run {
        let mut r = Repo::new(&[("a.txt".to_owned(), "a\n".to_owned())]);
        r.prompt(now() - 1000, "Work");
        Run { r }
    }

    fn doc(&self, phase: &str, at: i64, command: &str, id: &str) -> SpoolDoc {
        let name = if phase == "pre" {
            "PreToolUse"
        } else {
            "PostToolUse"
        };
        let payload = json!({"session_id": SESSION, "hook_event_name": name, "cwd": self.r.root,
            "tool_name": "Bash", "tool_use_id": id, "tool_input": {"command": command},
            "tool_response": {"stdout": "", "stderr": "", "interrupted": false}});
        self.r.doc(phase, at, payload)
    }

    /// One command with both hooks: `work` is what happens while it runs.
    fn run(&mut self, command: &str, id: &str, work: impl FnOnce(&Path)) {
        let pre = self.doc("pre", now(), command, id);
        self.r.j.ingest_document(&pre, None).unwrap();
        wait();
        work(&self.r.outside);
        wait();
        let post = self.doc("post", now(), command, id);
        self.r.j.ingest_document(&post, None).unwrap();
    }

    fn risks(&self) -> Vec<JournalEvent> {
        self.r.risks()
    }

    fn signal(&self) -> Value {
        let risks = self.risks();
        assert_eq!(risks.len(), 1, "{:?}", self.r.signals());
        risks[0].detail["signal"].clone()
    }
}

#[test]
fn a_named_path_that_changed_while_the_command_ran_is_an_outside_write_with_its_time() {
    let mut run = Run::new();
    let file = run.r.outside.join("a.txt");
    fs::write(&file, "before\n").unwrap();
    wait();
    let from = now();
    // No rule knows the program: the path is all the command says.
    run.run("./build.sh ../outside/a.txt", "toolu_1", |outside| {
        fs::write(outside.join("a.txt"), "after\n").unwrap();
    });
    let signal = run.signal();
    assert_eq!(signal["kind"], "outside-write");
    assert_eq!(signal["severity"], "danger");
    assert_eq!(signal["text"]["code"], "risk.outsideWrite.changed");
    assert_eq!(signal["text"]["args"]["time"], signal["at"]);
    assert!(signal["path"].as_str().unwrap().ends_with("/outside/a.txt"));
    assert_eq!(signal["command"], "./build.sh ../outside/a.txt");
    let at = signal["at"].as_i64().unwrap();
    assert!((from..=now()).contains(&at), "{at}");
    let text = signal["text"]["text"].as_str().unwrap();
    assert!(
        text.starts_with("Changed outside the repository while the command ran: "),
        "{text}"
    );
    assert!(text.ends_with(" UTC)"), "{text}");
    // It belongs to the command's event, and is one signal however often the event is read.
    assert!(signal["event"].is_i64());
    let again = run.doc("post", now(), "./build.sh ../outside/a.txt", "toolu_1");
    run.r.j.ingest_document(&again, None).unwrap();
    run.r.command(now(), "ls");
    assert_eq!(run.risks().len(), 1);
}

#[test]
fn a_path_that_was_made_or_deleted_says_so() {
    let mut run = Run::new();
    run.run(
        "make install DESTDIR=../outside/new",
        "toolu_1",
        |outside| {
            fs::create_dir(outside.join("new")).unwrap();
        },
    );
    assert_eq!(run.signal()["text"]["code"], "risk.outsideWrite.made");

    let mut run = Run::new();
    fs::write(run.r.outside.join("a.txt"), "x\n").unwrap();
    wait();
    run.run("./clean.sh ../outside/a.txt", "toolu_1", |outside| {
        fs::remove_file(outside.join("a.txt")).unwrap();
    });
    assert_eq!(run.signal()["text"]["code"], "risk.outsideWrite.deleted");
}

#[test]
fn a_path_in_a_program_that_no_call_explains_is_looked_at_too() {
    let mut run = Run::new();
    fs::write(run.r.outside.join("a.txt"), "x\n").unwrap();
    wait();
    run.run(
        "node -e \"require('./tool').save('../outside/a.txt')\"",
        "toolu_1",
        |outside| fs::write(outside.join("a.txt"), "y\n").unwrap(),
    );
    assert_eq!(run.signal()["text"]["code"], "risk.outsideWrite.changed");
}

#[test]
fn nothing_is_said_of_what_was_not_seen() {
    let mut run = Run::new();
    fs::write(run.r.outside.join("a.txt"), "x\n").unwrap();
    wait();
    // Nothing changed.
    run.run("./read.sh ../outside/a.txt", "toolu_1", |_| {});
    // It never was there: the command did not delete it.
    run.run("./read.sh ../outside/none.txt", "toolu_2", |outside| {
        fs::write(outside.join("other.txt"), "x\n").unwrap();
    });
    // A command that only reads, while somebody else writes.
    run.run("tail -n 5 ../outside/a.txt", "toolu_3", |outside| {
        fs::write(outside.join("a.txt"), "y\n").unwrap();
    });
    // A path inside the repository.
    run.run("./build.sh a.txt", "toolu_4", |outside| {
        fs::write(outside.join("../repo/a.txt"), "y\n").unwrap();
    });
    assert_eq!(run.r.signals(), [] as [&str; 0]);
    // Changed before the command and after it.
    fs::write(run.r.outside.join("a.txt"), "z\n").unwrap();
    wait();
    let command = "./read.sh ../outside/a.txt";
    let pre = run.doc("pre", now(), command, "toolu_5");
    run.r.j.ingest_document(&pre, None).unwrap();
    wait();
    let post = run.doc("post", now(), command, "toolu_5");
    wait();
    fs::write(run.r.outside.join("a.txt"), "late\n").unwrap();
    run.r.j.ingest_document(&post, None).unwrap();
    assert_eq!(run.r.signals(), [] as [&str; 0]);
    // No channel said when it began: the time since the last event is no time it ran.
    fs::write(run.r.outside.join("a.txt"), "person\n").unwrap();
    wait();
    run.r.command(now(), command);
    assert_eq!(run.r.signals(), [] as [&str; 0]);
}

#[test]
fn a_write_the_command_says_itself_stays_the_one_signal() {
    let mut run = Run::new();
    run.run("cp a.txt ../outside/a.txt", "toolu_1", |outside| {
        fs::write(outside.join("a.txt"), "a\n").unwrap();
    });
    assert_eq!(run.signal()["text"]["code"], "risk.outsideWrite");
}
