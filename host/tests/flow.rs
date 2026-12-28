//! Code flow (docs/extension.md section 12) through the library API: the committed fixtures,
//! generated workspaces, impact, modules, clusters, commands, the incremental refresh, the folder
//! of a request and the side panel read from the journal.
//! Synthetic data only.
#[path = "flow/changed.rs"]
mod changed;
#[path = "flow/checks.rs"]
mod checks;
#[path = "flow/clusters.rs"]
mod clusters;
#[path = "flow/commands.rs"]
mod commands;
#[path = "flow/entries.rs"]
mod entries;
#[path = "flow/expense_cli.rs"]
mod expense_cli;
#[path = "flow/folders.rs"]
mod folders;
#[path = "flow/impact.rs"]
mod impact;
#[path = "flow/incremental.rs"]
mod incremental;
#[path = "flow/modules.rs"]
mod modules;
#[path = "flow/panel.rs"]
mod panel;
#[path = "flow/polyglot.rs"]
mod polyglot;
#[path = "flow/results.rs"]
mod results;
#[path = "flow/slow_git.rs"]
mod slow_git;
#[path = "flow/support.rs"]
mod support;
#[path = "flow/today.rs"]
mod today;
#[path = "flow/uses.rs"]
mod uses;
#[path = "support/zone.rs"]
mod zone;
