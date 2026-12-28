//! Property tests written from docs/engine.md and docs/architecture.md (002, 003).
//! Case counts are small enough for a normal `cargo test`. Set
//! `LEMON_PROP_SCALE=20` to multiply every count for a longer search.
mod support;

use lemonade_host::{
    domain::*,
    edit::{apply, approve, revert, validate},
    policy,
};
use proptest::prelude::*;
use proptest::test_runner::{Config, FileFailurePersistence};
use std::collections::{BTreeMap, BTreeSet};
use support::{
    edits::{self, Intent, check_effect, intent, is_presentation, realize, unrelated},
    name, oracle,
    scene::{Partition, SceneSpec, scene},
};

fn config(cases: u32) -> Config {
    let scale: u32 = std::env::var("LEMON_PROP_SCALE")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);
    Config {
        cases: cases * scale,
        max_global_rejects: 1_000_000,
        failure_persistence: Some(Box::new(FileFailurePersistence::Off)),
        ..Config::default()
    }
}

fn fail(error: impl std::fmt::Display) -> TestCaseError {
    TestCaseError::fail(error.to_string())
}

fn bytes(b: &Blueprint) -> Vec<u8> {
    serde_json::to_vec(b).unwrap()
}

fn history(before: &Blueprint, after: &Blueprint) -> History {
    History {
        id: "change-under-test".into(),
        summary: "generated".into(),
        via: "direct".into(),
        at: 1,
        before: before.clone(),
        after: after.clone(),
    }
}

fn eval(b: &Blueprint, focus: &str) -> Result<Evaluation, TestCaseError> {
    policy::evaluate(b, focus).map_err(|e| fail(format!("evaluate {focus}: {e:#}")))
}

fn evaluate_all(b: &Blueprint) -> Result<(), TestCaseError> {
    validate(b).map_err(|e| fail(format!("the generator built an invalid project: {e:#}")))?;
    let mut focuses: Vec<String> = b
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Resolver)
        .map(|n| n.id.clone())
        .collect();
    focuses.push("nothing-like-it".into());
    for focus in focuses {
        let got = eval(b, &focus)?;
        oracle::compare(&oracle::evaluate(b, &focus), &got)
            .map_err(|e| fail(format!("focus {focus}: {e}")))?;
    }
    Ok(())
}

fn plain_node(id: &str, kind: NodeKind) -> Node {
    Node {
        id: id.into(),
        title: id.into(),
        detail: String::new(),
        kind,
        x: 0.0,
        y: 0.0,
        folded: false,
    }
}

// ---------------------------------------------------------------------------
// (1) Grouping against an independent oracle

proptest! {
    #![proptest_config(config(160))]

    #[test]
    fn grouping_collisions_and_checks_equal_the_oracle(spec in scene()) {
        for partition in [Partition::Spec, Partition::Unset, Partition::Key, Partition::BucketKey] {
            evaluate_all(&spec.build(partition))?;
        }
    }
}

