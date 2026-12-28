//! A fixed, deterministic sequence of revisions. The writer child and the
//! parent compute it independently, so the parent knows the exact state of
//! every revision without trusting what the child reports.
use lemonade_host::{domain::*, edit, samples};

pub const LAST: u64 = 36;
pub const PROJECT: &str = "crash-lab";

fn script(step: u64) -> Edit {
    let id = format!("it{step}");
    match step % 6 {
        0 => Edit::PutItem {
            item: Item {
                id,
                source: "src".into(),
                bucket: format!("card {step}"),
                key: format!("DSC_{:04}", step / 2),
                variant: ["ARW", "JPG"][(step / 6) as usize % 2].into(),
            },
        },
        1 => Edit::Move {
            positions: vec![Position {
                id: "src".into(),
                x: step as f64 * 0.1 + 1e-9,
                y: -(step as f64) / 3.0,
            }],
        },
        2 => Edit::Rename {
            id: "res".into(),
            title: format!("Resolver {step} \u{1f642} \u{65e5}\u{672c}"),
            detail: "line\nbreak \"quoted\" <tag>".into(),
        },
        3 => Edit::Project {
            name: format!("Crash lab {step}"),
            goal: format!("Survive {step} kills"),
        },
        4 => Edit::AddNode {
            node: Node {
                id: format!("f{step}"),
                title: "Feature".into(),
                detail: String::new(),
                kind: NodeKind::Feature,
                x: step as f64,
                y: 0.5,
                folded: step.is_multiple_of(4),
            },
        },
        _ => Edit::SetValue {
            node: "res".into(),
            field: format!("field{}", step % 5),
            value: format!("value {step}"),
            kind: Kind::Guard,
            reason: "Fixed by the sequence".into(),
        },
    }
}

/// Revision 1 is the new project. Revision r is `script(r)` applied to r - 1.
/// A new record gets a random ID from the engine, so the sequence replaces it
/// with one derived from the step to stay reproducible in every process.
pub fn expected() -> Vec<Blueprint> {
    let mut first = samples::blank("Crash lab", "Be recoverable");
    first.id = PROJECT.into();
    for (id, kind) in [("src", NodeKind::Source), ("res", NodeKind::Resolver)] {
        first.nodes.push(Node {
            id: id.into(),
            title: id.into(),
            detail: String::new(),
            kind,
            x: 0.0,
            y: 0.0,
            folded: false,
        });
    }
    first.edges.push(Edge {
        id: "e1".into(),
        from: "src".into(),
        out: "items".into(),
        to: "res".into(),
        inlet: "in0".into(),
    });
    edit::validate(&first).unwrap();
    let mut all = vec![first];
    for step in 2..=LAST {
        let mut next = edit::apply(all.last().unwrap(), &script(step), false).unwrap();
        if step % 6 == 5 {
            next.records.last_mut().unwrap().id = format!("rec{step}");
        }
        all.push(next);
    }
    all
}

pub fn change(all: &[Blueprint], revision: u64) -> History {
    let at = revision as usize - 1;
    History {
        id: format!("c{revision}"),
        summary: format!("Revision {revision}"),
        via: "direct".into(),
        at: revision,
        before: all[at - 1].clone(),
        after: all[at].clone(),
    }
}
