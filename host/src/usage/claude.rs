//! Claude Code usage (docs/extension.md sections 17.1 and 17.2): the usage of each assistant
//! message once per `message.id`, whether the line comes from a driven `stream-json` output or a
//! transcript, and the totals of a turn from the stream's `result` line.
//!
//! The lines of a stream and of a transcript carry the same `message` object, so one function
//! reads both. A streamed message is told when its first block is complete, with the output count
//! of its start. `result.modelUsage` holds what the whole process used so far, calls the stream
//! does not show included, so each result adds what the session still lacks of it.
use super::store::{Increment, Sums, counted, counted_in_turn, newest_call};
use serde_json::Value;

fn number(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// How long the cache writes of a `usage` object are kept: its tokens for 5 minutes and for an hour.
/// A subagent's are for 5 minutes, the session's own for an hour.
fn kept(usage: &Value) -> [i64; 2] {
    ["ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"]
        .map(|key| usage.get("cache_creation").map_or(0, |c| number(c, key)))
}

/// The usage one assistant message reported.
#[derive(Debug, Clone, PartialEq)]
pub struct MessageUsage {
    pub id: String,
    pub inc: Increment,
    /// The tokens the model call had in its context: input plus both caches.
    pub context_used: i64,
    /// A call of the session itself: a subagent has a context of its own.
    pub own: bool,
}

/// The context window a Claude model has, from its name (section 17.2). Claude Code runs the Fable
/// and Mythos models, Opus 4.7, Sonnet 5, Haiku 5.5 and every later version of these with the
/// million-token window and no suffix; `[1m]` marks it on a model before them. The `result` line of
/// a driven session names the window the session really had, which replaces this one.
pub fn context_window(model: &str) -> i64 {
    // `claude-opus-4-7`, `us.anthropic.claude-opus-5-6-v1:0`: the family, then its version. A date
    // (`claude-sonnet-4-20250514`) is no minor version.
    let mut parts = model
        .split(|c: char| !c.is_ascii_alphanumeric())
        .skip_while(|part| !matches!(*part, "fable" | "mythos" | "opus" | "sonnet" | "haiku"));
    let family = parts.next().unwrap_or("");
    let mut number = || {
        parts
            .next()
            .and_then(|part| part.parse::<u32>().ok())
            .filter(|n| *n < 100)
    };
    let major = number().unwrap_or(0);
    let version = (major, number().unwrap_or(0));
    let million = match family {
        "fable" | "mythos" => true,
        "opus" => version >= (4, 7),
        "sonnet" => version >= (5, 0),
        "haiku" => version >= (5, 5),
        _ => false,
    };
    if million || model.contains("[1m]") || model.contains("-1m") {
        1_000_000
    } else {
        200_000
    }
}

/// The usage of an `assistant` line (stream or transcript). A message without an ID or without a
/// usage object carries none, and neither does one Claude Code wrote itself (`<synthetic>`): it
/// called no model, so the context stays what it was.
pub fn message_usage(line: &Value) -> Option<MessageUsage> {
    if text(line, "type") != Some("assistant") {
        return None;
    }
    let message = line.get("message")?;
    let id = text(message, "id")?.to_owned();
    let usage = message.get("usage").filter(|u| u.is_object())?;
    let model = text(message, "model").map(str::to_owned);
    if model.as_deref().is_some_and(|m| m.starts_with('<')) {
        return None;
    }
    let [cache_write_5m, cache_write_1h] = kept(usage);
    let inc = Increment {
        input: number(usage, "input_tokens"),
        output: number(usage, "output_tokens"),
        cache_read: number(usage, "cache_read_input_tokens"),
        cache_write: number(usage, "cache_creation_input_tokens"),
        cache_write_5m,
        cache_write_1h,
        reasoning: 0,
        cost_usd: None,
        model,
    };
    let context_used = inc.input + inc.cache_read + inc.cache_write;
    let own = text(line, "parent_tool_use_id").is_none()
        && line.get("isSidechain").and_then(Value::as_bool) != Some(true);
    Some(MessageUsage {
        id,
        inc,
        context_used,
        own,
    })
}

/// The usage of one model as a `result` line tells it.
#[derive(Debug, Clone, PartialEq)]
pub struct Total {
    /// The names the model goes by: the one `modelUsage` uses, without `[1m]`, and its
    /// `canonicalModel`. The messages of the stream carry one of them.
    pub names: Vec<String>,
    pub usage: Increment,
    pub window: Option<i64>,
    pub counts: Counts,
}

/// What a total counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Counts {
    /// Everything the process used since it began (`modelUsage` without what a resumed session
    /// brought along, which `model_usage_since_last_result` of its first result tells).
    Process,
    /// The same, of a version that does not tell whether a resumed session goes on or starts at
    /// zero: the calls LEMON counted say which.
    Unsaid,
    /// The tokens of the turn (`result.usage`) and the cost of the process, for a line without
    /// `modelUsage`.
    Turn,
}

