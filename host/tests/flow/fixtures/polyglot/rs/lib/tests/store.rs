use poly_lib::store::Store;

#[test]
fn opens() {
    assert_eq!(Store::open().name(), "0");
}
