//! Where usage lives (docs/extension.md sections 17.1 and 3.3): one `usage` event and one
//! `usage_events` row per model call, counted once per key, and the session's `Usage` record kept
//! in `sessions.usage`.
//!
//! Every function runs on the connection of one journal transaction (`Journal::transact`), so a
//! report either lands completely or not at all.
//!
//! The same model call can be told by several channels under different IDs (section 17.2, "Counted
//! once"). An agent's running totals hold every call it made before it told them; a request of the
//! telemetry and a message of the stream or the transcript with the same input and caches are the
//! same call, whichever came first.
use crate::journal::Kept;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::BTreeMap};

/// The usage of one model call, or a correction of a turn's totals.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Increment {
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    /// The parts of `cache_write` the agent said it keeps for 5 minutes and for an hour, which
    /// costs more. Both are 0 where it did not say.
    pub cache_write_5m: i64,
    pub cache_write_1h: i64,
    pub reasoning: i64,
    pub cost_usd: Option<f64>,
    pub model: Option<String>,
}

impl Increment {
    pub fn is_empty(&self) -> bool {
        self.input == 0
            && self.output == 0
            && self.cache_read == 0
            && self.cache_write == 0
            && self.reasoning == 0
            && self.cost_usd.is_none()
    }

    pub fn total(&self) -> i64 {
        self.input + self.output + self.cache_read + self.cache_write
    }

    /// The detail of its `usage` event.
    fn detail(&self) -> Value {
        json!({
            "kind": "usage", "input": self.input, "output": self.output,
            "cacheRead": self.cache_read, "cacheWrite": self.cache_write,
            "cacheWrite5m": self.cache_write_5m, "cacheWrite1h": self.cache_write_1h,
            "reasoning": self.reasoning, "costUsd": self.cost_usd, "model": self.model,
        })
    }

    fn summary(&self) -> String {
        let tokens = crate::coded::counted(self.total(), "token", "tokens");
        match &self.model {
            Some(model) => format!("Used {tokens} ({model})"),
            None => format!("Used {tokens}"),
        }
    }

    /// These counts without those of `other`, none below zero.
    pub fn without(&self, other: &Increment) -> Increment {
        let less = |a: i64, b: i64| (a - b).max(0);
        Increment {
            input: less(self.input, other.input),
            output: less(self.output, other.output),
            cache_read: less(self.cache_read, other.cache_read),
            cache_write: less(self.cache_write, other.cache_write),
            cache_write_5m: less(self.cache_write_5m, other.cache_write_5m),
            cache_write_1h: less(self.cache_write_1h, other.cache_write_1h),
            reasoning: less(self.reasoning, other.reasoning),
            cost_usd: self
                .cost_usd
                .map(|cost| (cost - other.cost_usd.unwrap_or(0.0)).max(0.0)),
            model: self.model.clone(),
        }
    }
}

/// What a report says about the session's context besides tokens.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Extras {
    pub billing: Option<&'static str>,
    pub context_window: Option<i64>,
    pub context_used: Option<i64>,
    /// The agent reported token counts for this session (false only for Cursor without counts).
    pub reported: Option<bool>,
}

impl Extras {
    /// Adds what a later report says.
    fn then(&mut self, later: &Extras) {
        self.billing = later.billing.or(self.billing);
        self.context_window = later.context_window.or(self.context_window);
        self.context_used = later.context_used.or(self.context_used);
        self.reported = later.reported.or(self.reported);
    }
}

thread_local! {
    /// The sessions whose record waits for the end of the batch that changed them, each with what
    /// the reports said besides tokens. `None` outside of a batch.
    static LATER: RefCell<Option<BTreeMap<i64, Extras>>> = const { RefCell::new(None) };
}

/// While it lives, `refresh` on this thread only notes the session, and `settle` writes its record:
/// one for all calls of the batch, and not one after each. Inside another one it changes nothing.
pub(crate) struct Later {
    first: bool,
}

impl Later {
    pub(crate) fn begin() -> Later {
        let first = LATER.with(|later| {
            let mut later = later.borrow_mut();
            let first = later.is_none();
            later.get_or_insert_default();
            first
        });
        Later { first }
    }

    /// `settle`, unless a `Later` around this one does it.
    pub(crate) fn end(self, c: &Connection) -> Result<()> {
        if self.first { settle(c) } else { Ok(()) }
    }
}

impl Drop for Later {
    fn drop(&mut self) {
        if self.first {
            LATER.with(|later| *later.borrow_mut() = None);
        }
    }
}

/// Writes the records that wait. Whoever reads a session's record in a batch calls it first.
pub(crate) fn settle(c: &Connection) -> Result<()> {
    let waiting = LATER.with(|later| later.borrow_mut().as_mut().map(std::mem::take));
    for (session, extras) in waiting.unwrap_or_default() {
        write_record(c, session, &extras)?;
    }
    Ok(())
}

