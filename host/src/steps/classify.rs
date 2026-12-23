//! The kind of a claim that does not name its own (docs/extension.md section 9.3), and the text a
//! claim keeps.
use super::{Draft, KindBy, Provenance};

/// The phrases of each kind, in the order the kinds are tried: the first kind with a phrase in
/// the text wins (case-insensitive, whole words).
const KINDS: [(&str, &[&str]); 6] = [
    (
        "cause",
        &[
            "the cause",
            "root cause",
            "because of",
            "the problem is",
            "the bug is",
            "fails because",
        ],
    ),
    (
        "hypothesis",
        &[
            "i think", "probably", "likely", "might be", "may be", "suspect", "seems",
        ],
    ),
    (
        "decision",
        &[
            "instead",
            "rather than",
            "i chose",
            "i'll use",
            "decided",
            "won't retry",
        ],
    ),
    (
        "verify",
        &[
            "verified",
            "tests pass",
            "all pass",
            "confirmed",
            "works now",
            "passes",
        ],
    ),
    (
        "blocked",
        &[
            "blocked",
            "cannot",
            "can't",
            "was declined",
            "was rejected",
            "permission denied",
        ],
    ),
    (
        "next",
        &["i'll", "i will", "next", "now i", "let me", "then i"],
    ),
];

/// The Korean phrases of the same kinds, in the same order. Korean joins particles and endings to
/// a word, so a phrase is looked for anywhere in the text and carries the ending that makes it
/// what it says: `통과했` is a pass, `통과하는지` is not.
const KOREAN: [(&str, &[&str]); 6] = [
    (
        "cause",
        &[
            "원인은",
            "원인이",
            "원인을 찾았",
            "때문에",
            "때문입니다",
            "때문이",
            "문제는",
            "버그는",
            "탓에",
            "탓입니다",
        ],
    ),
    (
        "hypothesis",
        &[
            "것 같",
            "듯합니다",
            "듯하",
            "듯해",
            "아마",
            "로 보입니다",
            "로 보여",
            "로 보인다",
            "수도 있",
            "가능성이",
            "추정",
            "의심",
        ],
    ),
    (
        "decision",
        &[
            "대신",
            "보다는",
            "기로 했",
            "기로 결정",
            "결정했",
            "선택했",
            "다시 시도하지 않",
        ],
    ),
    (
        "verify",
        &[
            "검증했",
            "검증을 마",
            "검증을 완료",
            "것을 확인했",
            "음을 확인했",
            "통과했습니다",
            "통과했어요",
            "통과했고",
            "통과했다",
            "통과합니다",
            "통과한다",
            "정상 동작",
            "정상 작동",
            "정상적으로 동작",
            "정상적으로 작동",
            "이제 동작합니다",
            "이제 작동합니다",
        ],
    ),
    (
        "blocked",
        &[
            "막혔",
            "막혀",
            "수 없",
            "수가 없",
            "거절되",
            "거절했",
            "거부되",
            "거부했",
            "권한이 없",
        ],
    ),
    (
        "next",
        &[
            "겠습니다",
            "겠다",
            "게요",
            "다음으로",
            "그다음",
            "다음 단계",
            "려고 합니다",
            "려고 해요",
            "해 보자",
            "해보자",
        ],
    ),
];

/// Words that hold a phrase of `KOREAN` and say something else: "understood", "I do not know".
const NOT_NEXT: [&str; 2] = ["알겠", "모르겠"];

/// Whether `text` says a Korean phrase. "문제는 없습니다" (there is no problem) names none.
fn has_korean(text: &str, phrase: &str) -> bool {
    text.match_indices(phrase)
        .any(|(at, _)| !text[at + phrase.len()..].trim_start().starts_with('없'))
}

fn is_hangul(c: char) -> bool {
    matches!(c, '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}' | '\u{AC00}'..='\u{D7A3}')
}

fn is_kana(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30FF}')
}

fn is_han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}')
}

/// Straight quotes and lower case, so that "I’ll" and "I'LL" match "i'll".
fn flat(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{2018}' | '\u{2019}' | '\u{02BC}' | '\u{FF07}' => '\'',
            other => other,
        })
        .flat_map(char::to_lowercase)
        .collect()
}