#[test]
fn the_oracle_agrees_with_the_documented_example() {
    // Built here from samples/frame-lab.json, not with samples::frame_lab().
    let raw: serde_json::Value =
        serde_json::from_str(include_str!("../../samples/frame-lab.json")).unwrap();
    let mut b = SceneSpec::empty_project();
    for node in ["card-a", "card-b"] {
        b.nodes.push(plain_node(node, NodeKind::Source));
    }
    b.nodes.push(plain_node("resolver", NodeKind::Resolver));
    for (n, card) in ["a", "b"].iter().enumerate() {
        b.edges.push(Edge {
            id: format!("w{n}"),
            from: format!("card-{card}"),
            out: "items".into(),
            to: "resolver".into(),
            inlet: format!("in{n}"),
        });
    }
    for f in raw["inputs"].as_array().unwrap() {
        let card = f["card"].as_str().unwrap();
        b.items.push(Item {
            id: f["id"].as_str().unwrap().into(),
            source: format!("card-{}", card.to_lowercase()),
            bucket: card.into(),
            key: f["stem"].as_str().unwrap().into(),
            variant: f["ext"].as_str().unwrap().into(),
        });
    }
    let case = |ids: &[&str], assertion, expected: &str| Case {
        id: format!("c{}-{assertion:?}", ids.join("")),
        node: "resolver".into(),
        title: "t".into(),
        inputs: ids.iter().map(|s| s.to_string()).collect(),
        assertion,
        field: String::new(),
        expected: expected.into(),
    };
    b.cases = vec![
        case(&["a1", "a2"], Assertion::Groups, "1"),
        case(
            &["a3", "b1"],
            Assertion::Groups,
            &raw["records"][4]["expected_shots"].to_string(),
        ),
        case(&["b2"], Assertion::Groups, "1"),
        case(&["a1", "a2"], Assertion::Preview, "$preference"),
    ];
    let record = |id: &str, field: &str, value: &str| Record {
        id: id.into(),
        node: "resolver".into(),
        field: field.into(),
        value: value.into(),
        kind: Kind::Assumption,
        origin: Origin::Agent,
        reason: "fixture".into(),
        supersedes: None,
    };
    b.records = vec![
        record("P1", "preview", "JPG"),
        record("A04", "partition", "key"),
    ];
    validate(&b).unwrap();
    for (phase, value) in [("before", "key"), ("after", "bucket+key")] {
        let mut now = b.clone();
        now.records[1].value = value.into();
        let got = policy::evaluate(&now, "resolver").unwrap();
        let want = &raw[phase];
        let strings = |v: &serde_json::Value| -> Vec<String> {
            v.as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap().to_string())
                .collect()
        };
        let groups: Vec<Vec<String>> = got.groups.iter().map(|g| g.inputs.clone()).collect();
        let expected: Vec<Vec<String>> = want["groups"]
            .as_array()
            .unwrap()
            .iter()
            .map(strings)
            .collect();
        assert_eq!(groups, expected, "{phase}");
        assert_eq!(got.groups.len() as u64, want["photos"].as_u64().unwrap());
        assert_eq!(got.collisions as u64, want["collisions"].as_u64().unwrap());
        let passed: Vec<bool> = got.checks.iter().map(|c| c.passed).collect();
        let expected: Vec<bool> = want["passed"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_bool().unwrap())
            .collect();
        assert_eq!(passed, expected, "{phase}");
        oracle::compare(&oracle::evaluate(&now, "resolver"), &got).unwrap();
    }
}

#[test]
fn only_the_two_documented_partitions_are_accepted() {
    let mut b = SceneSpec::empty_project();
    b.nodes.push(plain_node("r", NodeKind::Resolver));
    for (value, ok) in [
        ("key", true),
        ("bucket+key", true),
        ("bucket", false),
        ("", false),
        ("Key", false),
        ("bucket+key ", false),
    ] {
        let set = Edit::SetValue {
            node: "r".into(),
            field: "partition".into(),
            value: value.into(),
            kind: Kind::Decision,
            reason: "x".into(),
        };
        assert_eq!(apply(&b, &set, false).is_ok(), ok, "partition {value:?}");
    }
}

// ---------------------------------------------------------------------------
// (2) No hardcoding: bijections and permutations change nothing

fn order(keys: &[u32], len: usize) -> Vec<usize> {
    let mut at: Vec<usize> = (0..len).collect();
    at.sort_by_key(|&i| (keys[i % keys.len()], i));
    at
}

fn shuffled<T: Clone>(rows: &[T], keys: &[u32]) -> Vec<T> {
    order(keys, rows.len())
        .into_iter()
        .map(|i| rows[i].clone())
        .collect()
}

/// Reorders records but keeps the order within every address, which is the
/// chronological chain the model requires.
fn shuffled_records(rows: &[Record], keys: &[u32]) -> Vec<Record> {
    let slots = order(keys, rows.len());
    let mut chains: BTreeMap<(String, String), Vec<Record>> = BTreeMap::new();
    for r in rows {
        chains
            .entry((r.node.clone(), r.field.clone()))
            .or_default()
            .push(r.clone());
    }
    for chain in chains.values_mut() {
        chain.reverse();
    }
    slots
        .into_iter()
        .map(|i| {
            let r = &rows[i];
            chains
                .get_mut(&(r.node.clone(), r.field.clone()))
                .unwrap()
                .pop()
                .unwrap()
        })
        .collect()
}

fn renamed(values: impl Iterator<Item = String>, fresh: &[String]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for v in values {
        let next = map.len();
        map.entry(v)
            .or_insert_with(|| format!("{}#{next}", fresh[next % fresh.len()]));
    }
    map
}

type Comparable = (
    usize,
    Vec<Group>,
    usize,
    usize,
    BTreeMap<String, CheckResult>,
);

fn comparable(e: &Evaluation) -> Comparable {
    (
        e.originals,
        e.groups.clone(),
        e.collisions,
        e.passed,
        e.checks.iter().map(|c| (c.id.clone(), c.clone())).collect(),
    )
}

