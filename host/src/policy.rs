//! Compute grouping and checks from the active graph. The exported program
//! contains only evaluation inputs, never history or precomputed outcomes.
use crate::domain::*;
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
struct Resolver<'a> {
    id: &'a str,
    sources: BTreeSet<&'a str>,
    consumers: BTreeSet<&'a str>,
    partition: &'a str,
    preview: Option<&'a str>,
}

#[derive(Serialize)]
struct Program<'a> {
    focus: &'a str,
    resolvers: Vec<Resolver<'a>>,
    items: Vec<&'a Item>,
    cases: &'a [Case],
    fields: Vec<(&'a str, &'a str, &'a str)>,
}

fn matches_variant(variant: &str, expected: &str) -> bool {
    variant == expected
        || (expected == "RAW"
            && !variant.eq_ignore_ascii_case("JPG")
            && !variant.eq_ignore_ascii_case("JPEG"))
}

fn collision(group: &[&Item]) -> bool {
    group.iter().any(|item| item.bucket != group[0].bucket)
}

impl Resolver<'_> {
    // Rows arrive in stable ID order. Partition only the selected originals,
    // so unrelated items cannot influence a check's preview or collision.
    fn group<'a>(&self, rows: &[&'a Item], inputs: &[String]) -> Option<Vec<Vec<&'a Item>>> {
        let mut wanted: BTreeSet<_> = inputs.iter().map(String::as_str).collect();
        let mut groups = BTreeMap::<_, Vec<_>>::new();
        for &item in rows {
            if !self.sources.contains(item.source.as_str())
                || (!inputs.is_empty() && !wanted.remove(item.id.as_str()))
            {
                continue;
            }
            let bucket = (self.partition == "bucket+key").then_some(&item.bucket);
            groups.entry((bucket, &item.key)).or_default().push(item);
        }
        if !wanted.is_empty() {
            return None;
        }
        let mut groups: Vec<_> = groups.into_values().collect();
        groups.sort_unstable_by_key(|group| &group[0].id);
        Some(groups)
    }

    fn choose<'a>(&self, group: &[&'a Item]) -> &'a Item {
        let Some(preference) = self.preview else {
            return group[0];
        };
        group
            .iter()
            .copied()
            .find(|item| item.variant == preference)
            .or_else(|| {
                group
                    .iter()
                    .copied()
                    .find(|item| matches_variant(&item.variant, preference))
            })
            .unwrap_or(group[0])
    }
}

impl<'a> Program<'a> {
    fn new(b: &'a Blueprint, focus: &'a str) -> Result<Self> {
        let mut resolvers = Vec::new();
        for node in b.nodes.iter().filter(|n| n.kind == NodeKind::Resolver) {
            let partition = b.value(&node.id, "partition").unwrap_or(DEFAULT_PARTITION);
            ensure!(
                matches!(partition, "key" | "bucket+key"),
                "Invalid partition on {}",
                node.id
            );
            resolvers.push(Resolver {
                id: &node.id,
                sources: b
                    .edges
                    .iter()
                    .filter(|e| e.to == node.id)
                    .map(|e| e.from.as_str())
                    .collect(),
                consumers: b
                    .edges
                    .iter()
                    .filter(|e| e.from == node.id)
                    .map(|e| e.to.as_str())
                    .collect(),
                partition,
                preview: b.value(&node.id, "preview"),
            });
        }
        let connected: BTreeSet<_> = resolvers.iter().flat_map(|r| &r.sources).copied().collect();
        let mut items: Vec<_> = b
            .items
            .iter()
            .filter(|i| connected.contains(i.source.as_str()))
            .collect();
        items.sort_unstable_by_key(|item| &item.id);
        let needed: BTreeSet<_> = b
            .cases
            .iter()
            .filter(|c| c.assertion == Assertion::Value)
            .map(|c| (&c.node, &c.field))
            .collect();
        let mut fields: Vec<_> = b
            .active()
            .filter(|r| needed.contains(&(&r.node, &r.field)))
            .map(|r| (r.node.as_str(), r.field.as_str(), r.value.as_str()))
            .collect();
        fields.sort_unstable();
        // The code names the resolver it runs, not the node that happened to be selected. So the
        // same project gives the same code whether nothing, the resolver or one of its
        // neighbours has the focus, and a preview differs from it only by what it changes.
        let focus = resolvers
            .iter()
            .find(|r| r.id == focus || r.sources.contains(focus) || r.consumers.contains(focus))
            .or_else(|| resolvers.first())
            .map_or("", |r| r.id);
        Ok(Self {
            focus,
            resolvers,
            items,
            cases: &b.cases,
            fields,
        })
    }

