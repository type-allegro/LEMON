//! Prints the state a client receives for a built-in template.
//! Refreshes the UI test fixtures: cargo run --example sample_state -- frame-lab
use anyhow::{Result, bail};
use lemonade_host::{
    domain::{NodeKind, proposal_for},
    policy, samples,
};
use serde_json::json;

fn main() -> Result<()> {
    let name = std::env::args().nth(1).unwrap_or_default();
    let blueprint = match name.as_str() {
        "frame-lab" => samples::frame_lab(),
        "inventory" => samples::inventory(),
        "blank" => samples::blank("Untitled", "Describe what this project must do."),
        _ => bail!("Use frame-lab, inventory or blank"),
    };
    let focus = blueprint
        .nodes
        .iter()
        .find(|n| n.kind == NodeKind::Resolver)
        .map(|n| n.id.clone())
        .unwrap_or_default();
    let mut state = json!({
        "blueprint": blueprint,
        "evaluation": policy::evaluate(&blueprint, &focus)?,
        "fingerprint": blueprint.fingerprint(),
    });
    if let Ok(proposal) = proposal_for(&blueprint, &focus) {
        state["impact"] = json!(policy::impact(&blueprint, &proposal)?);
    }
    println!("{}", serde_json::to_string_pretty(&state)?);
    Ok(())
}
