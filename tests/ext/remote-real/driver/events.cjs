"use strict";
// The comparison of the two computers' events by ID (section 15.5): none missing, none twice, in
// order. An event may come again on a later page with the same ID and a higher seq when the host
// filled it in (section 3.1); that is an update of the one event, not a second one, and is counted
// apart. The same ID with the same seq twice is a doubled event.

/** The events of lemon events --json: one JSON object per line. */
function parse(text) {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const { id, seq, at, kind, session } = JSON.parse(line);
      return { id, seq, at, kind, session };
    });
}

/** Kinds that say how much an agent used, not what it did. */
const MEASURES = ["telemetry", "usage"];
/** The answers of a rule, the person's own or LEMON's for its notes (section 8.4). */
const BY_RULE = ["approval.event.rule", "approval.event.lemonNotes"];

/**
 * What lemon events --json says of these sessions, for a person to read beside the pictures: each
 * event in the words of the journal. The many edits and the requests a rule answered are counted
 * by session in `counted`, and so are the measures; nothing is left out unsaid.
 */
function extract(text, sessions) {
  const rows = [];
  const counted = {};
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const { id, at, kind, session, summary, summaryCode } = JSON.parse(line);
    if (!sessions.includes(session)) continue;
    const byRule = kind === "approval" && BY_RULE.includes(summaryCode?.code);
    if (kind === "edit" || byRule || MEASURES.includes(kind)) {
      const name = byRule ? "approval by rule" : kind;
      counted[session] ??= {};
      counted[session][name] = (counted[session][name] ?? 0) + 1;
    } else rows.push({ id, at, kind, session, summary: String(summary ?? "").slice(0, 200) });
  }
  return { rows, counted };
}

/** What one reader received, in the order it received it. */
function reading(events) {
  const versions = new Set();
  const newest = new Map();
  let twice = 0;
  let updates = 0;
  let disorder = 0;
  let last = -1;
  for (const event of events) {
    const version = event.id + "@" + event.seq;
    if (versions.has(version)) twice += 1;
    else if (newest.has(event.id)) updates += 1;
    versions.add(version);
    if (event.seq <= last) disorder += 1;
    last = Math.max(last, event.seq);
    if ((newest.get(event.id) ?? -1) < event.seq) newest.set(event.id, event.seq);
  }
  return { received: events.length, events: newest.size, twice, updates, disorder, last, newest };
}

/**
 * Compares a reader with desktop's own list: the IDs it lacks, the IDs desktop does not have, and
 * the events it holds in an older version than desktop's.
 */
function compare(desktop, reader) {
  const missing = [];
  const older = [];
  for (const [id, seq] of desktop.newest) {
    if (!reader.newest.has(id)) missing.push(id);
    else if (reader.newest.get(id) < seq) older.push(id);
  }
  const unknown = [...reader.newest.keys()].filter((id) => !desktop.newest.has(id));
  return {
    missing,
    unknown,
    older,
    same:
      missing.length + unknown.length + older.length + reader.twice + reader.disorder === 0 &&
      desktop.events === reader.events,
  };
}

module.exports = { parse, reading, compare, extract };
