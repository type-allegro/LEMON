//! The short code of an offer (docs/remote.md section 11): what a person reads on one computer and types
//! on the other. It is no key and opens nothing once its offer has ended.
use sha2::{Digest, Sha256};

/// 32 letters and digits. 0 and O, and 1 and I, are mistaken for each other, so none of them is in it.
const SIGNS: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const LENGTH: usize = 8;
const SALT: &[u8] = b"LEMON pairing code";
/// Who recorded the first message of a join can try codes on it without asking the offer. The rounds make
/// all of them take far longer than the ten minutes in which one counts, and a person waits for one.
const ROUNDS: u32 = 100_000;

/// It has no `Debug`, so that no log and no failed test shows one.
#[derive(Clone, PartialEq, Eq)]
pub struct ShortCode([u8; LENGTH]);

impl ShortCode {
    /// A new one, with the random numbers of the system.
    pub fn random() -> Self {
        // The first six bytes of a version 4 UUID are all random. Five of them make eight signs.
        let id = uuid::Uuid::new_v4().into_bytes();
        let bits = id[..5]
            .iter()
            .fold(0u64, |bits, byte| bits << 8 | u64::from(*byte));
        Self(std::array::from_fn(|i| {
            SIGNS[(bits >> (5 * i)) as usize & 31]
        }))
    }

    /// The code a person typed, whatever case, blanks and `-` it has. `None` when it cannot be one.
    pub fn read(text: &str) -> Option<Self> {
        let mut signs = text
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '-')
            .map(|c| u8::try_from(c.to_ascii_uppercase()).ok());
        let mut code = [0; LENGTH];
        for place in &mut code {
            *place = signs.next()??;
        }
        let whole = signs.next().is_none() && code.iter().all(|sign| SIGNS.contains(sign));
        whole.then_some(Self(code))
    }

    pub fn text(&self) -> String {
        self.0.iter().map(|sign| char::from(*sign)).collect()
    }

    /// The key both sides make of it.
    pub fn key(&self) -> [u8; 32] {
        let first = Sha256::new().chain_update(SALT).chain_update(self.0);
        (0..ROUNDS).fold(first.finalize().into(), |key: [u8; 32], _| {
            Sha256::digest(key).into()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn a_code_has_eight_of_thirty_two_signs_that_are_not_mistaken_for_each_other() {
        assert_eq!(SIGNS.iter().collect::<BTreeSet<_>>().len(), 32);
        for sign in b"01IO" {
            assert!(!SIGNS.contains(sign));
        }
        let made: Vec<String> = (0..2000).map(|_| ShortCode::random().text()).collect();
        assert_eq!(made.iter().collect::<BTreeSet<_>>().len(), made.len());
        for place in 0..LENGTH {
            let seen: BTreeSet<u8> = made.iter().map(|code| code.as_bytes()[place]).collect();
            assert_eq!(seen.len(), 32, "every sign comes at place {place}");
        }
        assert!(made.iter().all(|code| code.len() == LENGTH));
    }

    #[test]
    fn a_typed_code_is_read_without_its_case_blanks_and_dashes() {
        for typed in [
            "ABCD2345",
            "abcd-2345",
            " AbCd 2345\n",
            "a-b c\u{a0}d--2345",
        ] {
            let read = ShortCode::read(typed).map(|code| code.text());
            assert_eq!(read.as_deref(), Some("ABCD2345"), "{typed:?}");
        }
        for typed in [
            "",
            "ABCD234",
            "ABCD23456",
            "ABCD0345",
            "ABCD1345",
            "ABCDI345",
            "ABCDO345",
            "ABCD234é",
            "ABCD_345",
            "ＡBCD2345",
        ] {
            assert!(ShortCode::read(typed).is_none(), "{typed:?}");
        }
    }

    #[test]
    fn the_key_is_that_of_the_code_and_of_no_other() {
        let key = |text: &str| ShortCode::read(text).unwrap().key();
        assert_eq!(key("abcd-2345"), key("ABCD2345"));
        assert_ne!(key("ABCD2345"), key("ABCD2346"));
        // Two versions of LEMON that pair in the same way make the same key.
        assert_eq!(
            hex::encode(key("ABCD2345")),
            "ff11399e8135500e294646d69e8a10b9ee132aa011738a22cb36e05d5c92d594"
        );
    }
}
