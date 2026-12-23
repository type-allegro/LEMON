//! The stand-in worker (`provider: local`), docs/runtime.md section 9. It is a
//! subcommand of the host binary and writes nothing to stderr.
use super::launcher::MAX_HOLD_MS;
use crate::{domain::MAX_FRAME, runtime::WorkerReply};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    ffi::OsString,
    io::{self, BufRead, Read, Write},
    sync::mpsc,
    time::Duration,
};

/// The reply derived from the packet body alone. Pure: the same body always
/// gives the same bytes. Fails for anything that is not a worker packet.
pub fn stand_in_reply(body: &str) -> Result<String> {
    let packet: Value = serde_json::from_str(body).context("The packet is not JSON")?;
    ensure!(
        packet["schema"] == "lemon.context.v1",
        "Unsupported packet schema"
    );
    ensure!(
        matches!(
            packet["role"].as_str(),
            Some("implementation" | "regression")
        ),
        "Unsupported packet role"
    );
    let ids = |list: &Value| -> Result<Vec<String>> {
        list.as_array()
            .context("The packet list is missing")?
            .iter()
            .map(|item| {
                Ok(item["id"]
                    .as_str()
                    .context("A packet ID is missing")?
                    .to_owned())
            })
            .collect()
    };
    let value = match &packet["proposal"] {
        Value::Null => String::new(),
        proposal => proposal["value"]
            .as_str()
            .context("The proposal value is missing")?
            .to_owned(),
    };
    let mut seen = BTreeSet::new();
    let mut failures = Vec::new();
    for key in ["current", "historical"] {
        for observation in packet["observations"][key]
            .as_array()
            .context("The packet observations are missing")?
        {
            if let Some(case) = observation["caseId"].as_str()
                && seen.insert(case.to_owned())
            {
                failures.push(case.to_owned());
            }
        }
    }
    let reply = WorkerReply {
        value,
        decisions: ids(&packet["current"]["decisions"])?,
        assumptions: ids(&packet["current"]["assumptions"])?,
        guards: ids(&packet["current"]["guards"])?,
        cases: ids(&packet["cases"])?,
        failures,
    };
    Ok(serde_json::to_string(&reply)?)
}

enum Input {
    Line(Vec<u8>),
    Closed,
}

/// Reads the one packet line (at most `MAX_FRAME` + 1 bytes with its newline),
/// then drains stdin so that its end is noticed.
fn watch_stdin(sender: mpsc::Sender<Input>) {
    let mut stdin = io::stdin().lock();
    let mut line = Vec::new();
    let _ = (&mut stdin)
        .take(MAX_FRAME as u64 + 1)
        .read_until(b'\n', &mut line);
    let _ = sender.send(Input::Line(line));
    let mut buffer = [0u8; 4096];
    while matches!(stdin.read(&mut buffer), Ok(n) if n > 0) {}
    let _ = sender.send(Input::Closed);
}

fn hold_ms(args: Vec<OsString>) -> Option<u32> {
    match args.as_slice() {
        [] => Some(0),
        [flag, value] if flag == "--hold-ms" => value
            .to_str()
            .filter(|text| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|text| text.parse().ok())
            .filter(|&ms| ms <= MAX_HOLD_MS),
        _ => None,
    }
}

/// Runs the stand-in with the arguments after `stand-in` and returns the exit
/// code: 0 reply written, 2 invalid arguments or packet, 3 stdin closed early.
pub fn stand_in(args: impl Iterator<Item = OsString>) -> i32 {
    let Some(hold) = hold_ms(args.collect()) else {
        return 2;
    };
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || watch_stdin(sender));
    let Ok(Input::Line(line)) = receiver.recv() else {
        return 2;
    };
    let Some(line) = line.strip_suffix(b"\n") else {
        return 2;
    };
    let Ok(body) = std::str::from_utf8(line) else {
        return 2;
    };
    let Ok(mut reply) = stand_in_reply(body) else {
        return 2;
    };
    // The host holds stdin open until it has the reply, so an end of input
    // while waiting means that the host is gone.
    if hold > 0
        && !matches!(
            receiver.recv_timeout(Duration::from_millis(u64::from(hold))),
            Err(mpsc::RecvTimeoutError::Timeout)
        )
    {
        return 3;
    }
    reply.push('\n');
    let mut out = io::stdout().lock();
    if out
        .write_all(reply.as_bytes())
        .and_then(|()| out.flush())
        .is_err()
    {
        return 1;
    }
    0
}
