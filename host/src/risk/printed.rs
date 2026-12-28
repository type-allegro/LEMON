//! Words that a command only prints or stores, and where they go (docs/extension.md section 16.2):
//! the arguments of `echo`, the message of a commit, the body of a here-document for `cat`. They
//! are no use of a URL, until the same command line hands them on to something that runs them.
use super::{
    paths::{file_name, is_device},
    programs,
    rules::{bare, started_by},
    shell::{Part, Words, command_name},
};

/// What becomes of the words a part prints.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Goes {
    /// They are shown or stored.
    #[default]
    Shown,
    /// Another command takes them: as an argument or on its input.
    Used,
    /// An interpreter runs them as a program.
    Program,
    /// A shell runs them.
    Run,
}

/// Commands that run the text or the file they are given as a script of a shell.
const SHELLS: &[&str] = &[
    "bash",
    "sh",
    "zsh",
    "dash",
    "ksh",
    "fish",
    "ash",
    "eval",
    "source",
    ".",
    "xargs",
    "parallel",
    "ssh",
    "cmd",
    "powershell",
    "pwsh",
    "iex",
    "invoke-expression",
];

/// What a command does with a text or a file that it runs; `None` when it runs neither.
fn runner(name: &str) -> Option<Goes> {
    if SHELLS.contains(&name) {
        Some(Goes::Run)
    } else if matches!(name, "tsx" | "ts-node") || programs::language(name).is_some() {
        Some(Goes::Program)
    } else {
        None
    }
}

/// Commands that show, count or store the text they are given.
const KEEPERS: &[&str] = &[
    "cat",
    "bat",
    "tee",
    "sponge",
    "head",
    "tail",
    "less",
    "more",
    "grep",
    "egrep",
    "fgrep",
    "rg",
    "wc",
    "sort",
    "uniq",
    "cut",
    "tr",
    "nl",
    "fold",
    "column",
    "rev",
    "tac",
    "paste",
    "jq",
    "xxd",
    "od",
    "md5sum",
    "sha1sum",
    "sha256sum",
    "shasum",
    "cksum",
    "diff",
    "cmp",
    "git",
    "clip",
    "pbcopy",
    "tee-object",
    "out-file",
    "out-null",
    "out-string",
    "out-host",
    "set-content",
    "add-content",
    "select-string",
    "sls",
    "findstr",
    "measure-object",
    "write-output",
    "write-host",
];

/// Commands that print their arguments.
fn prints(name: &str) -> bool {
    matches!(name, "echo" | "printf" | "write-output" | "write-host")
}

/// Which arguments of a command are words it only prints or stores, by their place.
pub fn kept(name: &str, args: &[String]) -> Vec<usize> {
    if prints(name) {
        // `printf -v NAME …` prints into a variable.
        let variable = name == "printf" && args.first().is_some_and(|a| a.starts_with("-v"));
        return if variable {
            Vec::new()
        } else {
            (0..args.len()).collect()
        };
    }
    if name == "git" {
        return message(args);
    }
    Vec::new()
}

/// The message of `git commit` and `git tag`: `-m`, also at the end of a cluster, and `--message`.
fn message(args: &[String]) -> Vec<usize> {
    let mut i = 0;
    while let Some(a) = args.get(i).filter(|a| a.starts_with('-')) {
        i += match a.as_str() {
            "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" => 2,
            _ => 1,
        };
    }
    let valued = match args.get(i).map(String::as_str) {
        Some("commit") => "mFCct",
        Some("tag") => "mFu",
        _ => return Vec::new(),
    };
    let mut out = Vec::new();
    i += 1;
    while let Some(a) = args.get(i) {
        if a == "--" {
            break;
        }
        if a == "--message" {
            i += 1;
            out.push(i);
        } else if a.starts_with("--message=") {
            out.push(i);
        } else if let Some(cluster) = a.strip_prefix('-').filter(|c| !c.starts_with('-'))
            && let Some(at) = cluster.find(|c| valued.contains(c))
        {
            // The value stands behind the letter or in the next word.
            let own = cluster.len() > at + 1;
            i += usize::from(!own);
            if cluster[at..].starts_with('m') {
                out.push(i);
            }
        }
        i += 1;
    }
    out
}

/// What is asked of each part of a script, read once.
pub struct Step {
    /// The words without what stands before the command.
    words: Vec<String>,
    /// The first word as it stands there: `{`, `while`, `done`.
    first: String,
    name: String,
    xargs: bool,
}

pub fn steps(parsed: &[Words]) -> Vec<Step> {
    parsed
        .iter()
        .map(|p| {
            let (mut words, xargs) = bare(&p.words);
            // `npx tsx a.ts`, `uv run python a.py`: the command they start.
            if let Some(inner) = words
                .split_first()
                .and_then(|(first, args)| started_by(&command_name(first), args))
            {
                words = inner;
            }
            Step {
                name: words.first().map(|w| command_name(w)).unwrap_or_default(),
                first: p.words.first().cloned().unwrap_or_default(),
                words,
                xargs,
            }
        })
        .collect()
}

/// A script, part by part.
pub struct Script<'a> {
    pub parts: &'a [Part],
    pub parsed: &'a [Words],
    pub steps: &'a [Step],
    /// Where the output of the whole script goes.
    pub out: Goes,
}

