"use strict";
// The otlp scenario (docs/extension.md sections 0 and 21, B27): one journal, three ways in.
// 1. B27/otlp.md: a Claude Code session driven from the window sends its OpenTelemetry records to
//    the host's OTLP receiver (section 21.3). In --real mode the person's claude sends them itself,
//    with the variables the host gives a driven session. In stand-in mode the stand-in claude runs
//    tests/ext/evidence/standins/otlp-exporter.cjs as a Bash step: it stands in for Claude Code's
//    exporter, takes the receiver and the token from the session's environment, and sends the
//    records Claude Code sends (api_request, tool_decision, tool_result, user_prompt, a token metric
//    and a span) plus one batch without the token and one gzip body.
// 2. B27/cli.md: an external tool (budget-bot) logs its work and reads the journal through the
//    lemon command only (section 21.1), including events --follow and events --check.
// 3. B27/sdk.md: a Node script imports the packed SDK (out/lemon-dev-sdk-<version>.tgz, section
//    21.2) and uses status, sessions, log, watch, why, decisions and call.
// 4. B17/api-key.png and .md, with the stand-ins only: a session on an API key (section 17.3).
// No token is written to any file: the variables of lemon otlp-env are listed by name only.
const fs = require("node:fs");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const F = require("../flow.cjs");
const { Missing, sleep } = require("../lib.cjs");

const ms = (n) => `${(n / 1000).toFixed(1)} s`;
const OTEL = [
  "CLAUDE_CODE_ENABLE_TELEMETRY",
  "OTEL_LOGS_EXPORTER",
  "OTEL_METRICS_EXPORTER",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_LOGS_EXPORT_INTERVAL",
];

exports.files = (d) => [
  "B27/otlp.md",
  "B27/cli.md",
  "B27/cli.png",
  "B27/sdk.md",
  ...(d.real ? [] : ["B17/api-key.png", "B17/api-key.md"]),
];

/**
 * B17: a session on an API key beside those on a subscription. The person's agents are signed in with
 * a subscription, so a stand-in claude names an API key as its source, as the real one does.
 */
async function apiKey(d) {
  d.standIn("claude", [
    { billing: "api" },
    { expect: "user" },
    { text: d.scenario.standin.api },
    { result: d.scenario.standin.api },
    { expect: "user" },
  ]);
  const task = await d.startTask({ tool: "claude-code", mode: "direct", prompt: d.prompt("api") });
  const session = task.row.session.id;
  await F.turn(d, session, 0, { ms: 60_000 });
  await d.select(session);
  const label = d.l10n("usage.billing.api");
  await F.tokensShot(d, session, "B17/api-key.md", "B17/api-key.png", "A session on an API key");
  const words = (await F.tokenWords(d)) ?? [];
  if (!words.some((w) => w.startsWith(label)))
    d.defer(`B17: the billing line of the API session reads "${words.at(-1)}".`);
}

/** Runs a program; resolves { exit, ms, out } whatever its exit code. */
function run(file, args, options) {
  const started = Date.now();
  return new Promise((resolve) => {
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      const exit = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ exit, ms: Date.now() - started, out: String(stdout) + String(stderr) });
    });
  });
}

const lines = (text, n = 6) => {
  const all = String(text).trimEnd().split("\n");
  return all.length > n
    ? [...all.slice(0, n), `… (${all.length - n} more lines)`].join("\n")
    : all.join("\n");
};

/** The usage rows of a session by source, read from the journal read-only (node:sqlite). */
async function usageRows(d, session) {
  const code = [
    'const { DatabaseSync } = require("node:sqlite");',
    "const db = new DatabaseSync(process.argv[1], { readOnly: true });",
    'const rows = db.prepare("SELECT source, model, input, output, cache_read AS cacheRead, cache_write AS cacheWrite, cost_usd AS costUsd, seq FROM usage_events WHERE session = ? ORDER BY seq").all(Number(process.argv[2]));',
    "process.stdout.write(JSON.stringify(rows));",
  ].join("\n");
  const r = await run(
    d.plan.node,
    ["--no-warnings", "-e", code, path.join(d.plan.root, "journal.sqlite"), String(session)],
    {},
  );
  if (r.exit !== 0) throw new Error(`The journal's usage rows could not be read: ${r.out}`);
  return JSON.parse(r.out);
}