    fn adjacent(&self, node: &str) -> Option<&Resolver<'a>> {
        self.resolvers
            .iter()
            .find(|r| r.id == node || r.sources.contains(node) || r.consumers.contains(node))
    }

    fn check(&self, case: &Case) -> CheckResult {
        let mut result = CheckResult {
            id: case.id.clone(),
            node: case.node.clone(),
            title: case.title.clone(),
            inputs: case.inputs.clone(),
            expected: case.expected.clone(),
            observed: String::new(),
            passed: false,
        };
        // Field checks need no resolver unless the case names specific inputs.
        if case.assertion == Assertion::Value {
            if !case.inputs.is_empty()
                && self
                    .adjacent(&case.node)
                    .and_then(|r| r.group(&self.items, &case.inputs))
                    .is_none()
            {
                result.observed = "Missing or disconnected input".into();
                return result;
            }
            if let Some((_, _, value)) = self
                .fields
                .iter()
                .find(|(n, f, _)| *n == case.node && *f == case.field)
            {
                result.observed = (*value).into();
                result.passed = result.observed == result.expected;
            } else {
                result.observed = "Missing field".into();
            }
            return result;
        }

        let Some(resolver) = self.adjacent(&case.node) else {
            result.observed = "No connected resolver".into();
            return result;
        };
        let Some(groups) = resolver.group(&self.items, &case.inputs) else {
            result.observed = "Missing or disconnected input".into();
            return result;
        };
        result.observed = match case.assertion {
            Assertion::Groups => groups.len().to_string(),
            Assertion::Originals => groups.iter().map(Vec::len).sum::<usize>().to_string(),
            Assertion::Collisions => groups.iter().filter(|g| collision(g)).count().to_string(),
            Assertion::Preview => {
                let Some(group) = groups.first() else {
                    result.observed = "No preview".into();
                    return result;
                };
                let variant = &resolver.choose(group).variant;
                if result.expected == "$preference" {
                    result.expected = resolver.preview.unwrap_or(&group[0].variant).into();
                }
                result.passed = matches_variant(variant, &result.expected);
                result.observed = variant.clone();
                return result;
            }
            Assertion::Value => unreachable!(),
        };
        result.passed = result.observed == result.expected;
        result
    }

    fn code(&self) -> Result<String> {
        // All property names are fixed by the schema. User text occurs only
        // in JSON values. Escape HTML end tags and line separators as well.
        let data = serde_json::to_string_pretty(self)?
            .replace('<', "\\u003c")
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029");
        Ok(format!("const data = {data};\n{MODULE}"))
    }
}

pub fn evaluate(b: &Blueprint, focus: &str) -> Result<Evaluation> {
    let program = Program::new(b, focus)?;
    let mut groups = Vec::new();
    // A navigation fallback is useful for a blank selection, but must never
    // substitute one feature's grouping rules for another feature's checks.
    if let Some(resolver) = program
        .adjacent(focus)
        .or_else(|| program.resolvers.first())
    {
        for group in resolver.group(&program.items, &[]).unwrap_or_default() {
            groups.push(Group {
                inputs: group.iter().map(|item| item.id.clone()).collect(),
                preview: resolver.choose(&group).id.clone(),
                collision: collision(&group),
            });
        }
    }
    let checks: Vec<_> = b.cases.iter().map(|case| program.check(case)).collect();
    Ok(Evaluation {
        originals: groups.iter().map(|g| g.inputs.len()).sum(),
        collisions: groups.iter().filter(|g| g.collision).count(),
        groups,
        passed: checks.iter().filter(|check| check.passed).count(),
        checks,
        code: program.code()?,
        test_code: TEST_MODULE.into(),
    })
}

/// What a proposal is about, once it is well formed for this blueprint: the record that holds
/// the field and the value the field has now. The one field that may have no record is the
/// partition of a resolver. The engine then uses the default key, so that is its current value.
struct Subject<'a> {
    record: Option<&'a Record>,
    current: &'a str,
}

fn subject<'a>(b: &'a Blueprint, p: &Proposal) -> Result<Subject<'a>> {
    let node = b.node(&p.node)?;
    ensure!(
        valid_id(&p.node)
            && !p.field.trim().is_empty()
            && !p.value.trim().is_empty()
            && !p.reason.trim().is_empty(),
        "A proposal requires a feature, field, value and reason"
    );
    let record = b.current(&p.node, &p.field);
    let current = match record {
        Some(record) => record.value.as_str(),
        None => b
            .default_value(&p.node, &p.field)
            .context("Proposal field does not exist")?,
    };
    ensure!(
        record.is_none_or(|r| r.kind != Kind::Guard),
        "Cannot change a guard"
    );
    if node.kind == NodeKind::Resolver && p.field == "partition" {
        ensure!(
            matches!(p.value.as_str(), "key" | "bucket+key"),
            "Invalid partition"
        );
    }
    Ok(Subject { record, current })
}

