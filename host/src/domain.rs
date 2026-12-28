use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub const FORMAT: u32 = 1;
pub const PROTOCOL: u32 = 1;
pub const MAX_NODES: usize = 4000;
pub const MAX_FRAME: usize = 16 * 1024 * 1024;
/// What the engine uses for the partition of a resolver that has no record of it.
pub const DEFAULT_PARTITION: &str = "key";

pub fn id(prefix: &str) -> String {
    format!("{prefix}-{}", Uuid::new_v4().simple())
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

macro_rules! structure {
    ($name:ident { $($key:ident : $type:ty),* $(,)? }) => {
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        pub struct $name { $(pub $key: $type),* }
    }
}

macro_rules! choices {
    ($name:ident { $($kind:ident),* $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($kind),* }
    }
}

choices!(NodeKind {
    Source,
    Resolver,
    Gallery,
    Check,
    Feature
});
choices!(Kind {
    Decision,
    Guard,
    Assumption
});
choices!(Origin {
    Direct,
    Instruction,
    Agent,
    Confirmed
});
choices!(Assertion {
    Groups,
    Originals,
    Collisions,
    Preview,
    Value
});
choices!(Role {
    Implementation,
    Regression,
    Verification,
    Review,
    Coordinator
});
choices!(Provider {
    Local,
    Codex,
    Claude
});
choices!(PortType {
    Items,
    Groups,
    Issues,
    Value
});

structure!(Node {
    id: String,
    title: String,
    detail: String,
    kind: NodeKind,
    x: f64,
    y: f64,
    folded: bool,
});
structure!(Position {
    id: String,
    x: f64,
    y: f64
});
structure!(Edge {
    id: String,
    from: String,
    out: String,
    to: String,
    inlet: String
});
structure!(Record {
    id: String, node: String, field: String, value: String, kind: Kind,
    origin: Origin, reason: String, supersedes: Option<String>,
});
structure!(Item {
    id: String,
    source: String,
    bucket: String,
    key: String,
    variant: String
});
structure!(Case {
    id: String, node: String, title: String, inputs: Vec<String>, assertion: Assertion,
    field: String, expected: String,
});
structure!(Labels {
    bucket: String,
    key: String,
    variant: String,
    originals: String,
    groups: String
});
structure!(Blueprint {
    schema: u32, id: String, name: String, goal: String, revision: u64,
    labels: Labels, nodes: Vec<Node>, edges: Vec<Edge>, items: Vec<Item>,
    records: Vec<Record>, cases: Vec<Case>,
});

/// Edits describe user actions only. Confirmation of verified proposals has
/// its own host operation. A worker cannot submit an Edit to the UI.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Edit {
    Project {
        name: String,
        goal: String,
    },
    AddNode {
        node: Node,
    },
    Rename {
        id: String,
        title: String,
        detail: String,
    },
    RemoveNode {
        id: String,
    },
    Move {
        positions: Vec<Position>,
    },
    Fold {
        ids: Vec<String>,
        folded: bool,
    },
    Connect {
        edge: Edge,
    },
    Disconnect {
        id: String,
    },
    SetValue {
        node: String,
        field: String,
        value: String,
        kind: Kind,
        reason: String,
    },
    PutCase {
        case: Case,
    },
    RemoveCase {
        id: String,
    },
    PutItem {
        item: Item,
    },
    RemoveItem {
        id: String,
    },
}

structure!(Proposal {
    node: String,
    field: String,
    value: String,
    reason: String
});
structure!(Group { inputs: Vec<String>, preview: String, collision: bool });
structure!(CheckResult {
    id: String, node: String, title: String, inputs: Vec<String>, expected: String,
    observed: String, passed: bool,
});
structure!(Evaluation {
    originals: usize, groups: Vec<Group>, collisions: usize, checks: Vec<CheckResult>,
    passed: usize, code: String, test_code: String,
});
structure!(Impact {
    proposal: Proposal, before: Evaluation, after: Evaluation,
    affected: Vec<String>, preserved: Vec<String>,
});

// Evidence is version-bound. It cannot enter the decision chain.
structure!(Observation {
    id: String, node: String, author: String, message: String, fingerprint: String,
    case_id: Option<String>, expected: Option<String>, observed: Option<String>,
});
structure!(Packet {
    role: Role, provider: Provider, focus: String, fingerprint: String, body: String,
    included: Vec<String>, excluded: BTreeMap<String,String>, bytes: usize, sha256: String,
});