// ------------------------------------------------------------------------------- 1. OTLP

async function telemetry(d, work) {
  const t0 = Date.now();
  const summaryFile = path.join(work, "exporter.json");
  const exporter = path.join(
    d.plan.repo,
    "tests",
    "ext",
    "evidence",
    "standins",
    "otlp-exporter.cjs",
  );
  const q = (s) => JSON.stringify(s);
  const exporterCommand = `${q(d.plan.node)} ${q(exporter)} ${q(summaryFile)} ${q(d.plan.lemonBin)}`;
  const s = d.scenario.standin;
  d.standIn("claude", [
    { expect: "user" },
    { text: s.text },
    { write: { path: "src/money.js", text: s.comment + "\n" + F.text(d, "src/money.js") } },
    { run: exporterCommand },
    { run: "node --version" },
    { result: s.result },
  ]);
  await d.openWindow();
  const before = (await d.rpc("journal.status", {})).otlp;
  d.log(`OTLP receiver before: ${JSON.stringify(before)}`);
  if (!before)
    throw new Missing(
      "B27: journal.status.otlp is null: the host does not listen for OTLP (section 21.3).",
    );
  const task = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: d.prompt("otlp"),
    tools: { edit: "allow", bash: "allow", web: "ask" },
  });
  const session = task.row.session.id;
  // The turn's end: the prompt stored and the session done (idle after its turn, or ended).
  await d.until(
    "the end of the session's turn",
    async () => {
      const x = await d.detail(session);
      const state = x.session.process?.state;
      const prompted = x.events.some((e) => e.detail.kind === "prompt");
      return prompted &&
        (state === "ended" || (state === "idle" && x.session.now?.text?.code === "now.done"))
        ? true
        : undefined;
    },
    300_000,
    300,
  );
  const doneAt = Date.now();
  // Claude Code exports its logs in batches (every 5 s by default): wait for what it sends.
  let after = (await d.rpc("journal.status", {})).otlp;
  if (d.real) {
    await d
      .until(
        "telemetry at the OTLP receiver",
        async () => {
          after = (await d.rpc("journal.status", {})).otlp;
          return after.received > before.received ? true : undefined;
        },
        60_000,
        1000,
      )
      .catch(() => undefined);
    await sleep(6000);
    after = (await d.rpc("journal.status", {})).otlp;
  }
  const detail = await d.detail(session);
  const agentSession = detail.session.agentSession ?? null;
  const exported = fs.existsSync(summaryFile)
    ? JSON.parse(fs.readFileSync(summaryFile, "utf8"))
    : null;
  const usage = detail.events.filter((e) => e.detail.kind === "usage");
  const tele = detail.events.filter((e) => e.detail.kind === "telemetry");
  const prompts = detail.events.filter((e) => e.detail.kind === "prompt");
  const rows = await usageRows(d, session);
  const record = {
    session,
    agentSession,
    before,
    after,
    exported,
    usage,
    tele,
    prompts,
    rows,
    ms: doneAt - t0,
  };

  // Checks: what reached the receiver and what it became.
  const problems = [];
  if (!d.real) {
    if (!exported || exported.error) {
      problems.push(
        `the exporter of the stand-in session did not run to its end: ${exported?.error ?? "no summary"}`,
      );
    } else {
      const missing = OTEL.filter((n) => !exported.present.includes(n));
      if (missing.length > 0) {
        problems.push(
          `section 21.3, Who sends: the environment of the driven Claude Code session #${session} has no ${missing.join(", ")} (without the receiver there the stand-in exporter takes it from lemon otlp-env, so the checks below still ran)`,
        );
      }
      const want = {
        logs: 200,
        logsAgain: 200,
        metrics: 200,
        traces: 200,
        withoutToken: 401,
        gzip: 415,
      };
      for (const [k, v] of Object.entries(want)) {
        if (exported.statuses[k] !== v)
          problems.push(`the receiver answered ${exported.statuses[k]} to ${k}, not ${v}`);
      }
      const r = exported.request;
      const same = usage.filter(
        (e) =>
          e.detail.input === r.input &&
          e.detail.output === r.output &&
          e.detail.cacheRead === r.cacheRead &&
          e.detail.cacheWrite === r.cacheWrite,
      );
      if (same.length !== 1)
        problems.push(
          `the api_request sent twice with request ID ${r.id} became ${same.length} usage event(s), not 1`,
        );
      if (usage.some((e) => e.detail.input === exported.metricInput))
        problems.push("the token.usage metric was counted although per-request logs arrived");
      const names = tele.map((e) => e.detail.name);
      for (const n of ["tool_decision", "tool_result", "claude_code.tool.Bash"]) {
        if (!names.some((x) => x.endsWith(n)))
          problems.push(
            `no telemetry event ${n} in session #${session} (telemetry events: ${names.join(", ") || "none"})`,
          );
      }
      if (rows.filter((x) => x.source === "otlp").length !== 1)
        problems.push(
          `the journal holds ${rows.filter((x) => x.source === "otlp").length} usage row(s) from otlp for session #${session}, not 1`,
        );
      if (prompts.length !== 1)
        problems.push(
          `session #${session} has ${prompts.length} prompts: user_prompt was stored again`,
        );
      if (after.received - before.received < 4)
        problems.push(
          `the receiver counted ${after.received - before.received} accepted batch(es), not 4`,
        );
      if (after.rejected - before.rejected < 1)
        problems.push("the batch without the token was not counted as rejected");
    }
  } else if (
    after.received <= before.received ||
    (tele.length === 0 && !rows.some((x) => x.source === "otlp"))
  ) {
    problems.push(
      `the real Claude Code session #${session} sent nothing that reached the OTLP receiver (received ${before.received} → ${after.received}, ${tele.length} telemetry event(s), ${rows.filter((x) => x.source === "otlp").length} usage row(s) from otlp)`,
    );
  }
  record.problems = problems;
  return record;
}

