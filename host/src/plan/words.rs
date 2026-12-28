//! The words of a plan: how long they are, and that they name what a person gets and not where the
//! code is (docs/desktop.md section 8.1).

pub const TITLE: usize = 80;
pub const NAME: usize = 40;
pub const TASK: usize = 60;
pub const NOW: usize = 60;
pub const REASON: usize = 160;
const ID: usize = 40;

/// A text on one line, without spaces at its ends, with one between its words and without the marks
/// of code: a block shows the words alone.
pub fn line(text: &str) -> String {
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    // One that stands alone is a character of the text.
    if words.matches('`').count() % 2 == 0 {
        return words.replace('`', "");
    }
    words
}

/// The text on one line in at most `max` characters, its end cut off when it is longer.
pub fn short(text: &str, max: usize) -> String {
    let text = line(text);
    if count(&text) <= max {
        return text;
    }
    let fits = text
        .char_indices()
        .map(|(at, _)| at)
        .take_while(|at| count(&text[..*at]) < max)
        .last();
    format!("{}…", text[..fits.unwrap_or(0)].trim_end())
}

/// The text as names are compared: without regard to case and spaces.
pub fn key(text: &str) -> String {
    text.split_whitespace().collect::<String>().to_lowercase()
}

/// `[a-z0-9][a-z0-9-]*`, at most 40.
pub fn is_id(text: &str) -> bool {
    text.len() <= ID
        && text.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// How many characters a person counts: an accent, a vowel sign, the colour of a hand or a joined
/// emoji belongs to the character before it. This is the part of Unicode's rule for clusters that
/// names in the languages agents write need, without its tables.
pub fn count(text: &str) -> usize {
    let mut count = 0;
    let mut before: Option<char> = None;
    // Flags are pairs of letters: the second one of a pair belongs to the first.
    let mut flags = 0;
    for c in text.chars() {
        let flag = matches!(c, '\u{1F1E6}'..='\u{1F1FF}');
        flags = if flag { flags + 1 } else { 0 };
        let joined = match before {
            None => false,
            Some(before) => {
                goes_on(c)
                    || before == '\u{200D}'
                    || (flag && flags % 2 == 0)
                    || (is_first_jamo(before) && is_first_jamo(c))
                    || (joins_the_next(before) && matches!(c, '\u{0900}'..='\u{0D7F}'))
            }
        };
        if !joined {
            count += 1;
        }
        before = Some(c);
    }
    count
}

/// The first consonant of a Korean syllable written in parts.
fn is_first_jamo(c: char) -> bool {
    matches!(c, '\u{1100}'..='\u{115F}' | '\u{A960}'..='\u{A97C}')
}

/// The sign that joins two consonants of Hindi and its neighbours into one. Tamil only marks with it.
fn joins_the_next(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{0D7F}') && c as u32 % 0x80 == 0x4D && c != '\u{0BCD}'
}

/// Whether `c` belongs to the character before it.
fn goes_on(c: char) -> bool {
    match c {
        // Accents and marks, variation selectors, keycaps, joiners, skin tones, tags.
        '\u{0300}'..='\u{036F}'
        | '\u{0483}'..='\u{0489}'
        | '\u{0591}'..='\u{05BD}'
        | '\u{0610}'..='\u{061A}'
        | '\u{064B}'..='\u{065F}'
        | '\u{0670}'
        | '\u{0E31}'
        | '\u{0E33}'..='\u{0E3A}'
        | '\u{0E47}'..='\u{0E4E}'
        | '\u{1AB0}'..='\u{1AFF}'
        | '\u{1DC0}'..='\u{1DFF}'
        | '\u{200B}'..='\u{200F}'
        | '\u{2060}'
        | '\u{20D0}'..='\u{20FF}'
        | '\u{3099}'..='\u{309A}'
        | '\u{FE00}'..='\u{FE0F}'
        | '\u{FE20}'..='\u{FE2F}'
        | '\u{FEFF}'
        | '\u{1F3FB}'..='\u{1F3FF}'
        | '\u{E0020}'..='\u{E007F}'
        | '\u{E0100}'..='\u{E01EF}' => true,
        // The vowels and last consonants of a Korean syllable written in parts.
        '\u{1160}'..='\u{11FF}' | '\u{D7B0}'..='\u{D7FB}' => true,
        // The scripts of India are laid out alike: signs at the start of a block, vowel signs in
        // its middle.
        '\u{0900}'..='\u{0DFF}' => {
            matches!(c as u32 % 0x80, 0x00..=0x03 | 0x3C | 0x3E..=0x4D | 0x55..=0x57 | 0x62..=0x63)
        }
        _ => false,
    }
}

/// The words of `text` that are a path or a file name, the first of them.
pub fn place_in(text: &str) -> Option<&str> {
    text.split_whitespace()
        .map(|word| {
            word.trim_matches(|c: char| {
                matches!(
                    c,
                    '"' | '\'' | '`' | '(' | ')' | '[' | ']' | ',' | ';' | '“' | '”' | '‘' | '’'
                )
            })
        })
        .find(|word| is_path(word) || is_file(word))
}

/// Folder names that nobody writes with a stroke as an alternative (`src/app`), unlike `CSV/JSON`
/// or `import/export`.
const FOLDERS: &[&str] = &[
    "src",
    "lib",
    "libs",
    "app",
    "apps",
    "pkg",
    "packages",
    "components",
    "utils",
    "tests",
    "docs",
    "dist",
    "bin",
    "scripts",
    "node_modules",
    "usr",
    "tmp",
];

fn is_path(word: &str) -> bool {
    if word.contains('\\') {
        return true;
    }
    // `./x`, `../x`, `~/x`, `C:/x`: at the start, or after something that is no letter.
    let relative = |mark: &str| {
        word.match_indices(mark)
            .any(|(at, _)| !word[..at].ends_with(char::is_alphanumeric))
    };
    if relative("./") || relative("~/") {
        return true;
    }
    let drive = word.as_bytes();
    if drive.len() > 3
        && drive[0].is_ascii_alphabetic()
        && drive[1..3] == *b":/"
        && drive[3] != b'/'
    {
        return true;
    }
    if !word.contains('/') || word.contains("://") {
        return false;
    }
    let parts: Vec<&str> = word.split('/').collect();
    // `/etc/hosts`. `/clear` is a command.
    if word.starts_with('/') && parts.iter().filter(|part| !part.is_empty()).count() > 1 {
        return true;
    }
    // `dates/` is a folder. `읽기/` with nothing behind it is a slip and no path.
    let last = parts[parts.len() - 1];
    if last.is_empty()
        && parts[parts.len() - 2].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
    {
        return true;
    }
    parts.iter().any(|part| {
        // What a sentence hangs on a word (`src/app에서`) is not of the path.
        let end = part
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')))
            .unwrap_or(part.len());
        let name = &part[..end];
        name.contains('_') || FOLDERS.contains(&name)
    })
}

/// Endings of files that agents write or read.
const FILES: &[&str] = &[
    "astro", "avif", "bash", "bat", "bmp", "cc", "cfg", "cjs", "class", "clj", "cmd", "conf",
    "cpp", "cs", "css", "csv", "cts", "dart", "db", "dll", "doc", "docx", "env", "erl", "ex",
    "exe", "exs", "gif", "go", "gradle", "graphql", "gz", "hpp", "hs", "htm", "html", "ico", "ini",
    "ipynb", "jar", "java", "jpeg", "jpg", "js", "json", "jsonl", "jsx", "kt", "kts", "less",
    "lock", "log", "lua", "md", "mdx", "mjs", "mp3", "mp4", "mts", "pdf", "php", "plist", "png",
    "ppt", "pptx", "proto", "ps1", "py", "rb", "rs", "rst", "sass", "scala", "scss", "sh", "sql",
    "sqlite", "svelte", "svg", "swift", "tar", "tf", "toml", "ts", "tsv", "tsx", "txt", "vue",
    "wasm", "webp", "woff", "woff2", "xls", "xlsx", "xml", "yaml", "yml", "zig", "zip",
];

/// Products that are written like a file of JavaScript.
const PRODUCTS: &[&str] = &[
    "alpine", "angular", "backbone", "chart", "d3", "discord", "ember", "express", "moment",
    "nest", "next", "node", "nuxt", "p5", "react", "solid", "three", "vue",
];

fn is_file(word: &str) -> bool {
    let ascii = |c: char| c.is_ascii_alphanumeric();
    word.match_indices('.').any(|(at, _)| {
        let (before, after) = (&word[..at], &word[at + 1..]);
        let end = after.find(|c| !ascii(c)).unwrap_or(after.len());
        let ending = after[..end].to_ascii_lowercase();
        if ending.is_empty() || after[end..].starts_with(['_', '-']) {
            return false;
        }
        if !before.ends_with(|c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | ']' | ')')) {
            // `.gitignore` is a file, `.csv` a kind of file and `.NET` a product.
            return before.is_empty()
                && ending != "net"
                && ending.starts_with(|c: char| c.is_ascii_alphabetic())
                && (ending == "env" || !FILES.contains(&ending.as_str()));
        }
        let name = &before[before.rfind(|c: char| !ascii(c)).map_or(0, |i| {
            i + before[i..].chars().next().map_or(1, char::len_utf8)
        })..];
        if ending == "js" && PRODUCTS.contains(&name.to_ascii_lowercase().as_str()) {
            return false;
        }
        // One letter is an ending after a word (`main.c`), not in `U.C.`.
        let single = matches!(&after[..end], "c" | "h") && before.chars().count() > 1;
        single || FILES.contains(&ending.as_str())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn characters_are_counted_as_a_person_counts_them() {
        for (text, wanted) in [
            ("", 0),
            ("Read dates", 10),
            ("날짜 읽기", 5),
            // The same word in parts, as macOS writes it.
            ("\u{1102}\u{1161}\u{11AF}\u{110D}\u{1161}", 2),
            ("e\u{301}te\u{301}", 3),
            ("日本語", 3),
            ("か\u{3099}", 1),
            ("👍🏽", 1),
            ("👩‍👩‍👧‍👦", 1),
            ("❤️", 1),
            ("1️⃣", 1),
            ("🇰🇷🇫🇷", 2),
            ("हिन्दी", 2),
            ("ไม้", 2),
        ] {
            assert_eq!(count(text), wanted, "{text}");
        }
    }

    #[test]
    fn a_path_or_a_file_name_is_found_in_a_name() {
        for (text, found) in [
            ("src/app", "src/app"),
            ("./x", "./x"),
            ("Fix ../host now", "../host"),
            ("~/notes", "~/notes"),
            ("C:\\x", "C:\\x"),
            ("D:/work", "D:/work"),
            ("dates.ts", "dates.ts"),
            ("README.md", "README.md"),
            ("Write (README.md)", "README.md"),
            ("Change `dates.test.ts`", "dates.test.ts"),
            ("날짜.ts 고치기", "날짜.ts"),
            ("dates.ts를 고친다", "dates.ts를"),
            ("src/app에서 읽기", "src/app에서"),
            ("host/src/plan", "host/src/plan"),
            ("Change live_view/day", "live_view/day"),
            ("Move dates/", "dates/"),
            ("Edit .gitignore", ".gitignore"),
            ("Read .env", ".env"),
            ("main.c", "main.c"),
            ("package.json.", "package.json."),
            ("App.JS", "App.JS"),
            ("/etc/hosts", "/etc/hosts"),
            ("Read /home/user/repo now", "/home/user/repo"),
            ("Change `/etc/hosts`", "/etc/hosts"),
            ("/var/log를 읽기", "/var/log를"),
            ("/home/사용자/문서", "/home/사용자/문서"),
        ] {
            assert_eq!(place_in(text), Some(found), "{text}");
        }
        for text in [
            "CSV/JSON",
            "Node.js",
            "v1.2",
            "24/7",
            "읽기/쓰기",
            "ASP.NET",
            ".NET 9 support",
            "Next.js로 옮기기",
            "Client/server split",
            "Import/export",
            "Input / output",
            "TCP/IP",
            "Yes/no/cancel",
            "Version 1.2.3",
            "Export as .csv",
            "Dates e.g. 2026/12/25",
            "U.S. dates",
            "A.C. power",
            "example.com",
            "https://example.com/a",
            "Read dates. Then write",
            "3.5 mm",
            "Log in/out",
            "A/B test",
            "Public/private keys",
            "/clear",
            "Answer /clear and /help",
            "and/or",
            "1/2",
            "12/25",
            "Read / write",
            "읽기 /쓰기",
        ] {
            assert_eq!(place_in(text), None, "{text}");
        }
    }

    #[test]
    fn an_id_is_a_short_word_of_small_letters_digits_and_hyphens() {
        for good in ["a", "read-dates", "2fa", "a--b", &"a".repeat(40)] {
            assert!(is_id(good), "{good}");
        }
        for bad in [
            "",
            "-a",
            "Read",
            "read dates",
            "read_dates",
            "날짜",
            &"a".repeat(41),
        ] {
            assert!(!is_id(bad), "{bad}");
        }
    }

    #[test]
    fn names_are_compared_without_case_and_spaces() {
        assert_eq!(key(" Parse  ISO dates"), key("parse iso Dates "));
        assert_eq!(key("날짜 읽기"), key("날짜읽기"));
        assert_ne!(key("Parse dates"), key("Parse date"));
        assert_eq!(line("  Read \n dates\t"), "Read dates");
        assert_eq!(line("Run `npm test` twice"), "Run npm test twice");
        assert_eq!(line("Take a ` as text"), "Take a ` as text");
    }

    #[test]
    fn a_long_text_is_cut_to_the_characters_a_name_has() {
        assert_eq!(short(" Read  dates ", 10), "Read dates");
        assert_eq!(short("Read dates now", 11), "Read dates…");
        assert_eq!(short("날짜를 읽는다", 4), "날짜를…");
        let hands = "👍🏽".repeat(5);
        assert_eq!(short(&hands, 3), format!("{}…", "👍🏽".repeat(2)));
    }
}
