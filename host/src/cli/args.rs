//! Hand-written argument parsing for the `pair` commands. No dependency.
//!
//! Every refusal is one fixed sentence. An argument is echoed only when it is a
//! short option name, so a pasted code or a path never lands in an error.
use std::ffi::OsString;

/// The options one command accepts.
pub struct Spec {
    /// Options that take a value.
    pub values: &'static [&'static str],
    /// Options without a value.
    pub switches: &'static [&'static str],
    /// Value options that must be given.
    pub required: &'static [&'static str],
}

#[derive(Debug, Default)]
pub struct Parsed {
    values: Vec<(&'static str, String)>,
    switches: Vec<&'static str>,
}

impl Parsed {
    pub fn value(&self, name: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.as_str())
    }

    pub fn has(&self, name: &str) -> bool {
        self.switches.contains(&name)
    }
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

pub fn parse(args: &[OsString], spec: &Spec) -> Result<Parsed, String> {
    let known = |name: &str| spec.values.contains(&name) || spec.switches.contains(&name);
    let mut parsed = Parsed::default();
    let mut rest = args.iter();
    while let Some(token) = rest.next() {
        let token = token
            .to_str()
            .ok_or_else(|| "An argument is not valid text.".to_owned())?;
        if !token.starts_with("--") {
            return Err("Unexpected argument.".to_owned());
        }
        if let Some(name) = spec.switches.iter().find(|name| **name == token) {
            if parsed.has(name) {
                return Err(format!("Option {name} is given twice."));
            }
            parsed.switches.push(name);
        } else if let Some(name) = spec.values.iter().find(|name| **name == token) {
            if parsed.value(name).is_some() {
                return Err(format!("Option {name} is given twice."));
            }
            let value = rest
                .next()
                .and_then(|value| value.to_str().map(str::to_owned))
                .filter(|value| !known(value))
                .ok_or_else(|| format!("Option {name} needs a value."))?;
            parsed.values.push((name, value));
        } else {
            return Err(shown(token));
        }
    }
    for name in spec.required {
        if parsed.value(name).is_none() {
            return Err(format!("Option {name} is required."));
        }
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: Spec = Spec {
        values: &["--root", "--name"],
        switches: &["--json"],
        required: &["--name"],
    };

    fn parse_strs(args: &[&str]) -> Result<Parsed, String> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        parse(&args, &SPEC)
    }

    #[test]
    fn reads_values_and_switches() {
        let parsed = parse_strs(&["--name", "a b", "--json"]).unwrap();
        assert_eq!(parsed.value("--name"), Some("a b"));
        assert!(parsed.has("--json"));
        assert_eq!(parsed.value("--root"), None);
    }

    #[test]
    fn refuses_with_one_sentence() {
        for (args, sentence) in [
            (vec!["--name", "x", "--nope"], "Unknown option --nope."),
            (vec!["--name", "x", "/private/path"], "Unexpected argument."),
            (vec!["--name", "x", "--a=/p"], "Unknown option."),
            (vec!["--name"], "Option --name needs a value."),
            (vec!["--name", "--json"], "Option --name needs a value."),
            (
                vec!["--name", "a", "--name", "b"],
                "Option --name is given twice.",
            ),
            (
                vec!["--name", "a", "--json", "--json"],
                "Option --json is given twice.",
            ),
            (vec!["--json"], "Option --name is required."),
        ] {
            assert_eq!(parse_strs(&args).unwrap_err(), sentence, "{args:?}");
        }
    }
}
