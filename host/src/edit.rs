//! Pure, revisioned edits. Validate both sides of each operation so a change
//! cannot accidentally hide corrupt input by replacing or deleting it.
use crate::domain::*;
use anyhow::{Context, Result, bail, ensure};
use std::collections::{HashMap, HashSet};

const MAX_ITEMS: usize = 50_000;
const MAX_RECORDS: usize = 32_000;
const MAX_CASES: usize = 4_000;
const MAX_INPUTS: usize = 100_000;
const TITLE: usize = 512;
const TEXT: usize = 16 * 1024;
const ITEM_TEXT: usize = 1024;

// Identifiers and field names can become object keys in the client and in
// generated checks. Display strings never serve as keys.
//
// A message never repeats what the client sent unless it is an ordinary ID, so
// that no text of a request comes back as a path or as control characters.
fn key(value: &str, what: &str) -> Result<()> {
    ensure!(
        valid_id(value) && !matches!(value, "__proto__" | "prototype" | "constructor"),
        "{what} must use only letters, digits, _ and -, at most 80 of them, and not be a reserved word"
    );
    Ok(())
}

fn text(value: &str, max: usize, what: &str) -> Result<()> {
    ensure!(
        value.len() <= max && !value.contains('\0'),
        "{what} must be at most {max} bytes and must not contain a NUL character"
    );
    Ok(())
}

/// An ID for a message: the ID when it is an ordinary one, else a plain phrase.
fn shown(id: &str) -> String {
    if valid_id(id) {
        id.to_owned()
    } else {
        "(not a valid ID)".to_owned()
    }
}

/// The sentence for an ID that names nothing.
fn missing(what: &str, id: &str) -> String {
    if valid_id(id) {
        format!("No {what} has the ID {id}. Choose one that exists")
    } else {
        format!("That is not the ID of a {what}")
    }
}

/// A title for a message, cut to a readable length.
fn clipped(title: &str) -> String {
    let head: String = title.chars().take(60).collect();
    if head.len() < title.len() {
        format!("{head}...")
    } else {
        head
    }
}

/// "case T01 uses", "cases T01 and T04 use", "cases T01, T02 and T03 use" and, past three,
/// "cases T01, T02, T03 and 2 more use".
fn who_uses(ids: &[&str]) -> String {
    match ids {
        [one] => format!("case {one} uses"),
        [a, b] => format!("cases {a} and {b} use"),
        [a, b, c] => format!("cases {a}, {b} and {c} use"),
        [a, b, c, rest @ ..] => format!("cases {a}, {b}, {c} and {} more use", rest.len()),
        [] => String::new(),
    }
}