function otlpMd(d, t) {
  const r = t.exported;
  const usageLine = (e) =>
    `#${e.id} ${e.summary}: input ${e.detail.input}, output ${e.detail.output}, cache read ${e.detail.cacheRead}, cache write ${e.detail.cacheWrite}, cost ${e.detail.costUsd ?? "none"}`;
  return [
    F.head(
      d,
      "A driven Claude Code session's telemetry at the OTLP receiver",
      "B27 (section 21.3)",
    ),
    F.section("What was done", [
      `1. The person started a task from the window: Claude Code, This folder, Edit and Bash allowed, prompt "${d.prompt("otlp")}". LEMON drove it as session #${t.session} (agent session ${t.agentSession ?? "unknown"}); it ended its turn after ${ms(t.ms)}.`,
      d.real
        ? "2. The person's claude exported its OpenTelemetry records itself to the receiver the host named in its environment."
        : [
            "2. The stand-in claude edited src/money.js and then ran tests/ext/evidence/standins/otlp-exporter.cjs as a Bash step (it shows in the timeline as a command; a real Claude Code exports from inside its process). The exporter stands in for Claude Code's OpenTelemetry exporter: it read the receiver and the token from the environment of the session, took its session.id from the --session-id of the claude process, and sent:",
            "   - POST /v1/logs: claude_code.user_prompt (prompt redacted, the default), claude_code.api_request with request ID " +
              (r?.request?.id ?? "?") +
              ", claude_code.tool_decision and claude_code.tool_result for one Bash call;",
            "   - POST /v1/logs again with the same api_request (to be counted once);",
            "   - POST /v1/metrics: claude_code.token.usage, input " +
              (r?.metricInput ?? "?") +
              " (to be ignored, the session has per-request logs);",
            "   - POST /v1/traces: one span claude_code.tool.Bash;",
            "   - POST /v1/logs without the Authorization header, and once with a gzip body.",
          ].join("\n"),
    ]),
    F.section(
      "Where the receiver and the token came from",
      d.real
        ? ["The host's environment for driven Claude Code sessions (section 21.3)."]
        : [
            `- Variables of section 21.3 present in the session's environment: ${r?.present?.length ? r.present.join(", ") : "NONE"}`,
            `- The exporter used: ${r?.via ?? "unknown"}${r?.via === "lemon otlp-env" ? " (the way section 21.3 gives any other instrumented agent; a driven Claude Code session should have the variables itself)" : ""}`,
            `- Receiver: 127.0.0.1:${t.after?.port ?? "?"}; the token is <root>/otlp.token and is not written here.`,
          ],
    ),
    F.section(
      "What the receiver answered",
      r?.statuses
        ? F.table(Object.entries(r.statuses), ["Request", "HTTP status"])
        : [
            d.real
              ? "Claude Code keeps no record of the answers to its exporter. LEMON's own counters below say what the receiver took and refused."
              : "(no answers recorded)",
          ],
    ),
    F.section("journal.status.otlp", [
      F.table(
        [
          ["before", t.before?.received, t.before?.rejected],
          ["after", t.after?.received, t.after?.rejected],
        ],
        ["When", "received", "rejected"],
      ),
      "",
      d.real
        ? "received counts the accepted batches, rejected the refused ones."
        : "received counts the accepted batches; rejected counts the batch without the token (401) and the gzip body (415).",
    ]),
    F.section("What it became in the journal", [
      `- Usage events of session #${t.session} (${t.usage.length}): ${t.usage.map(usageLine).join("; ") || "none"}`,
      `- Usage rows by source (usage_events): ${
        Object.entries(t.rows.reduce((m, x) => ((m[x.source] = (m[x.source] ?? 0) + 1), m), {}))
          .map(([k, v]) => `${k} ${v}`)
          .join(", ") || "none"
      }`,
      `- Telemetry events (${t.tele.length}): ${t.tele.map((e) => `#${e.id} ${e.detail.name}`).join(", ") || "none"}`,
      `- Prompts of the session: ${t.prompts.length} (the redacted user_prompt adds none)`,
    ]),
    F.section(
      "Result",
      t.problems.length === 0 ? ["Every check passed."] : t.problems.map((p) => `- FAILED: ${p}`),
    ),
  ].join("\n");
}

