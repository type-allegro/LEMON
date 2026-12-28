//! The journal host side (docs/extension.md sections 4, 5 and 6): ingest, provenance, blame,
//! decisions, spool and `record`. Synthetic data only.
#[path = "journal/after_revert.rs"]
mod after_revert;
#[path = "journal/answer.rs"]
mod answer;
#[path = "journal/both_hooks.rs"]
mod both_hooks;
#[path = "journal/capture.rs"]
mod capture;
#[path = "journal/codex_trust.rs"]
mod codex_trust;
#[path = "journal/confidence.rs"]
mod confidence;
#[path = "journal/created.rs"]
mod created;
#[path = "journal/day.rs"]
mod day;
#[path = "journal/decide.rs"]
mod decide;
#[path = "journal/ingest.rs"]
mod ingest;
#[path = "journal/late_prompt.rs"]
mod late_prompt;
#[path = "journal/map.rs"]
mod map;
#[path = "journal/migrate.rs"]
mod migrate;
#[path = "journal/now_fact.rs"]
mod now_fact;
#[path = "journal/provenance.rs"]
mod provenance;
#[path = "journal/record.rs"]
mod record;
#[path = "journal/refused.rs"]
mod refused;
#[path = "journal/relink.rs"]
mod relink;
#[path = "journal/reply.rs"]
mod reply;
#[path = "journal/rpc.rs"]
mod rpc;
#[path = "journal/sent.rs"]
mod sent;
#[path = "journal/session.rs"]
mod session;
#[path = "journal/since_flow.rs"]
mod since_flow;
#[path = "journal/sources.rs"]
mod sources;
#[path = "journal/spool.rs"]
mod spool;
#[path = "journal/support.rs"]
mod support;
#[path = "journal/terminal.rs"]
mod terminal;
#[path = "journal/trees.rs"]
mod trees;
#[path = "journal/typed.rs"]
mod typed;
#[path = "journal/untold.rs"]
mod untold;
#[path = "support/zone.rs"]
mod zone;
