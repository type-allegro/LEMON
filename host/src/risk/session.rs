//! The risks of a whole session (docs/extension.md section 16.3): its signals for `journal.session`,
//! and their counts for every session record, so that the `RISK` region, the header and the row of
//! the session list say the same whether or not a client has read the events behind them.
use super::{Kind, RiskSignal, Severity, store};
use crate::coded::Coded;
use rusqlite::{Connection, params, types::Type};
use serde::Serialize;
use std::collections::HashMap;

/// `RiskCount` of docs/extension.md section 22.2: the risks of one kind and severity, with the
/// sentence of the newest one.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RiskCount {
    pub kind: Kind,
    pub severity: Severity,
    pub count: i64,
    pub text: Coded,
}

fn parsed<T: serde::de::DeserializeOwned>(index: usize, text: &str) -> rusqlite::Result<T> {
    serde_json::from_str(text)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(index, Type::Text, Box::new(e)))
}

/// Every signal of the session, each once, oldest first: the stored ones and those of the requests
/// that wait. A request that ended with no decision let nothing run, so it has none (section 16.2).
pub fn signals(c: &Connection, session: i64) -> rusqlite::Result<Vec<RiskSignal>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, json_object('id', id, 'kind', kind, 'severity', severity, 'text', json(text),
           'event', event, 'approval', approval, 'path', path, 'command', command, 'at', at)
         FROM risks WHERE session=?1 ORDER BY at, id",
    )?;
    let mut out: Vec<RiskSignal> = stmt
        .query_map([session], |r| parsed(1, &r.get::<_, String>(1)?))?
        .collect::<rusqlite::Result<_>>()?;
    let mut stmt = c.prepare_cached(
        "SELECT risk FROM approvals WHERE session=?1 AND state='pending' ORDER BY requested, seq",
    )?;
    let waiting = stmt
        .query_map([session], |r| {
            parsed::<Vec<RiskSignal>>(0, &r.get::<_, String>(0)?)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for signal in waiting.into_iter().flatten() {
        // The hook before the tool may have stored it: it learns its approval, as it does once the
        // request is decided.
        match out.iter_mut().find(|known| {
            known.id == signal.id
                || known.kind == signal.kind
                    && known.approval.is_some()
                    && known.approval == signal.approval
        }) {
            Some(known) => known.approval = known.approval.take().or(signal.approval),
            None => out.push(signal),
        }
    }
    Ok(out)
}

/// The risks among `signals` by kind and severity, in the order of section 16.1 and danger first:
/// the rows of the `RISK` region, where the signals of requests for one command (or one path) of
/// one kind are one risk. `rowsOf` of extension/webview/risk/model.ts makes the same rows; the
/// cases of host/tests/risk/counts.json hold for both.
pub fn count(signals: &[RiskSignal]) -> Vec<RiskCount> {
    let mut newest: Vec<&RiskSignal> = signals.iter().collect();
    newest.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
    let mut asked: HashMap<(Kind, String), ()> = HashMap::new();
    let mut out: Vec<RiskCount> = Vec::new();
    for signal in newest {
        if signal.approval.is_some() {
            let what = signal
                .command
                .clone()
                .or_else(|| signal.path.clone())
                .unwrap_or_else(|| format!("{} {}", signal.text.code, signal.text.args));
            if asked.insert((signal.kind, what), ()).is_some() {
                continue;
            }
        }
        match out
            .iter_mut()
            .find(|c| c.kind == signal.kind && c.severity == signal.severity)
        {
            Some(known) => known.count += 1,
            None => out.push(RiskCount {
                kind: signal.kind,
                severity: signal.severity,
                count: 1,
                text: signal.text.clone(),
            }),
        }
    }
    let place = |c: &RiskCount| Kind::ALL.iter().position(|k| *k == c.kind);
    out.sort_by(|a, b| {
        place(a)
            .cmp(&place(b))
            .then_with(|| b.severity.cmp(&a.severity))
    });
    out
}

/// The counts of the session, or `None` while events of it are still to be looked at: a count of
/// a part would be a wrong one.
pub fn counts(c: &Connection, session: i64) -> rusqlite::Result<Option<Vec<RiskCount>>> {
    let behind: bool = c
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM meta WHERE key=?1 AND value=1)
               AND EXISTS(SELECT 1 FROM events WHERE session=?2
                 AND seq>COALESCE((SELECT value FROM meta WHERE key='risk_mark'), 0)
                 AND kind IN ('command', 'edit', 'read', 'tool'))",
        )?
        .query_row(params![store::BEHIND, session], |r| r.get(0))?;
    Ok(if behind {
        None
    } else {
        Some(count(&signals(c, session)?))
    })
}
