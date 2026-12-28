//! `lemonade cursor-stream`: stdin to stdout byte for byte, and the `result.usage` line of a
//! `cursor-agent -p --output-format stream-json` run recorded into the Cursor session
//! (docs/extension.md sections 17.2 and 21.1, check O15).
//!
//! Nothing here may change or delay what passes through: a line is recorded after it was written
//! and flushed, and a failure to record is one sentence on stderr, never a different exit code.
use super::{
    Ctx, Done, Fail,
    args::{Spec, parse},
    text,
};
use serde_json::{Value, json};
use std::io::{self, Read, Write};

pub const SPEC: Spec = Spec {
    values: &["--root", "--workspace"],
    repeated: &[],
    switches: &[],
    words: 0,
};
/// A line longer than this is passed on and not recorded.
const MAX_LINE: usize = 16 * 1024 * 1024;

/// What the stream has said so far.
#[derive(Default)]
struct Run {
    session: Option<String>,
    warned: bool,
}

pub fn stream(rest: &[String]) -> Done {
    let parsed = parse(rest, &SPEC).map_err(Fail::usage)?;
    let mut run = Run::default();
    let mut ctx = Ctx::new(&parsed)?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut line: Vec<u8> = Vec::new();
    let mut skipping = false;
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        let n = match input.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        if output
            .write_all(&chunk[..n])
            .and_then(|()| output.flush())
            .is_err()
        {
            // The reader went away: there is nothing left to pass on.
            return Ok(());
        }
        for piece in chunk[..n].split_inclusive(|byte| *byte == b'\n') {
            if !skipping {
                line.extend_from_slice(piece);
                skipping = line.len() > MAX_LINE;
            }
            if piece.ends_with(b"\n") {
                if !skipping {
                    record(&mut run, &mut ctx, &line);
                }
                line.clear();
                skipping = false;
            }
        }
    }
    // A last line without its newline still counts.
    if !line.is_empty() && !skipping {
        record(&mut run, &mut ctx, &line);
    }
    Ok(())
}

fn record(run: &mut Run, ctx: &mut Ctx, line: &[u8]) {
    let Ok(value) = serde_json::from_slice::<Value>(line.trim_ascii()) else {
        return;
    };
    if let Some(id) = value.get("session_id").and_then(Value::as_str)
        && !id.is_empty()
        && run.session.is_none()
    {
        run.session = Some(id.to_owned());
    }
    if value.get("type").and_then(Value::as_str) != Some("result")
        || !value.get("usage").is_some_and(Value::is_object)
    {
        return;
    }
    let Some(session) = value
        .get("session_id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| run.session.clone())
    else {
        return;
    };
    let digest = lemonade_host::domain::digest(line.trim_ascii());
    let at = value
        .get("timestamp_ms")
        .and_then(Value::as_i64)
        .unwrap_or_else(text::now_ms);
    let event = json!({"kind": "usage", "summary": "", "at": at, "detail": {"line": value}});
    let result = ctx.link.call(
        "journal.ingest",
        &json!({"workspace": text::slashed(&ctx.folder), "tool": "cursor", "session": session,
                "events": [event], "change": format!("cursor-{}", &digest[..40])}),
    );
    if let Err(fail) = result
        && !run.warned
    {
        run.warned = true;
        eprintln!("LEMON could not record the usage: {}", fail.sentence);
    }
}