// -------------------------------------------------------------------------------- 2. CLI

async function cli(d, work) {
  const tool = d.prompt("cliTool");
  const env = {
    ...process.env,
    LEMON_ROOT: d.plan.root,
    PATH: `${path.join(d.plan.root, "bin")}${path.delimiter}${process.env.PATH}`,
  };
  const opts = { cwd: d.plan.workspace, env };
  const seq0 = (await d.rpc("journal.status", {})).seq;
  const commands = [
    ["status", "--json"],
    [
      "log",
      "--tool",
      tool,
      "--session",
      "nightly-1",
      "--kind",
      "message",
      "--summary",
      "Checked the monthly limits in data/limits.json",
    ],
    [
      "log",
      "--tool",
      tool,
      "--session",
      "nightly-1",
      "--kind",
      "command",
      "--summary",
      "npm test",
      "--detail",
      '{"exitCode":1,"output":"1 failing"}',
    ],
    [
      "log",
      "--tool",
      tool,
      "--session",
      "nightly-1",
      "--kind",
      "tool",
      "--summary",
      "Read README.md",
      "--file",
      "README.md",
    ],
    [
      "step",
      "--tool",
      tool,
      "--session",
      "nightly-1",
      "--kind",
      "plan",
      "--text",
      "Plan: report the months over their limit, then fix total()",
    ],
    [
      "note",
      "--key",
      "report.currency",
      "--value",
      "EUR",
      "--why",
      "The ledger stores euros",
      "--paths",
      "src/report.js",
    ],
    ["sessions", "--json"],
    ["events", "--after", String(seq0), "--json"],
    ["events", "--check"],
    ["why", "src/money.js:1", "--json"],
    ["decisions", "--json"],
    ["flow", "--level", "module", "--json"],
  ];
  const results = [];
  for (const args of commands) {
    const r = await run("lemon", args, opts);
    results.push({ args, ...r });
    d.log(`lemon ${args.join(" ")} → exit ${r.exit} in ${r.ms} ms`);
  }
  // events --follow: a line logged now prints within 2 s (O2).
  const follower = spawn(
    "lemon",
    ["events", "--follow", "--json", "--after", String((await d.rpc("journal.status", {})).seq)],
    { ...opts, stdio: ["ignore", "pipe", "pipe"] },
  );
  let followed = "";
  follower.stdout.on("data", (b) => (followed += b));
  await sleep(1000);
  const probeAt = Date.now();
  const probe = await run(
    "lemon",
    [
      "log",
      "--tool",
      tool,
      "--session",
      "nightly-1",
      "--kind",
      "message",
      "--summary",
      "follow probe",
    ],
    opts,
  );
  let followMs = null;
  await d
    .until(
      "the logged line in lemon events --follow",
      () => (followed.includes("follow probe") ? true : undefined),
      10_000,
      50,
    )
    .then(() => (followMs = Date.now() - probeAt))
    .catch(() => undefined);
  follower.kill("SIGTERM");
  // The variables an instrumented agent would use: their names only, never their values.
  const otlpEnv = await run("lemon", ["otlp-env", "--json"], opts);
  const otlpNames = otlpEnv.exit === 0 ? Object.keys(JSON.parse(otlpEnv.out).variables) : [];

  const json = (i) => {
    try {
      return JSON.parse(results[i].out);
    } catch {
      return null;
    }
  };
  const sessions = json(6)?.sessions ?? [];
  const mine = sessions.find((s) => s.actor === "other" && s.agentSession === "nightly-1");
  const events = results[7].out
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l));
  const why = json(9);
  const decisions = json(10)?.decisions ?? [];
  const check = /EVENTS (\d+) GAPS (\d+) DUPLICATES (\d+)/.exec(results[8].out);
  const problems = [];
  for (const r of results)
    if (r.exit !== 0)
      problems.push(`lemon ${r.args.join(" ")} exited ${r.exit}: ${lines(r.out, 2)}`);
  if (!mine) problems.push(`lemon sessions lists no other session nightly-1 of ${tool}`);
  else if (mine.tool !== tool) {
    problems.push(
      `lemon sessions shows the ${tool} session (#${mine.id}, actor other, agent session nightly-1) with tool "${mine.tool}", not the label ${tool} (section 3.1: tool is the label of section 21 for actor other; host/src/journal/read.rs session_record sets tool to the actor)`,
    );
  }
  const ofMine = events.filter((e) => mine && e.session === mine.id);
  for (const kind of ["message", "command", "tool"])
    if (!ofMine.some((e) => e.kind === kind))
      problems.push(`lemon events shows no ${kind} event of ${tool}`);
  // The command the tool logged as failed is one in the journal, in its step and in the window.
  const failing = ofMine.find((e) => e.kind === "command");
  if (failing && !(failing.detail.exitCode === 1 && failing.detail.failed === true))
    problems.push(`the failing npm test is stored as ${JSON.stringify(failing.detail)}`);
  const steps = mine ? ((await d.detail(mine.id)).steps ?? []) : [];
  const verify = steps.find((s) => s.kind === "verify");
  if (!/failed/.test(verify?.text ?? ""))
    problems.push(`the step of the failing npm test says "${verify?.text ?? "NONE"}"`);
  if (mine) {
    await d.openWindow();
    await d.select(mine.id);
    // The row says the exit code on a line of its own.
    await d.seeText("the failing check of the external tool", ["npm test failed", "Exit 1"]);
    await d.windowShot("B27/cli.png");
  }
  if (!check)
    problems.push(
      `lemon events --check printed no EVENTS/GAPS/DUPLICATES line: ${lines(results[8].out, 2)}`,
    );
  else if (check[2] !== "0" || check[3] !== "0")
    problems.push(`lemon events --check found ${check[2]} gap(s) and ${check[3]} duplicate(s)`);
  if (!why || why.known !== true)
    problems.push(
      `lemon why src/money.js:1 does not know who wrote the line: ${lines(results[9].out, 2)}`,
    );
  if (!decisions.some((x) => x.key === "report.currency"))
    problems.push("lemon decisions does not list report.currency after lemon note");
  if (followMs === null || followMs > 2000)
    problems.push(
      `lemon events --follow printed the logged line ${followMs === null ? "not within 10 s" : `after ${followMs} ms`}, not within 2 s`,
    );
  if (probe.exit !== 0) problems.push(`the follow probe's lemon log exited ${probe.exit}`);
  if (otlpNames.length !== OTEL.length)
    problems.push(
      `lemon otlp-env --json names ${otlpNames.length} variable(s), not ${OTEL.length}`,
    );
  return {
    tool,
    results,
    followMs,
    otlpNames,
    mine,
    ofMine,
    why,
    decisions,
    check,
    problems,
    steps,
  };
}

