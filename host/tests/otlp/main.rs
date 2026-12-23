//! Integration tests of The OTLP receiver (docs/extension.md section 21.3): O9 to O13. The
//! receiver listens on loopback only, and no test sends anything beyond it. Synthetic data only.
mod counted;
mod receive;
mod support;
#[path = "../support/zone.rs"]
mod zone;
