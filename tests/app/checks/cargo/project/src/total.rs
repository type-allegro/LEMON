pub fn total(amounts: &[i64]) -> i64 {
    amounts.iter().sum::<i64>() + 1
}

pub fn month_of(date: &str) -> &str {
    date.get(..7).expect("a date has a month")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_nothing() {
        assert_eq!(total(&[]), 0);
    }
}
