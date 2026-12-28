//! A store of 50,000 events with 200 called conversations (docs/desktop.md section 17). The limits are
//! wide, because other work shares the computer. The times are printed.
use crate::support::{Rig, text};
use lemonade_host::{app::callfile::CallFile, journal::SpoolFile, plan, session::Fact};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const EVENTS: i64 = 50_000;
const CALLS: i64 = 200;
const PROJECTS: i64 = 10;

fn timed<R>(what: &str, limit: Duration, body: impl FnOnce() -> R) -> R {
    let started = Instant::now();
    let out = body();
    let took = started.elapsed();
    println!("{what}: {:.1} ms", took.as_secs_f64() * 1000.0);
    assert!(took < limit, "{what} took {took:?}");
    out
}

#[test]
fn a_large_store_answers_in_time() {
    let rig = Rig::new();
    for n in 0..CALLS {
        let folder = rig.repo(&format!("p-{}", n % PROJECTS));
        rig.call(&rig.file("claude-code", &format!("c-{n}"), &folder));
    }
    rig.sql(|db| {
        db.execute_batch("BEGIN")?;
        let base = db.query_row("SELECT value FROM meta WHERE key='seq'", [], |r| {
            r.get::<_, i64>(0)
        })?;
        db.execute(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1)
             INSERT INTO events(id, seq, workspace, session, at, actor, kind, summary, files, detail)
             SELECT ?2+i, ?2+i, s.workspace, s.id, ?3+i, s.actor, 'tool', 'Read a file', '[]',
               json_object('kind', 'tool', 'text', hex(randomblob(250)))
             FROM n JOIN sessions s ON s.id=1+i%?4",
            [EVENTS, base, rig.now.get(), CALLS],
        )?;
        db.execute("UPDATE meta SET value=value+?1 WHERE key='seq'", [EVENTS])?;
        db.execute_batch("COMMIT")
    });
    let project = rig.projects()[0]["id"].clone();
    let state = timed("app.state, whole", Duration::from_millis(500), || {
        rig.ok("app.state", json!({ "project": project }))
    });
    assert_eq!(state["calls"].as_array().unwrap().len(), 200);
    let after = json!({ "project": project, "after": state["seq"] });
    timed("app.state, nothing new", Duration::from_millis(500), || {
        rig.ok("app.state", after)
    });
    timed("a look", Duration::from_millis(500), || rig.look());
    let file = rig.file("codex", "new", &rig.repo("p-1"));
    timed("call.open", Duration::from_millis(500), || rig.call(&file));
    let storage = timed("app.storage", Duration::from_secs(5), || {
        rig.ok("app.storage", json!({}))
    });
    assert_eq!(storage["projects"].as_array().unwrap().len(), 10);
    let empty = json!({ "project": project, "change": "empty" });
    let left = timed("app.empty", Duration::from_secs(20), || {
        rig.ok("app.empty", empty)
    });
    assert_eq!(left["projects"].as_array().unwrap().len(), 9);
}

/// How long `body` takes in the middle of eleven times, below `limit`.
fn median<R>(what: &str, limit: Duration, mut body: impl FnMut() -> R) -> R {
    let mut out = body();
    let mut times: Vec<Duration> = (0..11)
        .map(|_| {
            let started = Instant::now();
            let next = body();
            let took = started.elapsed();
            out = next;
            took
        })
        .collect();
    times.sort_unstable();
    println!("{what}: {:.2} ms", times[5].as_secs_f64() * 1000.0);
    assert!(times[5] < limit, "{what} took {:?}", times[5]);
    out
}

