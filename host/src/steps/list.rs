//! The list an agent keeps of what it has to do, as its own tool changes it (docs/extension.md
//! section 9.2, docs/desktop.md section 8.7): Claude Code's `TodoWrite` or its task tools, Codex's
//! `update_plan`, Cursor's `TodoWrite`. Some calls give the whole list, others only the items that
//! are new or changed, by their IDs. What the list is after a call is told in steps: the whole of it,
//! or one for each item that is new or in another state.
use super::{Draft, KindBy, PlanItem, Provenance, plan, status_name};
use crate::coded::Coded;
use serde_json::{Value, json};

/// The state of an item: `None` once the agent took it off its list.
type State = Option<&'static str>;

/// What a call says of one item.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Said {
    /// What the agent knows the item by, empty where a call always gives the whole list.
    pub id: String,
    pub text: Option<String>,
    pub state: Option<State>,
}

impl Said {
    /// What `value` says, whose fields `id` and `text` hold the ID and the words of the item.
    pub fn of(value: &Value, id: &str, text: &str) -> Said {
        let state = value.get("status").and_then(Value::as_str);
        Said {
            id: id_of(&value[id]).unwrap_or_default(),
            text: value.get(text).and_then(Value::as_str).and_then(words),
            state: state.and_then(|name| match name {
                "deleted" | "cancelled" => Some(None),
                name => status_name(name).map(Some),
            }),
        }
    }

    /// What an array says of its items.
    pub fn all(values: &[Value], id: &str, text: &str) -> Vec<Said> {
        values.iter().map(|of| Said::of(of, id, text)).collect()
    }
}

/// An ID, which an agent writes as a text or as a number.
pub fn id_of(value: &Value) -> Option<String> {
    let id = match value {
        Value::String(id) => id.trim().trim_start_matches('#').to_owned(),
        Value::Number(id) => id.to_string(),
        _ => return None,
    };
    (!id.is_empty()).then_some(id)
}

fn words(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

#[derive(Debug, Clone, PartialEq)]
struct Entry {
    id: String,
    text: String,
    state: State,
    /// It belongs to a list that was finished when the person said something new.
    past: bool,
}

impl Entry {
    fn new(said: Said) -> Option<Entry> {
        Some(Entry {
            id: said.id,
            text: said.text?,
            state: said.state.unwrap_or(Some("pending")),
            past: false,
        })
    }

    fn take(&mut self, said: Said) {
        self.text = said.text.unwrap_or_else(|| std::mem::take(&mut self.text));
        self.state = said.state.unwrap_or(self.state);
    }
}

#[derive(Debug)]
pub struct List {
    /// The source of its steps (section 9.1).
    source: &'static str,
    entries: Vec<Entry>,
    /// The list as the steps told so far have it.
    told: Vec<PlanItem>,
    /// Nothing of it was told since the person said something: the next step has all of it.
    fresh: bool,
}

impl Default for List {
    fn default() -> List {
        List::of("todo")
    }
}

impl List {
    pub fn of(source: &'static str) -> List {
        List {
            source,
            entries: Vec::new(),
            told: Vec::new(),
            fresh: true,
        }
    }

    /// The person said something new. A list that is finished is over then: what the agent adds next
    /// begins another one. One with open items goes on.
    pub fn asked(&mut self) {
        self.fresh = true;
        let open = |of: &Entry| !of.past && of.state.is_some_and(|state| state != "completed");
        if !self.entries.iter().any(open) {
            for entry in &mut self.entries {
                entry.past = true;
            }
        }
    }

    /// The agent gave its whole list. `lead` is what it said about it.
    pub fn replace(&mut self, said: Vec<Said>, lead: &str, at: i64) -> Vec<Draft> {
        self.entries = said.into_iter().filter_map(Entry::new).collect();
        self.tell(lead, at)
    }

    /// The agent gave some items: those it had are changed, the others are new. Each one is on its
    /// list now, whatever list it was on.
    pub fn merge(&mut self, said: Vec<Said>, at: i64) -> Vec<Draft> {
        if said.is_empty() {
            return Vec::new();
        }
        for said in said {
            match self.entries.iter_mut().find(|entry| entry.id == said.id) {
                Some(entry) => {
                    entry.take(said);
                    entry.past = false;
                }
                None => self.entries.extend(Entry::new(said)),
            }
        }
        self.tell("", at)
    }

    /// The agent changed one item, when it did.
    pub fn change(&mut self, said: Said, at: i64) -> Vec<Draft> {
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.id == said.id) else {
            return Vec::new();
        };
        let before = entry.clone();
        entry.take(said);
        if *entry == before {
            return Vec::new();
        }
        entry.past &= entry.state.is_none();
        self.tell("", at)
    }

    fn items(&self) -> Vec<PlanItem> {
        self.entries
            .iter()
            .filter(|entry| !entry.past)
            .filter_map(|entry| Some(PlanItem::new(&*entry.text, entry.state?, self.source)))
            .collect()
    }

    /// The steps that say what the list is now.
    fn tell(&mut self, lead: &str, at: i64) -> Vec<Draft> {
        let now = self.items();
        // What the agent clears away of a finished list stays done.
        let finished = !self.told.is_empty() && self.told.iter().all(|i| i.status == "completed");
        if finished && now.iter().all(|item| self.told.contains(item))
            || now == self.told && (!self.fresh || now.is_empty())
        {
            return Vec::new();
        }
        let steps = if now.is_empty() {
            vec![empty(self.source, at)]
        } else if !self.fresh && goes_on(&self.told, &now) {
            let before = |place: usize| self.told.get(place).map(|item| item.status);
            now.iter()
                .enumerate()
                .filter(|(place, item)| before(*place) != Some(item.status))
                .map(|(_, item)| plan::item_update(item, self.source, at))
                .collect()
        } else {
            vec![plan::draft(lead, now.clone(), self.source, at)]
        };
        self.told = now;
        self.fresh = false;
        steps
    }
}