/// What the stream reported that usage needs.
#[derive(Debug, Clone, PartialEq)]
pub enum Update {
    /// The first line of a process: its running totals count from here.
    Began,
    /// One message's usage.
    Message(MessageUsage),
    /// The turn ended, with what the agent used per model, keyed by the `result` line.
    Result { key: String, totals: Vec<Total> },
    /// `system/init`: `apiKeySource` `none` is the subscription login, any other source an API key.
    Billing(&'static str),
}

/// `apiKeySource` of `system/init` (section 17.2).
pub fn billing_of_source(source: &str) -> &'static str {
    if source == "none" {
        "subscription"
    } else {
        "api"
    }
}

/// The usage of one driven Claude Code stream: one process.
#[derive(Debug, Default)]
pub struct Stream {
    began: bool,
    /// The model of the session's last own message.
    model: Option<String>,
    /// What a resumed session brought along, per model, once its first result told it.
    brought: Option<Vec<Total>>,
    results: u32,
}

impl Stream {
    pub fn new() -> Self {
        Self::default()
    }

    /// What usage makes of one line that was valid JSON.
    pub fn line(&mut self, line: &Value) -> Vec<Update> {
        let mut updates = Vec::new();
        if !self.began {
            self.began = true;
            updates.push(Update::Began);
        }
        match text(line, "type").unwrap_or("") {
            "system" if text(line, "subtype") == Some("init") => updates
                .extend(text(line, "apiKeySource").map(|s| Update::Billing(billing_of_source(s)))),
            "assistant" => {
                if let Some(found) = message_usage(line) {
                    if found.own && found.inc.model.is_some() {
                        self.model.clone_from(&found.inc.model);
                    }
                    updates.push(Update::Message(found));
                }
            }
            "result" => updates.push(self.result(line)),
            _ => {}
        }
        updates
    }

    fn result(&mut self, line: &Value) -> Update {
        let key = format!(
            "result\n{}\n{}",
            text(line, "session_id").unwrap_or(""),
            text(line, "uuid").unwrap_or("")
        );
        let by_model = line.get("modelUsage").and_then(Value::as_object);
        let totals = match by_model {
            Some(models) if !models.is_empty() => {
                let mut totals = running_totals(models);
                let since = line
                    .get("model_usage_since_last_result")
                    .and_then(Value::as_object);
                if self.results == 0
                    && let Some(since) = since
                {
                    let used = running_totals(since);
                    let mut brought = totals.clone();
                    for total in &mut brought {
                        if let Some(used) = used.iter().find(|u| u.names[0] == total.names[0]) {
                            total.usage = total.usage.without(&used.usage);
                        }
                    }
                    self.brought = Some(brought);
                }
                if let Some(brought) = &self.brought {
                    for total in &mut totals {
                        total.counts = Counts::Process;
                        if let Some(b) = brought.iter().find(|b| b.names[0] == total.names[0]) {
                            total.usage = total.usage.without(&b.usage);
                        }
                    }
                }
                // The window of the session is that of its own model, not of a helper's.
                if let Some(own) = &self.model {
                    let own = own.replace("[1m]", "");
                    for total in totals.iter_mut().filter(|t| !t.names.contains(&own)) {
                        total.window = None;
                    }
                }
                totals
            }
            _ => line
                .get("usage")
                .filter(|u| u.is_object())
                .map(|usage| {
                    let model = self.model.clone();
                    let names = model.iter().map(|m| m.replace("[1m]", "")).collect();
                    let [cache_write_5m, cache_write_1h] = kept(usage);
                    vec![Total {
                        names,
                        usage: Increment {
                            input: number(usage, "input_tokens"),
                            output: number(usage, "output_tokens"),
                            cache_read: number(usage, "cache_read_input_tokens"),
                            cache_write: number(usage, "cache_creation_input_tokens"),
                            cache_write_5m,
                            cache_write_1h,
                            reasoning: usage
                                .get("output_tokens_details")
                                .map_or(0, |d| number(d, "thinking_tokens")),
                            cost_usd: line.get("total_cost_usd").and_then(Value::as_f64),
                            model,
                        },
                        window: None,
                        counts: Counts::Turn,
                    }]
                })
                .unwrap_or_default(),
        };
        self.results += 1;
        Update::Result { key, totals }
    }
}