/// Whether a proposal names a field that a preview may judge: one with a record, or the
/// partition of a resolver. `context.preview` and `project.impact` refuse every other field alike.
pub fn proposable(b: &Blueprint, p: &Proposal) -> bool {
    b.current(&p.node, &p.field).is_some() || b.default_value(&p.node, &p.field).is_some()
}

/// What a confirmation must hold. Unlike a preview it may keep the value: confirming an
/// assumption as it stands changes who stands behind the value, not the value. Any other
/// confirmation has to change the field, exactly as a preview does.
pub fn confirmable(b: &Blueprint, p: &Proposal) -> Result<()> {
    let current = subject(b, p)?;
    if current.current == p.value && current.record.is_some_and(|r| r.kind == Kind::Assumption) {
        return Ok(());
    }
    impact(b, p).map(|_| ())
}

pub fn impact(b: &Blueprint, p: &Proposal) -> Result<Impact> {
    let current = subject(b, p)?;
    ensure!(
        current.current != p.value,
        "Proposal does not change the field"
    );

    let mut candidate = b.clone();
    let replaced = match current.record {
        Some(record) => {
            candidate
                .records
                .iter_mut()
                .find(|r| r.id == record.id)
                .context("Missing proposal record")?
                .value
                .clone_from(&p.value);
            Some(record.id.as_str())
        }
        // A first record only adds to the active ones. Evaluation never reads its ID.
        None => {
            candidate.records.push(Record {
                id: "candidate".into(),
                node: p.node.clone(),
                field: p.field.clone(),
                value: p.value.clone(),
                kind: Kind::Decision,
                origin: Origin::Confirmed,
                reason: p.reason.clone(),
                supersedes: None,
            });
            None
        }
    };
    Ok(Impact {
        proposal: p.clone(),
        before: evaluate(b, &p.node)?,
        after: evaluate(&candidate, &p.node)?,
        affected: b.downstream(&p.node),
        preserved: b
            .active()
            .filter(|r| Some(r.id.as_str()) != replaced)
            .map(|r| r.id.clone())
            .collect(),
    })
}

/// A shelf of goods in a domain of its own: one source, one resolver with no partition record,
/// one check and three items, two of which share a key in different buckets. Grouping by key
/// alone gives two groups and a collision. The check wants three groups.
#[cfg(test)]
pub(crate) fn shelf() -> Blueprint {
    use crate::edit::apply;
    let node = |id: &str, kind| Edit::AddNode {
        node: Node {
            id: id.into(),
            title: id.into(),
            detail: String::new(),
            kind,
            x: 0.0,
            y: 0.0,
            folded: false,
        },
    };
    let wire = |id: &str, from: &str, out: &str, to: &str, inlet: &str| Edit::Connect {
        edge: Edge {
            id: id.into(),
            from: from.into(),
            out: out.into(),
            to: to.into(),
            inlet: inlet.into(),
        },
    };
    let item = |id: &str, bucket: &str, key: &str| Edit::PutItem {
        item: Item {
            id: id.into(),
            source: "shelf".into(),
            bucket: bucket.into(),
            key: key.into(),
            variant: "JPG".into(),
        },
    };
    let edits = [
        node("shelf", NodeKind::Source),
        node("tidy", NodeKind::Resolver),
        node("audit", NodeKind::Check),
        wire("w1", "shelf", "items", "tidy", "in0"),
        wire("w2", "tidy", "issues", "audit", "issues"),
        item("p1", "jar", "rice"),
        item("p2", "bag", "rice"),
        item("p3", "jar", "oats"),
        Edit::PutCase {
            case: Case {
                id: "c1".into(),
                node: "tidy".into(),
                title: "Three goods".into(),
                inputs: vec![],
                assertion: Assertion::Groups,
                field: String::new(),
                expected: "3".into(),
            },
        },
        Edit::SetValue {
            node: "tidy".into(),
            field: "preview".into(),
            value: "JPG".into(),
            kind: Kind::Assumption,
            reason: "The common variant.".into(),
        },
    ];
    edits.iter().fold(
        crate::samples::blank("Pantry", "Count the distinct goods."),
        |b, e| apply(&b, e, false).expect("a valid shelf"),
    )
}

