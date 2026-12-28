//! Generated projects: sources, items, resolvers, wiring, record chains and cases.
use super::name;
use lemonade_host::domain::*;
use proptest::prelude::*;

pub const VARIANTS: [&str; 10] = [
    "JPG",
    "jpg",
    "JPEG",
    "ARW",
    "RAW",
    "CR3",
    "png",
    "日本 語",
    "",
    "raw",
];
pub const MODES: [&str; 4] = ["manual", "auto", "", "a b/c"];
pub const ID_PREFIXES: [&str; 3] = ["i", "D", "G"];

#[derive(Debug, Clone)]
pub struct Step {
    pub kind: u8,
    pub value: usize,
}

#[derive(Debug, Clone)]
pub struct ItemSpec {
    pub source: usize,
    pub bucket: usize,
    pub key: usize,
    pub variant: usize,
}

#[derive(Debug, Clone)]
pub struct ResolverSpec {
    pub sources: Vec<usize>,
    pub partition: Vec<Step>,
    pub preview: Vec<Step>,
    pub mode: Vec<Step>,
}

#[derive(Debug, Clone)]
pub struct CaseSpec {
    pub resolver: usize,
    pub assertion: u8,
    pub inputs: Vec<usize>,
    pub mode: u8,
}

#[derive(Debug, Clone)]
pub struct SceneSpec {
    pub sources: usize,
    pub buckets: Vec<String>,
    pub keys: Vec<String>,
    pub items: Vec<ItemSpec>,
    pub resolvers: Vec<ResolverSpec>,
    pub cases: Vec<CaseSpec>,
    pub prefix: usize,
    pub positions: Vec<(f64, f64)>,
}

fn step() -> impl Strategy<Value = Step> {
    (0u8..4, 0usize..16).prop_map(|(kind, value)| Step { kind, value })
}

fn chain() -> impl Strategy<Value = Vec<Step>> {
    prop::collection::vec(step(), 0..=3)
}

fn item_spec() -> impl Strategy<Value = ItemSpec> {
    (0usize..8, 0usize..8, 0usize..8, 0usize..VARIANTS.len()).prop_map(
        |(source, bucket, key, variant)| ItemSpec {
            source,
            bucket,
            key,
            variant,
        },
    )
}

fn resolver_spec() -> impl Strategy<Value = ResolverSpec> {
    (
        prop::collection::vec(0usize..8, 0..=5),
        chain(),
        chain(),
        chain(),
    )
        .prop_map(|(sources, partition, preview, mode)| ResolverSpec {
            sources,
            partition,
            preview,
            mode,
        })
}

fn case_spec() -> impl Strategy<Value = CaseSpec> {
    (
        0usize..8,
        0u8..5,
        prop::collection::vec(0usize..64, 0..=6),
        0u8..4,
    )
        .prop_map(|(resolver, assertion, inputs, mode)| CaseSpec {
            resolver,
            assertion,
            inputs,
            mode,
        })
}

/// Up to 40 items, random bucket and key pools, one to three resolvers.
pub fn scene() -> impl Strategy<Value = SceneSpec> {
    (
        1usize..=4,
        prop::collection::vec(name(), 1..=4),
        prop::collection::vec(name(), 1..=5),
        prop::collection::vec(item_spec(), 0..=40),
        prop::collection::vec(resolver_spec(), 1..=3),
        prop::collection::vec(case_spec(), 0..=8),
        0usize..ID_PREFIXES.len(),
        prop::collection::vec((super::float(), super::float()), 16),
    )
        .prop_map(
            |(sources, buckets, keys, items, resolvers, cases, prefix, positions)| SceneSpec {
                sources,
                buckets,
                keys,
                items,
                resolvers,
                cases,
                prefix,
                positions,
            },
        )
}

/// Partition policy forced onto every resolver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Partition {
    Spec,
    Unset,
    Key,
    BucketKey,
}

