mod cmd;

use poly_lib::store::Store;

fn main() {
    let store = Store::open();
    cmd::run(&store);
}