/// The sums of increments: `(input, output, cacheRead, cacheWrite, reasoning)`, the parts of the
/// cache writes kept for 5 minutes and for an hour, and their cost.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Sums {
    pub tokens: [i64; 5],
    pub kept: [i64; 2],
    pub cost: f64,
}

impl Sums {
    /// The tokens a call sends: input and both caches.
    pub fn context(&self) -> i64 {
        self.tokens[0] + self.tokens[2] + self.tokens[3]
    }

    pub fn plus(&self, other: &Sums) -> Sums {
        let mut sum = *self;
        for (t, n) in sum.tokens.iter_mut().zip(other.tokens) {
            *t += n;
        }
        for (t, n) in sum.kept.iter_mut().zip(other.kept) {
            *t += n;
        }
        sum.cost += other.cost;
        sum
    }
}

/// A message and a request told this close to each other can be the same call. A message is told
/// when its first block is complete, a request when it ends: many minutes later for a long answer.
pub(super) const SAME_CALL_MS: i64 = 3_600_000;

/// How much later than the totals that hold it a request can be dated: the agent's clock and the
/// host's are read apart.
const LATE_MS: i64 = 2_000;

/// The marks of a session: when the agent last told its running totals (Unix ms), and when the
/// process that counts them began (Unix ms), with the journal's sequence then.
const TOTALS: &str = "totals";
const BEGAN: &str = "began";
const PROCESS: &str = "process";

/// The source of what the telemetry's metrics told: sums without calls, which count only while no
/// other channel told a call.
pub const METRIC: &str = "otlp-metric";

/// The source of the messages a transcript holds.
pub const TRANSCRIPT: &str = "transcript";

/// What `record` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recorded {
    /// The increment was stored (the `usage` event's ID).
    Added(i64),
    /// The key was counted before.
    Duplicate,
    /// There is no such session.
    NoSession,
}

pub(super) fn key_of(key: &str) -> String {
    format!("usage\n{key}")
}

/// The next value of the global sequence (the journal's own counter).
fn next_seq(c: &Connection) -> Result<i64> {
    Ok(c.row(
        "UPDATE meta SET value=value+1 WHERE key='seq' RETURNING value",
        [],
        |r| r.get(0),
    )?)
}

/// Whether a key was counted for a session.
pub fn known(c: &Connection, session: i64, key: &str) -> Result<bool> {
    Ok(c.row(
        "SELECT EXISTS(SELECT 1 FROM calls WHERE session=?1 AND call=?2)",
        params![session, key_of(key)],
        |r| r.get(0),
    )?)
}

/// The sum of the increments of a session, as a snapshot `(input, output, cacheRead, cacheWrite,
/// reasoning)`.
pub fn sum(c: &Connection, session: i64) -> Result<[i64; 5]> {
    have_sums(c, session)?;
    Ok(c.row(
        "SELECT COALESCE(SUM(input),0), COALESCE(SUM(output),0), COALESCE(SUM(cache_read),0),
           COALESCE(SUM(cache_write),0), COALESCE(SUM(reasoning),0)
         FROM usage_sums WHERE session=?1",
        [session],
        |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?]),
    )?)
}

/// Sums the calls of a session for each model when `usage_sums` has none of them yet. From then on
/// the triggers of the journal keep the sums, so that a call of a long session costs what one of a
/// short session does.
fn have_sums(c: &Connection, session: i64) -> Result<()> {
    let known: bool = c.row(
        "SELECT EXISTS(SELECT 1 FROM usage_sums WHERE session=?1)",
        [session],
        |r| r.get(0),
    )?;
    if known {
        return Ok(());
    }
    let models = c.run(
        "INSERT INTO usage_sums(session, model, first, input, output, cache_read, cache_write,
           reasoning, cache_write_5m, cache_write_1h, costs, cost, rest)
         SELECT session, COALESCE(model,''), MIN(id), SUM(input), SUM(output), SUM(cache_read),
           SUM(cache_write), SUM(reasoning), SUM(cache_write_5m), SUM(cache_write_1h),
           COUNT(cost_usd), COALESCE(SUM(cost_usd),0.0), 0.0
         FROM usage_events WHERE session=?1 GROUP BY COALESCE(model,'')",
        [session],
    )?;
    if models > 0 {
        // What the cost lost when it was rounded: the next calls are added to the exact sum.
        c.run(
            "UPDATE usage_sums SET rest=(SELECT SUM(part) FROM (
                 SELECT u.cost_usd AS part FROM usage_events u
                 WHERE u.session=?1 AND COALESCE(u.model,'')=usage_sums.model
                 UNION ALL SELECT -usage_sums.cost))
             WHERE session=?1 AND costs>0",
            [session],
        )?;
    }
    Ok(())
}