/// Whether `phrase` occurs in `text` as whole words: the characters around it are not letters
/// or digits. A Korean particle joined to an English word ("root cause는") does not belong to it.
fn has_phrase(text: &str, phrase: &str) -> bool {
    let mut from = 0;
    while let Some(found) = text[from..].find(phrase) {
        let start = from + found;
        let end = start + phrase.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        let word = |c: Option<char>| {
            c.is_some_and(|c| {
                (c.is_alphanumeric() || c == '_') && !is_hangul(c) && !is_kana(c) && !is_han(c)
            })
        };
        if !word(before) && !word(after) {
            return true;
        }
        from = start + phrase.chars().next().map_or(1, char::len_utf8);
        if from >= text.len() {
            break;
        }
    }
    false
}

/// The kind of a claim's text (section 9.3): `cause`, `hypothesis`, `decision`, `verify`,
/// `blocked`, `next`, else `progress`.
pub fn kind_of(text: &str) -> &'static str {
    let text = flat(text);
    let korean = text.chars().any(is_hangul);
    let next = NOT_NEXT
        .iter()
        .fold(text.clone(), |text, word| text.replace(word, " "));
    KINDS
        .iter()
        .zip(KOREAN)
        .find(|((kind, phrases), (_, more))| {
            let said = if *kind == "next" { &next } else { &text };
            phrases.iter().any(|p| has_phrase(&text, p))
                || (korean && more.iter().any(|p| has_korean(said, p)))
        })
        .map_or("progress", |((kind, _), _)| *kind)
}

/// The marks of a code block's fence, when `line` is one.
fn fence_of(line: &str) -> Option<&str> {
    let mark = line.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let run = line.len() - line.trim_start_matches(mark).len();
    // "```a``` b" is code in a sentence.
    (run >= 3 && !line[run..].contains('`')).then(|| &line[..run])
}

/// A line that only names or parts what follows it: a heading, a rule.
fn is_heading(line: &str) -> bool {
    let marks = line.len() - line.trim_start_matches('#').len();
    let rule = |mark: char| {
        line.chars().filter(|c| *c == mark).count() >= 3
            && line.chars().all(|c| c == mark || c.is_whitespace())
    };
    ((1..=6).contains(&marks) && line[marks..].starts_with(char::is_whitespace))
        || ['-', '*', '_', '='].into_iter().any(rule)
}

/// The words of a list's item, without its mark (`- `, `1. `) and its box (`[x] `).
fn item_of(line: &str) -> Option<&str> {
    let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let rest = match digits {
        0 => line.strip_prefix(['-', '*', '+', '•']),
        1..=3 => line[digits..].strip_prefix(['.', ')']),
        _ => None,
    }?;
    /// What stands after a mark and its space.
    fn after(rest: &str) -> Option<&str> {
        rest.starts_with(char::is_whitespace)
            .then(|| rest.trim_start())
            .filter(|words| !words.is_empty())
    }
    let words = after(rest)?;
    ["[ ]", "[x]", "[X]"]
        .into_iter()
        .find_map(|mark| after(words.strip_prefix(mark)?))
        .or(Some(words))
}

/// A line of code as a code span, so that no character of it is read as a mark.
fn code_span(line: &str) -> String {
    if line.contains('`') {
        line.to_owned()
    } else {
        format!("`{line}`")
    }
}

