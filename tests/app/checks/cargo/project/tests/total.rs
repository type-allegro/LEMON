use notes::total::{month_of, total};

#[test]
fn adds_the_amounts() {
    assert_eq!(total(&[2, 3]), 5, "two amounts");
}

#[test]
fn keeps_the_month_of_a_date() {
    assert_eq!(month_of("2025-12-25"), "2025-12");
}

mod months {
    #[test]
    fn reads_a_short_date() {
        assert_eq!(notes::total::month_of("25-12"), "2025-12");
    }
}
