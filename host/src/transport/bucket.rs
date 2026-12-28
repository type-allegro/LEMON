//! A token bucket that never reads a clock: the caller passes the instant.
use std::time::Instant;

/// A remote channel may send this many requests per second on average.
pub const RATE: u32 = 20;
/// It may send this many at once after being quiet.
pub const BURST: u32 = 40;

const SECOND: u64 = 1_000_000_000;

/// Credit is counted in nanoseconds of refill time, so there is no rounding:
/// one request costs `SECOND / rate`, and the bucket holds `burst` requests.
#[derive(Debug, Clone)]
pub struct Bucket {
    credit: u64,
    capacity: u64,
    cost: u64,
    last: Instant,
}

impl Bucket {
    /// A full bucket. `rate` and `burst` are at least 1.
    pub fn new(rate: u32, burst: u32, now: Instant) -> Self {
        let cost = SECOND / u64::from(rate.clamp(1, 1_000_000_000));
        let capacity = cost.saturating_mul(u64::from(burst.max(1)));
        Self {
            credit: capacity,
            capacity,
            cost,
            last: now,
        }
    }
    /// The bucket of a remote channel: 20 per second, burst 40.
    pub fn remote(now: Instant) -> Self {
        Self::new(RATE, BURST, now)
    }
    /// Takes one request's worth, if there is one.
    pub fn take(&mut self, now: Instant) -> bool {
        let gained = now.saturating_duration_since(self.last);
        self.last = self.last.max(now);
        let gained = u64::try_from(gained.as_nanos()).unwrap_or(u64::MAX);
        self.credit = self.credit.saturating_add(gained).min(self.capacity);
        if self.credit >= self.cost {
            self.credit -= self.cost;
            true
        } else {
            false
        }
    }
    /// How long until the next request would be served, for tests and logs of timing only.
    #[cfg(test)]
    fn until_next(&self) -> std::time::Duration {
        std::time::Duration::from_nanos(self.cost.saturating_sub(self.credit))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn ms(base: Instant, n: u64) -> Instant {
        base + Duration::from_millis(n)
    }

    #[test]
    fn burst_is_forty_then_twenty_per_second() {
        let base = Instant::now();
        let mut bucket = Bucket::remote(base);
        let served = (0..60).filter(|_| bucket.take(base)).count();
        assert_eq!(served, 40);
        assert_eq!(bucket.until_next(), Duration::from_millis(50));
        // Nothing comes back before 50 ms, and exactly one request at 50 ms.
        assert!(!bucket.take(ms(base, 49)));
        assert!(bucket.take(ms(base, 50)));
        assert!(!bucket.take(ms(base, 50)));
        // One second later: 20 requests, no more.
        let served = (0..40).filter(|_| bucket.take(ms(base, 1050))).count();
        assert_eq!(served, 20);
    }

    #[test]
    fn quiet_time_refills_only_up_to_the_burst() {
        let base = Instant::now();
        let mut bucket = Bucket::remote(base);
        assert_eq!((0..40).filter(|_| bucket.take(base)).count(), 40);
        let later = base + Duration::from_secs(3600);
        assert_eq!((0..100).filter(|_| bucket.take(later)).count(), 40);
    }

    #[test]
    fn a_steady_twenty_per_second_is_never_refused_and_faster_is() {
        let base = Instant::now();
        let mut steady = Bucket::remote(base);
        assert!((0..2000).all(|n| steady.take(ms(base, n * 50))));
        let mut quick = Bucket::remote(base);
        // 25 per second for just under 20 seconds: the burst of 40 and 20 a second.
        let served = (0..500).filter(|n| quick.take(ms(base, n * 40))).count();
        assert!((438..=441).contains(&served), "served {served}");
    }

    #[test]
    fn an_instant_in_the_past_neither_panics_nor_gives_credit() {
        let base = Instant::now() + Duration::from_secs(10);
        let mut bucket = Bucket::remote(base);
        assert_eq!((0..50).filter(|_| bucket.take(base)).count(), 40);
        assert!(!bucket.take(base - Duration::from_secs(5)));
        assert!(!bucket.take(base));
    }
}
