#!/usr/bin/env node
// A stand-in for `lemon-host client` and `lemon-host serve`, for the VS Code test (tests/ext/vscode.mjs).
// It answers `hello` and the journal methods from tests/ext/fixtures/journal.json, in the shapes of
// docs/extension.md section 22.2, and appends every request it gets to <root>/requests.jsonl so
// that the test can read what the extension sent.
//
//   client --root <dir>   one request line in, one reply line out.
//                         Exits 5 ("no host") while <dir>/fake-needs-serve exists and <dir>/fake-serving does not.
//   serve --root <dir>    writes <dir>/fake-serving and exits.
//   start --root <dir>    as `lemon-host start` on Windows: starts `serve` as a process of its own,
//                         prints its process ID and exits.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const mode = args[0];
const rootAt = args.indexOf("--root");
const root = rootAt >= 0 ? args[rootAt + 1] : undefined;
if (!root || (mode !== "client" && mode !== "serve" && mode !== "start")) {
  process.stderr.write("usage: fake-host.mjs client|serve|start --root <dir>\n");
  process.exit(1);
}

if (mode === "start") {
  // Under the same interpreter, with the environment it was given (ELECTRON_RUN_AS_NODE included).
  const serve = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve", "--root", root], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  serve.unref();
  // Written to the pipe before the exit, which would drop a write still under way.
  await new Promise((done) => process.stdout.write(String(serve.pid ?? ""), done));
  process.exit(serve.pid ? 0 : 1);
}

if (mode === "serve") {
  writeFileSync(join(root, "fake-serving"), String(Date.now()) + "\n");
  process.exit(0);
}

if (existsSync(join(root, "fake-needs-serve")) && !existsSync(join(root, "fake-serving"))) {
  process.exit(5);
}

const here = dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(readFileSync(join(here, "fixtures", "journal.json"), "utf8"));

// "now-<ms>" strings become Unix milliseconds relative to the start of this process.
const started = Date.now();
function resolveTimes(value) {
  if (typeof value === "string") {
    const m = /^now-(\d+)$/.exec(value);
    return m ? started - Number(m[1]) : value;
  }
  if (Array.isArray(value)) return value.map(resolveTimes);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTimes(v)]));
  }
  return value;
}
const data = resolveTimes(raw);
const decisions = new Map(data.decisions.map((d) => [d.id, d]));
let seq = 100;

const METHODS = [
  "hello",
  "shutdown",
  "journal.status",
  "journal.workspaces",
  "journal.open",
  "journal.since",
  "journal.sessions",
  "journal.episodes",
  "journal.episode",
  "journal.blame",
  "journal.version",
  "journal.file",
  "journal.decisions",
  "journal.decide",
  "journal.record",
].sort();

class Refusal extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

function workspaceOf(params) {
  if (params.workspace !== data.workspaceId) throw new Refusal("not_found", "Unknown workspace.");
}

