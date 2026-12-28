//! Argument parsing of the `lemonade` command. Every refusal is one fixed sentence; an argument is
//! echoed only when it is a short option name, so a pasted value never lands in an error.
use std::collections::HashMap;

/// The options one command accepts.
pub struct Spec {
    /// Options that take one value, given at most once.
    pub values: &'static [&'static str],
    /// Options that take a value and may be repeated.
    pub repeated: &'static [&'static str],
    /// Options without a value.
    pub switches: &'static [&'static str],
    /// How many words that are not options the command takes, at most.
    pub words: usize,
}

#[derive(Debug, Default)]
pub struct Parsed {
    values: HashMap<&'static str, String>,
    repeated: HashMap<&'static str, Vec<String>>,
    switches: Vec<&'static str>,
    pub words: Vec<String>,
}

impl Parsed {
    pub fn value(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str)
    }

    pub fn all(&self, name: &str) -> &[String] {
        self.repeated.get(name).map_or(&[], Vec::as_slice)
    }

    pub fn has(&self, name: &str) -> bool {
        self.switches.contains(&name)
    }
}

/// Whether `--help` or `-h` is among the arguments of a command. `-h` right after an option that
/// takes a value is that value; `--help` is none (a value that looks like an option is written
/// after `=`).
pub fn asks_help(args: &[String], spec: &Spec) -> bool {
    let mut rest = args.iter();
    while let Some(token) = rest.next() {
        let token = token.as_str();
        if token == "--help" || token == "-h" {
            return true;
        }
        if (spec.values.contains(&token) || spec.repeated.contains(&token))
            && rest.next().is_some_and(|value| value == "--help")
        {
            return true;
        }
    }
    false
}

fn shown(name: &str) -> String {
    let plain = name.len() <= 24
        && name.starts_with("--")
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if plain {
        format!("Unknown option {name}.")
    } else {
        "Unknown option.".to_owned()
    }
}

pub fn parse(args: &[String], spec: &Spec) -> Result<Parsed, String> {
    let known = |name: &str| {
        spec.values.contains(&name)
            || spec.repeated.contains(&name)
            || spec.switches.contains(&name)
    };
    let mut parsed = Parsed::default();
    let mut rest = args.iter();
    while let Some(token) = rest.next() {
        if !token.starts_with("--") {
            if parsed.words.len() >= spec.words {
                return Err("Unexpected argument.".to_owned());
            }
            parsed.words.push(token.clone());
            continue;
        }
        let (name, inline) = match token.split_once('=') {
            Some((name, value)) => (name, Some(value.to_owned())),
            None => (token.as_str(), None),
        };
        if let Some(switch) = spec.switches.iter().find(|s| **s == name) {
            if inline.is_some() {
                return Err(format!("Option {switch} takes no value."));
            }
            if parsed.has(switch) {
                return Err(format!("Option {switch} is given twice."));
            }
            parsed.switches.push(switch);
            continue;
        }
        let single = spec.values.iter().find(|s| **s == name);
        let many = spec.repeated.iter().find(|s| **s == name);
        let Some(option) = single.or(many) else {
            return Err(shown(name));
        };
        let value = match inline {
            Some(value) => value,
            // A value may look like an option only when it is written after `=`.
            None => rest
                .next()
                .filter(|value| !(value.starts_with("--") && known(value)))
                .cloned()
                .ok_or_else(|| format!("Option {option} needs a value."))?,
        };
        if single.is_some() {
            if parsed.values.insert(option, value).is_some() {
                return Err(format!("Option {option} is given twice."));
            }
        } else {
            parsed.repeated.entry(option).or_default().push(value);
        }
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: Spec = Spec {
        values: &["--root", "--tool"],
        repeated: &["--file"],
        switches: &["--json"],
        words: 1,
    };

    fn parse_strs(args: &[&str]) -> Result<Parsed, String> {
        let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
        parse(&args, &SPEC)
    }

    #[test]
    fn reads_values_repeats_switches_and_words() {
        let p =
            parse_strs(&["word", "--tool", "a b", "--file", "x", "--file=y", "--json"]).unwrap();
        assert_eq!(p.value("--tool"), Some("a b"));
        assert_eq!(p.all("--file"), ["x", "y"]);
        assert!(p.has("--json"));
        assert_eq!(p.words, ["word"]);
        assert_eq!(p.value("--root"), None);
        assert!(p.all("--nothing").is_empty());
    }

    #[test]
    fn help_is_asked_for_anywhere_but_where_it_is_a_value() {
        let asks = |args: &[&str]| {
            let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
            asks_help(&args, &SPEC)
        };
        for args in [
            vec!["--help"],
            vec!["-h"],
            vec!["--json", "-h"],
            vec!["--nope", "--help"],
            vec!["--tool", "a", "word", "extra", "--help"],
            vec!["--tool", "--help"],
        ] {
            assert!(asks(&args), "{args:?}");
        }
        for args in [
            vec![],
            vec!["--tool", "-h"],
            vec!["--file", "-h"],
            vec!["--tool=--help"],
            vec!["help"],
        ] {
            assert!(!asks(&args), "{args:?}");
        }
    }

    #[test]
    fn refuses_with_one_sentence() {
        for (args, sentence) in [
            (vec!["--nope"], "Unknown option --nope."),
            (vec!["--a=/private/p"], "Unknown option --a."),
            (vec!["a", "b"], "Unexpected argument."),
            (vec!["--tool"], "Option --tool needs a value."),
            (vec!["--tool", "--json"], "Option --tool needs a value."),
            (
                vec!["--tool", "a", "--tool", "b"],
                "Option --tool is given twice.",
            ),
            (vec!["--json", "--json"], "Option --json is given twice."),
            (vec!["--json=1"], "Option --json takes no value."),
        ] {
            assert_eq!(parse_strs(&args).unwrap_err(), sentence, "{args:?}");
        }
        // A pasted value is not echoed.
        assert_eq!(
            parse_strs(&["--some/long/private/path/that/goes/on"]).unwrap_err(),
            "Unknown option."
        );
    }
}