/// What the conversation `of` did at `at`: the twenty-five things of one turn.
fn turn(rig: &Rig, of: &CallFile, session: i64, at: i64) {
    let called = |n: usize| format!("{at}-{n}");
    let path = |n: usize| format!("{}/src/part-{}/file-{n}.ts", of.cwd, at % 97);
    let mut facts = vec![Fact::Prompt {
        id: None,
        text: format!("Export the dates of week {at} as a CSV file"),
    }];
    for n in 0..8 {
        facts.push(Fact::Read {
            call: called(n),
            name: "Read".to_owned(),
            path: Some(path(n)),
            pattern: None,
            subagent: None,
        });
    }
    for n in 8..14 {
        let content = format!("export const at = {at};\nexport const n = {n};\n");
        facts.push(Fact::Edit {
            call: called(n),
            name: "Write".to_owned(),
            path: path(n),
            file: Some(SpoolFile {
                path: path(n),
                hash: Some(lemonade_host::domain::digest(content.as_bytes())),
                size: Some(content.len() as u64),
                text: Some(content),
            }),
            subagent: None,
        });
    }
    for n in 14..20 {
        let command = if n % 3 == 0 {
            "npm test"
        } else {
            "git status --short"
        };
        facts.push(Fact::Command {
            call: called(n),
            command: command.to_owned(),
            shell: None,
            subagent: None,
        });
        facts.push(Fact::CommandEnd {
            call: called(n),
            exit: Some(0),
            failed: false,
            output: "# tests 12\n# pass 12\n# fail 0\n".to_owned(),
            duration: None,
            declined: false,
        });
    }
    for n in 20..24 {
        facts.push(Fact::Message {
            id: Some(called(n)),
            text: format!("Part {n} is written and its tests pass."),
            phase: None,
            subagent: None,
        });
    }
    rig.journal
        .with(|j| j.transcript_facts(session, at, &facts))
        .unwrap();
}

