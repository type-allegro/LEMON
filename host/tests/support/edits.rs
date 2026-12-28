//! Random edit intents resolved against the current blueprint, with the
//! documented expectation for each, effect checks and dependency footprints.
use super::oracle::{all_ids, connection_allowed};
use lemonade_host::domain::*;
use proptest::prelude::*;
use std::collections::BTreeSet;

pub const FIELDS: [&str; 6] = [
    "partition",
    "preview",
    "mode",
    "notes",
    "scope",
    "retention",
];
pub const NEW_PREFIXES: [&str; 5] = ["n", "A", "D", "G", "x"];

#[derive(Debug, Clone)]
pub struct Intent {
    pub kind: u8,
    pub a: usize,
    pub b: usize,
    pub c: usize,
    pub d: usize,
    pub s: String,
    pub t: String,
    pub x: f64,
    pub y: f64,
    pub flag: bool,
    pub list: Vec<usize>,
}

pub fn intent() -> impl Strategy<Value = Intent> {
    let kind = prop_oneof![
        1 => Just(0u8),
        3 => Just(1u8),
        2 => Just(2u8),
        2 => Just(3u8),
        3 => Just(4u8),
        3 => Just(5u8),
        5 => Just(6u8),
        2 => Just(7u8),
        6 => Just(8u8),
        4 => Just(9u8),
        2 => Just(10u8),
        4 => Just(11u8),
        2 => Just(12u8),
    ];
    (
        kind,
        (0usize..64, 0usize..64, 0usize..64, 0usize..64),
        (super::name(), super::name()),
        (super::float(), super::float()),
        any::<bool>(),
        prop::collection::vec(0usize..64, 0..=4),
    )
        .prop_map(|(kind, (a, b, c, d), (s, t), (x, y), flag, list)| Intent {
            kind,
            a,
            b,
            c,
            d,
            s,
            t,
            x,
            y,
            flag,
            list,
        })
}

#[derive(Debug, Clone)]
pub struct Planned {
    pub edit: Edit,
    pub instruction: bool,
    /// What docs/engine.md says must happen. None when the document is silent.
    pub expect_ok: Option<bool>,
}

fn fresh(b: &Blueprint, i: &Intent, step: usize) -> String {
    let taken = all_ids(b);
    let mut id = format!("{}{step}", NEW_PREFIXES[i.c % NEW_PREFIXES.len()]);
    while taken.contains(&id) {
        id.push('_');
    }
    id
}

fn pick<T>(rows: &[T], at: usize) -> Option<&T> {
    if rows.is_empty() {
        None
    } else {
        Some(&rows[at % rows.len()])
    }
}

