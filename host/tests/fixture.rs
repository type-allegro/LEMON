use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

#[test]
fn synthetic_input_has_unique_addresses_and_a_stable_digest() {
    let raw = include_bytes!("../../samples/frame-lab.json");
    assert_eq!(
        hex::encode(Sha256::digest(raw)),
        "72e65c497b9736088adc56c647844cf850d296483d691158f6f4d56d4fd05421"
    );
    let input: Value = serde_json::from_slice(raw).unwrap();
    for key in ["inputs", "records"] {
        let list = input[key].as_array().unwrap();
        let ids: BTreeSet<_> = list
            .iter()
            .map(|item| item["id"].as_str().unwrap())
            .collect();
        assert_eq!(list.len(), ids.len());
    }
}