function cliMd(d, c) {
  const script = [
    "#!/bin/sh",
    `# ${c.tool}: an external tool that records its work in LEMON and reads it back through the lemon command.`,
    "# Run in the workspace with <root>/bin on PATH (LEMON: Put the lemon Command on PATH does this in VS Code terminals).",
    "set -e",
    ...c.results.map(
      (r) => "lemon " + r.args.map((a) => (/^[\w./:,=-]+$/.test(a) ? a : `'${a}'`)).join(" "),
    ),
    "lemon events --follow --json --after <seq> &   # then: lemon log ... --summary 'follow probe'",
    "lemon otlp-env --json   # names below; values hold the token and are not shown",
  ].join("\n");
  return [
    F.head(
      d,
      "An external tool logging and reading through the lemon command",
      "B27 (section 21.1)",
    ),
    F.section("The script", [F.fence("sh", script)]),
    F.section(
      "What each command did",
      F.table(
        c.results.map((r) => [
          `lemon ${r.args.join(" ")}`,
          r.exit,
          `${r.ms} ms`,
          lines(d.scrub(r.out), 3),
        ]),
        ["Command", "Exit", "Time", "Output (first lines)"],
      ),
    ),
    F.section("What was observed", [
      `- The ${c.tool} session: ${c.mine ? `#${c.mine.id}, actor ${c.mine.actor}, tool "${c.mine.tool}", title "${c.mine.title}", agent session ${c.mine.agentSession}` : "NONE"}; its events: ${c.ofMine.map((e) => `#${e.id} ${e.kind} "${e.summary}"`).join(", ") || "none"}; its steps: ${c.steps.map((s) => `${s.kind} (${s.provenance}) "${s.text}"`).join(", ") || "none"}`,
      `- lemon events --check: ${c.check ? c.check[0] : "no line"}`,
      `- lemon why src/money.js:1: ${c.why ? (c.why.known ? `written by ${c.why.actor} in piece of work ${c.why.episode?.number ?? "?"}` : "unknown") : "no answer"}`,
      `- lemon decisions after lemon note: ${c.decisions.map((x) => `${x.key} = ${x.value} (${x.status})`).join(", ") || "none"}`,
      `- lemon events --follow printed the logged line ${c.followMs === null ? "NOT within 10 s" : `${c.followMs} ms after lemon log returned`}`,
      `- lemon otlp-env --json names: ${c.otlpNames.join(", ") || "none"}`,
      "- lemon cursor-stream is not part of this script; O15 (tests/ext/cli.test.mjs) checks it with a recorded stream.",
      "",
      "![The session of the external tool in the LEMON window](cli.png)",
    ]),
    F.section(
      "Result",
      c.problems.length === 0 ? ["Every check passed."] : c.problems.map((p) => `- FAILED: ${p}`),
    ),
  ].join("\n");
}