/// The lines of a message that say something. A heading, a rule and a code block do not, unless
/// the message has nothing else. A line that ends with a colon announces what follows it and takes
/// its first line along, an item of a list or a line of code, with `…` for the rest of it: "I
/// added this line:" alone does not say which.
fn lines_said(text: &str) -> Vec<String> {
    /// What the newest line announced: nothing yet, or an item or a line of code.
    #[derive(PartialEq)]
    enum Announced {
        Nothing,
        Waits,
        Item,
        Code,
    }
    let mut out: Vec<String> = Vec::new();
    let mut unsaid: Option<String> = None;
    let mut fence: Option<&str> = None;
    let mut announced = Announced::Nothing;
    let more = |out: &mut Vec<String>| {
        if let Some(last) = out.last_mut().filter(|last| !last.ends_with(" …")) {
            last.push_str(" …");
        }
    };
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(mark) = fence_of(line) {
            match fence {
                None => fence = Some(mark),
                Some(open) if mark.starts_with(open) => fence = None,
                Some(_) => {}
            }
            continue;
        }
        if fence.is_some() {
            match announced {
                Announced::Waits => {
                    if let Some(last) = out.last_mut() {
                        last.push(' ');
                        last.push_str(&code_span(line));
                    }
                    announced = Announced::Code;
                }
                Announced::Code => more(&mut out),
                _ => {
                    unsaid.get_or_insert_with(|| code_span(line));
                }
            }
            continue;
        }
        if is_heading(line) {
            unsaid.get_or_insert_with(|| line.to_owned());
            announced = Announced::Nothing;
            continue;
        }
        let item = item_of(line);
        match announced {
            // A table's first row names its columns.
            Announced::Waits if !line.starts_with('|') => {
                if let Some(last) = out.last_mut() {
                    last.push(' ');
                    last.push_str(item.unwrap_or(line));
                }
                announced = if item.is_some() {
                    Announced::Item
                } else {
                    Announced::Nothing
                };
                continue;
            }
            Announced::Item if item.is_some() => {
                more(&mut out);
                continue;
            }
            _ => {}
        }
        let words = item.unwrap_or(line);
        out.push(words.to_owned());
        // The colon can stand before the marks of a bold line ("**What changed:**").
        announced = if words.trim_end_matches(['*', '_']).ends_with([':', '：']) {
            Announced::Waits
        } else {
            Announced::Nothing
        };
    }
    if out.is_empty() {
        out.extend(unsaid);
    }
    for line in &mut out {
        // Nothing came after it, or a table: what stands there says it without the colon.
        let words = line.trim_end_matches(['*', '_']).len();
        if line[..words].ends_with([':', '：']) {
            let colon = line[..words]
                .char_indices()
                .next_back()
                .map_or(0, |(at, _)| at);
            line.replace_range(colon..words, "");
        }
    }
    out.retain(|line| !line.is_empty());
    out
}

/// The line a message opens with, as DOING quotes a final one (section 6.4).
pub fn first_line(text: &str) -> Option<String> {
    lines_said(text).into_iter().next()
}

/// Which characters stand in a code span: between two runs of as many backticks.
fn in_code(chars: &[char]) -> Vec<bool> {
    let run = |at: usize| chars[at..].iter().take_while(|c| **c == '`').count();
    let mut inside = vec![false; chars.len()];
    let mut at = 0;
    while at < chars.len() {
        let ticks = run(at);
        if ticks == 0 {
            at += 1;
            continue;
        }
        let from = at + ticks;
        let mut close = from;
        while close < chars.len() && run(close) != ticks {
            close += run(close).max(1);
        }
        if close < chars.len() {
            inside[from..close].fill(true);
            at = close + ticks;
        } else {
            at = from;
        }
    }
    inside
}

/// Words whose dot ends no sentence.
const SHORT: [&str; 4] = ["e.g.", "i.e.", "vs.", "cf."];

/// The sentences of a text: a sentence ends at `.`, `!`, `?` or `…` followed by a space or the
/// end, at `。`, `！` or `？`, or at a line break. A mark inside a word (`README.md`, `1.5`) or
/// inside code (`#!`) does not end one, nor does the dot of a short word (`e.g.`).
pub fn sentences(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in lines_said(text) {
        let chars: Vec<char> = line.trim().chars().collect();
        let code = in_code(&chars);
        let mut current = String::new();
        let mut i = 0;
        while i < chars.len() {
            current.push(chars[i]);
            i += 1;
            let full = matches!(chars[i - 1], '。' | '！' | '？');
            if code[i - 1] || (!full && !matches!(chars[i - 1], '.' | '!' | '?' | '…')) {
                continue;
            }
            // A closing quote or bracket belongs to the sentence it closes.
            let mut end = i;
            while chars
                .get(end)
                .is_some_and(|c| matches!(c, '"' | '\'' | '”' | '’' | ')' | '`' | '」' | '）'))
            {
                end += 1;
            }
            let word = current
                .rsplit(|c: char| c.is_whitespace() || c == '(')
                .next()
                .unwrap_or("");
            let short = SHORT.iter().any(|w| w.eq_ignore_ascii_case(word));
            if full || (!short && chars.get(end).is_none_or(|c| c.is_whitespace())) {
                current.extend(&chars[i..end]);
                i = end;
                let done = current.trim().to_owned();
                match out.last_mut() {
                    // What a line left out belongs to the sentence before it.
                    Some(last) if done == "…" => last.push_str(" …"),
                    _ if !done.is_empty() => out.push(done),
                    _ => {}
                }
                current.clear();
            }
        }
        let rest = current.trim().to_owned();
        if !rest.is_empty() {
            out.push(rest);
        }
    }
    out
}