fn push_chain(
    records: &mut Vec<Record>,
    counter: &mut usize,
    node: &str,
    field: &str,
    steps: &[Step],
    value: impl Fn(&Step) -> String,
) {
    for s in steps {
        let previous = records
            .iter()
            .rev()
            .find(|r| r.node == node && r.field == field);
        let (kind, origin) = match (previous.map(|p| p.kind), s.kind % 4) {
            (Some(Kind::Guard), _) => (Kind::Guard, Origin::Direct),
            (_, 0) => (Kind::Assumption, Origin::Agent),
            (_, 1) => (Kind::Decision, Origin::Direct),
            (_, 2) => (Kind::Decision, Origin::Instruction),
            (Some(_), _) => (Kind::Decision, Origin::Confirmed),
            (None, _) => (Kind::Guard, Origin::Direct),
        };
        let id = format!(
            "{}{}",
            if kind == Kind::Assumption { "A" } else { "R" },
            *counter
        );
        *counter += 1;
        let supersedes = previous.map(|p| p.id.clone());
        records.push(Record {
            id,
            node: node.into(),
            field: field.into(),
            value: value(s),
            kind,
            origin,
            reason: format!("reason {counter}"),
            supersedes,
        });
    }
}

fn node(id: &str, kind: NodeKind, title: &str, (x, y): (f64, f64)) -> Node {
    Node {
        id: id.into(),
        title: title.into(),
        detail: String::new(),
        kind,
        x,
        y,
        folded: false,
    }
}

impl SceneSpec {
    pub fn empty_project() -> Blueprint {
        Blueprint {
            schema: FORMAT,
            id: "scene".into(),
            name: "Generated".into(),
            goal: "Property test".into(),
            revision: 1,
            labels: Labels {
                bucket: "Bucket".into(),
                key: "Key".into(),
                variant: "Variant".into(),
                originals: "files".into(),
                groups: "groups".into(),
            },
            nodes: vec![],
            edges: vec![],
            items: vec![],
            records: vec![],
            cases: vec![],
        }
    }

    pub fn minimal() -> SceneSpec {
        SceneSpec {
            sources: 1,
            buckets: vec!["a".into(), "b".into()],
            keys: vec!["k".into()],
            items: (0..4)
                .map(|i| ItemSpec {
                    source: 0,
                    bucket: i,
                    key: 0,
                    variant: i,
                })
                .collect(),
            resolvers: vec![ResolverSpec {
                sources: vec![0],
                partition: vec![],
                preview: vec![],
                mode: vec![],
            }],
            cases: vec![],
            prefix: 0,
            positions: vec![(1.0, 2.0)],
        }
    }