function handle(method, params) {
  switch (method) {
    case "hello":
      return {
        protocol: 1,
        host: "fake",
        remote: false,
        os: process.platform,
        version: "0.0.0-fake",
        time: Date.now(),
        started,
        methods: METHODS,
      };
    case "shutdown":
      setTimeout(() => process.exit(0), 20);
      return { stopping: true };
    case "journal.status":
      return { seq: data.statusSeq, spoolPending: 0, spoolBad: 0, workspaces: 1 };
    case "journal.open":
      return {
        id: data.workspaceId,
        root: params.root,
        name: basename(params.root),
        seq: data.workspaceSeq,
      };
    case "journal.workspaces":
      return { workspaces: [] };
    case "journal.since": {
      workspaceOf(params);
      const after = params.after;
      const events = data.events.filter((e) => e.seq > after).slice(0, params.limit);
      const sessions = data.sessions.filter((s) => s.seq > after);
      const episodes = data.episodes.filter((e) => e.seq > after);
      const ds = [...decisions.values()].filter((d) => d.seq > after);
      const last = Math.max(
        after,
        ...events.map((e) => e.seq),
        ...sessions.map((s) => s.seq),
        ...episodes.map((e) => e.seq),
        ...ds.map((d) => d.seq),
      );
      return {
        events,
        sessions,
        episodes,
        decisions: ds,
        steps: [],
        approvals: [],
        questions: [],
        runs: [],
        flow: null,
        last,
      };
    }
    case "journal.sessions":
      workspaceOf(params);
      return {
        sessions: [...data.sessions]
          .filter((s) => params.before === undefined || s.updated < params.before)
          .sort((a, b) => b.updated - a.updated)
          .slice(0, params.limit),
      };
    case "journal.episodes":
      // Newest started first; `before` and `session` narrow the list (section 22.2).
      workspaceOf(params);
      return {
        episodes: [...data.episodes]
          .filter((e) => params.before === undefined || e.started < params.before)
          .filter((e) => params.session === undefined || e.session === params.session)
          .sort((a, b) => b.started - a.started)
          .slice(0, params.limit),
      };
    case "journal.episode": {
      workspaceOf(params);
      const episode = data.episodes.find((e) => e.id === params.id);
      if (!episode) throw new Refusal("not_found", "Unknown episode.");
      return {
        episode,
        session: data.sessions.find((s) => s.id === episode.session),
        events: data.events.filter((e) => e.episode === episode.id),
        decisions: [...decisions.values()].filter((d) => d.episode === episode.id),
        steps: [],
      };
    }
    case "journal.blame": {
      workspaceOf(params);
      const entry = data.blame[params.path];
      return entry ? { ranges: entry.ranges, known: entry.known } : { ranges: [], known: false };
    }
    case "journal.version": {
      workspaceOf(params);
      const found = data.versions[String(params.id)];
      if (!found) throw new Refusal("not_found", "Unknown version.");
      return found;
    }
    case "journal.file": {
      workspaceOf(params);
      const newest = Object.values(data.versions)
        .filter((v) => v.version.path === params.path)
        .at(-1);
      if (!newest) throw new Refusal("not_found", `There is no file at ${params.path}.`);
      const text = newest.text ?? "";
      return {
        path: params.path,
        tree: params.tree ?? "",
        text: newest.text,
        hash: createHash("sha256").update(text).digest("hex"),
        size: Buffer.byteLength(text),
      };
    }
    case "journal.decisions":
      workspaceOf(params);
      return { decisions: [...decisions.values()].sort((a, b) => b.created - a.created) };
    case "journal.decide": {
      workspaceOf(params);
      seq += 1;
      const old = decisions.get(params.id);
      if (params.action === "create") {
        const d = {
          ...data.decisions[1],
          id: 50 + seq,
          number: 50 + seq,
          key: params.key,
          value: params.value,
          seq,
        };
        decisions.set(d.id, d);
        return { decision: d };
      }
      if (!old) throw new Refusal("not_found", "Unknown decision.");
      const status = { confirm: "confirmed", retire: "retired", replace: "replaced" }[
        params.action
      ];
      const d = { ...old, status, seq };
      decisions.set(d.id, d);
      return { decision: d };
    }
    case "journal.record":
      return { stored: 1 };
    default:
      throw new Refusal("unsupported", "Unknown method.");
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid request.", data: { kind: "invalid" } },
      }) + "\n",
    );
    return;
  }
  appendFileSync(
    join(root, "requests.jsonl"),
    JSON.stringify({ method: request.method, params: request.params }) + "\n",
  );
  let reply;
  try {
    reply = {
      jsonrpc: "2.0",
      id: request.id,
      result: handle(request.method, request.params ?? {}),
    };
  } catch (error) {
    const kind = error instanceof Refusal ? error.kind : "internal";
    reply = {
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -32000, message: error.message, data: { kind } },
    };
  }
  process.stdout.write(JSON.stringify(reply) + "\n");
});