/// `result.modelUsage`, one total per model. `claude-sonnet-4-6` and `claude-sonnet-4-6[1m]` are
/// one model, asked for with two windows.
fn running_totals(models: &serde_json::Map<String, Value>) -> Vec<Total> {
    let mut totals: Vec<Total> = Vec::new();
    for (model, usage) in models {
        let plain = model.replace("[1m]", "");
        let mut names = vec![plain];
        if let Some(name) = text(usage, "canonicalModel").filter(|n| *n != names[0]) {
            names.push(name.to_owned());
        }
        let told = Increment {
            input: number(usage, "inputTokens"),
            output: number(usage, "outputTokens"),
            cache_read: number(usage, "cacheReadInputTokens"),
            cache_write: number(usage, "cacheCreationInputTokens"),
            cache_write_5m: number(usage, "cacheCreationEphemeral5mInputTokens"),
            cache_write_1h: number(usage, "cacheCreationEphemeral1hInputTokens"),
            reasoning: number(usage, "thinkingTokens"),
            cost_usd: usage.get("costUSD").and_then(Value::as_f64),
            model: Some(model.clone()),
        };
        let window = usage.get("contextWindow").and_then(Value::as_i64);
        match totals.iter_mut().find(|t| t.names[0] == names[0]) {
            Some(same) => {
                same.usage.input += told.input;
                same.usage.output += told.output;
                same.usage.cache_read += told.cache_read;
                same.usage.cache_write += told.cache_write;
                same.usage.cache_write_5m += told.cache_write_5m;
                same.usage.cache_write_1h += told.cache_write_1h;
                same.usage.reasoning += told.reasoning;
                same.usage.cost_usd = match (same.usage.cost_usd, told.cost_usd) {
                    (Some(a), Some(b)) => Some(a + b),
                    (a, b) => a.or(b),
                };
                same.window = same.window.max(window);
            }
            None => totals.push(Total {
                names,
                usage: told,
                window,
                counts: Counts::Unsaid,
            }),
        }
    }
    totals
}

impl Total {
    /// What the session still lacks of this total, and its newest call of the model.
    fn rest(
        &self,
        c: &rusqlite::Connection,
        session: i64,
    ) -> anyhow::Result<(Increment, Option<i64>)> {
        let told = Sums {
            tokens: [
                self.usage.input,
                self.usage.output,
                self.usage.cache_read,
                self.usage.cache_write,
                self.usage.reasoning,
            ],
            kept: [self.usage.cache_write_5m, self.usage.cache_write_1h],
            cost: self.usage.cost_usd.unwrap_or(0.0),
        };
        let have = if self.counts == Counts::Turn {
            counted_in_turn(c, session)?
        } else {
            let (before, process) = counted(c, session, &self.names)?;
            let whole = before.plus(&process);
            let off = |have: &Sums| (told.context() - have.context()).abs();
            if self.counts == Counts::Unsaid && off(&whole) < off(&process) {
                whole
            } else {
                process
            }
        };
        let (call, name) = newest_call(c, session, &self.names)?.unzip();
        let rest = |n: usize| (told.tokens[n] - have.tokens[n]).max(0);
        // Never more than the writes themselves: calls that did not say how long hold theirs.
        let kept = |n: usize, most: i64| (told.kept[n] - have.kept[n]).clamp(0, most);
        let cache_write_1h = kept(1, rest(3));
        let rest = Increment {
            input: rest(0),
            output: rest(1),
            cache_read: rest(2),
            cache_write: rest(3),
            cache_write_5m: kept(0, rest(3) - cache_write_1h),
            cache_write_1h,
            reasoning: rest(4),
            cost_usd: Some(told.cost - have.cost).filter(|cost| *cost > 1e-9),
            // One model has one name in a session: the one its calls have.
            model: name.flatten().or_else(|| self.usage.model.clone()),
        };
        Ok((rest, call))
    }
}

