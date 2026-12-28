//! Integration tests of Revert (docs/extension.md section 13.5, checks RV3 to RV7, RV9 to RV11
//! and RV17 of section 13.9). Synthetic data only.
#[path = "../changes/reverted.rs"]
mod reverted;
#[path = "../changes/several.rs"]
mod several;
#[path = "../changes/support.rs"]
mod support;

mod apply;
mod attrib;
mod between;
mod held;
mod look;
mod planted;
mod preview;
mod said;
mod staged;
mod trees;
mod unrecorded;
mod wide;
