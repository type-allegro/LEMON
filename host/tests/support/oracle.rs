//! An independent model of docs/engine.md. It reads only the Blueprint's data
//! and never calls the engine. Group order is the stable order of item IDs.
use lemonade_host::domain::*;
use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub id: String,
    pub passed: bool,
    /// None means the document only requires a visible, non-empty failure text.
    pub observed: Option<String>,
    /// The expected text after `$preference` is resolved, when it is defined.
    pub expected: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Shown {
    pub ids: Vec<String>,
    pub preview: String,
    pub collision: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    pub originals: usize,
    pub groups: Vec<Shown>,
    pub collisions: usize,
    pub checks: Vec<Check>,
    pub passed: usize,
}

/// The value a field currently has: the one record nobody supersedes.
pub fn active_value(b: &Blueprint, node: &str, field: &str) -> Option<String> {
    let replaced: BTreeSet<&str> = b
        .records
        .iter()
        .filter_map(|r| r.supersedes.as_deref())
        .collect();
    b.records
        .iter()
        .rfind(|r| r.node == node && r.field == field && !replaced.contains(r.id.as_str()))
        .map(|r| r.value.clone())
}

fn bucket_and_key(b: &Blueprint, resolver: &str) -> bool {
    active_value(b, resolver, "partition").as_deref() == Some("bucket+key")
}

fn preference(b: &Blueprint, resolver: &str) -> Option<String> {
    active_value(b, resolver, "preview")
}

fn is_jpg(variant: &str) -> bool {
    variant.eq_ignore_ascii_case("jpg") || variant.eq_ignore_ascii_case("jpeg")
}

/// A variant satisfies a wish if it is the wish, or the wish is RAW and the
/// variant is a camera original that is not a JPG.
fn satisfies(variant: &str, wish: &str) -> bool {
    variant == wish || (wish == "RAW" && !is_jpg(variant))
}

fn sources_of(b: &Blueprint, resolver: &str) -> BTreeSet<String> {
    b.edges
        .iter()
        .filter(|e| e.to == resolver)
        .map(|e| e.from.clone())
        .collect()
}

/// Groups of the connected items, optionally restricted to a subset. None when
/// a named input is absent or not connected.
pub fn groups<'a>(
    b: &'a Blueprint,
    resolver: &str,
    inputs: &[String],
) -> Option<Vec<Vec<&'a Item>>> {
    let wired = sources_of(b, resolver);
    let mut pool: Vec<&Item> = b
        .items
        .iter()
        .filter(|i| wired.contains(&i.source))
        .collect();
    pool.sort_by(|a, z| a.id.cmp(&z.id));
    if !inputs.is_empty() {
        for wanted in inputs {
            if !pool.iter().any(|i| &i.id == wanted) {
                return None;
            }
        }
        pool.retain(|i| inputs.contains(&i.id));
    }
    let tuple = bucket_and_key(b, resolver);
    let mut out: Vec<Vec<&Item>> = Vec::new();
    for item in pool {
        let home = out.iter().position(|g| {
            let first = g[0];
            first.key == item.key && (!tuple || first.bucket == item.bucket)
        });
        match home {
            Some(i) => out[i].push(item),
            None => out.push(vec![item]),
        }
    }
    Some(out)
}

pub fn collides(group: &[&Item]) -> bool {
    group.iter().any(|i| i.bucket != group[0].bucket)
}

pub fn chosen<'a>(b: &Blueprint, resolver: &str, group: &[&'a Item]) -> &'a Item {
    let Some(wish) = preference(b, resolver) else {
        return group[0];
    };
    group
        .iter()
        .copied()
        .find(|i| i.variant == wish)
        .or_else(|| group.iter().copied().find(|i| satisfies(&i.variant, &wish)))
        .unwrap_or(group[0])
}

fn neighbours(b: &Blueprint, node: &str) -> Vec<String> {
    b.nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Resolver)
        .filter(|r| {
            r.id == node
                || b.edges
                    .iter()
                    .any(|e| (e.to == r.id && e.from == node) || (e.from == r.id && e.to == node))
        })
        .map(|r| r.id.clone())
        .collect()
}

pub fn check(b: &Blueprint, case: &Case) -> Check {
    let mut result = Check {
        id: case.id.clone(),
        passed: false,
        observed: None,
        expected: Some(case.expected.clone()),
    };
    let own = neighbours(b, &case.node);
    let resolver = own.first();
    if case.assertion == Assertion::Value {
        if !case.inputs.is_empty() {
            let reachable = resolver.is_some_and(|r| groups(b, r, &case.inputs).is_some());
            if !reachable {
                return result;
            }
        }
        if let Some(value) = active_value(b, &case.node, &case.field) {
            result.passed = value == case.expected;
            result.observed = Some(value);
        }
        return result;
    }
    let Some(resolver) = resolver else {
        return result;
    };
    let Some(found) = groups(b, resolver, &case.inputs) else {
        return result;
    };
    let text = match case.assertion {
        Assertion::Groups => found.len().to_string(),
        Assertion::Originals => found.iter().map(Vec::len).sum::<usize>().to_string(),
        Assertion::Collisions => found.iter().filter(|g| collides(g)).count().to_string(),
        Assertion::Preview => {
            let Some(first) = found.first() else {
                result.expected = None;
                return result;
            };
            let wish = if case.expected == "$preference" {
                preference(b, resolver).unwrap_or_else(|| first[0].variant.clone())
            } else {
                case.expected.clone()
            };
            let picked = chosen(b, resolver, first);
            result.passed = satisfies(&picked.variant, &wish);
            result.observed = Some(picked.variant.clone());
            result.expected = Some(wish);
            return result;
        }
        Assertion::Value => unreachable!(),
    };
    result.passed = text == case.expected;
    result.observed = Some(text);
    result
}