/// Section 17: 50,000 events, 200 steps and 40 conversations in one project.
#[test]
fn a_long_project_answers_in_time() {
    const CONVERSATIONS: usize = 40;
    const STEPS: usize = 200;
    let rig = Rig::new();
    let main = rig.repo("shop");
    let files: Vec<CallFile> = (0..CONVERSATIONS)
        .map(|n| {
            let agent = ["claude-code", "codex"][n % 2];
            let file = rig.file(agent, &format!("c-{n}"), &main);
            rig.call(&file);
            file
        })
        .collect();
    let sessions: Vec<i64> = files
        .iter()
        .map(|of| {
            let name = &of.conversation;
            rig.number(&format!(
                "SELECT id FROM sessions WHERE agent_session='{name}'"
            ))
        })
        .collect();
    let project = rig.projects()[0]["id"].clone();
    let list: Vec<Value> = (0..STEPS)
        .map(|n| json!({ "id": format!("s-{n}"), "name": format!("Step {n}"), "size": 3, "after": [] }))
        .collect();
    let report = |of: &CallFile, method: &str, field: &str, value: Value| {
        let params = json!({ "agent": of.agent, "conversation": of.conversation, field: value,
                             "change": rig.change() });
        plan::call_method(&rig.journal, method, &params, rig.later(1_000))
            .unwrap_or_else(|error| panic!("{method}: {error}"));
    };
    let whole = json!({ "title": "Dates", "features": [{ "name": "Dates", "steps": list }] });
    report(&files[0], "plan.set", "plan", whole);
    // The engine stores two turns of each conversation, and the rest is as they are, later.
    let began = rig.now.get();
    for n in 0..2 * CONVERSATIONS {
        let of = n % CONVERSATIONS;
        turn(&rig, &files[of], sessions[of], rig.later(1_000));
    }
    let times = EVENTS / rig.number("SELECT count(*) FROM events WHERE kind<>'session'");
    let span = rig.now.get() - began;
    rig.sql(|db| {
        let ids = "(SELECT value FROM meta WHERE key='seq')";
        let more = format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<{times})"
        );
        db.execute_batch(&format!(
            "BEGIN;
             {more} INSERT INTO command_ends(event, at)
               SELECT event+i*{ids}, at+i*{span} FROM n JOIN command_ends;
             {more} INSERT INTO episodes(id, number, workspace, session, actor, title, instruction,
                 state, started, ended, edits, commands, failures, checks, last_edit, seq)
               SELECT id+i*{ids}, number+i*{ids}, workspace, session, actor, title,
                 instruction+i*{ids}, 'done', started+i*{span}, started+i*{span}+900, edits,
                 commands, failures, checks, last_edit, seq+i*{ids} FROM n JOIN episodes;
             {more} INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind,
                 summary, summary_code, files, detail, call)
               SELECT id+i*{ids}, seq+i*{ids}, workspace, session, episode+i*{ids}, at+i*{span},
                 actor, kind, summary, summary_code, files, detail, call||'-'||i
               FROM n JOIN events WHERE kind<>'session';
             UPDATE meta SET value=value*{} WHERE key='seq';
             COMMIT;",
            times + 1
        ))
    });
    let began = |n: usize| {
        let start = json!([{ "op": "start", "step": format!("s-{n}") }]);
        report(&files[n % CONVERSATIONS], "plan.report", "changes", start);
        rig.later(times * span / STEPS as i64);
    };
    (0..STEPS - 12).for_each(began);
    let mut next = STEPS - 12;
    median("a report of a step", Duration::from_secs(2), || {
        began(next);
        next += 1;
    });
    assert!(rig.number("SELECT count(*) FROM events") >= EVENTS);

    let ask = |more: Value| {
        let mut params = json!({ "project": project });
        for (name, value) in more.as_object().unwrap() {
            params[name] = value.clone();
        }
        rig.ok("app.events", params)
    };
    let newest = timed(
        "app.events, the first time",
        Duration::from_secs(90),
        || ask(json!({})),
    );
    assert_eq!(newest["events"].as_array().unwrap().len(), 5_000);
    assert_eq!(newest["more"], true);
    let newest = median(
        "app.events, the newest 5,000",
        Duration::from_secs(2),
        || ask(json!({})),
    );
    let before = newest["events"][0]["id"].clone();
    let older = median("app.events, older ones", Duration::from_secs(2), || {
        ask(json!({ "before": before }))
    });
    assert_eq!(older["events"].as_array().unwrap().len(), 5_000);
    let checks = median(
        "app.events, the newest checks",
        Duration::from_secs(2),
        || ask(json!({ "kinds": ["check"] })),
    );
    assert!(checks["events"].as_array().unwrap().len() > 3_000);
    let mut seq = newest["seq"].clone();
    turn(&rig, &files[1], sessions[1], rig.later(1_000));
    let news = median("app.events, one turn since", Duration::from_secs(1), || {
        ask(json!({ "after": seq }))
    });
    assert_eq!(news["events"].as_array().unwrap().len(), 25);
    seq = news["seq"].clone();
    let read = |n: usize| {
        let at = rig.later(1_000);
        let fact = Fact::Read {
            call: format!("one-{n}"),
            name: "Read".to_owned(),
            path: Some(text(&main.join("src/a.ts"))),
            pattern: None,
            subagent: None,
        };
        rig.journal
            .with(|j| j.transcript_facts(sessions[2], at, &[fact]))
            .unwrap();
    };
    let mut count = 0;
    median("a commit with one event", Duration::from_secs(1), || {
        count += 1;
        read(count);
    });
    seq = ask(json!({ "after": seq }))["seq"].clone();
    read(count + 1);
    let one = median(
        "app.events, one event since",
        Duration::from_secs(1),
        || ask(json!({ "after": seq })),
    );
    assert_eq!(one["events"].as_array().unwrap().len(), 1);
    let state = rig.ok("app.state", json!({ "project": project }));
    let nothing = json!({ "project": project, "after": state["seq"] });
    median("app.state, nothing new", Duration::from_secs(1), || {
        rig.ok("app.state", nothing.clone())
    });
    median("app.state, whole", Duration::from_secs(1), || {
        rig.ok("app.state", json!({ "project": project }))
    });
}