// -------------------------------------------------------------------------------- 3. SDK

const SDK_SCRIPT = `// A Node script using the packed @lemon-dev/sdk (docs/extension.md section 21.2).
import { writeFileSync } from "node:fs";
import { LemonClient } from "./sdk/package/dist/esm/index.js";

const [root, workspace, workspaceId, tool, outFile] = process.argv.slice(2);
const timings = {};
const time = async (name, step) => {
  const started = Date.now();
  const value = await step();
  timings[name] = Date.now() - started;
  return value;
};
const lemon = await time("connect", () => LemonClient.connect({ root }));
const status = await time("status", () => lemon.status());
const sessions = await time("sessions", () => lemon.sessions({ workspace }));
const controller = new AbortController();
const seen = [];
const seenSteps = [];
const watching = (async () => {
  for await (const batch of lemon.watch({ workspace, after: status.seq, signal: controller.signal })) {
    seen.push(...batch.events);
    seenSteps.push(...batch.steps);
    if (seen.some((e) => e.summary === "SDK: done")) return;
  }
})();
const logged = await time("log", () =>
  lemon.log({
    workspace,
    tool,
    session: "s1",
    events: [
      { kind: "prompt", summary: "Summarize the month for the report" },
      { kind: "step", summary: "Plan: read the ledger, then write the report" },
      { kind: "message", summary: "SDK: done" },
    ],
  }),
);
const loggedAt = Date.now();
await Promise.race([watching, new Promise((resolve) => setTimeout(resolve, 15000))]);
timings.watchBack = Date.now() - loggedAt;
controller.abort();
const why = await time("why", () => lemon.why({ workspace, path: "src/money.js", line: 1 }));
const decisions = await time("decisions", () => lemon.decisions({ workspace }));
const since = await time("call journal.since", () => lemon.call("journal.since", { workspace: workspaceId, after: 0, limit: 5 }));
lemon.close();
writeFileSync(outFile, JSON.stringify({
  timings,
  status: { seq: status.seq, otlp: status.otlp },
  sessions: sessions.sessions.map((s) => ({ id: s.id, tool: s.tool, actor: s.actor, state: s.state })),
  logged,
  watched: seen.map((e) => ({ id: e.id, session: e.session, kind: e.kind, summary: e.summary })),
  watchedSteps: seenSteps.map((s) => ({ id: s.id, session: s.session, kind: s.kind, provenance: s.provenance, text: s.text })),
  why: { known: why.known, actor: why.actor, episode: why.episode?.number ?? null },
  decisions: decisions.decisions.map((x) => ({ key: x.key, value: x.value, status: x.status })),
  since: { events: since.events.length, last: since.last },
}, null, 2));
`;

