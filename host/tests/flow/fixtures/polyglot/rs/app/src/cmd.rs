mod list;

use crate::cmd::list::print;
use poly_lib::{greet, store::Store};

pub fn run(store: &Store) {
    print(&greet(store.name()));
}