/// The running cost of a transcript's `cost-state` line (section 11.2), in USD.
pub fn cost_state(line: &Value) -> Option<f64> {
    if text(line, "type") != Some("cost-state") {
        return None;
    }
    [
        "costUSD",
        "costUsd",
        "cost_usd",
        "totalCostUSD",
        "total_cost_usd",
    ]
    .iter()
    .find_map(|k| line.get(*k).and_then(Value::as_f64))
}

/// `claude auth status --json` (section 17.2): no `apiKeySource` and `authMethod` `claude.ai` is a
/// subscription, an `apiKeySource` an API key.
pub fn billing_of_auth_status(text_out: &str) -> Option<&'static str> {
    let value: Value = serde_json::from_str(text_out.trim()).ok()?;
    let source = value
        .get("apiKeySource")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && *s != "none");
    if source.is_some() {
        return Some("api");
    }
    match value.get("authMethod").and_then(Value::as_str) {
        Some("claude.ai") => Some("subscription"),
        Some(_) => Some("api"),
        None => None,
    }
}

/// Stores what the stream reported for `session`: the one call S3 makes for each `Update` of a
/// driven session's stream (docs/extension.md section 17.1). A message counts once per
/// `message.id`; what a `result` adds counts once per line and model.
pub fn apply(
    c: &rusqlite::Connection,
    session: i64,
    at: i64,
    update: &Update,
) -> anyhow::Result<()> {
    use super::store::{
        Extras, add_to_call, process_began, record, record_call, refresh, totals_told,
    };
    match update {
        Update::Began => process_began(c, session, at)?,
        Update::Message(found) => {
            let extras = Extras {
                context_window: found
                    .inc
                    .model
                    .as_deref()
                    .filter(|_| found.own)
                    .map(context_window),
                context_used: found.own.then_some(found.context_used),
                ..Extras::default()
            };
            record_call(c, session, at, "stream", &found.id, &found.inc, &extras)?;
        }
        Update::Result { key, totals } => {
            for total in totals {
                let (inc, call) = total.rest(c, session)?;
                let extras = Extras {
                    context_window: total.window,
                    ..Extras::default()
                };
                // Thinking tokens are part of an output, and a cost is no call either: without
                // other tokens they belong to a call that is there.
                if let Some(call) = call
                    && inc.total() == 0
                {
                    if !inc.is_empty() {
                        add_to_call(c, session, call, &inc)?;
                    }
                    refresh(c, session, &extras)?;
                    continue;
                }
                let key = format!(
                    "{key}
{}",
                    inc.model.as_deref().unwrap_or("")
                );
                record(c, session, at, "stream", Some(&key), &inc, &extras)?;
            }
            totals_told(c, session, at)?;
        }
        Update::Billing(kind) => {
            refresh(
                c,
                session,
                &Extras {
                    billing: Some(kind),
                    ..Extras::default()
                },
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::store::tests::session;
    use super::*;
    use crate::journal::Journal;
    use serde_json::json;

    const STREAM: &str =
        include_str!("../../tests/journal/fixtures/claude-code-2.1.349-stream-json.jsonl");

    fn lines(text: &str) -> Vec<Value> {
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|v| v["dir"] == "in")
            .map(|v| v["msg"].clone())
            .collect()
    }

    /// A session in a journal of its own, fed by streams.
    struct Fed {
        journal: Journal,
        session: i64,
        at: i64,
    }

    impl Fed {
        fn new() -> Fed {
            let mut journal = Journal::memory().unwrap();
            let session = session(&mut journal);
            Fed {
                journal,
                session,
                at: 0,
            }
        }

        /// The next line, a second after the one before.
        fn feed(&mut self, stream: &mut Stream, line: &Value) {
            self.at += 1000;
            for update in stream.line(line) {
                let (id, at) = (self.session, self.at);
                self.journal
                    .transact(|c| apply(c, id, at, &update))
                    .unwrap();
            }
        }

        fn usage(&self) -> Value {
            let text: String = self
                .journal
                .db()
                .query_row(
                    "SELECT usage FROM sessions WHERE id=?1",
                    [self.session],
                    |r| r.get(0),
                )
                .unwrap();
            serde_json::from_str(&text).unwrap()
        }

        /// `[input, output, cacheRead, cacheWrite, reasoning]`.
        fn tokens(&self) -> [i64; 5] {
            let usage = self.usage();
            ["input", "output", "cacheRead", "cacheWrite", "reasoning"]
                .map(|key| usage[key].as_i64().unwrap())
        }

        /// `[cacheWrite5m, cacheWrite1h]`.
        fn kept(&self) -> [i64; 2] {
            let usage = self.usage();
            ["cacheWrite5m", "cacheWrite1h"].map(|key| usage[key].as_i64().unwrap())
        }

        fn cost(&self) -> f64 {
            self.usage()["costUsd"].as_f64().unwrap()
        }
    }

    fn message(id: &str, model: &str, counts: [i64; 4]) -> Value {
        json!({"type": "assistant", "session_id": "s", "message": {"id": id, "model": model, "usage": {
            "input_tokens": counts[0], "output_tokens": counts[1],
            "cache_read_input_tokens": counts[2], "cache_creation_input_tokens": counts[3]}}})
    }

    fn used(counts: [i64; 5], cost: f64) -> Value {
        json!({"inputTokens": counts[0], "outputTokens": counts[1],
            "cacheReadInputTokens": counts[2], "cacheCreationInputTokens": counts[3],
            "thinkingTokens": counts[4], "costUSD": cost, "contextWindow": 1_000_000})
    }

    /// A result line; `since` is `model_usage_since_last_result`, which old versions leave out.
    fn result(uuid: &str, cost: f64, models: Value, since: Option<Value>) -> Value {
        let mut line = json!({"type": "result", "session_id": "s", "uuid": uuid,
            "total_cost_usd": cost, "modelUsage": models});
        if let Some(since) = since {
            line["model_usage_since_last_result"] = since;
        }
        line
    }

    // U1 of docs/extension.md section 17.4.
    #[test]
    fn the_recorded_stream_counts_each_message_once_and_ends_at_the_result() {
        let mut fed = Fed::new();
        let mut stream = Stream::new();
        for line in lines(STREAM) {
            fed.feed(&mut stream, &line);
        }
        // Six messages in ten lines, and what the result adds.
        let rows: i64 = fed
            .journal
            .db()
            .query_row("SELECT COUNT(*) FROM usage_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 7);
        // result.usage of the recording.
        assert_eq!(fed.tokens(), [12, 1207, 150_154, 14_702, 472]);
        assert!((fed.cost() - 0.00504664).abs() < 1e-9);
        let usage = fed.usage();
        assert_eq!(usage["billing"], "subscription");
        assert_eq!(usage["contextWindow"], 1_000_000);
        // The session writes its cache for an hour.
        assert_eq!(fed.kept(), [0, 14_702]);
    }

    /// The numbers of a real session of 2.1.355 with a sub-agent: its own cache writes are kept for
    /// an hour, those of the sub-agent for 5 minutes, and the result tells both sums.
    #[test]
    fn cache_writes_are_counted_by_how_long_they_are_kept() {
        let kept = |mut line: Value, five: i64, hour: i64| {
            line["message"]["usage"]["cache_creation"] = json!({
                "ephemeral_5m_input_tokens": five, "ephemeral_1h_input_tokens": hour});
            line
        };
        let model = "claude-haiku-5-5";
        let own = kept(message("m1", model, [6, 23, 69_633, 22_720]), 0, 22_720);
        let mut sub = kept(message("m2", model, [4, 14, 16_006, 21_086]), 21_086, 0);
        sub["parent_tool_use_id"] = json!("toolu_1");
        let mut told = used([10, 689, 85_639, 43_806, 224], 0.00838164);
        told["cacheCreationEphemeral5mInputTokens"] = json!(21_086);
        told["cacheCreationEphemeral1hInputTokens"] = json!(22_720);

        let mut fed = Fed::new();
        let mut stream = Stream::new();
        fed.feed(&mut stream, &own);
        fed.feed(&mut stream, &sub);
        assert_eq!(fed.kept(), [21_086, 22_720]);
        fed.feed(
            &mut stream,
            &result("r1", 0.00838164, json!({ model: told }), None),
        );
        assert_eq!(fed.tokens(), [10, 689, 85_639, 43_806, 224]);
        assert_eq!(fed.kept(), [21_086, 22_720]);
        let usage = fed.usage();
        assert_eq!(usage["models"][0]["cacheWrite5m"], 21_086);
        assert_eq!(usage["models"][0]["cacheWrite1h"], 22_720);

        // A call the stream did not show comes with the totals, and so does how long it is kept.
        // Messages that do not say it leave no room for more than the writes themselves.
        for (said, kept_then) in [(true, [100, 500]), (false, [0, 300])] {
            let mut fed = Fed::new();
            let mut stream = Stream::new();
            let first = message("m1", model, [2, 3, 1000, 300]);
            fed.feed(&mut stream, &if said { kept(first, 0, 300) } else { first });
            let mut told = used([4, 9, 2000, 600, 0], 0.001);
            told["cacheCreationEphemeral5mInputTokens"] = json!(100);
            told["cacheCreationEphemeral1hInputTokens"] = json!(500);
            fed.feed(
                &mut stream,
                &result("r1", 0.001, json!({ model: told }), None),
            );
            assert_eq!(fed.tokens(), [4, 9, 2000, 600, 0]);
            assert_eq!(fed.kept(), kept_then, "said: {said}");
        }
    }

    // U1 of docs/extension.md section 17.4.
    /// Two turns of one process: the totals of the second hold the first.
    #[test]
    fn the_totals_of_a_later_turn_add_only_what_grew() {
        for told in [true, false] {
            let mut fed = Fed::new();
            let mut stream = Stream::new();
            let first = json!({"claude-sonnet-5-6": used([2, 300, 1000, 200, 40], 0.01)});
            let second = json!({"claude-sonnet-5-6": used([4, 460, 2200, 230, 60], 0.016)});
            let grew = json!({"claude-sonnet-5-6": used([2, 160, 1200, 30, 20], 0.006)});
            fed.feed(
                &mut stream,
                &message("m1", "claude-sonnet-5-6", [2, 3, 1000, 200]),
            );
            fed.feed(
                &mut stream,
                &result("r1", 0.01, first.clone(), told.then_some(first)),
            );
            assert_eq!(fed.tokens(), [2, 300, 1000, 200, 40]);
            fed.feed(
                &mut stream,
                &message("m2", "claude-sonnet-5-6", [2, 2, 1200, 30]),
            );
            fed.feed(
                &mut stream,
                &result("r2", 0.016, second.clone(), told.then_some(grew)),
            );
            assert_eq!(fed.tokens(), [4, 460, 2200, 230, 60]);
            assert!((fed.cost() - 0.016).abs() < 1e-9);
            // The same line again adds nothing.
            fed.feed(&mut stream, &result("r2", 0.016, second, None));
            assert_eq!(fed.tokens(), [4, 460, 2200, 230, 60]);
            assert!((fed.cost() - 0.016).abs() < 1e-9);
        }
    }

    // U1 of docs/extension.md section 17.4.
    /// A resumed session is a new process. Its totals start at zero or go on from the first one's;
    /// the session holds the sum of both processes either way, whether or not the line says which.
    #[test]
    fn a_resumed_process_adds_its_own_turns_wherever_its_totals_start() {
        for goes_on in [true, false] {
            for told in [true, false] {
                let mut fed = Fed::new();
                let one = json!({"claude-sonnet-5-6": used([2, 300, 1000, 200, 40], 0.01)});
                let mut stream = Stream::new();
                fed.feed(
                    &mut stream,
                    &message("m1", "claude-sonnet-5-6", [2, 3, 1000, 200]),
                );
                fed.feed(
                    &mut stream,
                    &result("r1", 0.01, one.clone(), told.then_some(one)),
                );

                let mut stream = Stream::new();
                let alone = json!({"claude-sonnet-5-6": used([2, 160, 1200, 30, 20], 0.006)});
                let whole = json!({"claude-sonnet-5-6": used([4, 460, 2200, 230, 60], 0.016)});
                fed.feed(
                    &mut stream,
                    &message("m2", "claude-sonnet-5-6", [2, 2, 1200, 30]),
                );
                let line = if goes_on {
                    result("r2", 0.016, whole, told.then_some(alone))
                } else {
                    result("r2", 0.006, alone.clone(), told.then_some(alone))
                };
                fed.feed(&mut stream, &line);
                let case = format!("goes on: {goes_on}, told: {told}");
                assert_eq!(fed.tokens(), [4, 460, 2200, 230, 60], "{case}");
                assert!((fed.cost() - 0.016).abs() < 1e-9, "{case}");
            }
        }
    }

    /// The messages name the model without `[1m]`, and a cloud platform names it in its own way.
    #[test]
    fn a_model_told_under_two_names_is_one_model() {
        for (name, canonical) in [
            ("claude-sonnet-4-6[1m]", None),
            (
                "us.anthropic.claude-sonnet-4-6-v1:0",
                Some("claude-sonnet-4-6"),
            ),
        ] {
            let mut fed = Fed::new();
            let mut stream = Stream::new();
            fed.feed(
                &mut stream,
                &message("m1", "claude-sonnet-4-6", [2, 3, 1000, 200]),
            );
            let mut one = used([2, 300, 1000, 200, 40], 0.01);
            if let Some(canonical) = canonical {
                one["canonicalModel"] = json!(canonical);
            }
            fed.feed(&mut stream, &result("r1", 0.01, json!({name: one}), None));
            assert_eq!(fed.tokens(), [2, 300, 1000, 200, 40], "{name}");
            let models = fed.usage()["models"].clone();
            assert_eq!(models.as_array().unwrap().len(), 1, "{name}: {models}");
            assert_eq!(models[0]["model"], "claude-sonnet-4-6");
        }
    }

    /// The context bar shows the session's own context: neither a subagent's message nor the window
    /// of a helper's model changes it.
    #[test]
    fn a_subagent_leaves_the_context_of_the_session_alone() {
        let mut fed = Fed::new();
        let mut stream = Stream::new();
        fed.feed(
            &mut stream,
            &message("m1", "claude-sonnet-4-6", [2, 3, 90_000, 200]),
        );
        let mut helper = message("m2", "claude-haiku-5-5", [2, 3, 5_000, 0]);
        helper["parent_tool_use_id"] = json!("toolu_1");
        fed.feed(&mut stream, &helper);
        let mut own = used([2, 30, 90_000, 200, 0], 0.01);
        own["contextWindow"] = json!(200_000);
        let models = json!({"claude-haiku-5-5": used([2, 40, 5_000, 0, 0], 0.001),
            "claude-sonnet-4-6": own, "claude-zeta-1": used([1, 1, 0, 0, 0], 0.001)});
        fed.feed(&mut stream, &result("r1", 0.012, models, None));
        let usage = fed.usage();
        assert_eq!(usage["contextUsed"], 90_202);
        assert_eq!(usage["contextWindow"], 200_000);
        assert_eq!(usage["models"].as_array().unwrap().len(), 3);
        assert_eq!(usage["output"], 71);
    }

    /// After an interrupted turn Claude Code writes a message of its own, which called no model.
    #[test]
    fn a_message_no_model_wrote_leaves_the_counts_and_the_context_alone() {
        let mut fed = Fed::new();
        let mut stream = Stream::new();
        fed.feed(
            &mut stream,
            &message("m1", "claude-sonnet-4-6", [2, 3, 90_000, 200]),
        );
        let before = fed.usage();
        fed.feed(&mut stream, &message("m2", "<synthetic>", [0, 0, 0, 0]));
        assert_eq!(fed.usage(), before);
        assert_eq!(before["contextUsed"], 90_202);
        let models = json!({"claude-sonnet-4-6": used([2, 30, 90_000, 200, 0], 0.01)});
        fed.feed(&mut stream, &result("r1", 0.01, models, None));
        assert_eq!(fed.tokens(), [2, 30, 90_000, 200, 0]);
        assert_eq!(fed.usage()["contextWindow"], 1_000_000);
    }

    /// A version whose result names no model has the turn's own numbers.
    #[test]
    fn a_result_without_models_adds_what_the_messages_of_the_turn_left_out() {
        let mut fed = Fed::new();
        let mut stream = Stream::new();
        for (n, cost) in [(1, 0.01), (2, 0.016)] {
            let id = format!("m{n}");
            fed.feed(
                &mut stream,
                &message(&id, "claude-haiku-5-5", [2, 3, 1000, 200]),
            );
            fed.feed(
                &mut stream,
                &json!({"type": "result", "session_id": "s", "uuid": format!("r{n}"),
                    "total_cost_usd": cost, "usage": {"input_tokens": 2, "output_tokens": 30,
                    "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 200,
                    "output_tokens_details": {"thinking_tokens": 5}}}),
            );
        }
        assert_eq!(fed.tokens(), [4, 60, 2000, 400, 10]);
        assert!((fed.cost() - 0.016).abs() < 1e-9);
    }

    #[test]
    fn billing_follows_the_api_key_source_and_the_auth_status() {
        assert_eq!(billing_of_source("none"), "subscription");
        assert_eq!(billing_of_source("ANTHROPIC_API_KEY"), "api");
        assert_eq!(
            billing_of_auth_status(r#"{"loggedIn":true,"authMethod":"claude.ai"}"#),
            Some("subscription")
        );
        assert_eq!(
            billing_of_auth_status(
                r#"{"loggedIn":true,"authMethod":"api_key","apiKeySource":"env"}"#
            ),
            Some("api")
        );
        assert_eq!(billing_of_auth_status("not json"), None);
    }

    #[test]
    fn a_message_has_the_tokens_of_its_context() {
        let line: Value = serde_json::from_str(
            r#"{"type":"assistant","message":{"id":"m","model":"claude-haiku-5-5","usage":{"input_tokens":2,"output_tokens":3,"cache_read_input_tokens":100,"cache_creation_input_tokens":10}}}"#,
        )
        .unwrap();
        let found = message_usage(&line).unwrap();
        assert_eq!(found.context_used, 112);
        assert_eq!(found.inc.output, 3);
    }

    #[test]
    fn a_model_has_the_window_claude_code_gives_it() {
        for model in [
            "claude-fable-5-2",
            "claude-mythos-5-2",
            "claude-opus-5-6",
            "claude-opus-5",
            "claude-opus-4-7",
            "claude-sonnet-5-6",
            "claude-sonnet-5",
            // The real `result` line of 2.1.349 names 1000000 for it (tests/journal/fixtures).
            "claude-haiku-5-5",
            "us.anthropic.claude-opus-5-6-v1:0",
            "claude-sonnet-4-6[1m]",
        ] {
            assert_eq!(context_window(model), 1_000_000, "{model}");
        }
        for model in [
            "claude-opus-4-6",
            "claude-sonnet-4-6",
            "claude-sonnet-4-20250514",
            "claude-haiku-4-5-20251001",
            "claude-3-5-sonnet-20241022",
            "",
        ] {
            assert_eq!(context_window(model), 200_000, "{model}");
        }
    }
}