fn mark(c: &Connection, session: i64, name: &str) -> Result<Option<i64>> {
    Ok(c.row(
        "SELECT value FROM usage_marks WHERE session=?1 AND mark=?2",
        params![session, name],
        |r| r.get(0),
    )
    .optional()?)
}

fn set_mark(c: &Connection, session: i64, name: &str, value: i64) -> Result<()> {
    c.run(
        "INSERT INTO usage_marks(session, mark, value) VALUES (?1, ?2, ?3)
         ON CONFLICT(session, mark) DO UPDATE SET value=MAX(value, excluded.value)",
        params![session, name, value],
    )?;
    Ok(())
}

/// The marks of what a sub-agent's thread told last: `thread\n<thread>\n<number of the count>`.
const THREAD: &str = "thread\n";

/// The running totals the sub-agents' threads of the session told last, each its own, in the order
/// of `sum`.
pub fn threads_told(c: &Connection, session: i64) -> Result<BTreeMap<String, [i64; 5]>> {
    let mut stmt = c.prepare_cached(
        "SELECT mark, value FROM usage_marks WHERE session=?1 AND SUBSTR(mark, 1, LENGTH(?2))=?2",
    )?;
    let mut told: BTreeMap<String, [i64; 5]> = BTreeMap::new();
    let rows = stmt.query_map(params![session, THREAD], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (mark, value) = row?;
        let Some((thread, count)) = mark[THREAD.len()..].rsplit_once('\n') else {
            continue;
        };
        if let Some(count) = count.parse::<usize>().ok().filter(|n| *n < 5) {
            told.entry(thread.to_owned()).or_default()[count] = value;
        }
    }
    Ok(told)
}

/// A sub-agent's thread told its running totals.
pub fn thread_told(c: &Connection, session: i64, thread: &str, totals: [i64; 5]) -> Result<()> {
    for (count, value) in totals.into_iter().enumerate() {
        set_mark(c, session, &format!("{THREAD}{thread}\n{count}"), value)?;
    }
    Ok(())
}

/// The agent told its running totals at `at`: every call it made until then is in them.
pub fn totals_told(c: &Connection, session: i64, at: i64) -> Result<()> {
    set_mark(c, session, TOTALS, at)
}

/// A process of the session began to count at `at`: what the session holds now is from before it.
pub fn process_began(c: &Connection, session: i64, at: i64) -> Result<()> {
    let seq = c.row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))?;
    set_mark(c, session, PROCESS, seq)?;
    set_mark(c, session, BEGAN, at)
}

/// Whether the running totals the agent told last hold a call it made at `at`. Those of a process
/// hold none from before it began.
fn in_totals(c: &Connection, session: i64, at: i64) -> Result<bool> {
    Ok(mark(c, session, TOTALS)?.is_some_and(|totals| at <= totals)
        && mark(c, session, BEGAN)?.is_none_or(|began| at >= began))
}

/// What the rows after the sequence `from` up to `to` hold, of the models in `names` or of all, for
/// calls told after `since`. `[1m]` after a model's name only asks for its larger window.
fn sums(
    c: &Connection,
    session: i64,
    names: Option<&[String]>,
    (from, to): (i64, i64),
    since: i64,
) -> Result<Sums> {
    Ok(c.row(
        "SELECT COALESCE(SUM(input),0), COALESCE(SUM(output),0), COALESCE(SUM(cache_read),0),
           COALESCE(SUM(cache_write),0), COALESCE(SUM(reasoning),0), COALESCE(SUM(cost_usd),0.0),
           COALESCE(SUM(cache_write_5m),0), COALESCE(SUM(cache_write_1h),0)
         FROM usage_events WHERE session=?1 AND seq>?2 AND seq<=?3 AND at>?5
           AND (?4 IS NULL
             OR REPLACE(COALESCE(model,''),'[1m]','') IN (SELECT value FROM json_each(?4)))",
        params![
            session,
            from,
            to,
            names.map(|n| json!(n).to_string()),
            since
        ],
        |r| {
            Ok(Sums {
                tokens: [r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?],
                kept: [r.get(6)?, r.get(7)?],
                cost: r.get(5)?,
            })
        },
    )?)
}

/// What the session holds for a model, whatever its `names`: from before its process began, and
/// since then.
pub fn counted(c: &Connection, session: i64, names: &[String]) -> Result<(Sums, Sums)> {
    let began = mark(c, session, PROCESS)?.unwrap_or(0);
    Ok((
        sums(c, session, Some(names), (0, began), i64::MIN)?,
        sums(c, session, Some(names), (began, i64::MAX), i64::MIN)?,
    ))
}

/// What the session holds of the running turn, with the cost of the whole process.
pub fn counted_in_turn(c: &Connection, session: i64) -> Result<Sums> {
    let process = (mark(c, session, PROCESS)?.unwrap_or(0), i64::MAX);
    let totals = mark(c, session, TOTALS)?.unwrap_or(i64::MIN);
    let mut turn = sums(c, session, None, process, totals)?;
    turn.cost = sums(c, session, None, process, i64::MIN)?.cost;
    Ok(turn)
}

