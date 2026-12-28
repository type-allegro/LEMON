// What a play left: the answers the window shows and the rows behind them, written so that two plays
// can be compared. Ids are replaced by what they stand for, and times by whether there is one.
//
// How LEMON knows the text of an edit depends on the moment in which it read the file (section 6.4), so
// the texts themselves are compared, whatever they were known by. Whether a command made a file or found
// it is known only when git listed the folder between the prompt and the command (docs/extension.md 4.8):
// of the files below `made/`, which only commands write, it is left out.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../app/support.mjs";

/** Tables whose rows say how something was stored and not what: who looks for them finds them here. */
const NOT_TOLD = new Set([
  "app_marks", // up to where the events of the window were made
  "baselines", // which texts before an edit had to be stored
  "commands", // counted by their method below
  "mcp_ancestry", // the processes that asked: one that is asked again is another one
  "meta",
  "session_channels", // where the first word of a conversation came from
  // Requests: a host that is away takes none, and the agent asks by itself. `requests` looks at them.
  "approvals",
  "asks",
  "request_calls",
  "spool_files", // names of files that waited while no host ran
  "sqlite_sequence",
  "transcripts", // read below: the bytes have times in them
  "blobs", // compared by the versions that name them
]);
/**
 * The steps that LEMON makes of the answers to requests: another one for an answer in the terminal, and
 * none was given to a request whose hook was killed.
 */
const OF_REQUESTS = [
  "steps.fact.approved",
  "steps.fact.declined",
  "steps.fact.expired",
  "steps.fact.notAllowedRun",
  "steps.retry",
  "steps.retryNotAllowed",
];
/** Columns with a number or a hash that is another one in every play. */
const OWN = new Set([
  "seq",
  "first", // the row of the first call of a model, in `usage_sums`
  "first_seq",
  "pid",
  "start",
  "key",
  "digest",
  "head",
  "offset",
  "n",
  "confidence",
  "patch",
]);

/**
 * The conversations of git that nothing is in. A host that starts can find a commit before it read which
 * command made it: the commit waits in one of these and moves to its conversation then (section 4.10 of
 * docs/extension.md). The window shows no trace of it.
 */
const EMPTY = `SELECT id FROM sessions AS own WHERE actor='git'
  AND NOT EXISTS(SELECT 1 FROM events WHERE events.session=own.id)`;

/** The rows of a table that say what happened, where not all of them do. */
const ONLY = {
  // An agent writes a file and then the line that tells it. A look of the host between the two takes
  // the change for one from outside, until the line comes and the edit has the same text.
  versions: `AS seen WHERE origin<>'baseline' AND NOT (origin='outside' AND event IS NULL AND EXISTS(
    SELECT 1 FROM versions AS told WHERE told.id>seen.id AND told.event IS NOT NULL
      AND told.workspace=seen.workspace AND told.tree=seen.tree AND told.path=seen.path
      AND told.hash IS seen.hash))`,
  sessions: `WHERE id NOT IN (${EMPTY})`,
  episodes: `WHERE session NOT IN (${EMPTY})`,
  app_sessions: `WHERE session NOT IN (${EMPTY})`,
  events: "WHERE kind<>'approval'",
  app_events: "WHERE kind<>'wait'",
  // A write of a plan that was told nothing of what happened meanwhile keeps that, under the ID of its
  // call.
  app_told: "WHERE said IS NOT NULL",
  steps: `WHERE COALESCE(json_extract(text_code, '$.code'), '') NOT IN ('${OF_REQUESTS.join("','")}')`,
  // Who wrote the lines of the files as they are.
  provenance: "WHERE version IN (SELECT MAX(id) FROM versions GROUP BY workspace, tree, path)",
};

/** Without what is known of a file only by a listing of the folder before the command. */
const unlisted = (one) => {
  const [path] = one.files ?? [one.path];
  if (!String(path?.path ?? path).startsWith("made/")) return one;
  const { created, status, assumedHead, ...rest } = one;
  return rest;
};

