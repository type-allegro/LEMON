//! The session's plan (docs/extension.md section 9.1): the items of the newest plan step of any
//! source, with the status updates of the steps after it applied in time order.
use super::{Draft, PlanItem, Provenance, STATUSES, status_name, store};
use crate::coded::Coded;
use anyhow::Result;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

/// What the plan of a session is computed from: one step that has items.
#[derive(Debug, Clone)]
pub struct PlanStep {
    pub id: i64,
    pub at: i64,
    pub kind: String,
    pub items: Vec<PlanItem>,
}

/// The text of an item as plan items are compared: lower case, one space between words.
pub fn key(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// The plan of `steps` (any order): the items of the newest `plan` step with items, then the
/// items of each later step as status updates in time order. An update names its item by its
/// text. An item of a todo list that the plan does not hold is a new one and is added; one of
/// `report_step` is not: its call was answered that the plan holds no such item (section 10.2).
pub fn compute(steps: &[PlanStep]) -> Vec<PlanItem> {
    let mut ordered: Vec<&PlanStep> = steps.iter().filter(|s| !s.items.is_empty()).collect();
    ordered.sort_by_key(|s| (s.at, s.id));
    let Some(base) = ordered.iter().rposition(|s| s.kind == "plan") else {
        return Vec::new();
    };
    let mut plan = ordered[base].items.clone();
    for step in &ordered[base + 1..] {
        for update in &step.items {
            match plan.iter_mut().find(|i| key(&i.text) == key(&update.text)) {
                Some(item) => item.status = update.status,
                None if update.source == "report_step" => {}
                None => plan.push(update.clone()),
            }
        }
    }
    plan
}

pub fn items_of(value: &str) -> Vec<PlanItem> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(value) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            Some(PlanItem {
                text: item.get("text")?.as_str()?.to_owned(),
                status: status_name(item.get("status")?.as_str()?)?,
                source: item
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned(),
            })
        })
        .collect()
}

/// The plan of a session as its steps give it.
pub fn of_session(c: &Connection, session: i64) -> Result<Vec<PlanItem>> {
    let mut stmt = c.prepare_cached(
        "SELECT id, at, kind, items FROM steps WHERE session=?1 AND items<>'[]' ORDER BY at, id",
    )?;
    let mut rows = stmt.query([session])?;
    let mut steps = Vec::new();
    while let Some(r) = rows.next()? {
        let items: String = r.get(3)?;
        steps.push(PlanStep {
            id: r.get(0)?,
            at: r.get(1)?,
            kind: r.get(2)?,
            items: items_of(&items),
        });
    }
    Ok(compute(&steps))
}

/// Makes each plan of the session supersede the plan of the same source before it by time, whatever
/// the order they were stored in: a transcript read behind the hooks tells of an older plan last.
pub fn relink(c: &Connection, session: i64) -> Result<()> {
    let wrong = c
        .prepare_cached(
            "SELECT id, before FROM (
               SELECT id, supersedes, LAG(id) OVER (PARTITION BY source ORDER BY at, id) AS before
               FROM steps WHERE session=?1 AND kind='plan')
             WHERE supersedes IS NOT before",
        )?
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(i64, Option<i64>)>>>()?;
    for (id, before) in wrong {
        let seq = store::next_seq(c)?;
        c.prepare_cached("UPDATE steps SET supersedes=?2, seq=?3 WHERE id=?1")?
            .execute(params![id, before, seq])?;
    }
    Ok(())
}

/// Writes `sessions.plan` when the plan of the session changed. Returns whether it did.
pub fn refresh(c: &Connection, session: i64) -> Result<bool> {
    let plan = of_session(c, session)?;
    let wanted = Value::Array(plan.iter().map(PlanItem::json).collect());
    let stored: Option<String> = c
        .query_row("SELECT plan FROM sessions WHERE id=?1", [session], |r| {
            r.get(0)
        })
        .ok();
    let Some(stored) = stored else {
        return Ok(false);
    };
    if serde_json::from_str::<Value>(&stored).ok().as_ref() == Some(&wanted) {
        return Ok(false);
    }
    let seq = store::next_seq(c)?;
    c.execute(
        "UPDATE sessions SET plan=?2, seq=?3 WHERE id=?1",
        params![session, wanted.to_string(), seq],
    )?;
    Ok(true)
}