impl Script<'_> {
    /// Where the words that part `i` prints go.
    pub fn goes(&self, i: usize) -> Goes {
        if self.parts[i].handed {
            return Goes::Run;
        }
        let mut files = self.files(i);
        let mut most = self.out.max(self.piped(i, &mut files));
        // The end of a block or a group the part stands in, handed on as a whole.
        for (k, part) in self.parts.iter().enumerate().skip(i) {
            let block = k > i && part.piped && self.closes(k);
            let group = part
                .closed
                .is_some_and(|id| self.parts[i].groups.contains(&id));
            if block || group {
                most = most.max(self.chain(k + 1, self.parts[i].groups.len(), &mut files));
            }
        }
        for file in files.iter().filter(|f| !is_device(f)) {
            let later = (i + 1..self.parts.len()).filter_map(|k| self.runs(k, file_name(file)));
            most = most.max(later.max().unwrap_or_default());
        }
        most
    }

    fn piped(&self, i: usize, files: &mut Vec<String>) -> Goes {
        if self.parts[i].piped {
            self.chain(i + 1, self.parts[i].groups.len(), files)
        } else {
            Goes::Shown
        }
    }

    /// `}`, `done`, `fi`, `esac`, or the redirection behind a group.
    fn closes(&self, k: usize) -> bool {
        matches!(
            self.steps[k].first.as_str(),
            "" | "}" | "done" | "fi" | "esac"
        )
    }

    /// The files a part writes what it prints or reads into.
    fn files(&self, i: usize) -> Vec<String> {
        let mut out: Vec<String> = self.parsed[i].outs.iter().map(|o| o.path.clone()).collect();
        if self.steps[i].name == "tee" {
            let named = self.steps[i].words[1..].iter();
            out.extend(named.filter(|w| !w.starts_with('-')).cloned());
        }
        out
    }

    /// What the commands of a pipe do with its text, from part `at` on.
    fn chain(&self, at: usize, depth: usize, files: &mut Vec<String>) -> Goes {
        let mut most = Goes::Shown;
        for k in at..self.parts.len() {
            let step = &self.steps[k];
            let compound = matches!(
                step.first.as_str(),
                "" | "{" | "while" | "until" | "for" | "if" | "case"
            ) || self.parts[k].groups.len() > depth;
            most = most.max(if compound || step.xargs {
                Goes::Run
            } else if KEEPERS.contains(&step.name.as_str()) {
                Goes::Shown
            } else {
                runner(&step.name).unwrap_or(Goes::Used)
            });
            files.extend(self.files(k));
            if !self.parts[k].piped {
                break;
            }
        }
        most
    }

    /// Whether part `k` runs the file `name`, and as what: `./a.sh`, `bash a.sh`, `node a.js`,
    /// `sh < a.sh`, `cat a.sh | sh`, `eval "$(cat a.sh)"`.
    fn runs(&self, k: usize, name: &str) -> Option<Goes> {
        let (step, parsed) = (&self.steps[k], &self.parsed[k]);
        let (first, args) = step.words.split_first()?;
        let is = |word: &String| file_name(word) == name;
        if is(first) {
            return Some(Goes::Run);
        }
        let run = if step.xargs || first.contains("$SUB") {
            Some(Goes::Run)
        } else {
            runner(&step.name)
        };
        // A script in the words of a shell names the file somewhere in its text.
        let ends = |c: char| c.is_whitespace() || "'\";&|=()<>,".contains(c);
        let mut texts = args.iter().chain(&self.parts[k].subs);
        let within = run == Some(Goes::Run)
            && texts.any(|text| text.split(ends).any(|t| file_name(t) == name));
        // An interpreter runs the first file it is given, the others are data.
        let script = args.iter().find(|a| !a.starts_with('-') && *a != "run");
        if run.is_some() && (within || script.is_some_and(is) || parsed.ins.iter().any(is)) {
            return run;
        }
        let named = args.iter().chain(&parsed.ins).any(is);
        let piped = named.then(|| self.piped(k, &mut Vec::new()));
        piped.filter(|goes| *goes >= Goes::Program)
    }

    /// Where the output of the `$( … )` of part `i` goes; `own` is where its own words go.
    pub fn subs(&self, i: usize, own: Goes) -> Goes {
        let step = &self.steps[i];
        let holds = |w: &String| w.contains("$SUB");
        let Some((first, args)) = step.words.split_first() else {
            return Goes::Used;
        };
        if holds(first) || step.xargs {
            return Goes::Run;
        }
        if let Some(run) = runner(&step.name) {
            return run;
        }
        let kept = kept(&step.name, args);
        let words = args.iter().enumerate().filter(|(_, w)| holds(w));
        let most = words
            .map(|(at, _)| match kept.contains(&at) {
                true if prints(&step.name) => own,
                true => Goes::Shown,
                false => Goes::Used,
            })
            .max();
        let before = self.parsed[i].words.iter().filter(|w| holds(w)).count()
            > args.iter().filter(|w| holds(w)).count();
        // One in the body of a here-document goes where the body goes.
        let body = self.parts[i].heredoc.is_some();
        match most {
            Some(most) if !before && !body => most,
            most => most.unwrap_or_default().max(Goes::Used).max(own),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_is_found_in_each_spelling() {
        let at = |line: &str| -> Vec<usize> {
            let words: Vec<String> = line.split(' ').map(str::to_owned).collect();
            kept("git", &words)
        };
        assert_eq!(at("commit -m a"), [2]);
        assert_eq!(at("commit -am a -m b --amend"), [2, 4]);
        assert_eq!(at("commit -ma --message=b --message c"), [1, 2, 4]);
        assert_eq!(at("-C dir -c a.b=c tag -a v1 -m a"), [8]);
        assert_eq!(at("commit -F m -C m -t m"), [0; 0]);
        assert_eq!(at("commit -- -m a"), [0; 0]);
        assert_eq!(at("log -m a"), [0; 0]);
    }
}