const MODULE: &str = r#"
function adjacent(node) {
  return data.resolvers.find(r =>
    r.id === node || r.sources.includes(node) || r.consumers.includes(node));
}

function matchesVariant(variant, expected) {
  return variant === expected || (expected === "RAW" && !/^jpe?g$/i.test(variant));
}

// Input rows are ordered by stable ID. A Map retains the first row's
// position, and JSON arrays distinguish tuples even with embedded separators.
function select(resolver, inputs) {
  const wanted = new Set(inputs);
  const groups = new Map();
  for (const item of data.items) {
    if (!resolver.sources.includes(item.source)) continue;
    if (inputs.length && !wanted.delete(item.id)) continue;
    const key = resolver.partition === "bucket+key"
      ? JSON.stringify([item.bucket, item.key]) : item.key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  if (wanted.size) return null;
  return Array.from(groups.values(), rows => ({
    rows,
    preview: rows.find(i => i.variant === resolver.preview)
      ?? rows.find(i => matchesVariant(i.variant, resolver.preview))
      ?? rows[0],
    collision: rows.some(i => i.bucket !== rows[0].bucket),
  }));
}

function originals(groups) {
  return groups.reduce((total, group) => total + group.rows.length, 0);
}

function collisions(groups) {
  return groups.filter(g => g.collision).length;
}

function check({ id, node, title, inputs, assertion, field, expected }) {
  const result = { id, node, title, inputs: [...inputs], expected, passed: false };
  const resolver = adjacent(node);
  if (assertion === "value") {
    if (inputs.length && (!resolver || !select(resolver, inputs))) {
      return { ...result, observed: "Missing or disconnected input" };
    }
    const row = data.fields.find(([n, f]) => n === node && f === field);
    if (!row) return { ...result, observed: "Missing field" };
    return { ...result, observed: row[2], passed: row[2] === expected };
  }
  if (!resolver) return { ...result, observed: "No connected resolver" };
  const groups = select(resolver, inputs);
  if (!groups) return { ...result, observed: "Missing or disconnected input" };
  if (assertion === "preview") {
    if (!groups.length) return { ...result, observed: "No preview" };
    if (expected === "$preference") {
      expected = resolver.preview ?? groups[0].rows[0].variant;
    }
    const observed = groups[0].preview.variant;
    return { ...result, expected, observed, passed: matchesVariant(observed, expected) };
  }
  const count = assertion === "groups" ? groups.length
    : assertion === "originals" ? originals(groups) : collisions(groups);
  const observed = String(count);
  return { ...result, observed, passed: observed === expected };
}

export function run() {
  const resolver = adjacent(data.focus) ?? data.resolvers[0];
  const groups = resolver ? select(resolver, []) : [];
  const checks = data.cases.map(check);
  return {
    originals: originals(groups),
    groups: groups.map(({ rows, preview, collision }) => ({
      inputs: rows.map(item => item.id), preview: preview.id, collision,
    })),
    collisions: collisions(groups),
    checks,
    passed: checks.filter(c => c.passed).length,
  };
}
"#;

const TEST_MODULE: &str = r#"import { run } from "./blueprint.mjs";

const result = run();
console.log(JSON.stringify(result));
if (result.checks.some(check => !check.passed)) process.exitCode = 1;
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{blank, frame_lab, inventory};
    use proptest::prelude::*;
    use std::{fs, process::Command};

    #[test]
    fn an_assumption_is_confirmable_as_it_stands_and_a_preview_must_change_it() {
        let b = frame_lab();
        let keep = |node: &str, field: &str| Proposal {
            node: node.into(),
            field: field.into(),
            value: b.value(node, field).expect("the field").into(),
            reason: "Confirmed as it stands.".into(),
        };
        let same = "Proposal does not change the field";
        // An assumption: the same value is a confirmation, and it is not a preview.
        let formats = keep("reader-B", "formats");
        confirmable(&b, &formats).expect("confirmable");
        assert_eq!(impact(&b, &formats).unwrap_err().to_string(), same);
        // A guard is never confirmed, with any value.
        assert_eq!(
            confirmable(&b, &keep("pair", "scope"))
                .unwrap_err()
                .to_string(),
            "Cannot change a guard"
        );
        // A changed value is held to what a preview is held to.
        let mut partition = keep("pair", "partition");
        partition.value = "stem".into();
        assert_eq!(
            confirmable(&b, &partition).unwrap_err().to_string(),
            "Invalid partition"
        );
        partition.value = "bucket+key".into();
        confirmable(&b, &partition).expect("a valid change");
        // Once confirmed, the same value has nothing left to confirm.
        let next = crate::edit::approve(&b, &formats).expect("approved");
        assert_eq!(confirmable(&next, &formats).unwrap_err().to_string(), same);
    }

    // Exercise both generated files and compare every public result field,
    // including the check order and the runner's failing process status.
    fn assert_node(e: &Evaluation) {
        let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        fs::write(dir.path().join("blueprint.mjs"), &e.code).unwrap();
        fs::write(dir.path().join("checks.mjs"), &e.test_code).unwrap();
        let output = Command::new("node")
            .current_dir(dir.path())
            .arg("checks.mjs")
            .output()
            .expect("Node.js is required to verify generated modules");
        assert_eq!(
            output.status.code(),
            Some(i32::from(e.passed != e.checks.len())),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let mut expected = serde_json::to_value(e).unwrap();
        let object = expected.as_object_mut().unwrap();
        object.remove("code");
        object.remove("testCode");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap(),
            expected
        );
    }

    fn summary(e: &Evaluation) -> (usize, usize, usize, usize) {
        (e.originals, e.groups.len(), e.collisions, e.passed)
    }

    fn case(id: &str, node: &str, assertion: Assertion, expected: &str) -> Case {
        Case {
            id: id.into(),
            node: node.into(),
            title: id.into(),
            inputs: vec![],
            assertion,
            field: String::new(),
            expected: expected.into(),
        }
    }

    fn partition(b: &Blueprint, value: &str) -> Proposal {
        Proposal {
            value: value.into(),
            ..proposal_for(b, "tidy").unwrap()
        }
    }

    #[test]
    fn the_partition_of_a_resolver_without_a_record_can_be_previewed() {
        let b = shelf();
        let original = b.clone();
        assert!(b.current("tidy", "partition").is_none());
        let p = proposal_for(&b, "tidy").unwrap();
        assert_eq!(
            (p.field.as_str(), p.value.as_str()),
            ("partition", "bucket+key")
        );
        assert!(proposable(&b, &p));
        confirmable(&b, &p).expect("confirmable");
        let change = impact(&b, &p).unwrap();
        // Nothing is written, and the default is what the preview compares against.
        assert_eq!(b, original);
        assert_eq!(change.proposal, p);
        assert_eq!(change.before, evaluate(&b, "tidy").unwrap());
        assert_eq!(summary(&change.before), (3, 2, 1, 0));
        assert_eq!(summary(&change.after), (3, 3, 0, 1));
        assert_eq!(change.before.groups[0].inputs, ["p1", "p2"]);
        assert_eq!(change.after.groups[0].inputs, ["p1"]);
        assert_eq!(change.affected, ["audit"]);
        // No record is replaced, so every active record is preserved.
        let active: Vec<_> = b.active().map(|r| r.id.clone()).collect();
        assert_eq!(active.len(), 1);
        assert_eq!(change.preserved, active);
        for e in [&change.before, &change.after] {
            assert_node(e);
        }
        // What is confirmed is what was previewed.
        let next = crate::edit::approve(&b, &p).expect("approved");
        assert_eq!(evaluate(&next, "tidy").unwrap(), change.after);
    }

    #[test]
    fn only_the_partition_of_a_resolver_may_lack_a_record_and_it_must_change() {
        let b = shelf();
        let refused = |p: &Proposal| {
            let preview = impact(&b, p).unwrap_err().to_string();
            assert_eq!(confirmable(&b, p).unwrap_err().to_string(), preview);
            preview
        };
        let same = "Proposal does not change the field";
        assert_eq!(refused(&partition(&b, "key")), same);
        assert_eq!(refused(&partition(&b, "stem")), "Invalid partition");
        let missing = "Proposal field does not exist";
        for (node, field) in [
            ("tidy", "formats"),
            ("tidy", "scope"),
            ("shelf", "partition"),
            ("audit", "partition"),
        ] {
            let p = Proposal {
                node: node.into(),
                field: field.into(),
                ..partition(&b, "bucket+key")
            };
            assert!(!proposable(&b, &p));
            assert_eq!(refused(&p), missing);
        }
        // A feature that is not there is not found, as ever.
        let nowhere = Proposal {
            node: "nowhere".into(),
            ..partition(&b, "bucket+key")
        };
        assert_eq!(refused(&nowhere), "Feature not found");
        // Once it has a record the field is judged against that record, as for any other.
        let next = crate::edit::approve(&b, &partition(&b, "bucket+key")).unwrap();
        assert_eq!(
            impact(&next, &partition(&next, "bucket+key"))
                .unwrap_err()
                .to_string(),
            same
        );
        let back = impact(&next, &partition(&next, "key")).unwrap();
        assert_eq!(back.after, evaluate(&b, "tidy").unwrap());
        let kept: Vec<_> = next
            .active()
            .filter(|r| r.field != "partition")
            .map(|r| r.id.clone())
            .collect();
        assert_eq!(back.preserved, kept);
    }

    #[test]
    fn frame_impact_preserves_inputs_history_and_preview() {
        let b = frame_lab();
        let original = b.clone();
        let p = proposal_for(&b, "pair").unwrap();
        let change = impact(&b, &p).unwrap();
        assert_eq!(b, original);
        assert_eq!(change.proposal, p);
        assert_eq!(change.affected, ["check", "gallery"]);
        assert_eq!(change.preserved, ["D01", "D02", "G03", "A07", "A09"]);
        assert_eq!(summary(&change.before), (5, 3, 1, 3));
        assert_eq!(summary(&change.after), (5, 4, 0, 4));
        assert_eq!(change.before.groups[1].inputs, ["a3", "b1"]);
        assert!(change.before.groups[1].collision);
        assert_eq!(change.after.groups[1].inputs, ["a3"]);
        assert_eq!(change.after.groups[2].inputs, ["b1"]);
        assert_eq!(change.before.checks[1].observed, "1");
        assert_eq!(change.after.checks[1].observed, "2");
        for e in [&change.before, &change.after] {
            assert_eq!(e.groups[0].inputs, ["a1", "a2"]);
            assert_eq!(e.groups[0].preview, "a2");
            assert_eq!(e.checks[3].observed, "JPG");
            assert_eq!(e.checks.len(), 4);
            assert_node(e);
        }
    }

    #[test]
    fn the_code_names_the_resolver_it_runs_whatever_has_the_focus() {
        let b = frame_lab();
        // Nothing selected, the resolver, a source of it and a consumer of it: one resolver runs.
        let none = evaluate(&b, "").unwrap();
        for focus in ["pair", "reader-A", "gallery"] {
            let focused = evaluate(&b, focus).unwrap();
            assert_eq!(focused.code, none.code, "focus {focus}");
            assert_eq!(summary(&focused), summary(&none));
        }
        assert!(
            none.code.contains("\"focus\": \"pair\""),
            "the code names the resolver"
        );
        // A preview differs from the current code only by what it changes.
        let p = proposal_for(&b, "pair").unwrap();
        let change = impact(&b, &p).unwrap();
        assert_eq!(change.before.code, none.code);
        assert_node(&none);
    }

    #[test]
    fn arbitrary_names_reordered_rows_and_another_source() {
        let mut b = frame_lab();
        b.name = "Renamed".into();
        for node in &mut b.nodes {
            node.title = "Duplicate display name".into();
        }
        for item in &mut b.items {
            item.key = format!("new/{}", item.key);
        }
        b.nodes.push(Node {
            id: "other".into(),
            ..b.nodes[0].clone()
        });
        b.items.push(Item {
            id: "other-item".into(),
            source: "other".into(),
            bucket: "third".into(),
            ..b.items[0].clone()
        });
        let disconnected = evaluate(&b, "unknown").unwrap();
        assert_eq!(summary(&disconnected), (5, 3, 1, 3));
        assert!(!disconnected.code.contains("other-item"));
        b.edges.push(Edge {
            id: "e3".into(),
            from: "other".into(),
            inlet: "in2".into(),
            ..b.edges[0].clone()
        });
        let p = proposal_for(&b, "pair").unwrap();
        let change = impact(&b, &p).unwrap();
        assert_eq!(summary(&change.before), (6, 3, 2, 3));
        assert_eq!(summary(&change.after), (6, 5, 0, 4));
        b.items.reverse();
        b.edges.reverse();
        assert_eq!(change, impact(&b, &p).unwrap());
        assert_node(&change.after);
    }

    #[test]
    fn independent_galleries_and_subsets_use_their_own_wiring() {
        let mut b = frame_lab();
        b.nodes.push(Node {
            id: "second".into(),
            ..b.nodes[2].clone()
        });
        b.nodes.push(Node {
            id: "view".into(),
            ..b.nodes[3].clone()
        });
        b.edges.push(Edge {
            id: "share".into(),
            to: "second".into(),
            ..b.edges[0].clone()
        });
        b.edges.push(Edge {
            id: "show".into(),
            from: "second".into(),
            to: "view".into(),
            ..b.edges[2].clone()
        });
        b.cases.push(case("all", "view", Assertion::Originals, "3"));
        b.cases
            .push(case("cross", "check", Assertion::Collisions, "1"));
        b.cases.push(Case {
            inputs: vec!["a1".into(), "a3".into()],
            ..case("subset", "pair", Assertion::Collisions, "0")
        });
        let first = evaluate(&b, "gallery").unwrap();
        let second = evaluate(&b, "view").unwrap();
        assert_eq!(summary(&first), (5, 3, 1, 6));
        assert_eq!(summary(&second), (3, 2, 0, 6));
        assert_eq!(second.groups[0].preview, "a1");
        assert_eq!(first.checks, second.checks);
        assert_node(&second);

        b.edges.retain(|e| e.id != "eb" && e.id != "show");
        let disconnected = evaluate(&b, "reader-A").unwrap();
        assert_eq!(summary(&disconnected), (3, 2, 0, 3));
        for i in [1, 2] {
            assert!(!disconnected.checks[i].passed);
            assert!(disconnected.checks[i].observed.contains("disconnected"));
        }
        assert_eq!(disconnected.checks[4].observed, "No connected resolver");
        assert_node(&disconnected);
    }

    #[test]
    fn explicit_inputs_must_be_connected_even_for_field_checks() {
        let mut b = frame_lab();
        b.cases = vec![
            Case {
                inputs: vec!["b1".into()],
                field: "preview".into(),
                ..case("field", "pair", Assertion::Value, "JPG")
            },
            Case {
                inputs: vec!["a2".into()],
                ..case("variant", "pair", Assertion::Preview, "JPG")
            },
            Case {
                field: "missing".into(),
                ..case("absent", "pair", Assertion::Value, "Missing field")
            },
        ];
        assert_eq!(evaluate(&b, "pair").unwrap().passed, 2);
        b.edges.retain(|e| e.id != "eb");
        let e = evaluate(&b, "pair").unwrap();
        assert_eq!(e.passed, 1);
        assert!(e.checks[0].observed.contains("disconnected"));
        assert!(e.checks[1].passed);
        assert!(!e.checks[2].passed);
        assert_node(&e);
    }

    #[test]
    fn preview_uses_raw_alias_and_a_stable_fallback() {
        let mut b = frame_lab();
        b.items[0].variant = "JPG".into();
        b.items[1].variant = "NEF".into();
        let mut p = proposal_for(&b, "pair").unwrap();
        p.field = "preview".into();
        p.value = "RAW".into();
        let raw = impact(&b, &p).unwrap().after;
        assert_eq!(raw.groups[0].preview, "a2");
        assert_eq!(raw.checks[3].expected, "RAW");
        assert_eq!(raw.checks[3].observed, "NEF");
        assert!(raw.checks[3].passed);
        assert_node(&raw);
        p.value = "absent".into();
        let fallback = impact(&b, &p).unwrap().after;
        assert_eq!(fallback.groups[0].preview, "a1");
        assert!(!fallback.checks[3].passed);
        b.records.clear();
        let defaults = evaluate(&b, "pair").unwrap();
        assert_eq!(defaults.groups[0].preview, "a1");
        assert!(defaults.checks[3].passed);
    }

    #[test]
    fn inventory_and_blank_are_live() {
        let b = inventory();
        let result = impact(&b, &proposal_for(&b, "pair").unwrap()).unwrap();
        assert_eq!(summary(&result.before), (6, 3, 2, 1));
        assert_eq!(summary(&result.after), (6, 5, 0, 3));
        assert_eq!(result.after.groups[0].preview, "stock-1");
        assert_node(&result.after);
        let empty = evaluate(&blank("new", ""), "").unwrap();
        assert_eq!(summary(&empty), (0, 0, 0, 0));
        assert!(empty.checks.is_empty());
        assert_node(&empty);
    }

    #[test]
    fn proposals_require_an_existing_editable_field_and_a_change() {
        let mut b = frame_lab();
        let p = proposal_for(&b, "pair").unwrap();
        for (node, field, value, reason) in [
            ("unknown", "partition", "key", "change"),
            ("pair", "scope", "replace guard", "change"),
            ("pair", "unknown", "x", "change"),
            ("pair", "partition", "bucket/key", "change"),
            ("pair", "partition", "key", "change"),
            ("pair", "preview", " ", "change"),
            ("pair", "preview", "RAW", "\t"),
        ] {
            assert!(
                impact(
                    &b,
                    &Proposal {
                        node: node.into(),
                        field: field.into(),
                        value: value.into(),
                        reason: reason.into(),
                    }
                )
                .is_err()
            );
        }
        // Without its record the partition of a resolver is still the default key. The correction
        // is a preview now, and the default itself is no change (docs/protocol.md, project.impact).
        b.records.retain(|r| r.field != "partition");
        assert!(impact(&b, &p).is_ok());
        assert!(
            impact(
                &b,
                &Proposal {
                    value: "key".into(),
                    ..p
                }
            )
            .is_err()
        );
        assert_eq!(evaluate(&b, "pair").unwrap().groups.len(), 3);
    }

    #[test]
    fn feature_values_are_inert_and_only_active_records_are_preserved() {
        let mut b = blank("features", "");
        let sample = frame_lab();
        for id in ["start", "middle", "end"] {
            b.nodes.push(Node {
                id: id.into(),
                kind: NodeKind::Feature,
                ..sample.nodes[0].clone()
            });
        }
        for (from, to) in [("start", "middle"), ("middle", "end")] {
            b.edges.push(Edge {
                id: format!("{from}-{to}"),
                from: from.into(),
                to: to.into(),
                out: "value".into(),
                inlet: "value".into(),
            });
        }
        let text = "\";\nthrow new Error('injected'); // </script>\u{2028}\u{2029} ${literal}";
        let field = "__proto__";
        let old = Record {
            id: "prior".into(),
            node: "start".into(),
            field: field.into(),
            value: "historical".into(),
            ..sample.records[0].clone()
        };
        b.records.push(old.clone());
        b.records.push(Record {
            id: "current".into(),
            value: "initial".into(),
            supersedes: Some(old.id.clone()),
            ..old.clone()
        });
        b.records.push(Record {
            id: "separate".into(),
            node: "end".into(),
            value: "independent".into(),
            ..old
        });
        b.cases.push(Case {
            field: field.into(),
            title: text.into(),
            ..case("custom", "start", Assertion::Value, text)
        });
        let p = Proposal {
            node: "start".into(),
            field: field.into(),
            value: text.into(),
            reason: "replace".into(),
        };
        let change = impact(&b, &p).unwrap();
        assert_eq!(change.affected, ["end", "middle"]);
        assert_eq!(change.preserved, ["separate"]);
        assert_eq!(change.before.checks[0].observed, "initial");
        assert_eq!(change.after.checks[0].observed, text);
        assert_eq!(change.after.passed, 1);
        assert!(!change.after.code.contains("historical"));
        assert!(!change.after.code.contains("</script>"));
        assert_node(&change.after);
    }

    #[test]
    fn tuple_components_can_contain_separators() {
        let mut b = frame_lab();
        b.cases.clear();
        b.items.clear();
        for separator in ["/", "|", ":", "\0", "\n", "::", "💡"] {
            for (bucket, key) in [
                (format!("left{separator}middle"), "right".into()),
                ("left".into(), format!("middle{separator}right")),
            ] {
                b.items.push(Item {
                    id: format!("row{}", b.items.len()),
                    source: "reader-A".into(),
                    bucket,
                    key,
                    variant: "v".into(),
                });
            }
        }
        let e = impact(&b, &proposal_for(&b, "pair").unwrap())
            .unwrap()
            .after;
        assert_eq!(e.groups.len(), b.items.len());
        assert_node(&e);
    }

    proptest! {
        #[test]
        fn grouping_is_a_partition_of_the_connected_rows(
            keys in prop::collection::vec(("[ab/:|]{0,3}", "[ab/:|]{0,3}"), 0..25),
            scoped in any::<bool>(),
        ) {
            let mut b = frame_lab();
            b.cases.clear();
            b.items = keys.iter().enumerate().map(|(i, (bucket, key))| Item {
                id: format!("r{i}"), source: b.nodes[i % 2].id.clone(),
                bucket: bucket.clone(), key: key.clone(), variant: "v".into(),
            }).collect();
            if scoped {
                b.records.iter_mut().find(|r| r.field == "partition").unwrap().value = "bucket+key".into();
            }
            let result = evaluate(&b, "pair").unwrap();
            prop_assert_eq!(result.originals, b.items.len());
            let mut membership = BTreeMap::new();
            for (index, group) in result.groups.iter().enumerate() {
                prop_assert!(group.inputs.contains(&group.preview));
                for input in &group.inputs {
                    prop_assert!(membership.insert(input, index).is_none());
                }
            }
            for a in &b.items {
                for other in &b.items {
                    let equal = a.key == other.key && (!scoped || a.bucket == other.bucket);
                    prop_assert_eq!(membership[&a.id] == membership[&other.id], equal);
                }
            }
            b.items.reverse();
            prop_assert_eq!(evaluate(&b, "pair").unwrap().groups, result.groups);
        }
    }
}
