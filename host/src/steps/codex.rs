//! What Codex says as steps (docs/extension.md section 9.2): `turn/plan/updated` and `plan`
//! items, the commentary messages that narrate a numbered plan and its progress, the final
//! message, and reasoning items (timing facts, never steps of their own). The reader takes the
//! notifications of the app-server (a driven or attached session) and the lines of the rollout
//! file (an observed one) in the order they come.
use super::{
    Draft, KindBy, PlanItem, Provenance, Target, classify,
    claude::{Parsed, Thinking},
    plan, status_name,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// A reader of one session's notifications or rollout lines.
#[derive(Debug, Default)]
pub struct Reader {
    /// The items of the newest `turn/plan/updated` of this turn.
    plan: Option<Vec<PlanItem>>,
    started: HashMap<String, i64>,
    seen: HashSet<String>,
}

/// The status words commentary uses for a plan item, longest first.
const WORDS: [(&str, &str); 7] = [
    ("in progress", "in_progress"),
    ("in-progress", "in_progress"),
    ("completed", "completed"),
    ("complete", "completed"),
    ("pending", "pending"),
    ("blocked", "blocked"),
    ("done", "completed"),
];

/// A line `1. text` or `1) text`: its number and its text.
fn numbered(line: &str) -> Option<(usize, &str)> {
    let line = line.trim_start();
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let rest = &line[digits..];
    let rest = rest
        .strip_prefix(". ")
        .or_else(|| rest.strip_prefix(") "))
        .or_else(|| rest.strip_prefix(".\t"))?;
    Some((line[..digits].parse().ok()?, rest.trim()))
}

/// The item of a numbered line: the status word it starts with (`**In progress** — text`,
/// `Pending — text`), else `pending`, and the text.
fn item_of(text: &str) -> (&'static str, String) {
    let plain = text.replace("**", "");
    let plain = plain.trim();
    let lower = plain.to_lowercase();
    for (word, status) in WORDS {
        let Some(rest) = lower.strip_prefix(word) else {
            continue;
        };
        let after = plain[word.len()..].trim_start();
        let separated = rest.is_empty()
            || rest.starts_with(char::is_whitespace)
            || rest.starts_with(['—', '–', ':', '-', '·', ',']);
        if !separated {
            continue;
        }
        let text = after
            .trim_start_matches(['—', '–', ':', '-', '·', ','])
            .trim();
        if !text.is_empty() {
            return (status_name(status).unwrap_or("pending"), text.to_owned());
        }
    }
    ("pending", plain.to_owned())
}

/// `Step 2 is blocked ...` at the start of a text: the item's number and its new status.
fn step_update(text: &str) -> Option<(usize, &'static str)> {
    let lower = text.trim_start().to_lowercase();
    let rest = lower.strip_prefix("step ")?;
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let number: usize = rest[..digits].parse().ok()?;
    let rest = rest[digits..].trim_start().strip_prefix("is ")?;
    let word_ends = |w: &str| {
        rest.strip_prefix(w)
            .is_some_and(|r| r.chars().next().is_none_or(|c| !c.is_alphanumeric()))
    };
    let status = if word_ends("completed") || word_ends("complete") || word_ends("done") {
        "completed"
    } else if word_ends("blocked") {
        "blocked"
    } else if word_ends("in progress") {
        "in_progress"
    } else {
        return None;
    };
    Some((number, status))
}

/// The items of a numbered list in a text (two or more numbered lines), with the text before
/// the list.
fn list_of(text: &str) -> Option<(String, Vec<PlanItem>)> {
    let items: Vec<PlanItem> = text
        .lines()
        .filter_map(|l| numbered(l).map(|(_, t)| t))
        .map(|t| {
            let (status, text) = item_of(t);
            PlanItem::new(text, status, "commentary")
        })
        .collect();
    if items.len() < 2 {
        return None;
    }
    let lead: Vec<&str> = text
        .lines()
        .map(str::trim)
        .take_while(|l| numbered(l).is_none())
        .filter(|l| !l.is_empty())
        .collect();
    Some((lead.join(" "), items))
}

fn plan_draft(lead: &str, items: Vec<PlanItem>, source: &str, at: i64) -> Draft {
    let text = classify::claim_text(lead).unwrap_or_else(|| {
        classify::cut(
            &items
                .iter()
                .map(|i| i.text.as_str())
                .collect::<Vec<_>>()
                .join("; "),
            280,
        )
    });
    Draft::new("plan", text, Provenance::Claim, source, at).with_items(items)
}

fn summary_text(item: &Value) -> String {
    let parts = |value: &Value| -> Vec<String> {
        match value {
            Value::Array(list) => list
                .iter()
                .filter_map(|p| match p {
                    Value::String(s) => Some(s.clone()),
                    other => other.get("text").and_then(Value::as_str).map(str::to_owned),
                })
                .collect(),
            Value::String(s) => vec![s.clone()],
            _ => Vec::new(),
        }
    };
    let lines: Vec<String> = ["summary", "summary_text"]
        .iter()
        .flat_map(|k| parts(&item[*k]))
        .flat_map(|s| s.lines().flat_map(headings).collect::<Vec<_>>())
        .filter(|s| !s.trim().is_empty())
        .collect();
    let last = lines.len().saturating_sub(1);
    lines
        .iter()
        .enumerate()
        .map(|(i, line)| match line.strip_prefix(HEADING) {
            // What follows a heading must not run into it.
            Some(title) if i < last && !title.ends_with(['.', '!', '?', '…']) => {
                format!("{title}.")
            }
            Some(title) => title.to_owned(),
            None => line.clone(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Marks a line of `headings` as a heading.
const HEADING: char = '\u{1}';

/// The bold headings of a line that holds nothing else, each without its asterisks and marked
/// with `HEADING`; every other line as it is. gpt-6-luna titles its thoughts this way
/// ("**Checking the parser**"), often with no text under the title.
fn headings(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = line.trim();
    while let Some((title, after)) = rest.strip_prefix("**").and_then(|r| r.split_once("**")) {
        let title = title.trim();
        if title.is_empty() {
            return vec![line.to_owned()];
        }
        out.push(format!("{HEADING}{title}"));
        rest = after.trim_start();
    }
    if out.is_empty() || !rest.is_empty() {
        return vec![line.to_owned()];
    }
    out
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reads a notification of the app-server (`at` is its time in milliseconds).
    pub fn notification(&mut self, method: &str, params: &Value, at: i64) -> Parsed {
        match method {
            "turn/started" => {
                self.plan = None;
                Parsed::default()
            }
            "turn/plan/updated" => self.plan_updated(params, at),
            "item/started" => {
                let item = &params["item"];
                if item_type(item) == "reasoning"
                    && let Some(id) = item.get("id").and_then(Value::as_str)
                {
                    self.started.insert(id.to_owned(), at);
                }
                Parsed::default()
            }
            "item/completed" => self.item(&params["item"], at, None),
            _ => Parsed::default(),
        }
    }

    /// Reads one notification of another thread, the sub-agent `agent` (section 7.3): how long it
    /// thought is a fact with its mark. What it says or plans is no step of the session, and the
    /// session's own plan stays as it is.
    pub fn of_subagent(&mut self, agent: &str, method: &str, params: &Value, at: i64) -> Parsed {
        if item_type(&params["item"]) != "reasoning" {
            return Parsed::default();
        }
        let mut out = self.notification(method, params, at);
        out.steps.clear();
        for thought in &mut out.thinking {
            thought.subagent = Some(agent.to_owned());
        }
        out
    }

    /// Reads one line of a rollout file.
    pub fn rollout_line(&mut self, line: &Value, at: i64) -> Parsed {
        let payload = &line["payload"];
        match line.get("type").and_then(Value::as_str) {
            Some("event_msg") => match payload.get("type").and_then(Value::as_str) {
                Some("task_started") => {
                    self.plan = None;
                    Parsed::default()
                }
                Some("item_completed") => {
                    let item = &payload["item"];
                    // The agent's messages come with their phase as response items.
                    if item_type(item) == "agentmessage" {
                        return Parsed::default();
                    }
                    let timing = match (
                        payload.get("started_at_ms").and_then(Value::as_i64),
                        payload.get("completed_at_ms").and_then(Value::as_i64),
                    ) {
                        (Some(from), Some(to)) => Some(to - from),
                        _ => None,
                    };
                    self.item(item, at, timing)
                }
                Some("plan_update") | Some("plan_updated") => self.plan_updated(payload, at),
                _ => Parsed::default(),
            },
            Some("response_item")
                if payload.get("type").and_then(Value::as_str) == Some("message")
                    && payload.get("role").and_then(Value::as_str) == Some("assistant") =>
            {
                let text: String = payload
                    .get("content")
                    .and_then(Value::as_array)
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter_map(|b| b.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                let id = payload.get("id").and_then(Value::as_str);
                self.message(id, &text, payload.get("phase").and_then(Value::as_str), at)
            }
            _ => Parsed::default(),
        }
    }

    fn item(&mut self, item: &Value, at: i64, timing: Option<i64>) -> Parsed {
        match item_type(item).as_str() {
            "agentmessage" => {
                let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                self.message(
                    item.get("id").and_then(Value::as_str),
                    text,
                    item.get("phase").and_then(Value::as_str),
                    at,
                )
            }
            "reasoning" => {
                let mut out = Parsed::default();
                let id = item.get("id").and_then(Value::as_str);
                let started = id.and_then(|id| self.started.remove(id));
                out.thinking.push(Thinking {
                    at,
                    ms: timing.or_else(|| started.map(|s| (at - s).max(0))),
                    tokens: None,
                    key: id.map(str::to_owned),
                    subagent: None,
                });
                // A version of Codex that sends reasoning text makes it a claim.
                let text = summary_text(item);
                if let Some(step) = classify::claim(&text, "reasoning", at) {
                    out.steps.push(step);
                }
                out
            }
            "plan" => {
                let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                let items = plan::items_from_text(text, "codex-plan");
                let mut out = Parsed::default();
                if !items.is_empty() {
                    let lead = text
                        .lines()
                        .filter(|l| plan::list_line(l.trim_start()).is_none())
                        .collect::<Vec<_>>()
                        .join("\n");
                    out.steps.push(plan_draft(&lead, items, "codex-plan", at));
                }
                out
            }
            _ => Parsed::default(),
        }
    }

    fn plan_updated(&mut self, params: &Value, at: i64) -> Parsed {
        let items: Vec<PlanItem> = params
            .get("plan")
            .and_then(Value::as_array)
            .map(|steps| {
                steps
                    .iter()
                    .filter_map(|s| {
                        let text = s.get("step").and_then(Value::as_str)?.trim();
                        (!text.is_empty()).then(|| {
                            PlanItem::new(
                                text,
                                s.get("status")
                                    .and_then(Value::as_str)
                                    .and_then(status_name)
                                    .unwrap_or("pending"),
                                "codex-plan",
                            )
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut out = Parsed::default();
        if items.is_empty() {
            return out;
        }
        match &self.plan {
            Some(prev) if plan::diff(prev, &items).same_items => {
                for item in plan::diff(prev, &items).changed {
                    out.steps.push(plan::item_update(&item, "codex-plan", at));
                }
            }
            _ => {
                let lead = params
                    .get("explanation")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                out.steps
                    .push(plan_draft(lead, items.clone(), "codex-plan", at));
            }
        }
        self.plan = Some(items);
        out
    }

    /// An agent message: a numbered list is a plan, `Step n is ...` updates a plan item, any
    /// other commentary is a claim, and the final answer is the `done` step.
    fn message(&mut self, id: Option<&str>, text: &str, phase: Option<&str>, at: i64) -> Parsed {
        let mut out = Parsed::default();
        if text.trim().is_empty() {
            return out;
        }
        if let Some(id) = id
            && !self.seen.insert(id.to_owned())
        {
            return out;
        }
        match phase {
            Some("final_answer" | "final") => out.steps.extend(classify::done(text, at)),
            Some("commentary") | None => {
                if let Some((lead, items)) = list_of(text) {
                    out.steps.push(plan_draft(&lead, items, "commentary", at));
                } else if let Some((number, status)) = step_update(text) {
                    let mut update = Draft::new(
                        "progress",
                        String::new(),
                        Provenance::Claim,
                        "commentary",
                        at,
                    )
                    .by(KindBy::Lemon)
                    .with_status(Some(status));
                    update.target = Some(Target::Number(number));
                    out.steps.push(update);
                } else {
                    out.steps.extend(classify::claim(text, "commentary", at));
                }
            }
            Some(_) => {}
        }
        out
    }
}

fn item_type(item: &Value) -> String {
    item.get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PATCH: &str =
        include_str!("../../tests/journal/fixtures/codex-app-server-0.177.4-patch.jsonl");
    const ROLLOUT: &str = include_str!("../../tests/journal/fixtures/codex-0.177.4-rollout.jsonl");

    /// What the app-server notified in a recording, with the time of each line.
    fn recorded(text: &str) -> Vec<(String, Value, i64)> {
        text.lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|l| l["dir"] == "in" && l["msg"]["method"].is_string())
            .map(|l| {
                (
                    l["msg"]["method"].as_str().unwrap().to_owned(),
                    l["msg"]["params"].clone(),
                    l["t"].as_i64().unwrap(),
                )
            })
            .collect()
    }

    /// Reads a recording and resolves the numbered updates against the plan the way the store
    /// does: by the item's number in the plan so far.
    fn resolved(parsed: &[Draft]) -> (Vec<PlanItem>, Vec<&Draft>) {
        let mut plan: Vec<PlanItem> = Vec::new();
        let mut rest = Vec::new();
        for d in parsed {
            match &d.target {
                None if d.kind == "plan" => plan = d.items.clone(),
                Some(Target::Number(n)) => {
                    if let Some(item) = plan.get(n - 1).cloned() {
                        plan[n - 1].status = d.status.unwrap_or(item.status);
                    }
                }
                _ => {}
            }
            rest.push(d);
        }
        (plan, rest)
    }

    #[test]
    fn i6_the_recorded_patch_turn_gives_a_plan_of_three_items_with_updates_and_a_done_step() {
        let mut reader = Reader::new();
        let mut steps: Vec<Draft> = Vec::new();
        let mut thinking = Vec::new();
        for (method, params, at) in recorded(PATCH) {
            let parsed = reader.notification(&method, &params, at);
            steps.extend(parsed.steps);
            thinking.extend(parsed.thinking);
        }
        let plans: Vec<_> = steps.iter().filter(|s| s.kind == "plan").collect();
        assert_eq!(plans.len(), 1);
        let first = plans[0];
        assert_eq!(first.source, "commentary");
        assert_eq!(first.provenance, Provenance::Claim);
        let texts: Vec<_> = first.items.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "Add `two` to `README.md` with `apply_patch`.",
                "Run `cat README.md`.",
                "Reply in one sentence."
            ]
        );
        let statuses: Vec<_> = first.items.iter().map(|i| i.status).collect();
        assert_eq!(statuses, ["in_progress", "pending", "pending"]);
        assert!(first.text.starts_with("There’s no built-in plan tool here"));
        // Step 1 is complete, step 2 is blocked: updates by number.
        let updates: Vec<_> = steps
            .iter()
            .filter_map(|s| match (&s.target, s.status) {
                (Some(Target::Number(n)), Some(status)) => Some((*n, status)),
                _ => None,
            })
            .collect();
        assert_eq!(updates, [(1, "completed"), (2, "blocked")]);
        let (plan, _) = resolved(&steps);
        let end: Vec<_> = plan.iter().map(|i| i.status).collect();
        assert_eq!(end, ["completed", "blocked", "pending"]);
        // The final answer is the done step; the other commentary is a claim of its own kind.
        let done = steps.iter().find(|s| s.kind == "done").expect("done");
        assert_eq!(done.source, "final");
        assert!(done.text.starts_with("I added `line two` to `README.md`"));
        let claim = steps
            .iter()
            .find(|s| s.source == "commentary" && s.kind == "next")
            .expect("a commentary claim");
        assert_eq!(claim.kind_by, KindBy::Lemon);
        // Reasoning is timing only.
        assert!(!thinking.is_empty());
        assert!(
            thinking
                .iter()
                .all(|t| t.tokens.is_none() && t.ms.is_some())
        );
        assert!(steps.iter().all(|s| s.source != "reasoning"));
    }

    #[test]
    fn the_same_notifications_read_twice_give_the_same_steps() {
        let run = || {
            let mut reader = Reader::new();
            recorded(PATCH)
                .into_iter()
                .flat_map(|(m, p, at)| reader.notification(&m, &p, at).steps)
                .collect::<Vec<_>>()
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn i11_plan_updates_give_a_plan_and_status_updates_and_reasoning_stays_a_fact() {
        let mut reader = Reader::new();
        let plan = |statuses: [&str; 3]| {
            json!({"threadId":"t","turnId":"u","explanation":"Three steps to land the change.",
                   "plan":[{"step":"Read the importer","status":statuses[0]},
                           {"step":"Fix parseDate","status":statuses[1]},
                           {"step":"Run the tests","status":statuses[2]}]})
        };
        let reasoning =
            |id: &str| json!({"item":{"type":"reasoning","id":id,"summary":[],"content":[]}});
        let mut steps = Vec::new();
        let mut thinking = Vec::new();
        let mut feed = |method: &str, params: Value, at: i64| {
            let parsed = reader.notification(method, &params, at);
            steps.extend(parsed.steps);
            thinking.extend(parsed.thinking);
        };
        feed("turn/started", json!({}), 0);
        feed(
            "turn/plan/updated",
            plan(["inProgress", "pending", "pending"]),
            100,
        );
        feed("item/started", reasoning("r1"), 200);
        feed("item/completed", reasoning("r1"), 1900);
        feed(
            "turn/plan/updated",
            plan(["completed", "inProgress", "pending"]),
            2000,
        );
        feed(
            "turn/plan/updated",
            plan(["completed", "completed", "inProgress"]),
            3000,
        );
        let shown: Vec<_> = steps
            .iter()
            .map(|s| (s.kind, s.text.as_str(), s.status))
            .collect();
        assert_eq!(
            shown,
            [
                ("plan", "Three steps to land the change.", None),
                (
                    "progress",
                    "Completed: Read the importer",
                    Some("completed")
                ),
                ("progress", "Started: Fix parseDate", Some("in_progress")),
                ("progress", "Completed: Fix parseDate", Some("completed")),
                ("progress", "Started: Run the tests", Some("in_progress")),
            ]
        );
        assert!(
            steps
                .iter()
                .all(|s| s.source == "codex-plan" && s.provenance == Provenance::Claim)
        );
        assert_eq!(steps[0].items[0].status, "in_progress");
        // The reasoning item had an empty summary: a fact with its timing, no step.
        assert_eq!(thinking.len(), 1);
        assert_eq!(thinking[0].ms, Some(1700));
        assert_eq!(thinking[0].text(), "Thinking 1.7 s");
        // A new turn's first plan is a plan step again.
        let mut more = Vec::new();
        more.extend(reader.notification("turn/started", &json!({}), 4000).steps);
        more.extend(
            reader
                .notification("turn/plan/updated", &plan(["pending"; 3]), 4100)
                .steps,
        );
        assert_eq!(more[0].kind, "plan");
    }

    #[test]
    fn a_reasoning_summary_a_version_starts_sending_becomes_a_claim_of_source_reasoning() {
        let mut reader = Reader::new();
        let parsed = reader.notification(
            "item/completed",
            &json!({"item":{"type":"reasoning","id":"r","summary":[{"text":"I think the date parsing is the problem here."}]}}),
            10,
        );
        assert_eq!(parsed.thinking.len(), 1);
        assert_eq!(parsed.steps.len(), 1);
        assert_eq!(parsed.steps[0].source, "reasoning");
        assert_eq!(parsed.steps[0].kind, "hypothesis");
    }

    #[test]
    fn the_bold_headings_of_a_reasoning_summary_are_sentences_without_asterisks() {
        let claim = |summary: Value| {
            let mut reader = Reader::new();
            let parsed = reader.notification(
                "item/completed",
                &json!({"item":{"type":"reasoning","id":"r","summary":summary}}),
                10,
            );
            assert_eq!(parsed.thinking.len(), 1);
            parsed
                .steps
                .first()
                .map(|s| (s.kind, s.text.clone()))
                .unwrap_or(("", String::new()))
        };
        // As gpt-6-luna sent them in a Run: one part per heading, or both in one part.
        let two = "Checking command behavior manually. Adding summary table coverage";
        assert_eq!(
            claim(json!([
                "**Checking command behavior manually**",
                "**Adding summary table coverage**"
            ])),
            ("progress", two.to_owned())
        );
        for joined in [
            "**Checking command behavior manually**\n\n**Adding summary table coverage**",
            "**Checking command behavior manually** **Adding summary table coverage**",
        ] {
            assert_eq!(
                claim(json!([{"type":"summary_text","text":joined}])),
                ("progress", two.to_owned())
            );
        }
        assert_eq!(
            claim(json!(["**Considering a test rerun**"])),
            ("progress", "Considering a test rerun".to_owned())
        );
        // A heading with a text under it: the heading, then the first sentence of the text.
        assert_eq!(
            claim(json!([
                "**Fixing the parser**\n\nI think it drops the last line. I will look."
            ])),
            (
                "hypothesis",
                "Fixing the parser. I think it drops the last line.".to_owned()
            )
        );
        // Bold words inside a sentence are not a heading, and neither is an empty pair.
        assert_eq!(
            claim(json!(["**Note** that the parser drops the last line."])),
            (
                "progress",
                "**Note** that the parser drops the last line.".to_owned()
            )
        );
        assert_eq!(claim(json!(["****"])), ("", String::new()));
    }

    #[test]
    fn a_plan_item_of_the_app_server_is_a_plan_step_with_its_list_lines() {
        let mut reader = Reader::new();
        let parsed = reader.notification(
            "item/completed",
            &json!({"item":{"type":"plan","id":"p","text":"Our approach to the dates:\n- Parse both formats\n- Add tests"}}),
            10,
        );
        assert_eq!(parsed.steps.len(), 1);
        let step = &parsed.steps[0];
        assert_eq!((step.kind, step.source.as_str()), ("plan", "codex-plan"));
        assert_eq!(step.items.len(), 2);
        // Its list is the step's items, so the line stands without the colon (section 9.3).
        assert_eq!(step.text, "Our approach to the dates");
    }

    #[test]
    fn the_rollout_gives_its_messages_once_with_their_phase_and_reasoning_timing() {
        let mut reader = Reader::new();
        let mut steps = Vec::new();
        let mut thinking = Vec::new();
        for line in ROLLOUT
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        {
            let parsed = reader.rollout_line(&line, 0);
            steps.extend(parsed.steps);
            thinking.extend(parsed.thinking);
        }
        // The recorded session's first commentary names its plan in prose and the final answers
        // each become `done`; none of them is stored twice.
        assert!(
            steps
                .iter()
                .any(|s| s.kind == "done" && s.source == "final")
        );
        let texts: Vec<_> = steps.iter().map(|s| s.text.clone()).collect();
        let mut unique = texts.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), texts.len(), "{texts:#?}");
        assert!(thinking.iter().all(|t| t.tokens.is_none()));
        assert!(steps.iter().all(|s| s.source != "reasoning"));
    }

    #[test]
    fn numbered_lines_and_status_words_parse_the_way_commentary_writes_them() {
        assert_eq!(
            item_of("**In progress** — Add `two`."),
            ("in_progress", "Add `two`.".to_owned())
        );
        assert_eq!(
            item_of("Pending — Run it."),
            ("pending", "Run it.".to_owned())
        );
        assert_eq!(
            item_of("Done: Write tests"),
            ("completed", "Write tests".to_owned())
        );
        assert_eq!(
            item_of("Completed - Ship"),
            ("completed", "Ship".to_owned())
        );
        assert_eq!(
            item_of("Blocked — Needs the key"),
            ("blocked", "Needs the key".to_owned())
        );
        // A word that only starts like a status is part of the text.
        assert_eq!(
            item_of("Donate the old files"),
            ("pending", "Donate the old files".to_owned())
        );
        assert_eq!(
            step_update("Step 1 is complete. I added it."),
            Some((1, "completed"))
        );
        assert_eq!(
            step_update("step 12 is Blocked because x"),
            Some((12, "blocked"))
        );
        assert_eq!(
            step_update("Step 3 is in progress now"),
            Some((3, "in_progress"))
        );
        assert_eq!(step_update("Step 3 is it"), None);
        assert_eq!(step_update("The step 3 is done"), None);
    }
}