async function sdk(d, work) {
  const tool = d.prompt("sdkTool");
  const dir = path.join(work, "sdk");
  fs.mkdirSync(dir, { recursive: true });
  const untar = await run("tar", ["-xzf", d.plan.sdkPack, "-C", dir], {});
  if (untar.exit !== 0) throw new Error(`The SDK pack did not unpack: ${untar.out}`);
  const script = path.join(work, "sdk-script.mjs");
  fs.writeFileSync(script, SDK_SCRIPT);
  const outFile = path.join(work, "sdk-result.json");
  const r = await run(d.plan.node, [script, d.plan.root, d.plan.workspace, d.wsId, tool, outFile], {
    cwd: work,
    env: { ...process.env },
  });
  const result = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : null;
  const problems = [];
  if (r.exit !== 0 || !result)
    problems.push(`the SDK script exited ${r.exit}: ${lines(d.scrub(r.out), 4)}`);
  else {
    const back = result.watched.filter((e) => e.session === result.logged.session);
    const has = (kind, text) => back.some((e) => e.kind === kind && e.summary.includes(text));
    if (!has("prompt", "Summarize the month for the report"))
      problems.push('watch did not deliver the logged prompt "Summarize the month for the report"');
    if (!has("message", "SDK: done"))
      problems.push('watch did not deliver the logged message "SDK: done"');
    const step = result.watchedSteps.find(
      (s) =>
        s.session === result.logged.session && JSON.stringify(s.text).includes("read the ledger"),
    );
    if (!step)
      problems.push(
        'watch did not deliver the logged step "Plan: read the ledger, then write the report"',
      );
    else if (step.provenance !== "claim")
      problems.push(`the logged step has provenance ${step.provenance}, not claim`);
    if (result.logged.stored !== 3)
      problems.push(`log stored ${result.logged.stored} event(s), not 3`);
    if (!result.why.known) problems.push("why does not know who wrote src/money.js:1");
    if (!result.decisions.some((x) => x.key === "report.currency"))
      problems.push("decisions does not list report.currency");
    if (result.since.events === 0) problems.push("call journal.since returned no event");
  }
  return {
    tool,
    exit: r.exit,
    ms: r.ms,
    out: r.out,
    result,
    problems,
    pack: path.basename(d.plan.sdkPack),
  };
}