// Bound the aggregate encoded size as well as individual collections and
// strings. Do not allocate a second copy of a potentially oversized input.
fn check_size(value: &impl serde::Serialize) -> Result<()> {
    struct Budget(usize);
    impl std::io::Write for Budget {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 = self
                .0
                .checked_sub(bytes.len())
                .ok_or(std::io::ErrorKind::FileTooLarge)?;
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    serde_json::to_writer(Budget(MAX_FRAME), value).context("Input exceeds the frame limit")
}

pub fn validate(b: &Blueprint) -> Result<()> {
    ensure!(b.schema == FORMAT, "Unsupported blueprint schema");
    ensure!(b.nodes.len() <= MAX_NODES, "Too many features");
    ensure!(b.edges.len() <= 4 * MAX_NODES, "Too many connections");
    ensure!(b.items.len() <= MAX_ITEMS, "Too many items");
    ensure!(b.records.len() <= MAX_RECORDS, "Too many records");
    ensure!(b.cases.len() <= MAX_CASES, "Too many checks");
    key(&b.id, "The project ID")?;
    text(&b.name, TITLE, "The project name")?;
    text(&b.goal, TEXT, "The project goal")?;
    let labels = &b.labels;
    for label in [
        &labels.bucket,
        &labels.key,
        &labels.variant,
        &labels.originals,
        &labels.groups,
    ] {
        text(label, TITLE, "A label")?;
    }

    let mut ids = HashSet::new();
    for (what, id) in b
        .nodes
        .iter()
        .map(|n| ("A feature ID", &n.id))
        .chain(b.edges.iter().map(|e| ("A connection ID", &e.id)))
        .chain(b.items.iter().map(|i| ("An item ID", &i.id)))
        .chain(b.cases.iter().map(|c| ("A check ID", &c.id)))
        .chain(b.records.iter().map(|r| ("A record ID", &r.id)))
    {
        key(id, what)?;
        ensure!(
            ids.insert(id),
            "The ID {id} is used more than once. Give each feature, connection, item, check and record its own ID"
        );
    }

    let mut nodes = HashMap::new();
    for (index, n) in b.nodes.iter().enumerate() {
        text(&n.title, TITLE, "A feature title")?;
        text(&n.detail, TEXT, "A feature detail")?;
        ensure!(
            n.x.is_finite() && n.y.is_finite(),
            "Feature {} needs a finite position",
            n.id
        );
        nodes.insert(n.id.as_str(), index);
    }
    let index = |id: &str, owner: &str| {
        nodes.get(id).copied().with_context(|| {
            format!(
                "{owner} names the feature {}, which does not exist. Choose an existing feature",
                shown(id)
            )
        })
    };
    let mut inlets = HashSet::new();
    let mut links = HashSet::new();
    let mut outgoing = vec![Vec::new(); b.nodes.len()];
    let mut incoming = vec![0; b.nodes.len()];
    for e in &b.edges {
        let owner = format!("Connection {}", e.id);
        let from = index(&e.from, &owner)?;
        let to = index(&e.to, &owner)?;
        let output = port(b.nodes[from].kind, &e.out, true).with_context(|| {
            format!(
                "Feature {} has no output port {}. Connect from a port that it has",
                e.from,
                shown(&e.out)
            )
        })?;
        ensure!(
            port(b.nodes[to].kind, &e.inlet, false) == Some(output),
            "Connection {} joins ports that do not fit: {} of {} cannot take what {} of {} sends",
            e.id,
            shown(&e.inlet),
            e.to,
            shown(&e.out),
            e.from
        );
        ensure!(
            inlets.insert((to, &e.inlet)),
            "Inlet {} of feature {} is already connected. Disconnect it first or use another inlet",
            shown(&e.inlet),
            e.to
        );
        ensure!(
            links.insert((from, to)),
            "Feature {} is already connected to feature {}",
            e.from,
            e.to
        );
        outgoing[from].push(to);
        incoming[to] += 1;
    }
    // Topological elimination covers disconnected components without recursion.
    let mut ready: Vec<_> = (0..b.nodes.len()).filter(|&i| incoming[i] == 0).collect();
    let mut visited = 0;
    while let Some(i) = ready.pop() {
        visited += 1;
        for &next in &outgoing[i] {
            incoming[next] -= 1;
            if incoming[next] == 0 {
                ready.push(next);
            }
        }
    }
    ensure!(
        visited == b.nodes.len(),
        "These connections form a cycle. Remove or reroute one of them"
    );

    let mut items = HashSet::new();
    for item in &b.items {
        let owner = format!("Item {}", item.id);
        ensure!(
            b.nodes[index(&item.source, &owner)?].kind == NodeKind::Source,
            "Item {} comes from feature {}, which is not a source. Use a source feature",
            item.id,
            item.source
        );
        for s in [&item.bucket, &item.key, &item.variant] {
            text(s, ITEM_TEXT, "An item field")?;
        }
        items.insert(&item.id);
    }
    let mut remaining = MAX_INPUTS;
    for c in &b.cases {
        let owner = format!("Check {}", c.id);
        let node = &b.nodes[index(&c.node, &owner)?];
        text(&c.title, TITLE, "A check title")?;
        text(&c.expected, TEXT, "A check's expected value")?;
        if c.assertion != Assertion::Value {
            ensure!(
                node.kind == NodeKind::Resolver,
                "Check {} counts groups, so it must belong to a grouping feature, and {} is not one",
                c.id,
                c.node
            );
        }
        if c.assertion == Assertion::Value || !c.field.is_empty() {
            key(&c.field, "A check field")?;
        }
        // A known item on a disconnected source is a failing check, not a
        // dangling reference. Wiring is evaluated by the policy engine.
        remaining = remaining
            .checked_sub(c.inputs.len())
            .context("The checks together list too many items")?;
        let mut seen = HashSet::new();
        for input in &c.inputs {
            ensure!(
                items.contains(input),
                "Check {} lists the item {}, which does not exist. Remove it or add the item first",
                c.id,
                shown(input)
            );
            ensure!(
                seen.insert(input),
                "Check {} lists the item {input} twice. List each item once",
                c.id
            );
        }
    }

    // The vector is chronological. Each successor must point to precisely
    // the previous record for the same address, ruling out forks and cycles.
    let mut latest = HashMap::new();
    for r in &b.records {
        let node = &b.nodes[index(&r.node, &format!("Record {}", r.id))?];
        key(&r.field, "A field name")?;
        text(&r.value, TEXT, "A value")?;
        text(&r.reason, TEXT, "A reason")?;
        let previous: Option<&Record> = latest.insert((&r.node, &r.field), r);
        ensure!(
            r.supersedes.as_ref() == previous.map(|p| &p.id),
            "The records of feature {} and field {} are out of order",
            r.node,
            r.field
        );
        if previous.is_some_and(|p| p.kind == Kind::Guard) {
            ensure!(
                r.kind == Kind::Guard,
                "Field {} of feature {} is a guard, so only another guard can replace it",
                r.field,
                r.node
            );
        }
        match (r.kind, r.origin) {
            (Kind::Assumption, Origin::Agent)
            | (Kind::Decision | Kind::Guard, Origin::Direct | Origin::Instruction) => {}
            (Kind::Decision, Origin::Confirmed) if previous.is_some() => {}
            // The first record of a field the engine already has a default for: confirming
            // the partition of a resolver supersedes nothing.
            (Kind::Decision, Origin::Confirmed) if b.default_value(&r.node, &r.field).is_some() => {
            }
            _ => bail!("Record {} has an origin that does not fit its kind", r.id),
        }
        if node.kind == NodeKind::Resolver && r.field == "partition" {
            ensure!(
                matches!(r.value.as_str(), "key" | "bucket+key"),
                "The grouping policy of feature {} must be key or bucket+key",
                r.node
            );
        }
    }
    check_size(b)
}

fn revise(b: &Blueprint, change: impl FnOnce(&mut Blueprint) -> Result<()>) -> Result<Blueprint> {
    validate(b)?;
    let mut next = b.clone();
    next.revision = b.revision.checked_add(1).context("Revision overflow")?;
    change(&mut next)?;
    validate(&next)?;
    Ok(next)
}

fn remove<T>(rows: &mut Vec<T>, what: &str, id: &str, matches: impl Fn(&T) -> bool) -> Result<()> {
    let index = rows
        .iter()
        .position(matches)
        .with_context(|| missing(what, id))?;
    rows.remove(index);
    Ok(())
}

fn put<T: Clone>(rows: &mut Vec<T>, row: &T, id: impl Fn(&T) -> &str) {
    if let Some(existing) = rows.iter_mut().find(|r| id(r) == id(row)) {
        existing.clone_from(row);
    } else {
        rows.push(row.clone());
    }
}

/// The next ID of a kind: one more than the highest number among the records of that kind.
fn next_key(records: &[Record], prefix: &str) -> String {
    let top = records
        .iter()
        .filter_map(|r| r.id.strip_prefix(prefix))
        .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        .filter_map(|n| n.parse::<u64>().ok())
        .max()
        .unwrap_or(0);
    format!("{prefix}{:02}", top.saturating_add(1))
}

fn append_record(b: &mut Blueprint, p: Proposal, kind: Kind, origin: Origin) -> Result<()> {
    let prior = b.current(&p.node, &p.field);
    let mut first = false;
    if origin == Origin::Confirmed {
        if let Some(prior) = prior {
            ensure!(
                prior.kind != Kind::Guard,
                "Field {} of feature {} is a guard. A guard cannot be approved",
                p.field,
                p.node
            );
        } else {
            let default = b.default_value(&p.node, &p.field).with_context(|| {
                format!(
                    "Feature {} has no field {} to approve. Propose a value for an existing field",
                    shown(&p.node),
                    shown(&p.field)
                )
            })?;
            ensure!(p.value != default, "Proposal does not change the field");
            first = true;
        }
    }
    let supersedes = prior.map(|r| r.id.clone());
    let prefix = match kind {
        Kind::Decision => "D",
        Kind::Guard => "G",
        Kind::Assumption => "A",
    };
    let mut key = match prior {
        Some(r) => record_key(r, kind, &b.records),
        None if first => next_key(&b.records, prefix),
        None => id("record"),
    };
    // record_key only looks at records, but an ID is unique across features,
    // connections, items, checks and records. A derived ID that another kind
    // of object already owns must not make a valid edit fail.
    while owned(b, &key) {
        key = id(prefix);
    }
    b.records.push(Record {
        id: key,
        node: p.node,
        field: p.field,
        value: p.value,
        kind,
        origin,
        reason: p.reason,
        supersedes,
    });
    Ok(())
}

fn owned(b: &Blueprint, key: &str) -> bool {
    b.nodes.iter().any(|x| x.id == key)
        || b.edges.iter().any(|x| x.id == key)
        || b.items.iter().any(|x| x.id == key)
        || b.cases.iter().any(|x| x.id == key)
        || b.records.iter().any(|x| x.id == key)
}

pub fn approve(b: &Blueprint, p: &Proposal) -> Result<Blueprint> {
    check_size(p)?;
    revise(b, |next| {
        append_record(next, p.clone(), Kind::Decision, Origin::Confirmed)
    })
}

pub fn apply(b: &Blueprint, e: &Edit, instruction: bool) -> Result<Blueprint> {
    check_size(e)?;
    revise(b, |next| {
        match e {
            Edit::Project { name, goal } => {
                next.name.clone_from(name);
                next.goal.clone_from(goal);
            }
            Edit::AddNode { node } => next.nodes.push(node.clone()),
            Edit::Rename { id, title, detail } => {
                let n = next
                    .nodes
                    .iter_mut()
                    .find(|n| n.id == *id)
                    .with_context(|| missing("feature", id))?;
                n.title.clone_from(title);
                n.detail.clone_from(detail);
            }
            Edit::RemoveNode { id } => {
                // A check of another feature that lists one of this source's
                // items would lose its input. Say which ones, and remove nothing.
                let title = next
                    .nodes
                    .iter()
                    .find(|n| n.id == *id)
                    .map(|n| clipped(&n.title));
                if let Some(title) = title {
                    let own: HashSet<&str> = next
                        .items
                        .iter()
                        .filter(|i| i.source == *id)
                        .map(|i| i.id.as_str())
                        .collect();
                    let users: Vec<&str> = next
                        .cases
                        .iter()
                        .filter(|c| {
                            c.node != *id && c.inputs.iter().any(|i| own.contains(i.as_str()))
                        })
                        .map(|c| c.id.as_str())
                        .collect();
                    ensure!(
                        users.is_empty(),
                        "{title} cannot be removed: {} its items.",
                        who_uses(&users)
                    );
                }
                remove(&mut next.nodes, "feature", id, |n| n.id == *id)?;
                next.edges.retain(|e| e.from != *id && e.to != *id);
                next.records.retain(|r| r.node != *id);
                next.cases.retain(|c| c.node != *id);
                // Validation refuses removal if a surviving check names an
                // item from this source. Never silently broaden its inputs.
                next.items.retain(|i| i.source != *id);
            }
            Edit::Move { positions } => {
                ensure!(
                    !positions.is_empty() && positions.len() <= MAX_NODES,
                    "A move needs between 1 and {MAX_NODES} features"
                );
                let mut updates: HashMap<_, _> = positions.iter().map(|p| (&p.id, p)).collect();
                ensure!(
                    updates.len() == positions.len(),
                    "A move names the same feature twice. Name each feature once"
                );
                for n in &mut next.nodes {
                    if let Some(p) = updates.remove(&n.id) {
                        (n.x, n.y) = (p.x, p.y);
                    }
                }
                if let Some(unknown) = updates.keys().min() {
                    bail!("{}", missing("feature", unknown));
                }
            }
            Edit::Fold { ids, folded } => {
                ensure!(
                    !ids.is_empty() && ids.len() <= MAX_NODES,
                    "A fold needs between 1 and {MAX_NODES} features"
                );
                let mut targets: HashSet<_> = ids.iter().collect();
                ensure!(
                    targets.len() == ids.len(),
                    "A fold names the same feature twice. Name each feature once"
                );
                for n in &mut next.nodes {
                    if targets.remove(&n.id) {
                        n.folded = *folded;
                    }
                }
                if let Some(unknown) = targets.into_iter().min() {
                    bail!("{}", missing("feature", unknown));
                }
            }
            Edit::Connect { edge } => next.edges.push(edge.clone()),
            Edit::Disconnect { id } => remove(&mut next.edges, "connection", id, |e| e.id == *id)?,
            Edit::SetValue {
                node,
                field,
                value,
                kind,
                reason,
            } => {
                let origin = if *kind == Kind::Assumption {
                    Origin::Agent
                } else if instruction {
                    Origin::Instruction
                } else {
                    Origin::Direct
                };
                let proposal = Proposal {
                    node: node.clone(),
                    field: field.clone(),
                    value: value.clone(),
                    reason: reason.clone(),
                };
                append_record(next, proposal, *kind, origin)?;
            }
            Edit::PutCase { case } => {
                ensure!(
                    case.inputs.len() <= b.items.len(),
                    "Check {} lists more items than the project has",
                    shown(&case.id)
                );
                put(&mut next.cases, case, |c| &c.id);
            }
            Edit::RemoveCase { id } => remove(&mut next.cases, "check", id, |c| c.id == *id)?,
            Edit::PutItem { item } => put(&mut next.items, item, |i| &i.id),
            Edit::RemoveItem { id } => {
                let users: Vec<&str> = next
                    .cases
                    .iter()
                    .filter(|c| c.inputs.iter().any(|i| i == id))
                    .map(|c| c.id.as_str())
                    .collect();
                ensure!(
                    users.is_empty() || !next.items.iter().any(|i| i.id == *id),
                    "Item {} cannot be removed: {} it.",
                    shown(id),
                    who_uses(&users)
                );
                remove(&mut next.items, "item", id, |i| i.id == *id)?;
            }
        }
        Ok(())
    })
}

fn undo_field<T: PartialEq + Clone>(live: &mut T, before: &T, after: &T) -> Result<()> {
    if before != after {
        ensure!(live == after, "A later edit changed the same field");
        live.clone_from(before);
    }
    Ok(())
}

/// Match rows by immutable ID, not by vector index. Only changed rows need
/// to still exist. Reinsert deletions next to their surviving predecessors
/// so independent inserts keep their order and an immediate undo is exact.
fn undo_rows<T: PartialEq + Clone>(
    live: &mut Vec<T>,
    before: &[T],
    after: &[T],
    id: impl Fn(&T) -> &str,
    undo: impl Fn(&mut T, &T, &T) -> Result<()>,
) -> Result<()> {
    if before == after {
        return Ok(());
    }
    let old: HashMap<_, _> = before.iter().map(|row| (id(row), row)).collect();
    let mut new: HashMap<_, _> = after.iter().map(|row| (id(row), row)).collect();
    ensure!(
        before
            .iter()
            .map(&id)
            .filter(|k| new.contains_key(k))
            .eq(after.iter().map(&id).filter(|k| old.contains_key(k))),
        "History reordered existing objects"
    );
    let positions: HashMap<_, _> = live
        .iter()
        .enumerate()
        .map(|(i, row)| (id(row), i))
        .collect();
    let mut restore: HashMap<usize, Vec<T>> = HashMap::new();
    let mut at = 0;
    for row in before {
        let pos = positions.get(id(row));
        if !new.contains_key(id(row)) {
            ensure!(pos.is_none(), "A deleted ID has been reused");
            restore.entry(at).or_default().push(row.clone());
        } else if let Some(i) = pos {
            at = i + 1;
        }
    }

    let rows = std::mem::take(live);
    *live = restore.remove(&0).unwrap_or_default();
    for (index, mut row) in rows.into_iter().enumerate() {
        if let Some(post) = new.remove(id(&row)) {
            match old.get(id(&row)) {
                None => {
                    ensure!(&row == post, "A later edit changed an added object");
                    continue;
                }
                Some(&prev) if prev != post => undo(&mut row, prev, post)?,
                _ => {}
            }
        }
        live.push(row);
        if let Some(restored) = restore.remove(&(index + 1)) {
            live.extend(restored);
        }
    }
    ensure!(
        new.iter().all(|(key, row)| old.get(key) == Some(row)),
        "A later edit removed a changed object"
    );
    Ok(())
}

fn immutable<T>(_: &mut T, _: &T, _: &T) -> Result<()> {
    bail!("History rewrote an immutable object")
}

pub fn revert(b: &Blueprint, history: &History) -> Result<Blueprint> {
    let (before, after) = (&history.before, &history.after);
    key(&history.id, "A change ID")?;
    text(&history.summary, TEXT, "A change summary")?;
    text(&history.via, TITLE, "A change origin")?;
    ensure!(
        b.id == before.id && b.id == after.id,
        "History belongs to a different project"
    );
    ensure!(
        before.revision.checked_add(1) == Some(after.revision)
            && (b.revision > after.revision || b == after),
        "History revision mismatch"
    );
    validate(before)?;
    validate(after)?;
    ensure!(
        before.labels == after.labels,
        "History changed immutable labels"
    );
    revise(b, |next| {
        undo_field(&mut next.name, &before.name, &after.name)?;
        undo_field(&mut next.goal, &before.goal, &after.goal)?;
        undo_rows(
            &mut next.nodes,
            &before.nodes,
            &after.nodes,
            |n| &n.id,
            |n, a, z| {
                ensure!(n.kind == z.kind && z.kind == a.kind, "Feature kind changed");
                undo_field(&mut n.title, &a.title, &z.title)?;
                undo_field(&mut n.detail, &a.detail, &z.detail)?;
                undo_field(&mut n.x, &a.x, &z.x)?;
                undo_field(&mut n.y, &a.y, &z.y)?;
                undo_field(&mut n.folded, &a.folded, &z.folded)
            },
        )?;
        undo_rows(
            &mut next.edges,
            &before.edges,
            &after.edges,
            |e| &e.id,
            immutable,
        )?;
        undo_rows(
            &mut next.items,
            &before.items,
            &after.items,
            |i| &i.id,
            |i, a, z| {
                undo_field(&mut i.source, &a.source, &z.source)?;
                undo_field(&mut i.bucket, &a.bucket, &z.bucket)?;
                undo_field(&mut i.key, &a.key, &z.key)?;
                undo_field(&mut i.variant, &a.variant, &z.variant)
            },
        )?;
        undo_rows(
            &mut next.cases,
            &before.cases,
            &after.cases,
            |c| &c.id,
            |c, a, z| {
                undo_field(&mut c.node, &a.node, &z.node)?;
                undo_field(&mut c.title, &a.title, &z.title)?;
                undo_field(&mut c.inputs, &a.inputs, &z.inputs)?;
                undo_field(&mut c.assertion, &a.assertion, &z.assertion)?;
                undo_field(&mut c.field, &a.field, &z.field)?;
                undo_field(&mut c.expected, &a.expected, &z.expected)
            },
        )?;
        // Removing an approved successor reactivates its exact predecessor.
        // The final validation also catches any later records, wires or
        // checks which depend on objects being removed by this inverse.
        undo_rows(
            &mut next.records,
            &before.records,
            &after.records,
            |r| &r.id,
            immutable,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{blank, frame_lab, inventory};
    use proptest::prelude::*;

    fn history(before: &Blueprint, after: &Blueprint) -> History {
        History {
            id: "change-1".into(),
            summary: "Test edit".into(),
            via: "user".into(),
            at: 1,
            before: before.clone(),
            after: after.clone(),
        }
    }

    fn rule(field: &str, value: &str, kind: Kind) -> Edit {
        Edit::SetValue {
            node: "pair".into(),
            field: field.into(),
            value: value.into(),
            kind,
            reason: "User input".into(),
        }
    }

    fn rule_for(node: &str, field: &str, value: &str) -> Edit {
        Edit::SetValue {
            node: node.into(),
            field: field.into(),
            value: value.into(),
            kind: Kind::Decision,
            reason: "User input".into(),
        }
    }

    fn feature(id: &str) -> Edit {
        Edit::AddNode {
            node: Node {
                id: id.into(),
                title: "Same display name".into(),
                detail: String::new(),
                kind: NodeKind::Feature,
                x: 0.0,
                y: 0.0,
                folded: false,
            },
        }
    }

    fn connect(from: &str, out: &str, to: &str, inlet: &str) -> Edit {
        Edit::Connect {
            edge: Edge {
                id: id("edge"),
                from: from.into(),
                out: out.into(),
                to: to.into(),
                inlet: inlet.into(),
            },
        }
    }

    fn round_trip(b: &Blueprint, e: Edit) -> Blueprint {
        let after = apply(b, &e, false).unwrap();
        assert_eq!(after.revision, b.revision + 1);
        let undone = revert(&after, &history(b, &after)).unwrap();
        let mut expected = b.clone();
        expected.revision += 2;
        assert_eq!(undone, expected);
        after
    }

    #[test]
    fn samples_and_incomplete_graphs_are_valid() {
        for b in [blank("New", ""), frame_lab(), inventory()] {
            validate(&b).unwrap();
        }
        let b = frame_lab();
        let partial = round_trip(&b, Edit::Disconnect { id: "ea".into() });
        assert_eq!(partial.cases, b.cases);
        assert_eq!(partial.items, b.items);
        assert!(
            apply(
                &partial,
                &Edit::RemoveNode {
                    id: "reader-A".into()
                },
                false
            )
            .is_err()
        );
        let removed = round_trip(&b, Edit::RemoveNode { id: "pair".into() });
        assert!(removed.edges.is_empty() && removed.cases.is_empty());
        assert_eq!(removed.items, b.items);
        assert_eq!(removed.records.len(), 3);
        round_trip(
            &b,
            Edit::Project {
                name: "Revised".into(),
                goal: "New goal".into(),
            },
        );
    }

    #[test]
    fn rename_move_and_fold_keep_identity_and_can_be_undone_separately() {
        let b = frame_lab();
        let renamed = round_trip(
            &b,
            Edit::Rename {
                id: "pair".into(),
                title: "Organize".into(),
                detail: "New detail".into(),
            },
        );
        assert_eq!(renamed.node("pair").unwrap().title, "Organize");
        assert_eq!(renamed.records, b.records);
        assert_eq!(renamed.edges, b.edges);
        let pos = |id: &str, x| Position {
            id: id.into(),
            x,
            y: 23.0,
        };
        let moved = round_trip(
            &renamed,
            Edit::Move {
                positions: vec![pos("pair", -7.5)],
            },
        );
        let multi = round_trip(
            &moved,
            Edit::Move {
                positions: vec![pos("pair", 54.0), pos("gallery", 102.0)],
            },
        );
        let folded = round_trip(
            &multi,
            Edit::Fold {
                ids: vec!["pair".into(), "check".into()],
                folded: true,
            },
        );
        assert_eq!(folded.fingerprint(), renamed.fingerprint());
        assert!(folded.node("check").unwrap().folded);
        assert_eq!(folded.node("gallery").unwrap().x, 102.0);
        let undone = revert(&folded, &history(&b, &renamed)).unwrap();
        assert_eq!(undone.fingerprint(), b.fingerprint());
        assert!(undone.node("pair").unwrap().folded);
        assert_eq!(undone.node("pair").unwrap().x, 54.0);
        assert!(revert(&folded, &history(&renamed, &moved)).is_err());
        for positions in [
            vec![],
            vec![pos("pair", f64::INFINITY)],
            vec![pos("pair", f64::NAN)],
            vec![pos("pair", 1.0), pos("pair", 2.0)],
            vec![pos("pair", 2.0), pos("gone", 1.0)],
        ] {
            assert!(apply(&b, &Edit::Move { positions }, false).is_err());
        }
    }

    #[test]
    fn bad_connections_do_not_displace_old_edges_or_hide_cycles() {
        let b = frame_lab();
        let edges = b.edges.clone();
        for invalid in [
            connect("pair", "groups", "check", "issues"),
            connect("reader-A", "items", "pair", "in2"),
            connect("reader-B", "items", "pair", "in0"),
            connect("reader-B", "items", "pair", "in4"),
            connect("reader-B", "unknown", "pair", "unknown"),
            connect("absent", "items", "pair", "in3"),
        ] {
            assert!(apply(&b, &invalid, false).is_err());
            assert_eq!(b.edges, edges);
        }
        let second = Node {
            id: "second".into(),
            ..b.node("pair").unwrap().clone()
        };
        let b = round_trip(&b, Edit::AddNode { node: second });
        let b = round_trip(&b, connect("reader-A", "items", "second", "in3"));
        let b = round_trip(&b, connect("reader-B", "items", "second", "in1"));
        assert!(apply(&b, &connect("second", "groups", "gallery", "groups"), false).is_err());
        let mut chain = b;
        for name in ["one", "two", "three"] {
            chain = round_trip(&chain, feature(name));
        }
        let link = |a, z| connect(a, "value", z, "value");
        let chain = round_trip(&chain, link("one", "two"));
        let chain = round_trip(&chain, link("two", "three"));
        assert!(apply(&chain, &link("three", "one"), false).is_err());
        assert!(apply(&chain, &link("one", "one"), false).is_err());
    }

    #[test]
    fn put_replace_and_remove_items_and_cases_require_sound_references() {
        let b = frame_lab();
        let item = Item {
            id: "extra".into(),
            key: "New".into(),
            ..b.items[0].clone()
        };
        let with_item = round_trip(&b, Edit::PutItem { item: item.clone() });
        let case = Case {
            id: "example".into(),
            inputs: vec![item.id.clone()],
            ..b.cases[0].clone()
        };
        let with_case = round_trip(&with_item, Edit::PutCase { case: case.clone() });
        assert!(revert(&with_case, &history(&b, &with_item)).is_err());
        let remove = Edit::RemoveItem {
            id: item.id.clone(),
        };
        assert!(apply(&with_case, &remove, false).is_err());
        let changed = round_trip(
            &with_case,
            Edit::PutItem {
                item: Item {
                    bucket: "Edited".into(),
                    ..item
                },
            },
        );
        let changed = round_trip(
            &changed,
            Edit::PutCase {
                case: Case {
                    expected: "2".into(),
                    ..case.clone()
                },
            },
        );
        assert_eq!(changed.cases.len(), b.cases.len() + 1);
        assert_eq!(changed.items.len(), b.items.len() + 1);
        let without_case = round_trip(&changed, Edit::RemoveCase { id: case.id });
        let without_item = round_trip(&without_case, remove);
        assert_eq!(without_item.fingerprint(), b.fingerprint());
    }

    #[test]
    fn reverting_deletions_preserves_later_additions_but_refuses_slot_and_id_reuse() {
        let b = frame_lab();
        let partial = round_trip(&b, Edit::Disconnect { id: "ea".into() });
        let change = history(&b, &partial);
        let source = Node {
            id: "extra".into(),
            ..b.node("reader-A").unwrap().clone()
        };
        let extended = round_trip(
            &partial,
            Edit::AddNode {
                node: source.clone(),
            },
        );
        let independent = round_trip(&extended, connect("extra", "items", "pair", "in2"));
        let restored = revert(&independent, &change).unwrap();
        assert_eq!(restored.nodes.last(), Some(&source));
        assert!(restored.edges.starts_with(&b.edges));
        assert_eq!(restored.edges.last(), independent.edges.last());
        let occupied = round_trip(&extended, connect("extra", "items", "pair", "in0"));
        assert!(revert(&occupied, &change).is_err());
        let reconnected = round_trip(
            &partial,
            Edit::Connect {
                edge: b.edges[0].clone(),
            },
        );
        assert!(revert(&reconnected, &change).is_err());
    }

    #[test]
    fn a_new_feature_can_have_a_named_value_check_in_a_blank_project() {
        let b = round_trip(&blank("Empty", ""), feature("custom"));
        let b = round_trip(
            &b,
            Edit::SetValue {
                node: "custom".into(),
                field: "mode".into(),
                value: "manual".into(),
                kind: Kind::Decision,
                reason: "Local setting".into(),
            },
        );
        let case = Case {
            id: "check-mode".into(),
            node: "custom".into(),
            title: "Mode".into(),
            inputs: vec![],
            assertion: Assertion::Value,
            field: "mode".into(),
            expected: "manual".into(),
        };
        let checked = round_trip(&b, Edit::PutCase { case: case.clone() });
        assert_eq!(
            checked.value(&case.node, &case.field),
            Some(case.expected.as_str())
        );
        let invalid = Case {
            field: String::new(),
            ..case
        };
        assert!(apply(&b, &Edit::PutCase { case: invalid }, false).is_err());
    }

    #[test]
    fn direct_and_instruction_writes_share_an_address_and_respect_guards() {
        let b = frame_lab();
        let edit = rule("preview", "RAW", Kind::Decision);
        let direct = apply(&b, &edit, false).unwrap();
        let instructed = apply(&b, &edit, true).unwrap();
        let direct_record = direct.current("pair", "preview").unwrap();
        let instructed_record = instructed.current("pair", "preview").unwrap();
        assert_eq!(direct_record.origin, Origin::Direct);
        assert_eq!(instructed_record.origin, Origin::Instruction);
        assert_eq!(direct_record.supersedes.as_deref(), Some("A07"));
        assert_eq!(direct_record.supersedes, instructed_record.supersedes);
        assert_eq!(direct_record.value, instructed_record.value);
        let next = apply(&direct, &edit, true).unwrap();
        assert_eq!(
            next.records.last().unwrap().supersedes.as_ref(),
            Some(&direct_record.id)
        );
        let hypothesis = round_trip(&b, rule("new", "unconfirmed", Kind::Assumption));
        assert_eq!(hypothesis.records.last().unwrap().origin, Origin::Agent);
        let limit = round_trip(&b, rule("new", "limited", Kind::Guard));
        assert_eq!(limit.records.last().unwrap().origin, Origin::Direct);
        for kind in [Kind::Assumption, Kind::Decision] {
            assert!(apply(&b, &rule("scope", "changed", kind), true).is_err());
        }
    }

    #[test]
    fn approval_and_selective_inverse_only_affect_the_reviewed_field() {
        let b = frame_lab();
        let p = proposal_for(&b, "pair").unwrap();
        for field in ["scope", "missing"] {
            assert!(
                approve(
                    &b,
                    &Proposal {
                        field: field.into(),
                        ..p.clone()
                    }
                )
                .is_err()
            );
        }
        let approved = approve(&b, &p).unwrap();
        assert_eq!(approved.revision, b.revision + 1);
        assert_eq!(&approved.records[..b.records.len()], b.records.as_slice());
        let d = approved.current("pair", "partition").unwrap();
        assert_eq!(d.id, "D04");
        assert_eq!(d.supersedes.as_deref(), Some("A04"));
        assert_eq!(d.origin, Origin::Confirmed);
        assert_eq!(d.kind, Kind::Decision);
        assert_eq!(d.reason, p.reason);
        assert_eq!(
            approved.current("pair", "preview"),
            b.current("pair", "preview")
        );
        assert_eq!(approved.value("pair", "preview"), Some("JPG"));
        assert_eq!(approved.active().count(), b.active().count());
        let change = history(&b, &approved);
        let later = apply(&approved, &rule("preview", "RAW", Kind::Decision), true).unwrap();
        let undone = revert(&later, &change).unwrap();
        assert_eq!(undone.revision, later.revision + 1);
        assert_eq!(
            undone.current("pair", "partition"),
            b.current("pair", "partition")
        );
        assert_eq!(
            undone.current("pair", "preview"),
            later.current("pair", "preview")
        );
        assert_eq!(change.after, approved);
        assert!(revert(&undone, &change).is_err());
        let dependent = apply(&later, &rule("partition", "key", Kind::Decision), false).unwrap();
        assert!(revert(&dependent, &change).is_err());
        assert!(revert(&b, &change).is_err());
        assert!(revert(&inventory(), &change).is_err());
    }

    #[test]
    fn approving_the_partition_of_a_resolver_without_a_record_appends_its_first_record() {
        let b = crate::policy::shelf();
        let p = Proposal {
            node: "tidy".into(),
            field: "partition".into(),
            value: "bucket+key".into(),
            reason: "Keep the same goods in different bags apart.".into(),
        };
        let approved = approve(&b, &p).unwrap();
        assert_eq!(approved.revision, b.revision + 1);
        // One record is appended. Every other one keeps its ID, kind, origin and value.
        assert_eq!(&approved.records[..b.records.len()], b.records.as_slice());
        assert_eq!(approved.records.len(), b.records.len() + 1);
        let first = approved.records.last().unwrap();
        assert_eq!(
            (first.id.as_str(), first.kind, first.origin),
            ("D01", Kind::Decision, Origin::Confirmed)
        );
        assert_eq!(first.supersedes, None);
        assert_eq!(first.reason, p.reason);
        assert_eq!(approved.value("tidy", "partition"), Some("bucket+key"));
        assert_eq!(approved.active().count(), b.active().count() + 1);
        // The next approval of another value supersedes it, as for any record.
        let key = Proposal {
            value: "key".into(),
            ..p.clone()
        };
        let again = approve(&approved, &key).unwrap();
        assert_eq!(
            again.records.last().unwrap().supersedes.as_deref(),
            Some("D01")
        );
        // The default is no change, and no other field may be approved without a record.
        assert_eq!(
            approve(&b, &key).unwrap_err().to_string(),
            "Proposal does not change the field"
        );
        for (node, field) in [
            ("tidy", "formats"),
            ("shelf", "partition"),
            ("audit", "partition"),
        ] {
            let other = Proposal {
                node: node.into(),
                field: field.into(),
                ..p.clone()
            };
            assert!(
                approve(&b, &other)
                    .unwrap_err()
                    .to_string()
                    .contains("has no field")
            );
        }
        let wrong = Proposal {
            value: "stem".into(),
            ..p.clone()
        };
        assert!(approve(&b, &wrong).is_err());

        // The inverse takes the record away: no record, the default applies again.
        let change = history(&b, &approved);
        let later = apply(&approved, &feature("pantry"), false).unwrap();
        let undone = revert(&later, &change).unwrap();
        assert_eq!(undone.revision, later.revision + 1);
        assert_eq!(undone.records, b.records);
        assert!(undone.current("tidy", "partition").is_none());
        assert!(undone.nodes.iter().any(|n| n.id == "pantry"));
        assert_eq!(
            crate::policy::evaluate(&undone, "tidy").unwrap(),
            crate::policy::evaluate(&b, "tidy").unwrap()
        );
        // A later change of the same field depends on it, so the inverse is refused.
        let manual = apply(&approved, &rule_for("tidy", "partition", "key"), false).unwrap();
        assert!(revert(&manual, &change).is_err());
        // Once taken away it cannot be taken away twice.
        assert!(revert(&undone, &change).is_err());
    }

    #[test]
    fn the_next_id_of_a_kind_counts_that_kind_only() {
        let record = |id: &str, kind| Record {
            id: id.into(),
            node: "n".into(),
            field: id.into(),
            value: "v".into(),
            kind,
            origin: Origin::Direct,
            reason: "r".into(),
            supersedes: None,
        };
        assert_eq!(next_key(&[], "D"), "D01");
        let records = [
            record("D01", Kind::Decision),
            record("G07", Kind::Guard),
            record("D09", Kind::Decision),
            record("Dx", Kind::Decision),
            record("D", Kind::Decision),
            record("A12", Kind::Assumption),
        ];
        assert_eq!(next_key(&records, "D"), "D10");
        assert_eq!(next_key(&records, "G"), "G08");
        assert_eq!(next_key(&records, "A"), "A13");
    }

    #[test]
    fn malformed_blueprints_cannot_be_repaired_by_accident() {
        let corrupt = |edit: fn(&mut Blueprint)| {
            let mut b = frame_lab();
            edit(&mut b);
            assert!(validate(&b).is_err());
            assert!(apply(&b, &Edit::RemoveNode { id: "pair".into() }, false).is_err());
        };
        corrupt(|b| b.schema += 1);
        corrupt(|b| b.id = "../escape".into());
        corrupt(|b| b.nodes[0].id = "pair".into());
        corrupt(|b| b.nodes[0].x = f64::NEG_INFINITY);
        corrupt(|b| b.edges[0].id = "eb".into());
        corrupt(|b| b.edges[0].to = "unknown".into());
        corrupt(|b| b.items[0].source = "check".into());
        corrupt(|b| b.cases[0].inputs.push("missing".into()));
        corrupt(|b| b.cases[0].inputs.push("a1".into()));
        corrupt(|b| b.cases[0].node = "missing".into());
        corrupt(|b| b.records[3].id = "A07".into());
        corrupt(|b| b.records[3].supersedes = Some("A07".into()));
        corrupt(|b| b.records[3].origin = Origin::Confirmed);
        corrupt(|b| b.records[3].node = "gone".into());
        corrupt(|b| b.records[3].field = "__proto__".into());
        corrupt(|b| b.records[4].field = "partition".into());
        corrupt(|b| b.records[4].value = "x".repeat(TEXT + 1));
        corrupt(|b| b.labels.groups = "x".repeat(TITLE + 1));
        corrupt(|b| b.nodes.resize(MAX_NODES + 1, b.nodes[0].clone()));

        let mut b = frame_lab();
        for field in ["constructor", "__proto__", "prototype", "", "a/b"] {
            assert!(apply(&b, &rule(field, "x", Kind::Decision), false).is_err());
        }
        assert!(apply(&b, &rule("x", &"y".repeat(TEXT + 1), Kind::Decision), false).is_err());
        assert!(apply(&b, &feature("pair"), false).is_err());
        assert!(apply(&b, &feature("bad id"), false).is_err());
        let approved = approve(&b, &proposal_for(&b, "pair").unwrap()).unwrap();
        let mut fork = apply(&approved, &rule("partition", "key", Kind::Decision), true).unwrap();
        fork.records.last_mut().unwrap().supersedes = Some("A04".into());
        assert!(validate(&fork).is_err());
        b.revision = u64::MAX;
        assert!(apply(&b, &feature("overflow"), false).is_err());
    }

    proptest! {
        #[test]
        fn isolated_writes_preserve_ids_history_and_unrelated_successors(
            edits in prop::collection::vec((0u8..4, any::<bool>(), "[a-zA-Z0-9_-]{1,24}"), 1..10)
        ) {
            let b = frame_lab();
            let approved = approve(&b, &proposal_for(&b, "pair").unwrap()).unwrap();
            let change = history(&b, &approved);
            let mut live = approved.clone();
            for (index, instruction, value) in edits {
                let field = ["preview", "view", "notes", "mode"][index as usize];
                let next = apply(&live, &rule(field, &value, Kind::Decision), instruction).unwrap();
                prop_assert_eq!(&next.id, &b.id);
                prop_assert_eq!(&next.nodes, &b.nodes);
                prop_assert_eq!(&next.edges, &b.edges);
                prop_assert_eq!(next.revision, live.revision + 1);
                prop_assert_eq!(next.records.len(), live.records.len() + 1);
                prop_assert!(next.records.starts_with(&live.records));
                let last = next.current("pair", field).unwrap();
                prop_assert_eq!(last.supersedes.as_ref(), live.current("pair", field).map(|r| &r.id));
                prop_assert_eq!(&last.value, &value);
                live = next;
            }
            let undone = revert(&live, &change).unwrap();
            let mut expected = live;
            expected.records.remove(b.records.len());
            expected.revision += 1;
            prop_assert_eq!(undone, expected);
            prop_assert_eq!(change.before, b);
            prop_assert_eq!(change.after, approved);
        }
    }
}
