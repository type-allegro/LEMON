//! Integration tests of Interpretation steps (docs/extension.md section 9): I12 and I13 in
//! `provenance`, and the rules, plan and linking of `catch_up` over events the hooks stored in
//! `catch_up`, one VERIFY line per check result in `verify`, and no `Not verified` step as the
//! step of an edit in `edit_step`, the step of a change the command scan stored in `scan_step`,
//! and the checks after its command in `scan_check`, and who allowed a call in `approved`, and the
//! instruction stored after what followed it in `early`. Synthetic data only.
mod approved;
mod catch_up;
mod cost;
mod early;
mod edit_step;
mod fixtures;
mod once;
mod provenance;
mod scan_check;
mod scan_step;
mod support;
mod verify;
