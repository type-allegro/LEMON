//! Seed data only. No checker or rendering code branches on a sample name.
use crate::domain::*;
use serde::Deserialize;

pub fn blank(name: &str, goal: &str) -> Blueprint {
    Blueprint {
        schema: FORMAT,
        id: id("project"),
        name: name.into(),
        goal: goal.into(),
        revision: 1,
        labels: Labels {
            bucket: "Source".into(),
            key: "Key".into(),
            variant: "Variant".into(),
            originals: "items".into(),
            groups: "groups".into(),
        },
        nodes: Vec::new(),
        items: Vec::new(),
        edges: Vec::new(),
        records: Vec::new(),
        cases: Vec::new(),
    }
}

#[derive(Deserialize)]
struct File {
    id: String,
    card: String,
    stem: String,
    ext: String,
}

#[derive(Deserialize)]
struct Fixture {
    inputs: Vec<File>,
    tests_in_order: Vec<String>,
}

pub fn frame_lab() -> Blueprint {
    let input: Fixture =
        serde_json::from_str(include_str!("../../samples/frame-lab.json")).expect("bundled input");
    let mut b = blank(
        "frame-lab",
        "Show every distinct shot once. Keep all original files.",
    );
    b.labels = Labels {
        bucket: "Card".into(),
        key: "Base name".into(),
        variant: "Format".into(),
        originals: "files".into(),
        groups: "photos".into(),
    };
    b.id = "frame-lab".into();
    b.items = input
        .inputs
        .into_iter()
        .map(|f| Item {
            id: f.id,
            source: format!("reader-{}", f.card),
            bucket: f.card,
            key: f.stem,
            variant: f.ext,
        })
        .collect();
    for (id, title, detail, kind, x, y) in [
        (
            "reader-A",
            "CardReader A",
            "Original files from the first card",
            NodeKind::Source,
            0,
            0,
        ),
        (
            "reader-B",
            "CardReader B",
            "Original files from the second card",
            NodeKind::Source,
            0,
            260,
        ),
        (
            "pair",
            "PairResolver",
            "Choose which originals belong to one shot",
            NodeKind::Resolver,
            350,
            118,
        ),
        (
            "gallery",
            "GalleryPreview",
            "Show one preview per group",
            NodeKind::Gallery,
            700,
            0,
        ),
        (
            "check",
            "CollisionCheck",
            "Flag groups that merge different cards",
            NodeKind::Check,
            700,
            260,
        ),
    ] {
        b.nodes.push(Node {
            id: id.into(),
            title: title.into(),
            detail: detail.into(),
            kind,
            x: x.into(),
            y: y.into(),
            folded: false,
        });
    }
    for (id, from, out, to, inlet) in [
        ("ea", "reader-A", "items", "pair", "in0"),
        ("eb", "reader-B", "items", "pair", "in1"),
        ("eg", "pair", "groups", "gallery", "groups"),
        ("ec", "pair", "issues", "check", "issues"),
    ] {
        b.edges.push(Edge {
            id: id.into(),
            from: from.into(),
            out: out.into(),
            to: to.into(),
            inlet: inlet.into(),
        });
    }
    for (id, node, field, value, kind, reason) in [
        (
            "D01",
            "reader-A",
            "retention",
            "Keep every original file.",
            Kind::Decision,
            "User import requirement",
        ),
        (
            "D02",
            "gallery",
            "display",
            "Show each distinct shot once.",
            Kind::Decision,
            "User gallery requirement",
        ),
        (
            "G03",
            "pair",
            "scope",
            "Leave export and deletion untouched.",
            Kind::Guard,
            "User scope limit",
        ),
        (
            "A04",
            "pair",
            "partition",
            "key",
            Kind::Assumption,
            "Group by filename stem across cards.",
        ),
        (
            "A07",
            "pair",
            "preview",
            "JPG",
            Kind::Assumption,
            "Prefer JPEG for previews.",
        ),
        (
            "A09",
            "reader-B",
            "formats",
            "ARW, JPG",
            Kind::Assumption,
            "Read ARW and JPG only.",
        ),
    ] {
        b.records.push(Record {
            id: id.into(),
            node: node.into(),
            field: field.into(),
            value: value.into(),
            kind,
            origin: if kind == Kind::Assumption {
                Origin::Agent
            } else {
                Origin::Direct
            },
            reason: reason.into(),
            supersedes: None,
        });
    }
    for ((id, inputs, assertion, expected), title) in [
        ("T01", vec!["a1", "a2"], Assertion::Groups, "1"),
        ("E05", vec!["a3", "b1"], Assertion::Groups, "2"),
        ("T03", vec!["b2"], Assertion::Groups, "1"),
        ("T04", vec!["a1", "a2"], Assertion::Preview, "$preference"),
    ]
    .into_iter()
    .zip(input.tests_in_order)
    {
        b.cases.push(Case {
            id: id.into(),
            title,
            node: "pair".into(),
            inputs: inputs.into_iter().map(str::to_string).collect(),
            assertion,
            field: String::new(),
            expected: expected.into(),
        });
    }
    b
}