/// `text` cut to `max` characters, with an ellipsis when something was cut.
pub fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut cut: String = text.chars().take(max.saturating_sub(1)).collect();
    while cut.ends_with(char::is_whitespace) {
        cut.pop();
    }
    cut.push('…');
    cut
}

/// The shortest text of a claim that is still a step (section 9.3).
pub const MIN_CLAIM: usize = 12;
/// The same for a text with Hangul or Kana, and for one with Han characters alone: they say in
/// one character what takes two or three letters ("살펴보겠습니다.", "先看一下日志。").
pub const MIN_CLAIM_SYLLABLES: usize = 8;
pub const MIN_CLAIM_HAN: usize = 6;

fn min_claim(text: &str) -> usize {
    if text.chars().any(|c| is_hangul(c) || is_kana(c)) {
        MIN_CLAIM_SYLLABLES
    } else if text.chars().any(is_han) {
        MIN_CLAIM_HAN
    } else {
        MIN_CLAIM
    }
}

/// The text a claim keeps: the agent's first two sentences, at most 280 characters. `None` for a
/// claim shorter than the shortest one of its script, which is not a step.
pub fn claim_text(text: &str) -> Option<String> {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() < min_claim(&flat) {
        return None;
    }
    let parts = sentences(text);
    let kept = if parts.is_empty() {
        flat
    } else {
        parts
            .into_iter()
            .take(2)
            .collect::<Vec<_>>()
            .join(" ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    Some(cut_said(&kept, 280))
}

/// The first sentence of a final message, at most 200 characters (the `done` step, section 9.2).
pub fn first_sentence(text: &str) -> Option<String> {
    let first = sentences(text).into_iter().next()?;
    let first: String = first.split_whitespace().collect::<Vec<_>>().join(" ");
    (!first.is_empty()).then(|| cut_said(&first, 200))
}

/// Cuts a sentence of an agent to `max` characters. One that is too long is first said without the
/// targets of its links, which nobody reads: Codex names each file by a link with its whole path,
/// and the cut would fall into the middle of one.
fn cut_said(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    cut(&without_targets(text), max)
}

/// `text` with each Markdown link and image outside code as its label alone.
fn without_targets(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let code = in_code(&chars);
    let mut out = String::new();
    let mut at = 0;
    while at < chars.len() {
        let open = at + usize::from(chars[at] == '!');
        match link_at(&chars, &code, open) {
            Some((label, end)) => {
                out.extend(&chars[open + 1..label]);
                at = end;
            }
            None => {
                out.push(chars[at]);
                at += 1;
            }
        }
    }
    out
}

/// The end of the label and the end of the link `[label](target)` that begins at `open`.
fn link_at(chars: &[char], code: &[bool], open: usize) -> Option<(usize, usize)> {
    let closes = |from: usize, opening: char, closing: char| {
        let mut depth = 0;
        for at in from..chars.len() {
            if code[at] {
                continue;
            }
            if chars[at] == opening {
                depth += 1;
            } else if chars[at] == closing {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
        }
        None
    };
    if chars.get(open) != Some(&'[') || code[open] {
        return None;
    }
    let label = closes(open, '[', ']')?;
    if chars.get(label + 1) != Some(&'(') {
        return None;
    }
    Some((label, closes(label + 1, '(', ')')? + 1))
}

/// `text` without what stands in its code spans: a name or a line of code is none of the agent's
/// own words ("Renamed `next`" says no next step).
fn without_code(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let code = in_code(&chars);
    let words = chars.iter().zip(code).filter(|(_, code)| !code);
    words.map(|(c, _)| *c).collect()
}

/// The step of a claim that does not name its kind: its kind from section 9.3, `kindBy` `lemon`,
/// its text cut to two sentences. `None` when the claim is too short to be a step.
pub fn claim(text: &str, source: &str, at: i64) -> Option<Draft> {
    let kept = claim_text(text)?;
    let kind = kind_of(&without_code(&kept));
    Some(Draft::new(kind, kept, Provenance::Claim, source, at).by(KindBy::Lemon))
}

/// The `done` step of an episode's final message (section 9.2): its first sentence, source `final`.
pub fn done(text: &str, at: i64) -> Option<Draft> {
    let first = first_sentence(text)?;
    Some(Draft::new("done", first, Provenance::Claim, "final", at).by(KindBy::Lemon))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// I5: a table of 40 sentences and the kinds of section 9.3.
    const TABLE: [(&str, &str); 40] = [
        ("The cause is a stale cache entry.", "cause"),
        ("The root cause was the wrong time zone.", "cause"),
        ("The test fails because the month key used UTC.", "cause"),
        ("The problem is that limits are read twice.", "cause"),
        ("The bug is in the parser, not the lexer.", "cause"),
        ("It broke because of a missing await.", "cause"),
        ("I think the cents are rounded too early.", "hypothesis"),
        ("This is probably a race between two writers.", "hypothesis"),
        ("The loader is likely the slow part.", "hypothesis"),
        ("It might be the locale.", "hypothesis"),
        ("That may be why the second run passed.", "hypothesis"),
        ("I suspect the fixture is out of date.", "hypothesis"),
        (
            "It seems the config is read from the wrong folder.",
            "hypothesis",
        ),
        (
            "I'll use date-fns instead of hand-written code.",
            "decision",
        ),
        ("I chose a map over a list for lookups.", "decision"),
        (
            "Rather than patch the caller, I fixed the callee.",
            "decision",
        ),
        ("I decided to keep the old name.", "decision"),
        (
            "The shell command was declined, so I won't retry it.",
            "decision",
        ),
        (
            "The shell command was declined, so I won’t retry it.",
            "decision",
        ),
        ("I verified the output by hand.", "verify"),
        ("All tests pass now.", "verify"),
        ("Confirmed: the file has two lines.", "verify"),
        ("The build works now.", "verify"),
        ("The suite passes on the first run.", "verify"),
        ("Step 2 is blocked until the folder exists.", "blocked"),
        ("I cannot write outside the repository.", "blocked"),
        ("I can't read that file.", "blocked"),
        ("The command was rejected by the person.", "blocked"),
        ("The install gave permission denied.", "blocked"),
        ("I'll check the logs first.", "next"),
        ("I will run the formatter and the linter.", "next"),
        ("Next, add the budget command.", "next"),
        ("Now I run the whole suite.", "next"),
        ("Let me open the config file.", "next"),
        ("Then I update the README.", "next"),
        (
            "Read src/budget/limits.ts and src/budget/money.ts.",
            "progress",
        ),
        ("Added the limits module with three functions.", "progress"),
        ("The file now has two lines.", "progress"),
        ("Created hello.txt in the project root.", "progress"),
        ("Tests ran in 4.1 s.", "progress"),
    ];

    #[test]
    fn i5_a_table_of_40_sentences_gets_the_kinds_of_section_9_3() {
        let mut wrong = Vec::new();
        for (text, expected) in TABLE {
            let got = kind_of(text);
            if got != expected {
                wrong.push(format!("{text:?}: {got} (expected {expected})"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /// What agents write in Korean while they work, one table for every kind of section 9.3.
    const KOREAN_TABLE: [(&str, &str); 44] = [
        ("원인은 오래된 캐시 항목입니다.", "cause"),
        ("테스트가 실패하는 원인이 시간대 설정이었습니다.", "cause"),
        ("원인을 찾았습니다. 월 키가 UTC로 계산됩니다.", "cause"),
        ("await가 빠져 있기 때문에 값이 비어 있습니다.", "cause"),
        ("실패한 이유는 설정을 두 번 읽기 때문입니다.", "cause"),
        ("문제는 한도를 두 번 읽는다는 점입니다.", "cause"),
        ("버그는 렉서가 아니라 파서에 있습니다.", "cause"),
        (
            "센트 단위가 너무 일찍 반올림되는 것 같습니다.",
            "hypothesis",
        ),
        (
            "아마 두 쓰기 작업이 서로 경합하고 있을 겁니다.",
            "hypothesis",
        ),
        ("설정을 잘못된 폴더에서 읽는 것으로 보입니다.", "hypothesis"),
        ("로케일 문제일 수도 있습니다.", "hypothesis"),
        ("픽스처가 오래되었을 가능성이 높습니다.", "hypothesis"),
        ("로더가 느린 부분으로 추정됩니다.", "hypothesis"),
        ("직접 구현하는 대신 date-fns를 쓰겠습니다.", "decision"),
        (
            "호출하는 쪽을 고치기보다는 함수 자체를 고쳤습니다.",
            "decision",
        ),
        ("기존 이름을 그대로 두기로 했습니다.", "decision"),
        ("조회가 많아서 목록이 아니라 맵을 선택했습니다.", "decision"),
        (
            "셸 명령이 거절되었으므로 다시 시도하지 않겠습니다.",
            "decision",
        ),
        ("모든 테스트가 통과했습니다.", "verify"),
        ("파일에 두 줄이 있는 것을 확인했습니다.", "verify"),
        ("출력이 예상과 같음을 확인했습니다.", "verify"),
        ("빌드가 이제 정상적으로 동작합니다.", "verify"),
        ("결과를 직접 검증했습니다.", "verify"),
        ("폴더가 없어서 2단계가 막혔습니다.", "blocked"),
        ("저장소 밖에는 파일을 쓸 수 없습니다.", "blocked"),
        ("명령 실행이 거부되었습니다.", "blocked"),
        ("이 파일을 읽을 권한이 없습니다.", "blocked"),
        ("먼저 로그를 확인하겠습니다.", "next"),
        ("관련 파일부터 살펴볼게요.", "next"),
        ("다음으로 예산 명령을 추가합니다.", "next"),
        ("알겠습니다. 설정 파일부터 열어 보겠습니다.", "next"),
        ("이제 전체 테스트를 실행하려고 합니다.", "next"),
        ("테스트가 통과하는지 확인하겠습니다.", "next"),
        ("실패한 테스트부터 고쳐야겠다.", "next"),
        ("한도 모듈과 함수 세 개를 추가했습니다.", "progress"),
        ("이제 파일에 두 줄이 있습니다.", "progress"),
        ("테스트 실행에 4.1초가 걸렸습니다.", "progress"),
        ("프로젝트 루트에 hello.txt를 만들었습니다.", "progress"),
        ("프로젝트 구조를 확인했습니다.", "progress"),
        ("코드에 문제는 없습니다.", "progress"),
        ("말씀하신 내용은 알겠습니다.", "progress"),
        ("이 값이 어디서 오는지 모르겠습니다.", "progress"),
        // An English phrase in a Korean sentence, and the other way round, still counts.
        ("root cause는 캐시입니다.", "cause"),
        ("The 테스트 suite passes on the first run.", "verify"),
    ];

    #[test]
    fn korean_sentences_get_the_kinds_of_section_9_3() {
        let mut wrong = Vec::new();
        for (text, expected) in KOREAN_TABLE {
            let got = kind_of(text);
            if got != expected {
                wrong.push(format!("{text:?}: {got} (expected {expected})"));
            }
            // Every one of them is long enough to be a step.
            if claim_text(text).is_none() {
                wrong.push(format!("{text:?} is no step"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn a_short_sentence_in_hangul_kana_or_han_is_a_step_and_a_word_of_assent_is_not() {
        for kept in [
            "살펴보겠습니다.",
            "확인해 볼게요.",
            "ログを確認します。",
            "先看一下日志。",
        ] {
            assert_eq!(claim_text(kept).as_deref(), Some(kept));
        }
        assert_eq!(kind_of("살펴보겠습니다."), "next");
        for dropped in [
            "완료했습니다.",
            "알겠습니다.",
            "좋습니다.",
            "はい。",
            "好的。",
        ] {
            assert_eq!(claim_text(dropped), None, "{dropped}");
        }
    }

    #[test]
    fn a_full_width_stop_ends_a_sentence_without_a_space_after_it() {
        assert_eq!(
            sentences("先看日志。然后修复缓存！「好了。」完成"),
            ["先看日志。", "然后修复缓存！", "「好了。」", "完成"]
        );
        assert_eq!(
            claim_text("ログを見ます。次に直します。最後に確認します。").unwrap(),
            "ログを見ます。 次に直します。"
        );
    }

    /// Final messages as real Claude Code sessions wrote them, and what is left of their opening.
    #[test]
    fn a_line_that_announces_something_says_what() {
        for (message, first) in [
            // The session's DONE and DOING read "I added this line above the first line of
            // src/report.js:" and nothing after it.
            (
                "I added this line above the first line of `src/report.js`:\n\n```js\n// Exports \
                 summary(ledger).\n```\n\nNothing else changed.",
                "I added this line above the first line of `src/report.js`: `// Exports \
                 summary(ledger).`",
            ),
            (
                "I added this function:\n```js\nfunction cents(n) {\n  return n;\n}\n```",
                "I added this function: `function cents(n) {` …",
            ),
            (
                "I made two changes:\n\n- Rewrote total() so it adds whole cents\n- Added a test\n\nDone.",
                "I made two changes: Rewrote total() so it adds whole cents …",
            ),
            (
                "**What changed:**\n1. `total()` adds whole cents. It rounds once.\n2. A test.",
                "**What changed:** `total()` adds whole cents.",
            ),
            (
                "Here is why:\n\nThe cache was stale. It kept old limits.",
                "Here is why: The cache was stale.",
            ),
            // One item is all of it, and a table's first row names its columns.
            (
                "One file changed:\n- src/a.js",
                "One file changed: src/a.js",
            ),
            (
                "Results:\n\n| Test | Time |\n|---|---|\n| a | 1 s |",
                "Results",
            ),
            ("I will now run this:", "I will now run this"),
            (
                "변경한 파일은 다음과 같습니다：\n- src/a.js",
                "변경한 파일은 다음과 같습니다： src/a.js",
            ),
        ] {
            assert_eq!(first_sentence(message).as_deref(), Some(first), "{message}");
        }
    }

    #[test]
    fn a_heading_a_rule_and_a_code_block_are_no_sentence_unless_there_is_nothing_else() {
        for (message, said) in [
            (
                "## Summary\n\nAll tests pass now.\n\n---\n\nNext I would add a filter.",
                vec!["All tests pass now.", "Next I would add a filter."],
            ),
            (
                "Fixed it.\n```sh\nnpm test. All of it.\n```\nIt passes.",
                vec!["Fixed it.", "It passes."],
            ),
            (
                "1. Fixed total().\n2. Added a test.",
                vec!["Fixed total().", "Added a test."],
            ),
            ("## Summary", vec!["## Summary"]),
            ("```sh\nnpm test\n```", vec!["`npm test`"]),
            // A line that opens with code is a line.
            ("```a``` is the mark.", vec!["```a``` is the mark."]),
            ("#5 is fixed.", vec!["#5 is fixed."]),
            (
                "1. [x] **Checks**: all ran. More",
                vec!["**Checks**: all ran.", "More"],
            ),
        ] {
            assert_eq!(sentences(message), said, "{message}");
        }
    }

    #[test]
    fn a_mark_inside_code_and_the_dot_of_a_short_word_end_no_sentence() {
        for (text, said) in [
            // DOING read "In src/cli.js, the comment will go just below the #!".
            (
                "In `src/cli.js`, the comment will go just below the `#!` line. The rest stays.",
                vec![
                    "In `src/cli.js`, the comment will go just below the `#!` line.",
                    "The rest stays.",
                ],
            ),
            (
                "It reads ``a `b?` c`` twice. Then it stops.",
                vec!["It reads ``a `b?` c`` twice.", "Then it stops."],
            ),
            // A backtick with no partner opens no code.
            (
                "Press the ` key. Then type.",
                vec!["Press the ` key.", "Then type."],
            ),
            (
                "Use a cache (e.g. Redis) or none. It works.",
                vec!["Use a cache (e.g. Redis) or none.", "It works."],
            ),
        ] {
            assert_eq!(sentences(text), said, "{text}");
        }
        // Code says nothing of the kind either.
        let kind = |text: &str| claim(text, "message", 0).unwrap().kind;
        assert_eq!(
            kind("Renamed `next` to `following` in the queue."),
            "progress"
        );
        assert_eq!(kind("Next, the queue gets its new name."), "next");
    }

    #[test]
    fn the_line_a_final_message_opens_with_is_whole() {
        assert_eq!(
            first_line("npm test passes (3 of 3). It failed before.\n\nMore below.").as_deref(),
            Some("npm test passes (3 of 3). It failed before.")
        );
        assert_eq!(
            first_line("### Result\nI added this line:\n```\na: 1\n```").as_deref(),
            Some("I added this line: `a: 1`")
        );
        assert_eq!(first_line(" \n "), None);
    }

    #[test]
    fn the_first_kind_with_a_phrase_wins_not_the_first_phrase_in_the_text() {
        // "I'll" is `next`, but "instead" is `decision` and is tried first.
        assert_eq!(kind_of("I'll write it by hand instead."), "decision");
        // "probably" (hypothesis) beats "passes" (verify).
        assert_eq!(kind_of("It probably passes."), "hypothesis");
    }

    #[test]
    fn phrases_are_whole_words() {
        assert_eq!(kind_of("The nextjs app is ready."), "progress");
        assert_eq!(kind_of("Unlikely to matter."), "progress");
        assert_eq!(kind_of("It surpasses the old speed."), "progress");
        assert_eq!(kind_of("NEXT: add the command"), "next");
    }

    #[test]
    fn claims_keep_two_sentences_and_280_characters() {
        let text = "First sentence here. Second one follows! Third is dropped.";
        assert_eq!(
            claim_text(text).unwrap(),
            "First sentence here. Second one follows!"
        );
        let long = format!("{} end.", "word ".repeat(100));
        let kept = claim_text(&long).unwrap();
        assert!(kept.chars().count() <= 280 && kept.ends_with('…'));
        assert_eq!(
            claim_text("README.md is fine.").unwrap(),
            "README.md is fine."
        );
    }

    #[test]
    fn a_long_sentence_loses_the_targets_of_its_links_before_its_words() {
        // Codex links each file by its whole path: 118 characters to read, 297 to store.
        let tree = "/home/dev/orca/workspaces/shop/lemon-run-3f2a/worktrees/agent-codex";
        let said = format!(
            "I’ll put the note at the top of [src/ledger.js]({tree}/src/ledger.js) and then run the \
             tests in [test/ledger.test.js]({tree}/test/ledger.test.js:12), which read it."
        );
        assert!(said.chars().count() > 200);
        let read = "I’ll put the note at the top of src/ledger.js and then run the tests in \
                    test/ledger.test.js, which read it.";
        assert_eq!(first_sentence(&said).unwrap(), read);
        assert_eq!(
            claim_text(&format!("{said} {}", "word ".repeat(20))).unwrap(),
            format!("{read} {}", "word ".repeat(20).trim_end())
        );
        // One that fits stands as the agent wrote it, so that its message is still found by it.
        let short = "Updated [src/a.js](src/a.js).";
        assert_eq!(first_sentence(short).unwrap(), short);
        // Code is no link, a label may hold brackets, and what never closes stays.
        let long = "x".repeat(200);
        let kept = |text: &str| first_sentence(&format!("{text} {long}")).unwrap();
        assert!(kept("Call `a[0](x)` now").starts_with("Call `a[0](x)` now x"));
        assert!(
            kept("See [the [new] one](a(b).md) and ![a](b.png)")
                .starts_with("See the [new] one and a x")
        );
        assert!(kept("A list[0] and [open](never").starts_with("A list[0] and [open](never x"));
        assert!(kept(&said).starts_with(read));
    }

    #[test]
    fn a_claim_shorter_than_12_characters_is_not_a_step() {
        assert_eq!(claim_text("Done."), None);
        assert_eq!(claim_text("Let me look."), Some("Let me look.".to_owned()));
        assert_eq!(claim_text("   "), None);
    }

    #[test]
    fn the_final_message_keeps_its_first_sentence_in_at_most_200_characters() {
        assert_eq!(
            first_sentence("I added line two to README.md. Then I stopped.").unwrap(),
            "I added line two to README.md."
        );
        let long = "x".repeat(400);
        assert_eq!(first_sentence(&long).unwrap().chars().count(), 200);
        assert_eq!(first_sentence(""), None);
    }
}