/// The newest call of a model since the process began: its event and the name it has there.
pub fn newest_call(
    c: &Connection,
    session: i64,
    names: &[String],
) -> Result<Option<(i64, Option<String>)>> {
    Ok(c.row(
        "SELECT event, model FROM usage_events WHERE session=?1 AND seq>?2
           AND REPLACE(COALESCE(model,''),'[1m]','') IN (SELECT value FROM json_each(?3))
         ORDER BY id DESC LIMIT 1",
        params![
            session,
            mark(c, session, PROCESS)?.unwrap_or(0),
            json!(names).to_string()
        ],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

/// Notes under which key the call of `event` is counted as well.
pub(super) fn also(c: &Connection, session: i64, key: &str, event: i64) -> Result<()> {
    c.run(
        "INSERT OR IGNORE INTO calls(session, call, event) VALUES (?1, ?2, ?3)",
        params![session, key_of(key), event],
    )?;
    Ok(())
}

/// The call another channel told as a message (`request` false) or as a request of the telemetry
/// (true), when it has the model, the input and the caches of `call`: the one with its output,
/// else the nearest in time, that stands for no other one yet. Returns its event and when it was
/// told.
fn same_call(
    c: &Connection,
    session: i64,
    call: &Increment,
    at: i64,
    request: bool,
) -> Result<Option<(i64, i64)>> {
    let from = if request {
        "source='otlp'"
    } else {
        "source NOT LIKE 'otlp%'"
    };
    // The `+` keeps SQLite from looking through all calls of the hour: few have the same counts.
    Ok(c.row(
        &format!(
            "SELECT u.event, u.at FROM usage_events u
             WHERE u.session=?1 AND {from} AND u.input=?2 AND u.cache_read=?3 AND u.cache_write=?4
               AND +u.at BETWEEN ?5-?6 AND ?5+?6
               AND (?7 IS NULL OR u.model IS NULL
                 OR REPLACE(u.model,'[1m]','')=REPLACE(?7,'[1m]',''))
               AND NOT EXISTS (SELECT 1 FROM calls k WHERE k.session=?1 AND k.call=?8 || u.event)
             ORDER BY u.output<>?9, ABS(u.at-?5), u.id LIMIT 1"
        ),
        params![
            session,
            call.input,
            call.cache_read,
            call.cache_write,
            at,
            SAME_CALL_MS,
            call.model,
            key_of(PAIRED),
            call.output
        ],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?)
}

/// The key of a call that two channels told: one message and one request, never a third.
pub(super) const PAIRED: &str = "paired\n";

/// Whether the session holds the request `key` of the telemetry, which ended at `at`. The call the
/// stream or the transcript told gets the rest of its counts from it: a streamed message has the
/// output count of its start, and no message has a cost.
pub fn told(c: &Connection, session: i64, key: &str, request: &Increment, at: i64) -> Result<bool> {
    if known(c, session, key)? || in_totals(c, session, at)? {
        return Ok(true);
    }
    if let Some((event, then)) = same_call(c, session, request, at, false)? {
        also(c, session, &format!("{PAIRED}{event}"), event)?;
        also(c, session, key, event)?;
        // The totals that came after a message hold all of its call.
        if !in_totals(c, session, then)? {
            complete(c, session, event, request)?;
        }
        return Ok(true);
    }
    let totals = mark(c, session, TOTALS)?;
    Ok(totals.is_some_and(|totals| (totals..=totals + LATE_MS).contains(&at)))
}

/// Stores a model call the stream or the transcript told, under its message ID `id`. The request
/// of the same call, when telemetry told it before, stands for the message.
pub fn record_call(
    c: &Connection,
    session: i64,
    at: i64,
    source: &str,
    id: &str,
    inc: &Increment,
    extras: &Extras,
) -> Result<Recorded> {
    if !inc.is_empty() && !known(c, session, id)? {
        // A request that ended before the last totals is no call of a message that comes after them.
        if let Some((event, then)) = same_call(c, session, inc, at, true)?
            && !in_totals(c, session, then)?
        {
            also(c, session, &format!("{PAIRED}{event}"), event)?;
            also(c, session, id, event)?;
            complete(c, session, event, inc)?;
            refresh(c, session, extras)?;
            return Ok(Recorded::Duplicate);
        }
        // A stream tells a message before the totals that hold it. A transcript is read at any time
        // and has calls the stream did not show, a subagent's for one.
        if source == TRANSCRIPT && in_totals(c, session, at)? {
            return Ok(Recorded::Duplicate);
        }
    }
    record(c, session, at, source, Some(id), inc, extras)
}

/// Raises the output, the thinking tokens, how long the cache writes are kept and the cost of a
/// call to what `more` knows of them.
pub(super) fn complete(c: &Connection, session: i64, event: i64, more: &Increment) -> Result<()> {
    let changed = c.run(
        "UPDATE usage_events SET output=MAX(output, ?2), reasoning=MAX(reasoning, ?3),
           cache_write_5m=MAX(cache_write_5m, ?5), cache_write_1h=MAX(cache_write_1h, ?6),
           cost_usd=CASE WHEN ?4 IS NULL THEN cost_usd ELSE MAX(COALESCE(cost_usd, 0.0), ?4) END
         WHERE event=?1
           AND (output<?2 OR reasoning<?3 OR COALESCE(cost_usd, 0.0)<COALESCE(?4, 0.0)
             OR cache_write_5m<?5 OR cache_write_1h<?6)",
        params![
            event,
            more.output,
            more.reasoning,
            more.cost_usd,
            more.cache_write_5m,
            more.cache_write_1h
        ],
    )?;
    if changed > 0 {
        rewrite(c, session, event)?;
    }
    Ok(())
}

/// Adds thinking tokens (they are part of an output) and a cost to a call: what a running total
/// has beyond the tokens the session holds is no call of its own.
pub fn add_to_call(c: &Connection, session: i64, event: i64, rest: &Increment) -> Result<()> {
    c.run(
        "UPDATE usage_events SET reasoning=reasoning+?2,
           cost_usd=CASE WHEN ?3 IS NULL THEN cost_usd ELSE COALESCE(cost_usd, 0.0)+?3 END
         WHERE event=?1",
        params![event, rest.reasoning, rest.cost_usd],
    )?;
    rewrite(c, session, event)
}

/// Names the calls of the session that were told before anybody said which model it uses: the
/// model of the next call that has one, else `model`, which the session has now.
pub fn name_calls(c: &Connection, session: i64, model: &str) -> Result<()> {
    let unnamed: Vec<(i64, String)> = c
        .prepare_cached(
            "SELECT u.event, COALESCE((SELECT n.model FROM usage_events n
                 WHERE n.session=u.session AND n.id>u.id AND n.model IS NOT NULL
                 ORDER BY n.id LIMIT 1), ?2)
             FROM usage_events u
             WHERE u.session=?1 AND u.model IS NULL AND u.event IS NOT NULL ORDER BY u.id",
        )?
        .query_map(params![session, model], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let later = Later::begin();
    for (event, model) in unnamed {
        c.run(
            "UPDATE usage_events SET model=?2 WHERE event=?1",
            params![event, model],
        )?;
        rewrite(c, session, event)?;
    }
    later.end(c)
}

/// Writes the counts of a changed row into its event, which gets a new sequence for that.
pub(super) fn rewrite(c: &Connection, session: i64, event: i64) -> Result<()> {
    let inc = c.row(
        "SELECT input, output, cache_read, cache_write, reasoning, cost_usd, model,
           cache_write_5m, cache_write_1h
         FROM usage_events WHERE event=?1",
        [event],
        |r| {
            Ok(Increment {
                input: r.get(0)?,
                output: r.get(1)?,
                cache_read: r.get(2)?,
                cache_write: r.get(3)?,
                reasoning: r.get(4)?,
                cost_usd: r.get(5)?,
                model: r.get(6)?,
                cache_write_5m: r.get(7)?,
                cache_write_1h: r.get(8)?,
            })
        },
    )?;
    let seq = next_seq(c)?;
    c.run(
        "UPDATE events SET detail=?2, summary=?3, seq=?4 WHERE id=?1",
        params![event, inc.detail().to_string(), inc.summary(), seq],
    )?;
    refresh(c, session, &Extras::default())
}

fn episode_at(c: &Connection, session: i64, at: i64) -> Result<Option<i64>> {
    Ok(c.row(
        "SELECT id FROM episodes WHERE session=?1 AND started<=?2
         ORDER BY started DESC, id DESC LIMIT 1",
        params![session, at],
        |r| r.get(0),
    )
    .optional()?)
}

/// Stores one increment of `session` at `at`. With a `key` (a Claude Code `message.id`, a result
/// line), the same key is counted once, whichever channel reports it first (section 3.3).
pub fn record(
    c: &Connection,
    session: i64,
    at: i64,
    source: &str,
    key: Option<&str>,
    inc: &Increment,
    extras: &Extras,
) -> Result<Recorded> {
    let row: Option<(String, String)> = c
        .row(
            "SELECT workspace, actor FROM sessions WHERE id=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((workspace, actor)) = row else {
        return Ok(Recorded::NoSession);
    };
    if let Some(key) = key
        && known(c, session, key)?
    {
        // The report is a duplicate; what it knows about the context may still be new.
        refresh(c, session, extras)?;
        return Ok(Recorded::Duplicate);
    }
    if inc.is_empty() {
        refresh(c, session, extras)?;
        return Ok(Recorded::Duplicate);
    }
    let episode = episode_at(c, session, at)?;
    let seq = next_seq(c)?;
    c.run(
        "INSERT INTO events(id, seq, workspace, session, episode, at, actor, kind, summary,
           summary_code, files, detail, call, confidence, step)
         VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'usage', ?7, NULL, '[]', ?8, NULL, NULL, NULL)",
        params![
            seq,
            workspace,
            session,
            episode,
            at,
            actor,
            inc.summary(),
            inc.detail().to_string()
        ],
    )?;
    c.run(
        "INSERT INTO usage_events(workspace, session, episode, event, at, model, source, input,
           output, cache_read, cache_write, reasoning, cost_usd, cache_write_5m, cache_write_1h,
           seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?4)",
        params![
            workspace,
            session,
            episode,
            seq,
            at,
            inc.model,
            source,
            inc.input,
            inc.output,
            inc.cache_read,
            inc.cache_write,
            inc.reasoning,
            inc.cost_usd,
            inc.cache_write_5m,
            inc.cache_write_1h
        ],
    )?;
    if let Some(key) = key {
        also(c, session, key, seq)?;
    }
    if source != METRIC {
        // The metrics only stood in for the calls that are told now. (The source is written into
        // the statement: only then does SQLite take the index that holds nothing but metrics.)
        c.run(
            &format!("DELETE FROM usage_events WHERE session=?1 AND source='{METRIC}' AND seq>?2"),
            params![session, mark(c, session, PROCESS)?.unwrap_or(0)],
        )?;
    }
    refresh(c, session, extras)?;
    Ok(Recorded::Added(seq))
}