pub fn inventory() -> Blueprint {
    let mut b = frame_lab();
    b.id = id("project");
    b.name = "supply-desk".into();
    b.goal = "Group sizes by SKU within each warehouse. Preserve every stock entry.".into();
    b.labels = Labels {
        bucket: "Warehouse".into(),
        key: "SKU".into(),
        variant: "Size".into(),
        originals: "entries".into(),
        groups: "products".into(),
    };
    for (node, title) in b.nodes.iter_mut().zip([
        "North depot",
        "South depot",
        "Stock groups",
        "Catalog",
        "SKU conflicts",
    ]) {
        node.title = title.into();
        node.detail = format!("{} for the inventory ledger", node.title);
    }
    b.records.clear();
    for (field, value, kind) in [
        ("retention", "Keep every stock entry.", Kind::Decision),
        ("scope", "Never place orders.", Kind::Guard),
        ("partition", "key", Kind::Assumption),
        ("preview", "M", Kind::Assumption),
    ] {
        b.records.push(Record {
            id: id("record"),
            node: "pair".into(),
            field: field.into(),
            value: value.into(),
            kind,
            origin: if kind == Kind::Assumption {
                Origin::Agent
            } else {
                Origin::Direct
            },
            reason: "Inventory import".into(),
            supersedes: None,
        });
    }
    b.items.clear();
    for (i, (depot, key, variant)) in [
        ("A", "TEE", "S"),
        ("A", "TEE", "M"),
        ("B", "TEE", "M"),
        ("B", "SHOE", "L"),
        ("A", "BAG", "XL"),
        ("B", "BAG", "XS"),
    ]
    .into_iter()
    .enumerate()
    {
        b.items.push(Item {
            id: format!("stock-{i}"),
            source: format!("reader-{depot}"),
            bucket: if depot == "A" { "North" } else { "South" }.into(),
            key: key.into(),
            variant: variant.into(),
        });
    }
    b.cases.clear();
    for (title, inputs, expected) in [
        ("All locations", vec![], "5"),
        ("Two sizes", vec![0, 1], "1"),
        ("Repeated SKU", vec![4, 5], "2"),
    ] {
        b.cases.push(Case {
            id: id("case"),
            title: title.into(),
            node: "pair".into(),
            inputs: inputs.into_iter().map(|i| format!("stock-{i}")).collect(),
            assertion: Assertion::Groups,
            field: String::new(),
            expected: expected.into(),
        });
    }
    b
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replacing_a_rule_keeps_layout_separate_and_the_prior_record_addressable() {
        let mut b = frame_lab();
        let base = b.fingerprint();
        b.revision += 1;
        b.nodes[0].folded = true;
        b.nodes[1].x = -27.0;
        assert_eq!(b.fingerprint(), base);
        let r = b.current("pair", "partition").unwrap();
        let key = record_key(r, Kind::Decision, &b.records);
        assert_eq!(key, "D04");
        b.records.push(Record {
            id: key,
            supersedes: Some(r.id.clone()),
            kind: Kind::Decision,
            origin: Origin::Confirmed,
            value: "bucket+key".into(),
            ..r.clone()
        });
        assert_ne!(b.fingerprint(), base);
        assert_eq!(b.current("pair", "partition").unwrap().id, "D04");
        assert!(!b.active().any(|r| r.id == "A04"));
        assert!(b.records.iter().any(|r| r.id == "A04"));
        assert_eq!(b.current("pair", "preview").unwrap().origin, Origin::Agent);
    }
}
