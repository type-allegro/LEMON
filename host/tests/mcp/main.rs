//! Integration tests of the MCP server's host side (docs/extension.md section 10): the link rules
//! (M13 to M16) and the writes of the MCP tools. Synthetic data only.
#[path = "ancestry.rs"]
mod ancestry;
#[path = "link.rs"]
mod link;
#[path = "race.rs"]
mod race;
#[path = "tools.rs"]
mod tools;
#[path = "../support/zone.rs"]
mod zone;