/** In milliseconds, or in the seconds of git. */
const isTime = (value) =>
  Number.isInteger(value) && ((value > 1.7e12 && value < 2e12) || (value > 1.7e9 && value < 2e9));

/** `{ name: rows }` of the play in `at`; the rows of a list whose order counts are in it. */
export async function told(at) {
  const db = new DatabaseSync(join(at.root, "journal.sqlite"), { readOnly: true });
  const all = (sql, ...params) => {
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    return statement.all(...params).map((row) => {
      for (const [name, value] of Object.entries(row))
        if (typeof value === "bigint")
          row[name] = Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
      return { ...row };
    });
  };
  const words = [
    [at.repo, "<repo>"],
    [at.home, "<home>"],
    [at.root, "<root>"],
  ];
  for (const { id } of all("SELECT id FROM workspaces")) words.push([id, "<project>"]);
  for (const { id, number } of all("SELECT id, number FROM plans"))
    words.push([id, `<plan ${number}>`]);
  const seen = new Map();
  /** A name for the `count`th of what has the same words. */
  const nth = (kind, name) => {
    const key = `${kind} ${name}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    return `${name} (${seen.get(key)})`;
  };
  for (const { id, title } of all("SELECT id, title FROM approvals ORDER BY requested, id"))
    words.push([id, `<request ${nth("request", JSON.parse(title).text)}>`]);
  const log = git(at.repo, "log", "--reverse", "--format=%H %s").trim().split("\n");
  for (const line of log) {
    const sha = line.slice(0, 40);
    words.push(
      [sha, `<commit ${line.slice(41)}>`],
      [sha.slice(0, 7), `<commit ${line.slice(41)}>`],
    );
  }
  const plain = (text) => words.reduce((now, [from, to]) => now.replaceAll(from, to), text);

  const sessions = new Map(
    all("SELECT id, agent_session FROM sessions").map(({ id, agent_session }) => [
      id,
      agent_session,
    ]),
  );
  const episodes = new Map(
    all("SELECT id, title FROM episodes ORDER BY started, id").map(({ id, title }) => [
      id,
      nth("episode", title),
    ]),
  );
  const events = new Map(
    all("SELECT id, session, kind, summary FROM events ORDER BY at, id").map((one) => [
      one.id,
      nth("event", plain(`${sessions.get(one.session)} ${one.kind}: ${one.summary}`)),
    ]),
  );
  const versions = new Map(
    all(`SELECT v.id, v.path, v.missing, CAST(b.data AS TEXT) AS text
         FROM versions v LEFT JOIN blobs b ON b.hash=v.hash`).map(({ id, path, missing, text }) => [
      id,
      `${path} with ${missing === 1 ? "nothing" : JSON.stringify(text)}`,
    ]),
  );
  const steps = new Map(
    all("SELECT id, session, text FROM steps ORDER BY at, id").map(({ id, session, text }) => [
      id,
      nth("step", plain(`${sessions.get(session)} step: ${text}`)),
    ]),
  );
  const refs = {
    via: events,
    others: sessions,
    session: sessions,
    episode: episodes,
    event: events,
    instruction: events,
    prompt: events,
    last_edit: events,
    version: versions,
  };
  const named = (of, value) => (value === null ? null : (of.get(value) ?? `unknown ${value}`));

  const clean = (value, key) => {
    if (value === null || value === undefined) return null;
    if (key in refs && typeof value === "number") return named(refs[key], value);
    if (key === "events" && Array.isArray(value) && value.every(Number.isInteger))
      return value.map((one) => named(events, one)).sort();
    if (key === "task" && typeof value === "string" && value.startsWith("prompt:"))
      return `prompt ${named(events, Number(value.slice(7)))}`;
    if (isTime(value)) return "at";
    if (typeof value === "string") {
      if (/^[[{]/.test(value))
        try {
          return clean(JSON.parse(value), key);
        } catch {
          // Text of a file that begins like that.
        }
      return plain(value);
    }
    if (Array.isArray(value)) return value.map((one) => clean(one, key === "others" ? key : ""));
    if (typeof value === "object")
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .filter((name) => !OWN.has(name))
          .map((name) => [plain(name), clean(value[name], name)]),
      );
    return value;
  };
  const row = (value) => JSON.stringify(clean(value, ""));

  const rows = {};
  const [{ waited }] = all(`SELECT COUNT(*) AS waited FROM episodes WHERE session IN (${EMPTY})`);
  const tables = all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  for (const { name } of tables) {
    if (NOT_TOLD.has(name)) continue;
    const list = all(`SELECT * FROM ${name} ${ONLY[name] ?? ""}`);
    for (const one of list) {
      const labels = { events, episodes, steps }[name];
      if (labels) one.id = labels.get(one.id);
      else if (name === "sessions") one.id = sessions.get(one.id);
      // Two conversations that begin a turn at the same time are counted in either order.
      if (["sessions", "episodes"].includes(name)) delete one.number;
      // The host hears of the end of a conversation before the last line of its turn or after it, and
      // notes that. How the turn ended is `state`, whichever came first (section 11.1).
      if (name === "episodes") delete one.cut;
      if (name === "workspaces") one.next_episode -= waited;
      if (Number.isInteger(one.id)) delete one.id;
      // Whoever killed the hook of a call does not know whether the host had it already.
      if (name === "called") {
        const { called } = at.talks.find(({ conversation }) => conversation === one.conversation);
        if (one.times >= 1 && one.times <= called) one.times = "as called";
        // The hook of a start tells its time only to a host that is there (section 5.9).
        delete one.begun;
      }
      // [lines, event, whether the text was read]
      if (name === "provenance")
        one.runs = JSON.stringify(
          JSON.parse(one.runs).map(([count, event]) => [count, named(events, event)]),
        );
      // A refusal in the terminal has another id, see below.
      if (name === "calls" && / command: Did not run /.test(events.get(one.event))) delete one.call;
      if (name === "app_events") one.body = unlisted({ ...JSON.parse(one.body), id: null });
      if (name === "events") {
        one.detail = unlisted({ ...JSON.parse(one.detail), files: JSON.parse(one.files) });
        // When the hook of an end was killed the next conversation tells it, without the agent's word.
        if (one.detail.kind === "session") delete one.detail.reason;
        // It waited for the command that made it, see `EMPTY`.
        delete one.detail.relinked;
        // The step that LEMON inferred can be one of a request.
        delete one.step;
        // The agent writes who refused a command: the window, or the person in the terminal.
        // Codex has an item with an id of its own for the second.
        if (one.detail.declined) {
          delete one.detail.output;
          delete one.call;
        }
      }
    }
    rows[name] = list.map(row).sort();
  }
  // A report whose sender was killed is sent again as another one. That it changed nothing the second
  // time is seen in the changes of the plan.
  rows.commands = all(
    `SELECT method, COUNT(*) AS count FROM commands
     WHERE method NOT LIKE 'approval.%' AND method NOT LIKE 'question.%'
     GROUP BY method ORDER BY method`,
  ).map(({ method, count }) => {
    const { tries, answers } = at.sent[method] ?? {};
    return row({ method, count: count >= answers && count <= tries ? "as sent" : count });
  });
  rows.transcripts = all("SELECT path, session, tool, lines, skipped, hidden FROM transcripts")
    .map((one) => {
      const written = readFileSync(one.path, "utf8").trimEnd().split("\n").length;
      return row({ ...one, lines: one.lines === written ? "all" : one.lines });
    })
    .sort();
  // The order in which each conversation did its work.
  for (const [id, name] of sessions)
    rows[`order of ${name}`] = all(
      "SELECT id FROM events WHERE session=? AND kind<>'approval' ORDER BY at, id",
      id,
    ).map((one) => events.get(one.id));
  db.close();

  const project = at.project;
  const state = await at.call("app.state", { project });
  const shown = await at.call("app.events", { project, limit: 500 });
  const changes = await at.call("app.changes", { project, since: at.began });
  const plan = await at.call("plan.show", { workspace: project });
  // A play whose plan was lost says so as a difference.
  const history = state.plan
    ? await at.call("plan.changes", { plan: state.plan.id, limit: 500 })
    : { changes: [] };
  rows["app.state"] = [
    ...state.calls.map(row),
    ...state.projects.map(row),
    ...state.requests.map(row),
    row({ plan: state.plan, records: state.records, running: state.running }),
  ];
  for (const { id } of state.calls)
    rows[`app.events of ${id}`] = shown.events
      .filter(({ call, kind }) => call === id && kind !== "wait")
      .map((one) => row(unlisted({ ...one, id: events.get(one.id) ?? null })));
  rows["app.events of nobody"] = shown.events.filter(({ call }) => call === null).map(row);
  const files = (of) => of.map((one) => row(unlisted(one))).sort();
  rows["app.changes"] = [
    ...files(changes.files),
    ...changes.sets.map((set) => row({ ...set, files: files(set.files) })).sort(),
  ];
  rows["plan.show"] = [row(plan)];
  for (const { id } of state.calls)
    rows[`plan.changes of ${id}`] = history.changes
      .filter(({ conversation }) => conversation === id)
      .map((one) => row({ ...one, id: null }));
  rows["plan.changes"] = [`${history.changes.length} changes`];
  return rows;
}

/**
 * What is wrong with the requests of the play. The agent has the answer of the window or decided by its
 * own question; the card has to say the same, and none may wait.
 */
export function requests(at) {
  const db = new DatabaseSync(join(at.root, "journal.sqlite"), { readOnly: true });
  const cards = db
    .prepare(
      `SELECT a.title, k.how, k.ended_by, k.ended
       FROM approvals a JOIN asks k ON k.id=a.id ORDER BY k.n`,
    )
    .all()
    .map((one) => ({ ...one, title: JSON.parse(one.title).text }));
  db.close();
  const wrong = [];
  for (const { text, by, decision, alone } of at.requests) {
    const own = cards.filter(({ title }) => title.includes(text));
    const says = `${text}, ${decision} in the ${by}: ${JSON.stringify(own)}`;
    if (own.length > 1) wrong.push(`asked twice: ${says}`);
    else if (own.length === 0) {
      // A hook that nobody disturbed gives up only when a busy computer let its host say nothing for as
      // long as the contract lets it wait. The person was asked by the agent alone then.
      if (by === "window" || !(at.disturbed || alone)) wrong.push(`not stored: ${says}`);
    } else if (own[0].ended === null) wrong.push(`waits: ${says}`);
    else if (["allowed", "answered"].includes(own[0].how) !== (decision === "allow"))
      wrong.push(`another answer: ${says}`);
    else if (by === "window" && own[0].ended_by !== "window") wrong.push(`another place: ${says}`);
  }
  return wrong;
}

/** Each difference in one line, none when both are the same. */
export function differences(before, after) {
  const found = [];
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, is] = [before[name] ?? [], after[name] ?? []];
    const left = [...is];
    const missing = was.filter((one) => {
      const place = left.indexOf(one);
      if (place >= 0) left.splice(place, 1);
      return place < 0;
    });
    for (const one of missing) found.push(`${name}: missing ${one}`);
    for (const one of left) found.push(`${name}: too much ${one}`);
    if (!missing.length && !left.length && was.some((one, n) => one !== is[n]))
      found.push(`${name}: another order`);
  }
  return found;
}

/**
 * Without what says that a conversation ended and went on: an agent that was killed and opened again
 * did both, and the undisturbed one did not.
 */
export function withoutBreaks(rows) {
  const says = /"kind":"session"|^\S+ session: Session (started|ended)/;
  const of = (name, list) => {
    const others = list.filter((one) => !says.test(one));
    // One that was only opened again runs to the engine. The window says that it waits (`works` in
    // `host/src/app/state.rs`), which is compared in `app.state`.
    return name === "sessions"
      ? others.map((one) => one.replace(/"state":"(running|idle)"/, '"state":"open"'))
      : others;
  };
  return Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, of(name, list)]));
}