function sdkMd(d, s) {
  const r = s.result;
  return [
    F.head(d, "A Node script using the packed SDK", "B27 (section 21.2)"),
    F.section("What was done", [
      `1. ${s.pack} (built by node scripts/package-sdk.mjs) was unpacked into a temporary folder outside the workspace, and the script below was run from that folder with the Node that runs the evidence runner: \`node sdk-script.mjs <root> <workspace> <workspace id> ${s.tool} <out>\`. It exited ${s.exit} after ${ms(s.ms)}.`,
      "2. It connected to the same journal as the window, the CLI script and the OTLP receiver (the host it started is the one already running).",
    ]),
    F.section("The script", [F.fence("js", SDK_SCRIPT)]),
    F.section(
      "What came back",
      r
        ? [
            F.table(
              Object.entries(r.timings).map(([k, v]) => [k, `${v} ms`]),
              ["Call", "Time"],
            ),
            "",
            `- status: seq ${r.status.seq}, OTLP receiver ${r.status.otlp ? `port ${r.status.otlp.port}, received ${r.status.otlp.received}, rejected ${r.status.otlp.rejected}` : "not listening"}`,
            `- sessions: ${r.sessions.map((x) => `#${x.id} ${x.tool} (${x.actor}, ${x.state})`).join(", ")}`,
            `- log: session #${r.logged.session}, episode #${r.logged.episode}, stored ${r.logged.stored}`,
            `- watch delivered events: ${r.watched.map((e) => `#${e.id} ${e.kind} "${e.summary}"`).join(", ") || "nothing"}`,
            `- watch delivered steps: ${r.watchedSteps.map((s) => `${s.kind} (${s.provenance}) ${JSON.stringify(s.text?.text ?? s.text)}`).join(", ") || "nothing"}`,
            `- why src/money.js:1: ${r.why.known ? `written by ${r.why.actor} in piece of work ${r.why.episode}` : "unknown"}`,
            `- decisions: ${r.decisions.map((x) => `${x.key} = ${x.value} (${x.status})`).join(", ") || "none"}`,
            `- call("journal.since", { after: 0, limit: 5 }): ${r.since.events} events, last seq ${r.since.last}`,
          ]
        : [F.fence("", lines(d.scrub(s.out), 20))],
    ),
    F.section(
      "Result",
      s.problems.length === 0 ? ["Every check passed."] : s.problems.map((p) => `- FAILED: ${p}`),
    ),
  ].join("\n");
}

exports.run = async (d) => {
  const work = path.join(d.plan.run, "otlp");
  fs.mkdirSync(work, { recursive: true });
  const t = await telemetry(d, work);
  d.writeText("B27/otlp.md", otlpMd(d, t));
  const c = await cli(d, work);
  d.writeText("B27/cli.md", cliMd(d, c));
  const s = await sdk(d, work);
  d.writeText("B27/sdk.md", sdkMd(d, s));
  if (!d.real) await apiKey(d);
  const problems = [
    ...t.problems.map((p) => `B27/otlp.md: ${p}`),
    ...c.problems.map((p) => `B27/cli.md: ${p}`),
    ...s.problems.map((p) => `B27/sdk.md: ${p}`),
  ];
  if (problems.length > 0) throw new Missing(problems.join("; "));
};