proptest! {
    #![proptest_config(config(120))]

    #[test]
    fn renaming_buckets_and_keys_and_reordering_rows_changes_nothing(
        spec in scene(),
        fresh_buckets in prop::collection::vec(name(), 1..6),
        fresh_keys in prop::collection::vec(name(), 1..6),
        seeds in prop::collection::vec(any::<u32>(), 8..24),
    ) {
        for partition in [Partition::Spec, Partition::Key, Partition::BucketKey] {
            let b = spec.build(partition);
            let buckets = renamed(b.items.iter().map(|i| i.bucket.clone()), &fresh_buckets);
            let keys = renamed(b.items.iter().map(|i| i.key.clone()), &fresh_keys);
            let mut other = b.clone();
            for item in &mut other.items {
                item.bucket = buckets[&item.bucket].clone();
                item.key = keys[&item.key].clone();
            }
            other.items = shuffled(&other.items, &seeds);
            other.nodes = shuffled(&other.nodes, &seeds[1..]);
            other.edges = shuffled(&other.edges, &seeds[2..]);
            other.cases = shuffled(&other.cases, &seeds[3..]);
            other.records = shuffled_records(&other.records, &seeds[4..]);
            validate(&other).map_err(|e| fail(format!("{e:#}")))?;
            let focuses: Vec<_> = b.nodes.iter().filter(|n| n.kind == NodeKind::Resolver).map(|n| n.id.clone()).collect();
            for focus in focuses {
                let was = eval(&b, &focus)?;
                let now = eval(&other, &focus)?;
                prop_assert_eq!(comparable(&was), comparable(&now));
                oracle::compare(&oracle::evaluate(&other, &focus), &now).map_err(fail)?;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// (3) Presentation never changes meaning, and meaning always changes the fingerprint

fn presentation() -> impl Strategy<Value = Intent> {
    intent().prop_map(|mut i| {
        i.kind = 4 + (i.b % 2) as u8;
        i
    })
}

proptest! {
    #![proptest_config(config(120))]

    #[test]
    fn move_and_fold_sequences_keep_fingerprint_and_evaluation(
        spec in scene(),
        steps in prop::collection::vec(presentation(), 1..10),
    ) {
        let start = spec.build(Partition::Spec);
        let focus = "r0";
        let fingerprint = start.fingerprint();
        let evaluation = eval(&start, focus)?;
        let mut live = start.clone();
        for (n, i) in steps.iter().enumerate() {
            let planned = realize(&live, i, n).unwrap();
            let next = apply(&live, &planned.edit, false).map_err(|e| fail(format!("{e:#}")))?;
            prop_assert_eq!(next.revision, live.revision + 1);
            prop_assert_eq!(next.fingerprint(), fingerprint.clone());
            prop_assert_eq!(oracle::meaning(&next), oracle::meaning(&start));
            prop_assert_eq!(&eval(&next, focus)?, &evaluation);
            live = next;
        }
    }

    #[test]
    fn the_fingerprint_changes_exactly_when_meaning_changes(
        spec in scene(),
        steps in prop::collection::vec(intent(), 1..14),
    ) {
        let mut live = spec.build(Partition::Spec);
        for (n, i) in steps.iter().enumerate() {
            let Some(planned) = realize(&live, i, n) else { continue };
            let Ok(next) = apply(&live, &planned.edit, planned.instruction) else { continue };
            let moved = oracle::meaning(&live) != oracle::meaning(&next);
            let printed = live.fingerprint() != next.fingerprint();
            prop_assert_eq!(moved, printed, "{:?}", planned.edit);
            if is_presentation(&planned.edit) {
                prop_assert!(!printed, "presentation changed the fingerprint: {:?}", planned.edit);
                prop_assert_eq!(eval(&live, "r0")?, eval(&next, "r0")?);
            }
            let always = matches!(
                planned.edit,
                Edit::AddNode { .. } | Edit::Connect { .. } | Edit::Disconnect { .. }
                    | Edit::RemoveNode { .. } | Edit::SetValue { .. } | Edit::RemoveCase { .. }
                    | Edit::RemoveItem { .. }
            );
            prop_assert!(!always || printed, "meaning edit kept the fingerprint: {:?}", planned.edit);
            live = next;
        }
    }
}

// ---------------------------------------------------------------------------
// (4) Identity survives any sequence of valid edits

proptest! {
    #![proptest_config(config(120))]

    #[test]
    fn earlier_ids_keep_their_meaning_or_were_removed_by_name(
        spec in scene(),
        steps in prop::collection::vec(intent(), 1..16),
    ) {
        let first = spec.build(Partition::Spec);
        let mut live = first.clone();
        let mut removed = BTreeSet::new();
        let mut rewritten_cases = BTreeSet::new();
        for (n, i) in steps.iter().enumerate() {
            let Some(planned) = realize(&live, i, n) else { continue };
            let result = apply(&live, &planned.edit, planned.instruction);
            if let Some(expected) = planned.expect_ok {
                prop_assert_eq!(result.is_ok(), expected, "{:?}: {:?}", planned.edit, result.as_ref().err());
            }
            let Ok(next) = result else { continue };
            check_effect(&live, &planned.edit, &next).map_err(|e| fail(format!("{:?}: {e}", planned.edit)))?;
            removed.extend(edits::expected_removed(&live, &planned.edit));
            if let Edit::PutCase { case } = &planned.edit {
                rewritten_cases.insert(case.id.clone());
            }
            live = next;
        }
        for n in &first.nodes {
            match live.nodes.iter().find(|m| m.id == n.id) {
                Some(m) => prop_assert_eq!(m.kind, n.kind),
                None => prop_assert!(removed.contains(&n.id), "node {} vanished", n.id),
            }
        }
        for r in &first.records {
            match live.records.iter().find(|m| m.id == r.id) {
                Some(m) => prop_assert_eq!(m, r),
                None => prop_assert!(removed.contains(&r.id), "record {} vanished", r.id),
            }
        }
        for c in &first.cases {
            match live.cases.iter().find(|m| m.id == c.id) {
                Some(m) => prop_assert!(rewritten_cases.contains(&c.id) || m == c, "case {} changed", c.id),
                None => prop_assert!(removed.contains(&c.id), "case {} vanished", c.id),
            }
        }
        validate(&live).map_err(|e| fail(format!("{e:#}")))?;
    }
}

// ---------------------------------------------------------------------------
// (5) Provenance

fn source(r: &Record) -> u8 {
    match r.origin {
        Origin::Direct | Origin::Instruction => 0,
        Origin::Confirmed => 1,
        Origin::Agent => 2,
    }
}

proptest! {
    #![proptest_config(config(160))]

    #[test]
    fn approve_changes_one_field_and_appends_one_record(
        spec in scene(),
        pick in 0usize..64,
        value in name(),
        reason in "[a-z ]{1,12}",
    ) {
        let b = spec.build(Partition::Spec);
        let active: Vec<Record> = b.active().cloned().collect();
        let Some(target) = active.get(pick % active.len().max(1)).cloned() else { return Ok(()) };
        let proposal = Proposal {
            node: target.node.clone(),
            field: target.field.clone(),
            value: if target.field == "partition" { "bucket+key".into() } else { value },
            reason,
        };
        let before = bytes(&b);
        let result = approve(&b, &proposal);
        prop_assert_eq!(bytes(&b), before);
        if target.kind == Kind::Guard {
            prop_assert!(result.is_err(), "a guard was approved");
            return Ok(());
        }
        let approved = result.map_err(|e| fail(format!("{e:#}")))?;
        prop_assert_eq!(approved.revision, b.revision + 1);
        prop_assert_eq!(approved.records.len(), b.records.len() + 1);
        prop_assert!(approved.records.starts_with(&b.records));
        let added = approved.records.last().unwrap();
        prop_assert_eq!((added.kind, added.origin), (Kind::Decision, Origin::Confirmed));
        prop_assert_eq!(added.supersedes.as_deref(), Some(target.id.as_str()));
        prop_assert_eq!(
            (&added.node, &added.field, &added.value, &added.reason),
            (&proposal.node, &proposal.field, &proposal.value, &proposal.reason)
        );
        // Exactly one address has a different current record.
        let addresses: BTreeSet<_> = b.records.iter().map(|r| (r.node.clone(), r.field.clone())).collect();
        let differing: Vec<_> = addresses
            .iter()
            .filter(|(n, f)| b.current(n, f) != approved.current(n, f))
            .cloned()
            .collect();
        prop_assert_eq!(differing, vec![(target.node.clone(), target.field.clone())]);
        // The source of that field is now explicit confirmation.
        let now = approved.current(&target.node, &target.field).unwrap();
        prop_assert_eq!(source(now), 1);
        if source(&target) != 1 {
            prop_assert_ne!(source(&target), source(now));
        }
        // The superseded record is still there, no longer active.
        prop_assert!(approved.records.iter().any(|r| r == &target));
        prop_assert!(!approved.active().any(|r| r.id == target.id));
        prop_assert_eq!(approved.active().count(), b.active().count());
        // Every other active record keeps its source.
        for r in b.active().filter(|r| r.id != target.id) {
            prop_assert!(approved.active().any(|x| x == r));
        }
    }

    #[test]
    fn evaluation_and_impact_never_touch_records(spec in scene(), pick in 0usize..64, value in name()) {
        let b = spec.build(Partition::Spec);
        let before = bytes(&b);
        let first = eval(&b, "r0")?;
        prop_assert_eq!(bytes(&b), before.clone());
        prop_assert_eq!(eval(&b, "r0")?, first);
        let assumptions: Vec<_> = b.active().filter(|r| r.kind == Kind::Assumption).cloned().collect();
        if let Some(r) = assumptions.get(pick % assumptions.len().max(1)) {
            let proposal = Proposal {
                node: r.node.clone(),
                field: r.field.clone(),
                value: if r.field == "partition" { ["key", "bucket+key"][pick % 2].into() } else { format!("{value}!") },
                reason: "why".into(),
            };
            let _ = policy::impact(&b, &proposal);
            prop_assert_eq!(bytes(&b), before);
            // Neither a preview nor a passing check promotes an assumption.
            prop_assert!(b.active().any(|a| a.id == r.id && a.origin == Origin::Agent && a.kind == Kind::Assumption));
        }
    }

    #[test]
    fn edits_supersede_without_deleting(spec in scene(), steps in prop::collection::vec(intent(), 1..16)) {
        let mut live = spec.build(Partition::Spec);
        for (n, i) in steps.iter().enumerate() {
            let Some(planned) = realize(&live, i, n) else { continue };
            let Ok(next) = apply(&live, &planned.edit, planned.instruction) else { continue };
            if let Edit::SetValue { node, field, kind, .. } = &planned.edit {
                let added = next.records.last().unwrap();
                prop_assert!(next.records.starts_with(&live.records));
                prop_assert_eq!((&added.node, &added.field), (node, field));
                prop_assert_ne!(added.origin, Origin::Confirmed, "an edit cannot confirm");
                prop_assert_eq!(added.kind, *kind);
                if let Some(prior) = live.current(node, field) {
                    prop_assert_eq!(added.supersedes.as_deref(), Some(prior.id.as_str()));
                    prop_assert!(next.records.iter().any(|r| r == prior));
                    prop_assert!(!next.active().any(|r| r.id == prior.id));
                }
            }
            live = next;
        }
    }
}

// ---------------------------------------------------------------------------
// (6) Selective revert

/// The fingerprint with the engine's random IDs for new records replaced by
/// their order, so that two ways of making the same change compare equal.
fn canonical(b: &Blueprint, known: &BTreeSet<String>) -> String {
    let mut c = b.clone();
    let mut map = BTreeMap::new();
    for r in &c.records {
        if !known.contains(&r.id) {
            map.insert(r.id.clone(), format!("new-{}", map.len()));
        }
    }
    for r in &mut c.records {
        if let Some(n) = map.get(&r.id) {
            r.id = n.clone();
        }
        if let Some(n) = r.supersedes.as_ref().and_then(|s| map.get(s)) {
            r.supersedes = Some(n.clone());
        }
    }
    c.fingerprint()
}

fn by_id(b: &Blueprint) -> Blueprint {
    let mut m = oracle::meaning(b);
    m.nodes.sort_by(|a, z| a.id.cmp(&z.id));
    m.edges.sort_by(|a, z| a.id.cmp(&z.id));
    m.items.sort_by(|a, z| a.id.cmp(&z.id));
    m.cases.sort_by(|a, z| a.id.cmp(&z.id));
    // Records of one field are a chain, and its order is meaning. Records of different fields
    // are independent: two removed nodes that come back bring their records back in the order
    // of the two undos. The sort is stable, so every chain keeps its order.
    m.records
        .sort_by(|a, z| (&a.node, &a.field).cmp(&(&z.node, &z.field)));
    m
}

fn differs(before: &Blueprint, after: &Blueprint) -> bool {
    let mut aligned = before.clone();
    aligned.revision = after.revision;
    aligned != *after
}

proptest! {
    #![proptest_config(config(200))]

    #[test]
    fn reverting_the_first_of_two_unrelated_edits_keeps_the_second(
        spec in scene(),
        first in intent(),
        second in intent(),
    ) {
        let s0 = spec.build(Partition::Spec);
        let (Some(a), Some(b)) = (realize(&s0, &first, 1), realize(&s0, &second, 2)) else {
            return Err(TestCaseError::reject("not realizable"));
        };
        let (Ok(s1), Ok(alone)) = (apply(&s0, &a.edit, false), apply(&s0, &b.edit, false)) else {
            return Err(TestCaseError::reject("invalid edit"));
        };
        let Ok(s2) = apply(&s1, &b.edit, false) else {
            return Err(TestCaseError::reject("second depends on first"));
        };
        prop_assume!(unrelated(&s0, &a.edit, &b.edit));
        let undone = revert(&s2, &history(&s0, &s1))
            .map_err(|e| fail(format!("{:?} / {:?}: {e:#}", a.edit, b.edit)))?;
        validate(&undone).map_err(|e| fail(format!("{e:#}")))?;
        prop_assert_eq!(undone.revision, s2.revision + 1);
        let known = oracle::all_ids(&s0);
        prop_assert_eq!(canonical(&undone, &known), canonical(&alone, &known), "{:?} / {:?}", a.edit, b.edit);
        // Undoing the second as well leaves exactly the original meaning.
        let both = revert(&undone, &history(&s1, &s2))
            .map_err(|e| fail(format!("{:?} / {:?}: undoing the second too: {e:#}", a.edit, b.edit)))?;
        // Independent deletions can come back in either order, so compare as sets.
        prop_assert_eq!(by_id(&both), by_id(&s0), "{:?} / {:?}", a.edit, b.edit);
    }
}

/// Pairs (first, second) where the second builds on the first, so undoing the
/// first alone would corrupt or silently overwrite the second.
fn dependent_pair(b: &Blueprint, pick: usize, text: &str) -> Option<(Edit, Edit)> {
    let feature = Node {
        folded: false,
        ..plain_node("fresh", NodeKind::Feature)
    };
    let n = &b.nodes[pick % b.nodes.len()];
    let moved = |x: f64| Edit::Move {
        positions: vec![Position {
            id: n.id.clone(),
            x,
            y: 5.0,
        }],
    };
    let set = |node: &str, field: &str, value: &str| Edit::SetValue {
        node: node.into(),
        field: field.into(),
        value: value.into(),
        kind: Kind::Decision,
        reason: "r".into(),
    };
    let wire = b.edges.iter().find(|e| e.out == "items");
    Some(match pick % 12 {
        0 => (
            Edit::AddNode { node: feature },
            Edit::Rename {
                id: "fresh".into(),
                title: "x".into(),
                detail: text.into(),
            },
        ),
        1 => (
            Edit::AddNode { node: feature },
            Edit::Move {
                positions: vec![Position {
                    id: "fresh".into(),
                    x: 9.0,
                    y: 9.0,
                }],
            },
        ),
        2 => (
            Edit::AddNode { node: feature },
            Edit::Fold {
                ids: vec!["fresh".into()],
                folded: true,
            },
        ),
        3 => (Edit::AddNode { node: feature }, set("fresh", "mode", text)),
        4 => (
            Edit::AddNode { node: feature },
            Edit::Connect {
                edge: Edge {
                    id: "link".into(),
                    from: "fresh".into(),
                    out: "value".into(),
                    to: "feature".into(),
                    inlet: "value".into(),
                },
            },
        ),
        5 => (set(&n.id, "notes", "first"), set(&n.id, "notes", text)),
        6 => (
            Edit::Rename {
                id: n.id.clone(),
                title: "first".into(),
                detail: String::new(),
            },
            Edit::Rename {
                id: n.id.clone(),
                title: format!("{text} second"),
                detail: String::new(),
            },
        ),
        7 => {
            let wire = wire?;
            (
                Edit::PutItem {
                    item: Item {
                        id: "fresh".into(),
                        source: wire.from.clone(),
                        bucket: text.into(),
                        key: "k".into(),
                        variant: "v".into(),
                    },
                },
                Edit::PutCase {
                    case: Case {
                        id: "fresh-case".into(),
                        node: wire.to.clone(),
                        title: "t".into(),
                        inputs: vec!["fresh".into()],
                        assertion: Assertion::Groups,
                        field: String::new(),
                        expected: "1".into(),
                    },
                },
            )
        }
        8 => (
            Edit::Project {
                name: "first".into(),
                goal: "g".into(),
            },
            Edit::Project {
                name: format!("{text} second"),
                goal: "g".into(),
            },
        ),
        9 => (moved(11.5), moved(12.5)),
        10 => {
            let wire = wire?;
            (
                Edit::Disconnect {
                    id: wire.id.clone(),
                },
                Edit::Connect {
                    edge: Edge {
                        id: "again".into(),
                        ..wire.clone()
                    },
                },
            )
        }
        _ => (
            Edit::Fold {
                ids: vec![n.id.clone()],
                folded: !n.folded,
            },
            Edit::Fold {
                ids: vec![n.id.clone()],
                folded: n.folded,
            },
        ),
    })
}

proptest! {
    #![proptest_config(config(160))]

    #[test]
    fn reverting_an_edit_that_a_later_one_depends_on_is_refused(
        spec in scene(),
        pick in 0usize..240,
        text in "[a-z]{1,6}",
    ) {
        let s0 = spec.build(Partition::Spec);
        let Some((a, b)) = dependent_pair(&s0, pick, &text) else {
            return Err(TestCaseError::reject("nothing to wire"));
        };
        let s1 = apply(&s0, &a, false).map_err(|e| fail(format!("{a:?}: {e:#}")))?;
        let s2 = apply(&s1, &b, false).map_err(|e| fail(format!("{b:?}: {e:#}")))?;
        prop_assume!(differs(&s0, &s1));
        let before = bytes(&s2);
        let result = revert(&s2, &history(&s0, &s1));
        prop_assert!(result.is_err(), "revert of {a:?} should be refused after {b:?}");
        prop_assert_eq!(bytes(&s2), before);
    }
}

#[test]
fn an_immediate_revert_restores_the_meaning_and_a_second_one_is_refused() {
    let s0 = SceneSpec::minimal().build(Partition::Spec);
    let s1 = apply(
        &s0,
        &Edit::Project {
            name: "other".into(),
            goal: "goal".into(),
        },
        false,
    )
    .unwrap();
    let r = revert(&s1, &history(&s0, &s1)).unwrap();
    assert_eq!(r.fingerprint(), s0.fingerprint());
    assert_eq!(r.revision, s1.revision + 1);
    assert!(revert(&s0, &history(&s0, &s1)).is_err());
}

// ---------------------------------------------------------------------------
// (7) Round trip

proptest! {
    #![proptest_config(config(160))]

    #[test]
    fn serialize_then_parse_keeps_fingerprint_and_bytes(
        spec in scene(),
        steps in prop::collection::vec(intent(), 0..12),
    ) {
        let mut live = spec.build(Partition::Spec);
        for (n, i) in steps.iter().enumerate() {
            if let Some(p) = realize(&live, i, n)
                && let Ok(next) = apply(&live, &p.edit, p.instruction)
            {
                live = next;
            }
        }
        for text in [serde_json::to_vec(&live).unwrap(), serde_json::to_string(&live).unwrap().into_bytes()] {
            let parsed: Blueprint = serde_json::from_slice(&text).map_err(fail)?;
            prop_assert_eq!(parsed.fingerprint(), live.fingerprint());
            prop_assert_eq!(&parsed, &live);
            prop_assert_eq!(serde_json::to_vec(&parsed).unwrap(), text);
            validate(&parsed).map_err(|e| fail(format!("{e:#}")))?;
        }
    }
}

// ---------------------------------------------------------------------------
// (8) A rejected edit leaves the blueprint byte-identical

fn refused(b: &Blueprint, edit: &Edit) {
    let before = bytes(b);
    assert!(apply(b, edit, false).is_err(), "accepted: {edit:?}");
    assert!(
        apply(b, edit, true).is_err(),
        "accepted as instruction: {edit:?}"
    );
    assert_eq!(bytes(b), before, "{edit:?}");
}

proptest! {
    #![proptest_config(config(40))]

    #[test]
    fn invalid_addresses_connections_and_duplicate_ids_are_refused_without_a_trace(
        spec in scene(),
        picks in prop::collection::vec(intent(), 1..24),
    ) {
        let b = spec.build(Partition::Spec);
        let ghost = "ghost-id";
        let some_node = b.nodes[0].id.clone();
        let non_source = b.nodes.iter().find(|n| n.kind != NodeKind::Source).unwrap().id.clone();
        let item = |id: &str, source: &str| Item {
            id: id.into(),
            source: source.into(),
            bucket: "b".into(),
            key: "k".into(),
            variant: "v".into(),
        };
        let case = |id: &str, node: &str, inputs: Vec<String>| Case {
            id: id.into(),
            node: node.into(),
            title: "t".into(),
            inputs,
            assertion: Assertion::Groups,
            field: String::new(),
            expected: "1".into(),
        };
        let at = |id: &str, x: f64, y: f64| Position { id: id.into(), x, y };
        let wire = |from: &str, to: &str| Edge {
            id: "new-edge".into(),
            from: from.into(),
            out: "items".into(),
            to: to.into(),
            inlet: "in0".into(),
        };
        for edit in [
            Edit::Rename { id: ghost.into(), title: "t".into(), detail: String::new() },
            Edit::RemoveNode { id: ghost.into() },
            Edit::Disconnect { id: ghost.into() },
            Edit::RemoveCase { id: ghost.into() },
            Edit::RemoveItem { id: ghost.into() },
            Edit::Move { positions: vec![at(ghost, 1.0, 1.0)] },
            Edit::Move { positions: vec![at(&some_node, 1.0, 1.0), at(ghost, 1.0, 1.0)] },
            Edit::Move { positions: vec![at(&some_node, f64::NAN, 1.0)] },
            Edit::Move { positions: vec![at(&some_node, 1.0, f64::INFINITY)] },
            Edit::Move { positions: vec![] },
            Edit::Fold { ids: vec![ghost.into()], folded: true },
            Edit::Fold { ids: vec![], folded: true },
            Edit::Fold { ids: vec![some_node.clone(), some_node.clone()], folded: true },
            Edit::SetValue { node: ghost.into(), field: "mode".into(), value: "v".into(), kind: Kind::Decision, reason: "r".into() },
            Edit::SetValue { node: some_node.clone(), field: "bad field".into(), value: "v".into(), kind: Kind::Decision, reason: "r".into() },
            Edit::PutCase { case: case("new-case", ghost, vec![]) },
            Edit::PutCase { case: case("new-case", &non_source, vec!["no-such-item".into()]) },
            Edit::PutItem { item: item("new-item", ghost) },
            Edit::PutItem { item: item("new-item", &non_source) },
            Edit::Connect { edge: wire(ghost, &some_node) },
            Edit::Connect { edge: wire(&some_node, ghost) },
        ] {
            refused(&b, &edit);
        }
        // A duplicate ID is refused whichever kind of object already owns it.
        let owners = [
            b.nodes.last().map(|x| x.id.clone()),
            b.edges.last().map(|x| x.id.clone()),
            b.items.last().map(|x| x.id.clone()),
            b.cases.last().map(|x| x.id.clone()),
            b.records.last().map(|x| x.id.clone()),
        ];
        for id in owners.into_iter().flatten() {
            refused(&b, &Edit::AddNode { node: plain_node(&id, NodeKind::Feature) });
            refused(&b, &Edit::Connect {
                edge: Edge { id: id.clone(), from: "feature".into(), out: "value".into(), to: "feature".into(), inlet: "value".into() },
            });
            if !b.items.iter().any(|x| x.id == id) {
                refused(&b, &Edit::PutItem { item: item(&id, "s0") });
            }
            if !b.cases.iter().any(|x| x.id == id) {
                refused(&b, &Edit::PutCase { case: case(&id, "r0", vec![]) });
            }
        }
        // Whatever the documented rules reject, the engine rejects and does not
        // touch the blueprint; whatever they allow, it takes.
        let mut live = b.clone();
        for (n, i) in picks.iter().enumerate() {
            let Some(p) = realize(&live, i, n) else { continue };
            let result = apply(&live, &p.edit, p.instruction);
            let before = bytes(&live);
            if let Some(expected) = p.expect_ok {
                prop_assert_eq!(result.is_ok(), expected, "{:?}: {:?}", p.edit, result.as_ref().err());
            }
            match result {
                Ok(next) => live = next,
                Err(_) => prop_assert_eq!(bytes(&live), before),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Regressions found by the properties above

#[test]
fn a_derived_record_id_may_not_collide_with_another_kind_of_object() {
    // Superseding the assumption A04 derives the record ID D04 (or G04). An item,
    // check, connection or feature that already owns that ID must not make
    // the approval or the edit fail.
    for owner in ["D04", "G04", "A04x"] {
        let mut b = SceneSpec::empty_project();
        b.nodes.push(plain_node("r", NodeKind::Resolver));
        b.nodes.push(plain_node("s", NodeKind::Source));
        b.records.push(Record {
            id: "A04".into(),
            node: "r".into(),
            field: "partition".into(),
            value: "key".into(),
            kind: Kind::Assumption,
            origin: Origin::Agent,
            reason: "assumed".into(),
            supersedes: None,
        });
        b.items.push(Item {
            id: owner.into(),
            source: "s".into(),
            bucket: "b".into(),
            key: "k".into(),
            variant: "v".into(),
        });
        validate(&b).unwrap();
        let p = Proposal {
            node: "r".into(),
            field: "partition".into(),
            value: "bucket+key".into(),
            reason: "why".into(),
        };
        let approved = approve(&b, &p).unwrap();
        assert_eq!(approved.records.len(), 2);
        assert_eq!(
            approved.current("r", "partition").unwrap().origin,
            Origin::Confirmed
        );
        validate(&approved).unwrap();
        for kind in [Kind::Decision, Kind::Guard, Kind::Assumption] {
            let edit = Edit::SetValue {
                node: "r".into(),
                field: "partition".into(),
                value: "key".into(),
                kind,
                reason: "r".into(),
            };
            validate(&apply(&b, &edit, false).unwrap()).unwrap();
        }
    }
}
