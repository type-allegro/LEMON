"use strict";
// One event per fact (docs/extension.md section 3.3) for the B09 check of the cursor scenario: what one
// turn of a session holds twice. A turn is an episode. It finds two messages with the same text, and
// more tool events for one action (the same tool and input) than calls the agent made for it in that
// turn of its transcript. Plain functions without vscode, so tests/ext/evidence/duplicates.test.mjs
// can run them.

/** JSON with the keys of every object sorted, so the same input gives the same text. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

/** The action an event records, as "kind what", or null for an event that is no tool action. */
function actionOf(detail) {
  switch (detail?.kind) {
    case "tool":
      return `tool ${detail.name} ${canonical(detail.input ?? null)}`;
    case "read":
      return `read ${(detail.paths ?? []).join(",")}`;
    case "edit":
      return `edit ${detail.path}`;
    case "command":
      return `command ${detail.command}`;
    default:
      return null;
  }
}

// The tools of Cursor's transcript that write a file; their events are edits.
const WRITES = new Set(["Write", "StrReplace", "Edit", "MultiEdit", "Delete", "EditNotebook"]);

/**
 * The tool calls of each turn of a Cursor transcript (JSONL: a line with role "user" starts a turn,
 * assistant lines carry tool_use items), as the actions their events record. `toRel` turns a path of
 * the transcript into the workspace-relative path the journal stores.
 */
function cursorCalls(text, toRel) {
  // A transcript names every MCP call `CallDynamicTool`; its event has the hooks' name for it. The
  // list of the tools is no call of one (docs/extension.md section 11.4).
  const named = (item) =>
    item.name === "CallDynamicTool"
      ? { name: `MCP:${item.input?.toolName}`, input: item.input?.arguments ?? {} }
      : { name: item.name, input: item.input ?? {} };
  const turns = [];
  for (const line of String(text).split("\n")) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.role === "user") {
      turns.push([]);
      continue;
    }
    if (entry?.role !== "assistant" || turns.length === 0) continue;
    for (const item of entry.message?.content ?? []) {
      if (item?.type !== "tool_use" || item.name === "GetDynamicTools") continue;
      const { name, input } = named(item);
      if (name === "Read") turns.at(-1).push(`read ${toRel(input.path)}`);
      else if (name === "Grep" || name === "Glob") {
        const folder = input.path ?? input.target_directory;
        turns.at(-1).push(`read ${folder ? toRel(folder) : "."}`);
      } else if (name === "Shell") turns.at(-1).push(`command ${input.command}`);
      else if (WRITES.has(name)) turns.at(-1).push(`edit ${toRel(input.path)}`);
      else turns.at(-1).push(`tool ${name} ${canonical(input)}`);
    }
  }
  return turns;
}

// Cursor's edit tool reads its file itself, and the hooks report that `Read` 0.6 to 1.1 s before the
// edit; the transcript does not name it, and LEMON keeps it (docs/extension.md section 4.6, "Reads of
// the edit tools").
const OWN_READ_MS = 3000;

/** The reads of a turn that its edit tools made: for each edit, the last read of its file just before. */
function ownReads(events) {
  const own = new Set();
  for (const edit of events.filter((e) => e.detail?.kind === "edit")) {
    const read = events.findLast(
      (e) =>
        actionOf(e.detail) === `read ${edit.detail.path}` &&
        e.at <= edit.at &&
        edit.at - e.at <= OWN_READ_MS,
    );
    if (read) own.add(read.id);
  }
  return own;
}

const short = (s, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const ids = (list) => list.map((e) => `#${e.id}`).join(", ");

/**
 * The turns of a session detail (journal.session: episodes and events), each with its actions and
 * messages, and the problems found. `calls` is the transcript's calls per turn (cursorCalls), or
 * null when there is no transcript: then each action may be stored once. An action with more events
 * than calls passes when the rest are reads its edit tool made (`own`, ownReads).
 */
function duplicates(detail, calls) {
  const episodes = [...(detail.episodes ?? [])].sort((a, b) => a.number - b.number);
  // The transcript's turns follow the episodes in order; when the counts differ, every turn is
  // measured against the calls of the whole transcript.
  const callsOf = (index) => {
    if (!calls) return [];
    return calls.length === episodes.length ? calls[index] : calls.flat();
  };
  const turns = [];
  const problems = [];
  for (const [index, episode] of episodes.entries()) {
    const events = (detail.events ?? []).filter((e) => e.episode === episode.id);
    const label = `turn ${index + 1} (episode #${episode.number})`;
    const byAction = new Map();
    for (const e of events) {
      const key = actionOf(e.detail);
      if (key) byAction.set(key, [...(byAction.get(key) ?? []), e]);
    }
    const made = callsOf(index);
    const tools = ownReads(events);
    const actions = [...byAction.entries()].map(([key, list]) => {
      const callCount = made.filter((k) => k === key).length;
      const allowed = Math.max(1, callCount);
      const more = Math.max(0, list.length - allowed);
      const own = Math.min(more, list.filter((e) => tools.has(e.id)).length);
      const ok = more === own;
      if (!ok)
        problems.push(
          `${label} has ${list.length} ${list[0].detail.kind} events for one action ${short(key)} (${ids(list)}) where the agent made ${callCount || 1} call${allowed === 1 ? "" : "s"}`,
        );
      return { key, events: list.map((e) => e.id), calls: calls ? callCount : null, own, ok };
    });
    const byText = new Map();
    for (const e of events.filter((x) => x.detail.kind === "message")) {
      const text = String(e.detail.text ?? "").trim();
      byText.set(text, [...(byText.get(text) ?? []), e]);
    }
    const messages = [...byText.entries()].map(([text, list]) => {
      const ok = list.length === 1;
      if (!ok)
        problems.push(
          `${label} has ${list.length} messages with the same text "${short(text)}" (${list
            .map((e) => `#${e.id} ${e.detail.phase ?? "no phase"}`)
            .join(", ")})`,
        );
      return { text, events: list.map((e) => e.id), phases: list.map((e) => e.detail.phase), ok };
    });
    turns.push({ label, episode: episode.id, number: episode.number, actions, messages });
  }
  return { turns, problems };
}

module.exports = { canonical, actionOf, cursorCalls, duplicates, ownReads };