/// Refreshes the plan of every session that has a step with items stored or changed after
/// `mark`: the steps a plan is computed from.
pub fn refresh_since(c: &Connection, mark: i64) -> Result<()> {
    let workspaces: Vec<String> = {
        let mut stmt = c.prepare_cached("SELECT id FROM workspaces")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut sessions: Vec<i64> = Vec::new();
    for workspace in workspaces {
        let mut stmt = c.prepare_cached(
            "SELECT DISTINCT session FROM steps WHERE workspace=?1 AND seq>?2 AND items<>'[]'",
        )?;
        let rows = stmt.query_map(params![workspace, mark], |r| r.get(0))?;
        for session in rows {
            sessions.push(session?);
        }
    }
    for session in sessions {
        relink(c, session)?;
        refresh(c, session)?;
    }
    Ok(())
}

/// The words of a status in the English text of a step.
fn status_word(status: &str) -> &'static str {
    match status {
        "completed" => "Completed",
        "in_progress" => "Started",
        "blocked" => "Blocked",
        _ => "Pending",
    }
}

/// The step that tells a plan item changed its status (`progress`, with the item and its new
/// status), the way every source words it.
pub fn item_update(item: &PlanItem, source: &str, at: i64) -> Draft {
    let status = STATUSES
        .iter()
        .copied()
        .find(|s| *s == item.status)
        .unwrap_or("pending");
    let code = match status {
        "completed" => "steps.item.completed",
        "in_progress" => "steps.item.inProgress",
        "blocked" => "steps.item.blocked",
        _ => "steps.item.pending",
    };
    let text = format!("{}: {}", status_word(status), item.text);
    let mut draft = Draft::new("progress", text.clone(), Provenance::Claim, source, at)
        .with_status(Some(status))
        .with_items(vec![PlanItem::new(item.text.clone(), status, source)]);
    draft.text_code = Some(Coded::new(code, json!({"item": item.text}), text));
    draft
}

/// The items a plan text lists: its `- `, `* ` and `1. ` lines; the whole text as one item when
/// it has no list lines.
pub fn items_from_text(text: &str, source: &str) -> Vec<PlanItem> {
    let lines: Vec<String> = text
        .lines()
        .filter_map(|line| list_line(line.trim_start()))
        .collect();
    if lines.is_empty() {
        let whole = text.split_whitespace().collect::<Vec<_>>().join(" ");
        return if whole.is_empty() {
            Vec::new()
        } else {
            vec![PlanItem::new(
                super::classify::cut(&whole, 500),
                "pending",
                source,
            )]
        };
    }
    lines
        .into_iter()
        .map(|l| PlanItem::new(l, "pending", source))
        .collect()
}

/// The text of a list line (`- x`, `* x`, `1. x`, `2) x`), else `None`.
pub fn list_line(line: &str) -> Option<String> {
    let rest = if let Some(rest) = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")) {
        rest
    } else {
        let digits = line.chars().take_while(char::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        let after = &line[digits..];
        after
            .strip_prefix(". ")
            .or_else(|| after.strip_prefix(") "))?
    };
    // A task-list box (`- [ ] x`, `- [x] x`) is not part of the item.
    let rest = rest
        .strip_prefix("[ ] ")
        .or_else(|| rest.strip_prefix("[x] "))
        .or_else(|| rest.strip_prefix("[X] "))
        .unwrap_or(rest)
        .trim();
    (!rest.is_empty()).then(|| rest.to_owned())
}

/// What changed between two lists of the same plan.
pub struct Diff {
    /// The two lists name the same items in the same order.
    pub same_items: bool,
    /// The items of `next` whose status differs from the item of `prev` with the same text, or
    /// that `prev` does not have.
    pub changed: Vec<PlanItem>,
}