/// Whether the items of `before` stand in `now` in their order, at most with new ones behind them, so
/// that a step for each change says everything. Such a step names its item by its words: they have to be
/// those of one item only.
fn goes_on(before: &[PlanItem], now: &[PlanItem]) -> bool {
    let mut seen = std::collections::HashSet::new();
    before.len() <= now.len()
        && before.iter().zip(now).all(|(a, b)| a.text == b.text)
        && now.iter().all(|item| seen.insert(plan::key(&item.text)))
}

/// The step of a list that has no items any more.
fn empty(source: &str, at: i64) -> Draft {
    let text = "The to-do list is empty";
    let mut draft = Draft::new("plan", text, Provenance::Claim, source, at).by(KindBy::Lemon);
    draft.text_code = Some(Coded::new("steps.list.empty", json!({}), text));
    draft
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::steps::plan::PlanStep;

    fn said(id: &str, text: &str, status: &str) -> Said {
        Said::of(
            &json!({"id": id, "content": text, "status": status}),
            "id",
            "content",
        )
    }

    /// Follows a list as the store does, and says what each call told and what the list is then.
    #[derive(Default)]
    struct Map {
        list: List,
        steps: Vec<PlanStep>,
    }

    impl Map {
        fn told(&mut self, by: impl FnOnce(&mut List, i64) -> Vec<Draft>) -> Vec<String> {
            let at = 1 + self.steps.len() as i64;
            let drafts = by(&mut self.list, at);
            for draft in &drafts {
                self.steps.push(PlanStep {
                    id: at,
                    at,
                    kind: draft.kind.to_owned(),
                    items: draft.items.clone(),
                });
            }
            drafts.into_iter().map(|draft| draft.text).collect()
        }

        fn shows(&self) -> Vec<(String, &'static str)> {
            let items = plan::compute(&self.steps);
            items.into_iter().map(|i| (i.text, i.status)).collect()
        }
    }

    fn list(items: &[(&str, &'static str)]) -> Vec<(String, &'static str)> {
        items.iter().map(|(t, s)| ((*t).to_owned(), *s)).collect()
    }

    #[test]
    fn a_list_grows_item_by_item_and_each_change_is_a_step() {
        let mut map = Map::default();
        let read = map.told(|l, at| l.merge(vec![said("1", "Read", "pending")], at));
        assert_eq!(read, ["Read"]);
        let write = map.told(|l, at| l.merge(vec![said("2", "Write", "pending")], at));
        assert_eq!(write, ["Pending: Write"]);
        // Only what changed is named, and only by its ID.
        let both = map.told(|l, at| {
            l.merge(
                vec![said("1", "", "completed"), said("2", "", "in_progress")],
                at,
            )
        });
        assert_eq!(both, ["Completed: Read", "Started: Write"]);
        let same = map.told(|l, at| l.merge(vec![said("2", "", "in_progress")], at));
        assert!(same.is_empty(), "{same:?}");
        assert_eq!(
            map.shows(),
            list(&[("Read", "completed"), ("Write", "in_progress")])
        );
    }

    #[test]
    fn an_item_that_is_taken_off_or_renamed_gives_the_whole_list_again() {
        for gone in ["cancelled", "deleted"] {
            let mut map = Map::default();
            let all = ["Read", "Write", "Ship"];
            let first = (1..)
                .zip(all)
                .map(|(n, t): (i32, _)| said(&n.to_string(), t, "pending"));
            map.told(|l, at| l.merge(first.collect(), at));
            map.told(|l, at| l.change(said("1", "", "completed"), at));
            let off = map.told(|l, at| l.change(said("2", "", gone), at));
            assert_eq!(off, ["Read; Ship"]);
            assert_eq!(
                map.shows(),
                list(&[("Read", "completed"), ("Ship", "pending")])
            );
            map.told(|l, at| l.change(said("3", "Release", "in_progress"), at));
            assert_eq!(
                map.shows(),
                list(&[("Read", "completed"), ("Release", "in_progress")])
            );
        }
    }

    #[test]
    fn a_finished_list_is_over_at_the_next_instruction_and_an_open_one_goes_on() {
        let mut map = Map::default();
        map.told(|l, at| l.merge(vec![said("1", "Read", "completed")], at));
        map.told(|l, at| l.merge(vec![said("2", "Write", "in_progress")], at));
        map.list.asked();
        map.told(|l, at| l.merge(vec![said("3", "Ship", "pending")], at));
        let open = [
            ("Read", "completed"),
            ("Write", "in_progress"),
            ("Ship", "pending"),
        ];
        assert_eq!(map.shows(), list(&open));
        map.told(|l, at| {
            l.merge(
                vec![said("2", "", "completed"), said("3", "", "completed")],
                at,
            )
        });
        map.list.asked();
        // The next instruction has a list of its own. Until it comes the finished one stands.
        assert_eq!(map.shows().len(), 3);
        map.told(|l, at| l.merge(vec![said("4", "Tell", "pending")], at));
        assert_eq!(map.shows(), list(&[("Tell", "pending")]));
        // An agent that takes up an item of the older list has it on its list again.
        map.told(|l, at| l.change(said("2", "", "in_progress"), at));
        assert_eq!(
            map.shows(),
            list(&[("Write", "in_progress"), ("Tell", "pending")])
        );
    }

    #[test]
    fn an_agent_may_give_the_ids_of_a_finished_list_to_other_items() {
        let mut map = Map::default();
        let of = |texts: [&str; 3], status: &str| -> Vec<Said> {
            let one = |(n, text): (i32, &str)| said(&n.to_string(), text, status);
            (1..).zip(texts).map(one).collect()
        };
        map.told(|l, at| l.merge(of(["Wed", "Thu", "Read"], "pending"), at));
        map.told(|l, at| l.merge(of(["", "", ""], "completed"), at));
        map.list.asked();
        let next = of(["Fri", "Sat", "Sun"], "pending");
        map.told(|l, at| l.merge(next[..2].to_vec(), at));
        assert_eq!(map.shows(), list(&[("Fri", "pending"), ("Sat", "pending")]));
    }

    #[test]
    fn what_is_cleared_away_of_a_finished_list_stays_done() {
        for whole in [true, false] {
            let mut map = Map::default();
            map.told(|l, at| l.merge(vec![said("1", "Read", "pending")], at));
            map.told(|l, at| l.merge(vec![said("1", "", "completed")], at));
            let cleared = map.told(|l, at| match whole {
                true => l.replace(Vec::new(), "", at),
                false => l.change(said("1", "", "deleted"), at),
            });
            assert!(cleared.is_empty(), "{cleared:?}");
            assert_eq!(map.shows(), list(&[("Read", "completed")]));
            map.told(|l, at| l.merge(vec![said("2", "Write", "pending")], at));
            assert_eq!(map.shows(), list(&[("Write", "pending")]));
            // An open one that is given up leaves nothing to show.
            let given_up = map.told(|l, at| l.replace(Vec::new(), "", at));
            assert_eq!(given_up, ["The to-do list is empty"]);
            assert_eq!(map.shows(), []);
            assert!(map.told(|l, at| l.replace(Vec::new(), "", at)).is_empty());
        }
    }

    #[test]
    fn items_with_the_same_words_are_told_with_the_whole_list() {
        let mut map = Map::default();
        let of = |states: [&str; 4]| -> Vec<Said> {
            let texts = ["Fix A", "Run tests", "Fix B", "Run tests"];
            texts
                .into_iter()
                .zip(states)
                .map(|(t, s)| said("", t, s))
                .collect()
        };
        map.told(|l, at| {
            l.replace(
                of(["completed", "completed", "completed", "pending"]),
                "",
                at,
            )
        });
        let last = map.told(|l, at| l.replace(of(["completed"; 4]), "", at));
        assert_eq!(last, ["Fix A; Run tests; Fix B; Run tests"]);
        assert!(map.shows().iter().all(|(_, status)| *status == "completed"));
    }
}