structure!(History {
    id: String,
    summary: String,
    via: String,
    at: u64,
    before: Blueprint,
    after: Blueprint,
});
structure!(Change {
    id: String, summary: String, via: String, at: u64, revision: u64,
    touched: Vec<String>, before: String, after: String,
});

impl Blueprint {
    pub fn node(&self, id: &str) -> Result<&Node> {
        self.nodes
            .iter()
            .find(|n| n.id == id)
            .context("Feature not found")
    }

    pub fn current(&self, node: &str, field: &str) -> Option<&Record> {
        self.records
            .iter()
            .rev()
            .find(|r| r.node == node && r.field == field)
    }

    pub fn value(&self, node: &str, field: &str) -> Option<&str> {
        self.current(node, field).map(|r| r.value.as_str())
    }

    /// The value the engine uses for a field that has no record. Only the partition of a
    /// resolver has one: the default key. Every other field simply does not exist yet.
    pub fn default_value(&self, node: &str, field: &str) -> Option<&'static str> {
        let resolver = self
            .nodes
            .iter()
            .any(|n| n.id == node && n.kind == NodeKind::Resolver);
        (resolver && field == "partition").then_some(DEFAULT_PARTITION)
    }

    pub fn active(&self) -> impl Iterator<Item = &Record> {
        let replaced: BTreeSet<_> = self
            .records
            .iter()
            .filter_map(|r| r.supersedes.as_deref())
            .collect();
        self.records
            .iter()
            .filter(move |r| !replaced.contains(r.id.as_str()))
    }

    /// Canonical domain serialization deliberately ignores layout-only changes.
    pub fn fingerprint(&self) -> String {
        let mut normalized = self.clone();
        normalized.revision = 0;
        for node in &mut normalized.nodes {
            node.x = 0.0;
            node.y = 0.0;
            node.folded = false;
        }
        digest(&serde_json::to_vec(&normalized).expect("serializable domain"))
    }

    pub fn downstream(&self, node: &str) -> Vec<String> {
        let mut visited = BTreeSet::from([node.to_owned()]);
        let mut todo = vec![node.to_owned()];
        while let Some(cur) = todo.pop() {
            for edge in self.edges.iter().filter(|e| e.from == cur) {
                if visited.insert(edge.to.clone()) {
                    todo.push(edge.to.clone());
                }
            }
        }
        visited.remove(node);
        visited.into_iter().collect()
    }
}

pub fn port(kind: NodeKind, name: &str, output: bool) -> Option<PortType> {
    use NodeKind::*;
    match (kind, name, output) {
        (Source, "items", true) => Some(PortType::Items),
        (Resolver, "in0" | "in1" | "in2" | "in3", false) => Some(PortType::Items),
        (Resolver, "groups", true) | (Gallery, "groups", false) => Some(PortType::Groups),
        (Resolver, "issues", true) | (Check, "issues", false) => Some(PortType::Issues),
        (Feature, "value", _) => Some(PortType::Value),
        _ => None,
    }
}

pub fn record_key(record: &Record, new_kind: Kind, records: &[Record]) -> String {
    let prefix = match new_kind {
        Kind::Decision => "D",
        Kind::Guard => "G",
        Kind::Assumption => "A",
    };
    if let Some(number) = record
        .id
        .strip_prefix('A')
        .filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
    {
        let candidate = format!("{prefix}{number}");
        if !records.iter().any(|r| r.id == candidate) {
            return candidate;
        }
    }
    id(prefix)
}

pub fn proposal_for(b: &Blueprint, focus: &str) -> Result<Proposal> {
    let target = b.node(focus)?;
    ensure!(
        target.kind == NodeKind::Resolver,
        "Choose a grouping feature or specify a field to change"
    );
    let scoped = b.value(focus, "partition") == Some("bucket+key");
    Ok(Proposal {
        node: focus.to_string(),
        field: "partition".into(),
        value: if scoped { "key" } else { "bucket+key" }.into(),
        reason: if scoped {
            format!(
                "Compare {} across all {} values.",
                b.labels.key, b.labels.bucket
            )
        } else {
            format!(
                "Use {} and {} together to keep distinct {} separate.",
                b.labels.bucket, b.labels.key, b.labels.groups
            )
        },
    })
}