/// The `Usage` record of a session as stored, with what the reports said about billing and the
/// context. The token counts are the sums of `usage_events`; inside a batch it waits for its end.
pub fn refresh(c: &Connection, session: i64, extras: &Extras) -> Result<()> {
    let waits = LATER.with(|later| {
        let mut later = later.borrow_mut();
        let Some(waiting) = later.as_mut() else {
            return false;
        };
        waiting.entry(session).or_default().then(extras);
        true
    });
    if waits {
        return Ok(());
    }
    write_record(c, session, extras)
}

fn write_record(c: &Connection, session: i64, extras: &Extras) -> Result<()> {
    let Some(actor): Option<String> = c
        .row("SELECT actor FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })
        .optional()?
    else {
        return Ok(());
    };
    let stored: Option<String> =
        c.row("SELECT usage FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })?;
    let before: Value = stored
        .as_deref()
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or(Value::Null);
    let billing = extras
        .billing
        .map(str::to_owned)
        .or_else(|| {
            before
                .get("billing")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "unknown".to_owned());
    let pick = |new: Option<i64>, key: &str| -> Value {
        new.map(Value::from)
            .or_else(|| before.get(key).filter(|v| !v.is_null()).cloned())
            .unwrap_or(Value::Null)
    };
    let context_window = pick(extras.context_window, "contextWindow");
    let context_used = pick(extras.context_used, "contextUsed");
    let counted: bool = c.row(
        "SELECT EXISTS(SELECT 1 FROM usage_events WHERE session=?1)",
        [session],
        |r| r.get(0),
    )?;
    let reported = extras.reported.unwrap_or_else(|| {
        actor != "cursor"
            || before
                .get("reported")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            || counted
    });
    have_sums(c, session)?;
    let models = summed(
        c,
        "SELECT model, input, output, cache_read, cache_write, reasoning, cache_write_5m,
           cache_write_1h, cost+rest, costs
         FROM usage_sums WHERE session=?1 ORDER BY first",
        [session],
    )?;
    let usage = usage_of(&models, &billing, reported, context_window, context_used);
    let serialized = usage.to_string();
    if stored.as_deref() == Some(serialized.as_str()) {
        return Ok(());
    }
    let seq = next_seq(c)?;
    c.run(
        "UPDATE sessions SET usage=?2, seq=?3 WHERE id=?1",
        params![session, serialized, seq],
    )?;
    Ok(())
}

/// A `Usage` record over the usage rows that `filter` selects (a SQL condition on `usage_events`
/// with its parameters).
pub fn aggregate(
    c: &Connection,
    filter: &str,
    args: impl rusqlite::Params,
    billing: &str,
    reported: bool,
    context_window: Value,
    context_used: Value,
) -> Result<Value> {
    let models = summed(
        c,
        &format!(
            "SELECT COALESCE(model,''), SUM(input), SUM(output), SUM(cache_read), SUM(cache_write),
               SUM(reasoning), SUM(cache_write_5m), SUM(cache_write_1h), SUM(cost_usd),
               COUNT(cost_usd)
             FROM usage_events WHERE {filter} GROUP BY COALESCE(model,'') ORDER BY MIN(id)"
        ),
        args,
    )?;
    Ok(usage_of(
        &models,
        billing,
        reported,
        context_window,
        context_used,
    ))
}

/// The sums of the calls of one model.
struct OfModel {
    /// Empty for the calls nobody named a model for.
    model: String,
    n: [i64; 7],
    cost: Option<f64>,
}

/// The rows of `sql`: a model, its seven counts, its cost and how many of its calls have one.
fn summed(c: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<OfModel>> {
    let mut stmt = c.prepare_cached(sql)?;
    let rows = stmt.query_map(args, |r| {
        let costs: i64 = r.get(9)?;
        let mut n = [0; 7];
        for (at, count) in n.iter_mut().enumerate() {
            *count = r.get(at + 1)?;
        }
        Ok(OfModel {
            model: r.get(0)?,
            n,
            cost: if costs > 0 { r.get(8)? } else { None },
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// The `Usage` record of these sums.
fn usage_of(
    rows: &[OfModel],
    billing: &str,
    reported: bool,
    context_window: Value,
    context_used: Value,
) -> Value {
    let mut total = [0i64; 7];
    let mut cost: Option<f64> = None;
    let mut models = Vec::new();
    for row in rows {
        for (t, n) in total.iter_mut().zip(row.n) {
            *t += n;
        }
        if let Some(value) = row.cost {
            *cost.get_or_insert(0.0) += value;
        }
        if !row.model.is_empty() {
            models.push(json!({
                "model": row.model, "input": row.n[0], "output": row.n[1],
                "cacheRead": row.n[2], "cacheWrite": row.n[3], "cacheWrite5m": row.n[5],
                "cacheWrite1h": row.n[6], "reasoning": row.n[4], "costUsd": row.cost,
            }));
        }
    }
    json!({
        "input": total[0], "output": total[1], "cacheRead": total[2], "cacheWrite": total[3],
        "cacheWrite5m": total[5], "cacheWrite1h": total[6],
        "reasoning": total[4], "total": total[0] + total[1] + total[2] + total[3],
        "costUsd": cost, "billing": billing, "reported": reported,
        "contextWindow": context_window, "contextUsed": context_used, "models": models,
    })
}

/// The sessions of a workspace that have usage since `since`, oldest first.
pub fn sessions_with_usage(
    c: &Connection,
    workspace: &str,
    since: Option<i64>,
) -> Result<Vec<i64>> {
    let mut stmt = c.prepare_cached(
        "SELECT DISTINCT session FROM usage_events WHERE workspace=?1 AND at>=?2 ORDER BY session",
    )?;
    let rows = stmt
        .query_map(params![workspace, since.unwrap_or(0)], |r| {
            r.get::<_, i64>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::journal::Journal;
    use rusqlite::ffi;

    pub(crate) fn session(journal: &mut Journal) -> i64 {
        journal
            .transact(|c| {
                c.run(
                    "INSERT INTO workspaces(id, root, name, seq) VALUES ('w', '/w', 'w', 1)",
                    [],
                )?;
                c.run(
                    "INSERT INTO sessions(workspace, actor, tool, agent_session, number, title,
                       title_set, tree, state, started, updated, prompts, edits, commands,
                       failures, checks, last_edit, origin, day, seq)
                     VALUES ('w', 'claude-code', 'claude-code', 'a', 1, 't', 0, '', 'idle', 0, 0,
                       0, 0, 0, 0, '[]', 0, 'hook', 0, 1)",
                    [],
                )?;
                Ok(c.last_insert_rowid())
            })
            .unwrap()
    }

    #[test]
    fn a_key_is_counted_once() {
        let mut journal = Journal::memory().unwrap();
        let id = session(&mut journal);
        let inc = Increment {
            input: 2,
            output: 5,
            cache_read: 100,
            cache_write: 10,
            model: Some("claude-haiku-5-5".to_owned()),
            ..Increment::default()
        };
        let extras = Extras::default();
        let first = journal
            .transact(|c| record(c, id, 10, "transcript", Some("m1"), &inc, &extras))
            .unwrap();
        assert!(matches!(first, Recorded::Added(_)));
        let again = journal
            .transact(|c| record(c, id, 11, "stream", Some("m1"), &inc, &extras))
            .unwrap();
        assert_eq!(again, Recorded::Duplicate);
        let usage: String = journal
            .db()
            .row("SELECT usage FROM sessions WHERE id=?1", [id], |r| r.get(0))
            .unwrap();
        let usage: Value = serde_json::from_str(&usage).unwrap();
        assert_eq!(usage["input"], 2);
        assert_eq!(usage["total"], 117);
        assert_eq!(usage["billing"], "unknown");
        assert_eq!(usage["models"][0]["model"], "claude-haiku-5-5");
    }

    /// The record of the session as it is stored, and as all rows of `usage_events` say it.
    fn stored_and_summed(c: &Connection, id: i64) -> (Value, Value) {
        let stored: String = c
            .row("SELECT usage FROM sessions WHERE id=?1", [id], |r| r.get(0))
            .unwrap();
        let stored: Value = serde_json::from_str(&stored).unwrap();
        let summed = aggregate(
            c,
            "session=?1",
            [id],
            "unknown",
            true,
            Value::Null,
            Value::Null,
        );
        (stored, summed.unwrap())
    }

    /// Section 17.1: the record is what the calls add up to, to the last digit of the cost, whoever
    /// changes one: a request of the telemetry, a name that comes late, metrics that give way, or an
    /// older LEMON that knows nothing of the sums.
    #[test]
    fn the_kept_sums_are_those_of_all_calls_after_every_change() {
        let mut journal = Journal::memory().unwrap();
        let id = session(&mut journal);
        let mut seed = 7_i64;
        let mut some = |below: i64| {
            seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
            seed % below
        };
        let models = [None, Some("claude-opus-5-6"), Some("claude-haiku-5-5")];
        let extras = Extras::default();
        for n in 0..600 {
            let what = some(40);
            let inc = Increment {
                input: some(5_000),
                output: some(900),
                cache_read: some(90_000),
                cache_write: some(3_000),
                cache_write_5m: some(100),
                cache_write_1h: some(100),
                reasoning: some(50),
                cost_usd: (some(3) > 0).then(|| some(1_000_000) as f64 / 7_000_003.0),
                model: models[some(3) as usize].map(str::to_owned),
            };
            journal
                .transact(|c| {
                    let newest: Option<i64> = c
                        .row(
                            "SELECT event FROM usage_events WHERE session=?1 AND event IS NOT NULL
                             ORDER BY id DESC LIMIT 1",
                            [id],
                            |r| r.get(0),
                        )
                        .optional()?;
                    match (what, newest) {
                        (0..=5, Some(event)) => complete(c, id, event, &inc)?,
                        (6..=8, Some(event)) => add_to_call(c, id, event, &inc)?,
                        (9, _) => name_calls(c, id, "claude-sonnet-5-6")?,
                        (10, _) => {
                            // As in the store of an older LEMON, which has no sums yet.
                            c.run("DELETE FROM usage_sums", [])?;
                        }
                        (11, _) => {
                            c.run(
                                "INSERT INTO usage_events(workspace, session, at, model, source, input,
                                   cost_usd, seq) VALUES ('w', ?1, ?2, 'gpt-5.5', 'stream', 9, 0.1, 1)",
                                params![id, n],
                            )?;
                            refresh(c, id, &extras)?;
                        }
                        (12, _) => {
                            record(c, id, n, METRIC, None, &inc, &extras)?;
                        }
                        _ => {
                            record(c, id, n, "stream", Some(&format!("m{n}")), &inc, &extras)?;
                        }
                    }
                    Ok(())
                })
                .unwrap();
            let (stored, summed) = stored_and_summed(journal.db(), id);
            assert_eq!(stored, summed, "after change {n} ({what})");
            let sum = sum(journal.db(), id).unwrap();
            assert_eq!(sum[0], summed["input"].as_i64().unwrap());
            assert_eq!(sum[4], summed["reasoning"].as_i64().unwrap());
        }
    }

    /// The steps of SQLite are counted and not the time, which other work on the computer changes.
    #[test]
    fn a_call_costs_no_more_in_a_session_with_many_calls() {
        let mut journal = Journal::memory().unwrap();
        let id = session(&mut journal);
        let mut n = 0;
        // Each call in a transaction of its own, as a session tells them.
        let mut calls = |count: i64| {
            for _ in 0..count {
                n += 1;
                let inc = Increment {
                    input: 2,
                    output: 5,
                    cost_usd: Some(0.01),
                    ..Increment::default()
                };
                let key = format!("m{n}");
                journal
                    .transact(|c| {
                        sum(c, id)?;
                        record(c, id, n, "stream", Some(&key), &inc, &Extras::default())
                    })
                    .unwrap();
            }
            steps(journal.db())
        };
        calls(20);
        let few = calls(1);
        calls(1_000);
        let many = calls(1);
        assert!(
            many <= few + few / 5,
            "{few} steps for a call after 20, {many} after 1,000"
        );
    }

    /// The steps of all kept statements since the last time this was asked.
    pub(crate) fn steps(c: &Connection) -> i64 {
        let mut all = 0;
        // SAFETY: the handle is the open connection's, and no statement ends while they are listed.
        unsafe {
            let mut statement = ffi::sqlite3_next_stmt(c.handle(), std::ptr::null_mut());
            while !statement.is_null() {
                all += i64::from(ffi::sqlite3_stmt_status(
                    statement,
                    ffi::SQLITE_STMTSTATUS_VM_STEP,
                    1,
                ));
                statement = ffi::sqlite3_next_stmt(c.handle(), statement);
            }
        }
        all
    }
}