    pub fn build(&self, partition: Partition) -> Blueprint {
        let mut b = Self::empty_project();
        let mut spots = self.positions.iter().copied().cycle();
        let mut spot = move || spots.next().unwrap();
        for s in 0..self.sources {
            b.nodes
                .push(node(&format!("s{s}"), NodeKind::Source, "Source", spot()));
        }
        let mut counter = 0;
        for (r, spec) in self.resolvers.iter().enumerate() {
            let resolver = format!("r{r}");
            b.nodes
                .push(node(&resolver, NodeKind::Resolver, "Resolver", spot()));
            b.nodes
                .push(node(&format!("g{r}"), NodeKind::Gallery, "Gallery", spot()));
            b.nodes
                .push(node(&format!("c{r}"), NodeKind::Check, "Check", spot()));
            let mut wired = Vec::new();
            for &s in &spec.sources {
                let s = s % self.sources;
                if !wired.contains(&s) && wired.len() < 4 {
                    b.edges.push(Edge {
                        id: format!("e{r}-{s}"),
                        from: format!("s{s}"),
                        out: "items".into(),
                        to: resolver.clone(),
                        inlet: format!("in{}", wired.len()),
                    });
                    wired.push(s);
                }
            }
            for (id, out, to, inlet) in [
                ("eg", "groups", "g", "groups"),
                ("ec", "issues", "c", "issues"),
            ] {
                b.edges.push(Edge {
                    id: format!("{id}{r}"),
                    from: resolver.clone(),
                    out: out.into(),
                    to: format!("{to}{r}"),
                    inlet: inlet.into(),
                });
            }
            let wanted = match partition {
                Partition::Spec => None,
                _ => Some(partition),
            };
            if wanted.is_none() {
                push_chain(
                    &mut b.records,
                    &mut counter,
                    &resolver,
                    "partition",
                    &spec.partition,
                    |s| ["key", "bucket+key"][s.value % 2].into(),
                );
            } else if partition != Partition::Unset {
                let value = if partition == Partition::Key {
                    "key"
                } else {
                    "bucket+key"
                };
                push_chain(
                    &mut b.records,
                    &mut counter,
                    &resolver,
                    "partition",
                    &[Step { kind: 1, value: 0 }],
                    |_| value.into(),
                );
            }
            push_chain(
                &mut b.records,
                &mut counter,
                &resolver,
                "preview",
                &spec.preview,
                |s| VARIANTS[s.value % VARIANTS.len()].into(),
            );
            push_chain(
                &mut b.records,
                &mut counter,
                &resolver,
                "mode",
                &spec.mode,
                |s| MODES[s.value % MODES.len()].into(),
            );
        }
        b.nodes
            .push(node("feature", NodeKind::Feature, "Feature", spot()));
        push_chain(
            &mut b.records,
            &mut counter,
            "feature",
            "mode",
            &[Step { kind: 1, value: 1 }],
            |s| MODES[s.value % MODES.len()].into(),
        );
        let prefix = ID_PREFIXES[self.prefix];
        for (i, it) in self.items.iter().enumerate() {
            b.items.push(Item {
                id: format!("{prefix}{i}"),
                source: format!("s{}", it.source % self.sources),
                bucket: self.buckets[it.bucket % self.buckets.len()].clone(),
                key: self.keys[it.key % self.keys.len()].clone(),
                variant: VARIANTS[it.variant % VARIANTS.len()].into(),
            });
        }
        // Cases are completed with their own oracle so both outcomes occur.
        for (n, c) in self.cases.iter().enumerate() {
            let resolver = format!("r{}", c.resolver % self.resolvers.len());
            let mut inputs = Vec::new();
            if !b.items.is_empty() {
                for &i in &c.inputs {
                    let id = b.items[i % b.items.len()].id.clone();
                    if !inputs.contains(&id) {
                        inputs.push(id);
                    }
                }
            }
            let (assertion, node_id, field) = match c.assertion {
                0 => (Assertion::Groups, resolver, String::new()),
                1 => (Assertion::Originals, resolver, String::new()),
                2 => (Assertion::Collisions, resolver, String::new()),
                3 => (Assertion::Preview, resolver, String::new()),
                _ if c.mode % 2 == 0 => (Assertion::Value, resolver, "mode".into()),
                _ => (Assertion::Value, "feature".into(), "mode".into()),
            };
            let mut case = Case {
                id: format!("T{n}"),
                node: node_id,
                title: format!("case {n}"),
                inputs,
                assertion,
                field,
                expected: String::new(),
            };
            b.cases.push(case.clone());
            let truth = super::oracle::check(&b, &case);
            case.expected = match (assertion, c.mode) {
                (Assertion::Preview, 0) => "$preference".into(),
                (Assertion::Preview, 1) => "RAW".into(),
                (Assertion::Preview, 2) => "JPG".into(),
                (Assertion::Preview, _) => VARIANTS[n % VARIANTS.len()].into(),
                (_, 0) | (_, 1) => truth.observed.clone().unwrap_or_default(),
                (_, 2) => format!("{}x", truth.observed.clone().unwrap_or_default()),
                _ => "7".into(),
            };
            *b.cases.last_mut().unwrap() = case;
        }
        b
    }
}
