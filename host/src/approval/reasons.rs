//! The reasons of denials that no running turn could take (docs/extension.md section 8.3): they go
//! in front of the next turn's text. They are kept in the journal, because the next turn can come
//! after a restart of the host.
use crate::coded::Coded;
use anyhow::Result;
use rusqlite::{Connection, params};

fn table(c: &Connection) -> Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS next_turn_reasons(
           id INTEGER PRIMARY KEY, session INTEGER NOT NULL, text TEXT NOT NULL,
           at INTEGER NOT NULL);",
    )?;
    Ok(())
}

/// Keeps `text` for the next turn of `session`.
pub fn keep(c: &Connection, session: i64, text: &str, at: i64) -> Result<()> {
    table(c)?;
    c.execute(
        "INSERT INTO next_turn_reasons(session, text, at) VALUES (?1, ?2, ?3)",
        params![session, text, at],
    )?;
    Ok(())
}

/// Takes the kept reasons of `session`, oldest first.
pub fn take(c: &Connection, session: i64) -> Result<Vec<String>> {
    table(c)?;
    let mut stmt = c.prepare("SELECT text FROM next_turn_reasons WHERE session=?1 ORDER BY id")?;
    let texts: Vec<String> = stmt
        .query_map([session], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if !texts.is_empty() {
        c.execute("DELETE FROM next_turn_reasons WHERE session=?1", [session])?;
    }
    Ok(texts)
}

/// What Codex gets for a denial with a `reason`: a sentence of LEMON's that names the request, which
/// `decline` cannot carry, and then the person's own words.
pub fn told(title: &str, reason: &str) -> String {
    format!("{OPENS}{title}. {reason}")
}

const OPENS: &str = "I declined ";

/// What the person typed of a text sent to `session`: the text without LEMON's sentences before the
/// reasons of its denials (`told`), in front of a next turn as well. None for any other text.
pub fn typed(c: &Connection, session: i64, text: &str) -> Result<Option<String>> {
    if !text.starts_with(OPENS) {
        return Ok(None);
    }
    let mut stmt = c.prepare_cached(
        "SELECT title, reason FROM approvals
         WHERE session=?1 AND decision LIKE 'deny%' AND COALESCE(reason, '')<>''",
    )?;
    let denials: Vec<(String, String)> = stmt
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(String, String)>>>()?
        .into_iter()
        .filter_map(|(title, reason)| {
            let title: Coded = serde_json::from_str(&title).ok()?;
            Some((told(&title.text, &reason), reason))
        })
        .collect();
    let (mut own, mut rest, mut found) = (String::new(), text, false);
    // The longest one that fits: a reason can begin like another.
    while let Some((sentence, reason)) = denials
        .iter()
        .filter(|(sentence, _)| {
            rest.strip_prefix(sentence.as_str())
                .is_some_and(|after| after.is_empty() || after.starts_with('\n'))
        })
        .max_by_key(|(sentence, _)| sentence.len())
    {
        own.push_str(reason);
        found = true;
        rest = &rest[sentence.len()..];
        let Some(next) = rest
            .strip_prefix('\n')
            .filter(|next| next.starts_with(OPENS))
        else {
            break;
        };
        own.push('\n');
        rest = next;
    }
    Ok(found.then(|| own + rest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn denied(c: &Connection, id: &str, session: i64, command: &str, reason: &str) {
        let title = Coded::new(
            "approval.title.run",
            json!({ "command": command }),
            format!("Run {command}"),
        );
        c.execute(
            "INSERT INTO approvals VALUES (?1, ?2, ?3, 'deny', ?4)",
            params![id, session, serde_json::to_string(&title).unwrap(), reason],
        )
        .unwrap();
    }

    #[test]
    fn what_the_person_typed_is_the_reason_without_lemons_sentence() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE approvals(id TEXT, session INTEGER, title TEXT, decision TEXT, reason TEXT);",
        )
        .unwrap();
        denied(&c, "a", 1, "npm i left-pad", "use the\nstandard library");
        denied(&c, "b", 1, "curl x", "no");
        denied(&c, "c", 1, "curl x", "no network");
        let typed = |session: i64, text: &str| typed(&c, session, text).unwrap();
        let first = told("Run npm i left-pad", "use the\nstandard library");
        assert_eq!(typed(1, &first).unwrap(), "use the\nstandard library");
        // In front of the next turn, one line each.
        let second = told("Run curl x", "no network");
        assert_eq!(
            typed(1, &format!("{first}\n{second}\nGo on.")).unwrap(),
            "use the\nstandard library\nno network\nGo on."
        );
        // Words of the person that only look like it, and those of another session, stay whole.
        assert_eq!(typed(1, "I declined Run curl x. nope"), None);
        assert_eq!(typed(1, "I declined the offer. no"), None);
        assert_eq!(typed(2, &first), None);
        assert_eq!(typed(1, "Go on."), None);
    }
}