/// The summary of the focused resolver and every check, in case order.
pub fn evaluate(b: &Blueprint, focus: &str) -> Model {
    let resolver = neighbours(b, focus).into_iter().next().or_else(|| {
        b.nodes
            .iter()
            .find(|n| n.kind == NodeKind::Resolver)
            .map(|n| n.id.clone())
    });
    let mut shown = Vec::new();
    if let Some(r) = &resolver {
        for g in groups(b, r, &[]).unwrap_or_default() {
            shown.push(Shown {
                ids: g.iter().map(|i| i.id.clone()).collect(),
                preview: chosen(b, r, &g).id.clone(),
                collision: collides(&g),
            });
        }
    }
    let checks: Vec<_> = b.cases.iter().map(|c| check(b, c)).collect();
    Model {
        originals: shown.iter().map(|g| g.ids.len()).sum(),
        collisions: shown.iter().filter(|g| g.collision).count(),
        passed: checks.iter().filter(|c| c.passed).count(),
        groups: shown,
        checks,
    }
}

/// Compares the engine's answer with the model. Returns the first difference.
pub fn compare(model: &Model, engine: &Evaluation) -> Result<(), String> {
    if model.originals != engine.originals {
        return Err(format!(
            "originals {} != {}",
            model.originals, engine.originals
        ));
    }
    if model.collisions != engine.collisions {
        return Err(format!(
            "collisions {} != {}",
            model.collisions, engine.collisions
        ));
    }
    if model.passed != engine.passed {
        return Err(format!("passed {} != {}", model.passed, engine.passed));
    }
    let got: Vec<_> = engine
        .groups
        .iter()
        .map(|g| Shown {
            ids: g.inputs.clone(),
            preview: g.preview.clone(),
            collision: g.collision,
        })
        .collect();
    if got != model.groups {
        return Err(format!("groups {:?} != {:?}", model.groups, got));
    }
    if model.checks.len() != engine.checks.len() {
        return Err("check count".into());
    }
    for (want, got) in model.checks.iter().zip(&engine.checks) {
        if want.id != got.id || want.passed != got.passed {
            return Err(format!(
                "check {}: model {:?}, engine {:?}",
                want.id, want, got
            ));
        }
        match &want.observed {
            Some(text) if text != &got.observed => {
                return Err(format!(
                    "check {} observed {:?} != {:?}",
                    want.id, text, got.observed
                ));
            }
            None if got.observed.is_empty() => {
                return Err(format!("check {} failed invisibly", want.id));
            }
            _ => {}
        }
        if let Some(text) = &want.expected
            && text != &got.expected
        {
            return Err(format!(
                "check {} expected {:?} != {:?}",
                want.id, text, got.expected
            ));
        }
    }
    Ok(())
}

/// The documented connection rules, used as an acceptance oracle.
pub fn connection_allowed(b: &Blueprint, e: &Edge) -> bool {
    let taken = |id: &str| {
        b.nodes.iter().any(|n| n.id == id)
            || b.edges.iter().any(|x| x.id == id)
            || b.items.iter().any(|x| x.id == id)
            || b.cases.iter().any(|x| x.id == id)
            || b.records.iter().any(|x| x.id == id)
    };
    let (Some(from), Some(to)) = (
        b.nodes.iter().find(|n| n.id == e.from),
        b.nodes.iter().find(|n| n.id == e.to),
    ) else {
        return false;
    };
    let output = match (from.kind, e.out.as_str()) {
        (NodeKind::Source, "items") => "items",
        (NodeKind::Resolver, "groups") => "groups",
        (NodeKind::Resolver, "issues") => "issues",
        (NodeKind::Feature, "value") => "value",
        _ => return false,
    };
    let input = match (to.kind, e.inlet.as_str()) {
        (NodeKind::Resolver, "in0" | "in1" | "in2" | "in3") => "items",
        (NodeKind::Gallery, "groups") => "groups",
        (NodeKind::Check, "issues") => "issues",
        (NodeKind::Feature, "value") => "value",
        _ => return false,
    };
    if taken(&e.id) || output != input {
        return false;
    }
    if b.edges.iter().any(|x| x.to == e.to && x.inlet == e.inlet) {
        return false;
    }
    if b.edges.iter().any(|x| x.from == e.from && x.to == e.to) {
        return false;
    }
    // Adding from -> to closes a loop exactly when `to` already reaches `from`.
    let mut seen = BTreeSet::from([e.to.clone()]);
    let mut todo = vec![e.to.clone()];
    while let Some(at) = todo.pop() {
        if at == e.from {
            return false;
        }
        for next in b.edges.iter().filter(|x| x.from == at) {
            if seen.insert(next.to.clone()) {
                todo.push(next.to.clone());
            }
        }
    }
    true
}

/// Every ID in the blueprint, whatever it names.
pub fn all_ids(b: &Blueprint) -> BTreeSet<String> {
    b.nodes
        .iter()
        .map(|n| &n.id)
        .chain(b.edges.iter().map(|x| &x.id))
        .chain(b.items.iter().map(|x| &x.id))
        .chain(b.cases.iter().map(|x| &x.id))
        .chain(b.records.iter().map(|x| &x.id))
        .cloned()
        .collect()
}

/// Layout and revision removed: everything the fingerprint must cover.
pub fn meaning(b: &Blueprint) -> Blueprint {
    let mut m = b.clone();
    m.revision = 0;
    for n in &mut m.nodes {
        n.x = 0.0;
        n.y = 0.0;
        n.folded = false;
    }
    m
}
