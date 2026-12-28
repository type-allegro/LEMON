use crate::util::helper;
use std::collections::BTreeMap;

pub struct Store {
    items: BTreeMap<String, String>,
}

impl Store {
    pub fn open() -> Store {
        Store { items: BTreeMap::new() }
    }

    pub fn name(&self) -> String {
        helper(self.items.len())
    }
}
