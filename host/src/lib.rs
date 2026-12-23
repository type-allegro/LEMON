//! Shared data definitions and services for LEMON. No UI or coordinator dependencies.
pub mod domain;
pub mod samples;

pub mod api;
pub mod coded;
pub mod context;
pub mod edit;
mod filetime;
pub mod journal;
pub mod pair;
pub mod policy;
pub mod provider;
pub mod rpc;
pub mod runtime;
pub mod store;
pub mod transport;
pub mod wire;
pub mod worker;

// The modules of docs/extension.md contract 2 (section 2.1). Each slice of section 28 owns its
// module; until it lands, its methods answer `unsupported` with their name.
pub mod approval;
pub mod changes;
pub mod coderun;
pub mod flow;
pub mod mcp;
pub mod otlp;
pub mod question;
pub mod revert;
pub mod risk;
pub mod session;
pub mod standin;
pub mod steps;
pub mod transcript;
pub mod usage;