pub fn diff(prev: &[PlanItem], next: &[PlanItem]) -> Diff {
    let same_items = prev.len() == next.len()
        && prev
            .iter()
            .zip(next)
            .all(|(a, b)| key(&a.text) == key(&b.text));
    let changed = next
        .iter()
        .filter(|n| {
            prev.iter()
                .find(|p| key(&p.text) == key(&n.text))
                .is_none_or(|p| p.status != n.status)
        })
        .cloned()
        .collect();
    Diff {
        same_items,
        changed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(id: i64, at: i64, kind: &str, items: &[(&str, &'static str)]) -> PlanStep {
        PlanStep {
            id,
            at,
            kind: kind.to_owned(),
            items: items
                .iter()
                .map(|(t, s)| PlanItem::new(*t, s, "todo"))
                .collect(),
        }
    }

    #[test]
    fn the_newest_plan_wins_and_later_updates_apply_in_time_order() {
        let plan = compute(&[
            step(3, 30, "progress", &[("Add tests", "completed")]),
            step(
                1,
                10,
                "plan",
                &[("Read", "pending"), ("Add tests", "pending")],
            ),
            step(
                2,
                20,
                "plan",
                &[
                    ("Read", "pending"),
                    ("Add tests", "pending"),
                    ("Ship", "pending"),
                ],
            ),
            step(4, 40, "progress", &[("Add tests", "blocked")]),
            step(5, 50, "progress", &[("Extra", "in_progress")]),
        ]);
        let shown: Vec<_> = plan.iter().map(|i| (i.text.as_str(), i.status)).collect();
        assert_eq!(
            shown,
            [
                ("Read", "pending"),
                ("Add tests", "blocked"),
                ("Ship", "pending"),
                ("Extra", "in_progress")
            ]
        );
    }

    #[test]
    fn a_report_step_that_names_no_item_of_the_plan_adds_none() {
        let mut named = step(
            2,
            20,
            "progress",
            &[("read  STORAGE", "completed"), ("Run tests", "in_progress")],
        );
        for item in &mut named.items {
            item.source = "report_step".to_owned();
        }
        let plan = compute(&[
            step(
                1,
                10,
                "plan",
                &[("Read storage", "pending"), ("Run the tests", "pending")],
            ),
            named,
        ]);
        let shown: Vec<_> = plan.iter().map(|i| (i.text.as_str(), i.status)).collect();
        assert_eq!(
            shown,
            [("Read storage", "completed"), ("Run the tests", "pending")]
        );
    }

    #[test]
    fn updates_before_the_newest_plan_do_not_apply_to_it() {
        let plan = compute(&[
            step(1, 10, "progress", &[("Read", "completed")]),
            step(2, 20, "plan", &[("Read", "pending")]),
        ]);
        assert_eq!(plan[0].status, "pending");
    }

    #[test]
    fn list_lines_become_items_and_plain_text_one_item() {
        let items = items_from_text(
            "Plan:\n- read the code\n* [ ] write tests\n3. ship\ntext",
            "exit-plan",
        );
        let texts: Vec<_> = items.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(texts, ["read the code", "write tests", "ship"]);
        let one = items_from_text("Just do the thing carefully.", "exit-plan");
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].text, "Just do the thing carefully.");
    }

    #[test]
    fn a_diff_names_the_changed_statuses() {
        let a = [
            PlanItem::new("a", "pending", "todo"),
            PlanItem::new("b", "pending", "todo"),
        ];
        let b = [
            PlanItem::new("a", "completed", "todo"),
            PlanItem::new("b", "pending", "todo"),
        ];
        let d = diff(&a, &b);
        assert!(d.same_items);
        assert_eq!(d.changed.len(), 1);
        assert_eq!(d.changed[0].text, "a");
        assert!(!diff(&a, &b[..1]).same_items);
    }
}