fn distinct(b: &Blueprint, i: &Intent) -> Vec<String> {
    let mut ids = Vec::new();
    for &at in i.list.iter().chain([&i.a]) {
        let id = b.nodes[at % b.nodes.len()].id.clone();
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

fn exported_by(b: &Blueprint, node: &str) -> BTreeSet<String> {
    b.items
        .iter()
        .filter(|x| x.source == node)
        .map(|x| x.id.clone())
        .collect()
}

/// Turns an intent into an edit for this exact blueprint. None if the
/// blueprint has nothing the intent could address.
pub fn realize(b: &Blueprint, i: &Intent, step: usize) -> Option<Planned> {
    let plan = |edit, expect_ok| {
        Some(Planned {
            edit,
            instruction: i.flag,
            expect_ok,
        })
    };
    match i.kind {
        0 => plan(
            Edit::Project {
                name: i.s.clone(),
                goal: i.t.clone(),
            },
            Some(true),
        ),
        1 => {
            let kind = [
                NodeKind::Source,
                NodeKind::Resolver,
                NodeKind::Gallery,
                NodeKind::Check,
                NodeKind::Feature,
            ][i.a % 5];
            let node = Node {
                id: fresh(b, i, step),
                title: i.s.clone(),
                detail: i.t.clone(),
                kind,
                x: i.x,
                y: i.y,
                folded: i.flag,
            };
            plan(Edit::AddNode { node }, Some(true))
        }
        2 => {
            let n = pick(&b.nodes, i.a)?;
            plan(
                Edit::Rename {
                    id: n.id.clone(),
                    title: i.s.clone(),
                    detail: i.t.clone(),
                },
                Some(true),
            )
        }
        3 => {
            let n = pick(&b.nodes, i.a)?;
            let doomed = exported_by(b, &n.id);
            let blocked = b
                .cases
                .iter()
                .any(|c| c.node != n.id && c.inputs.iter().any(|x| doomed.contains(x)));
            plan(Edit::RemoveNode { id: n.id.clone() }, Some(!blocked))
        }
        4 => {
            b.nodes.first()?;
            let positions = distinct(b, i)
                .into_iter()
                .enumerate()
                .map(|(k, id)| Position {
                    id,
                    x: i.x,
                    y: if k % 2 == 0 { i.y } else { -i.y },
                })
                .collect();
            plan(Edit::Move { positions }, Some(true))
        }
        5 => {
            b.nodes.first()?;
            plan(
                Edit::Fold {
                    ids: distinct(b, i),
                    folded: i.flag,
                },
                Some(true),
            )
        }
        6 => {
            let from = pick(&b.nodes, i.a)?;
            let (out, inlet, to) = if i.flag {
                let out = match from.kind {
                    NodeKind::Source => "items",
                    NodeKind::Resolver => ["groups", "issues"][i.c % 2],
                    NodeKind::Feature => "value",
                    _ => "items",
                };
                let (want, inlet) = match out {
                    "items" => (NodeKind::Resolver, format!("in{}", i.d % 4)),
                    "groups" => (NodeKind::Gallery, "groups".to_string()),
                    "issues" => (NodeKind::Check, "issues".to_string()),
                    _ => (NodeKind::Feature, "value".to_string()),
                };
                let candidates: Vec<_> = b.nodes.iter().filter(|n| n.kind == want).collect();
                (
                    out.to_string(),
                    inlet,
                    pick(&candidates, i.b)
                        .map_or_else(|| pick(&b.nodes, i.b).unwrap().id.clone(), |n| n.id.clone()),
                )
            } else {
                let outs = ["items", "groups", "issues", "value", "nope"];
                let inlets = [
                    "in0", "in1", "in2", "in3", "groups", "issues", "value", "in4",
                ];
                (
                    outs[i.c % 5].to_string(),
                    inlets[i.d % 8].to_string(),
                    pick(&b.nodes, i.b)?.id.clone(),
                )
            };
            let edge = Edge {
                id: fresh(b, i, step),
                from: from.id.clone(),
                out,
                to,
                inlet,
            };
            let ok = connection_allowed(b, &edge);
            plan(Edit::Connect { edge }, Some(ok))
        }
        7 => {
            let e = pick(&b.edges, i.a)?;
            plan(Edit::Disconnect { id: e.id.clone() }, Some(true))
        }
        8 => {
            let n = pick(&b.nodes, i.a)?;
            let field = FIELDS[i.b % FIELDS.len()];
            let resolver_partition = n.kind == NodeKind::Resolver && field == "partition";
            let (value, valid) = if resolver_partition {
                if i.d.is_multiple_of(5) {
                    (i.s.clone(), i.s == "key" || i.s == "bucket+key")
                } else {
                    (["key", "bucket+key"][i.d % 2].to_string(), true)
                }
            } else {
                (i.s.clone(), true)
            };
            let kind = [Kind::Decision, Kind::Assumption, Kind::Guard][i.c % 3];
            let prior = b.current(&n.id, field);
            let guarded = prior.is_some_and(|p| p.kind == Kind::Guard) && kind != Kind::Guard;
            plan(
                Edit::SetValue {
                    node: n.id.clone(),
                    field: field.into(),
                    value,
                    kind,
                    reason: i.t.clone(),
                },
                Some(valid && !guarded),
            )
        }
        9 => {
            let assertion = [
                Assertion::Groups,
                Assertion::Originals,
                Assertion::Collisions,
                Assertion::Preview,
                Assertion::Value,
            ][i.a % 5];
            let node = if assertion == Assertion::Value {
                pick(&b.nodes, i.b)?.id.clone()
            } else {
                let resolvers: Vec<_> = b
                    .nodes
                    .iter()
                    .filter(|n| n.kind == NodeKind::Resolver)
                    .collect();
                pick(&resolvers, i.b)?.id.clone()
            };
            let mut inputs = Vec::new();
            if !b.items.is_empty() {
                for &at in &i.list {
                    let id = b.items[at % b.items.len()].id.clone();
                    if !inputs.contains(&id) {
                        inputs.push(id);
                    }
                }
            }
            let id = match pick(&b.cases, i.d) {
                Some(old) if i.d.is_multiple_of(3) => old.id.clone(),
                _ => fresh(b, i, step),
            };
            let field = if assertion == Assertion::Value {
                FIELDS[i.c % FIELDS.len()].to_string()
            } else {
                String::new()
            };
            let case = Case {
                id,
                node,
                title: i.s.clone(),
                inputs,
                assertion,
                field,
                expected: i.t.clone(),
            };
            plan(Edit::PutCase { case }, Some(true))
        }
        10 => {
            let c = pick(&b.cases, i.a)?;
            plan(Edit::RemoveCase { id: c.id.clone() }, Some(true))
        }
        11 => {
            let sources: Vec<_> = b
                .nodes
                .iter()
                .filter(|n| n.kind == NodeKind::Source)
                .collect();
            let source = pick(&sources, i.b)?.id.clone();
            let id = match pick(&b.items, i.d) {
                Some(old) if i.d.is_multiple_of(3) => old.id.clone(),
                _ => fresh(b, i, step),
            };
            let item = Item {
                id,
                source,
                bucket: i.s.clone(),
                key: i.t.clone(),
                variant: ["JPG", "RAW", "ARW", ""][i.c % 4].into(),
            };
            plan(Edit::PutItem { item }, Some(true))
        }
        12 => {
            let item = pick(&b.items, i.a)?;
            let used = b.cases.iter().any(|c| c.inputs.contains(&item.id));
            plan(
                Edit::RemoveItem {
                    id: item.id.clone(),
                },
                Some(!used),
            )
        }
        _ => None,
    }
}

pub fn is_presentation(e: &Edit) -> bool {
    matches!(e, Edit::Move { .. } | Edit::Fold { .. })
}

fn ids_of<T>(rows: &[T], id: impl Fn(&T) -> &str) -> BTreeSet<String> {
    rows.iter().map(|r| id(r).to_string()).collect()
}

/// Which IDs must disappear because of this edit (cascades included).
pub fn expected_removed(b: &Blueprint, e: &Edit) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    match e {
        Edit::RemoveNode { id } => {
            out.insert(id.clone());
            out.extend(
                b.edges
                    .iter()
                    .filter(|x| x.from == *id || x.to == *id)
                    .map(|x| x.id.clone()),
            );
            out.extend(
                b.records
                    .iter()
                    .filter(|x| x.node == *id)
                    .map(|x| x.id.clone()),
            );
            out.extend(
                b.cases
                    .iter()
                    .filter(|x| x.node == *id)
                    .map(|x| x.id.clone()),
            );
            out.extend(
                b.items
                    .iter()
                    .filter(|x| x.source == *id)
                    .map(|x| x.id.clone()),
            );
        }
        Edit::Disconnect { id } | Edit::RemoveCase { id } | Edit::RemoveItem { id } => {
            out.insert(id.clone());
        }
        _ => {}
    }
    out
}

/// Checks one accepted edit against the identity rules: nothing vanishes
/// without being removed, nothing is rewritten that the edit does not name,
/// records are immutable, and a node never changes kind.
pub fn check_effect(before: &Blueprint, e: &Edit, after: &Blueprint) -> Result<(), String> {
    macro_rules! need {
        ($c:expr, $($m:tt)*) => { if !$c { return Err(format!($($m)*)); } };
    }
    need!(
        after.revision == before.revision + 1,
        "revision {} -> {}",
        before.revision,
        after.revision
    );
    need!(
        after.id == before.id && after.schema == before.schema && after.labels == before.labels,
        "header changed"
    );
    let (old, new) = (all_ids(before), all_ids(after));
    let gone: BTreeSet<_> = old.difference(&new).cloned().collect();
    need!(
        gone == expected_removed(before, e),
        "removed {gone:?}, expected {:?}",
        expected_removed(before, e)
    );
    let added: BTreeSet<_> = new.difference(&old).cloned().collect();
    let announced: BTreeSet<String> = match e {
        Edit::AddNode { node } => [node.id.clone()].into(),
        Edit::Connect { edge } => [edge.id.clone()].into(),
        Edit::PutItem { item } if !old.contains(&item.id) => [item.id.clone()].into(),
        Edit::PutCase { case } if !old.contains(&case.id) => [case.id.clone()].into(),
        Edit::SetValue { .. } => added.clone(),
        _ => BTreeSet::new(),
    };
    need!(
        added == announced,
        "added {added:?}, expected {announced:?}"
    );
    if matches!(e, Edit::SetValue { .. }) {
        need!(added.len() == 1, "SetValue must append exactly one record");
        need!(
            after.records.len() == before.records.len() + 1
                && after.records.starts_with(&before.records),
            "records not append-only"
        );
    }
    let kept = |id: &str| new.contains(id);
    for r in &before.records {
        if kept(&r.id) {
            need!(
                after.records.iter().any(|x| x == r),
                "record {} was rewritten",
                r.id
            );
        }
    }
    for x in &before.edges {
        if kept(&x.id) {
            need!(
                after.edges.iter().any(|y| y == x),
                "edge {} was rewritten",
                x.id
            );
        }
    }
    for n in &before.nodes {
        if let Some(m) = after.nodes.iter().find(|m| m.id == n.id) {
            need!(m.kind == n.kind, "node {} changed kind", n.id);
            let touched = match e {
                Edit::Rename { id, .. } => *id == n.id,
                Edit::Move { positions } => positions.iter().any(|p| p.id == n.id),
                Edit::Fold { ids, .. } => ids.contains(&n.id),
                _ => false,
            };
            need!(
                touched || m == n,
                "node {} changed without being named",
                n.id
            );
        }
    }
    for x in &before.items {
        if let Some(y) = after.items.iter().find(|y| y.id == x.id) {
            need!(
                matches!(e, Edit::PutItem { item } if item.id == x.id) || y == x,
                "item {} changed without being named",
                x.id
            );
        }
    }
    for x in &before.cases {
        if let Some(y) = after.cases.iter().find(|y| y.id == x.id) {
            need!(
                matches!(e, Edit::PutCase { case } if case.id == x.id) || y == x,
                "case {} changed without being named",
                x.id
            );
        }
    }
    if !matches!(e, Edit::Project { .. }) {
        need!(
            before.name == after.name && before.goal == after.goal,
            "project text changed"
        );
    }
    need!(
        ids_of(&after.nodes, |n| &n.id).len() == after.nodes.len(),
        "duplicate node IDs"
    );
    Ok(())
}

// ---- footprints for the independence of two edits -------------------------

fn tag(kind: &str, id: &str) -> String {
    format!("{kind}:{id}")
}

/// (writes, reads) over identity, field and wiring addresses.
pub fn footprint(b: &Blueprint, e: &Edit) -> (BTreeSet<String>, BTreeSet<String>) {
    let (mut w, mut r) = (BTreeSet::new(), BTreeSet::new());
    let wire = |w: &mut BTreeSet<String>, x: &Edge| {
        w.insert(tag("inlet", &format!("{}:{}", x.to, x.inlet)));
        w.insert(tag("link", &format!("{}>{}", x.from, x.to)));
    };
    match e {
        Edit::Project { .. } => {
            w.insert("project".into());
        }
        Edit::AddNode { node } => {
            w.insert(tag("x", &node.id));
        }
        Edit::Rename { id, .. } => {
            w.insert(tag("text", id));
            r.insert(tag("x", id));
        }
        Edit::RemoveNode { id } => {
            w.insert(tag("x", id));
            w.insert(tag("text", id));
            w.insert(tag("pos", id));
            w.insert(tag("fold", id));
            w.insert(tag("rec", id));
            for x in b.edges.iter().filter(|x| x.from == *id || x.to == *id) {
                w.insert(tag("x", &x.id));
                wire(&mut w, x);
            }
            for x in b.cases.iter().filter(|x| x.node == *id) {
                w.insert(tag("x", &x.id));
            }
            for x in b.items.iter().filter(|x| x.source == *id) {
                w.insert(tag("x", &x.id));
            }
        }
        Edit::Move { positions } => {
            for p in positions {
                w.insert(tag("pos", &p.id));
                r.insert(tag("x", &p.id));
            }
        }
        Edit::Fold { ids, .. } => {
            for id in ids {
                w.insert(tag("fold", id));
                r.insert(tag("x", id));
            }
        }
        Edit::Connect { edge } => {
            w.insert(tag("x", &edge.id));
            wire(&mut w, edge);
            r.insert(tag("x", &edge.from));
            r.insert(tag("x", &edge.to));
        }
        Edit::Disconnect { id } => {
            w.insert(tag("x", id));
            if let Some(x) = b.edges.iter().find(|x| x.id == *id) {
                wire(&mut w, x);
            }
        }
        Edit::SetValue { node, field, .. } => {
            w.insert(tag("rec", &format!("{node}:{field}")));
            r.insert(tag("x", node));
        }
        Edit::PutCase { case } => {
            if b.cases.iter().any(|x| x.id == case.id) {
                w.insert(tag("f", &case.id));
                r.insert(tag("x", &case.id));
            } else {
                w.insert(tag("x", &case.id));
            }
            r.insert(tag("x", &case.node));
            for i in &case.inputs {
                r.insert(tag("x", i));
            }
        }
        Edit::RemoveCase { id } => {
            w.insert(tag("x", id));
            w.insert(tag("f", id));
        }
        Edit::PutItem { item } => {
            if b.items.iter().any(|x| x.id == item.id) {
                w.insert(tag("f", &item.id));
                r.insert(tag("x", &item.id));
            } else {
                w.insert(tag("x", &item.id));
            }
            r.insert(tag("x", &item.source));
        }
        Edit::RemoveItem { id } => {
            w.insert(tag("x", id));
            w.insert(tag("f", id));
        }
    }
    (w, r)
}

fn touches(a: &str, z: &str) -> bool {
    a == z || z.starts_with(&format!("{a}:")) || a.starts_with(&format!("{z}:"))
}

fn meets(a: &BTreeSet<String>, z: &BTreeSet<String>) -> bool {
    a.iter().any(|x| z.iter().any(|y| touches(x, y)))
}

/// True when neither edit writes anything the other writes or reads.
pub fn unrelated(b: &Blueprint, first: &Edit, second: &Edit) -> bool {
    let (wa, ra) = footprint(b, first);
    let (wb, rb) = footprint(b, second);
    !meets(&wa, &wb) && !meets(&wa, &rb) && !meets(&wb, &ra)
}
