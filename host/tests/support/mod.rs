//! Shared generators and independent oracles for the verification tests.
//! Everything here is written from docs/engine.md and docs/architecture.md and
//! only talks to the engine through its public data types and functions.
#![allow(dead_code)]

pub mod chain;
pub mod edits;
pub mod oracle;
pub mod scene;

use proptest::prelude::*;

/// Names with spaces, delimiters, combining marks, RTL text, quotes and
/// separators that matter to JSON and to tuple comparison.
pub fn name() -> impl Strategy<Value = String> {
    prop_oneof![
        5 => "[a-zA-Z0-9 ]{0,4}",
        4 => prop::sample::select(vec![
            "", " ", "a", "b", "A", "a ", " a", "a+b", "a/b", "b/c", "+", "a+", "+b", "/",
            "\\", "\"q\"", "<script>", "é", "e\u{301}", "日本 語", "🙂", "x\u{2028}y",
            "line\nbreak", "tab\there", "ß", "İ", "ǅ", "\u{202e}rtl",
        ]).prop_map(String::from),
        1 => r"\PC{0,8}".prop_map(|s| s.replace('\0', "")),
    ]
}

/// Finite floats of every flavour, including both zeros and subnormals.
pub fn float() -> impl Strategy<Value = f64> {
    prop_oneof![
        3 => -1000.0f64..1000.0,
        1 => prop::sample::select(vec![
            0.0, -0.0, 0.1, -0.1, 0.1 + 0.2, 1e21, 1e-7, 5e-324, -5e-324, f64::MAX, f64::MIN,
            f64::MIN_POSITIVE, 123_456_789.123_456_79, 2f64.powi(53), 1.0 / 3.0,
        ]),
        1 => (prop::num::f64::POSITIVE | prop::num::f64::NEGATIVE | prop::num::f64::NORMAL
            | prop::num::f64::SUBNORMAL | prop::num::f64::ZERO)
            .prop_map(|v| if v.is_finite() { v } else { 0.0 }),
    ]
}
