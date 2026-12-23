"use strict";
// The cursor scenario: a person's cursor-agent in the VS Code terminal after Connect Cursor
// (docs/extension.md section 0: B09/cursor.md, B10/cursor.md, and B21/grok-hooks.md: EX2 again). The session is recorded through
// Connect's hooks (section 4.6), the lemon MCP server of ~/.cursor/mcp.json (one ask_decision is
// answered in the window) and the agent's transcript, which fills what cursor-agent's hooks do not
// send (the prompt and the reply). The same steps run with the real agent (--real).
// The hooks end the session before the host reads the transcript, so the scenario waits until
// transcript.status shows the transcript read (at most 10 s): every run has both channels to merge,
// and B09 checks one event per fact (section 3.3) in each turn against the transcript's calls.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const F = require("../flow.cjs");
const { Missing, sleep } = require("../lib.cjs");
const { cursorCalls, duplicates } = require("../duplicates.cjs");
const { grokIn } = require("../grok.cjs");

const ms = (n) => `${(n / 1000).toFixed(1)} s`;
const short = (s, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// How long the host may take to read the transcript after the hooks end the session.
const TRANSCRIPT_MS = 10_000;

/** A file's text, or null when it cannot be read. */
function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The lines of a file that end with a newline, or null when it cannot be read. */
function linesIn(file) {
  const text = readText(file);
  return text === null ? null : (text.match(/\n/g) ?? []).length;
}

/**
 * Waits until transcript.status lists the session's transcript with every complete line of its
 * file read, at most `limit` ms; resolves what it saw and whether it got there.
 */
async function transcriptRead(d, session, limit) {
  const t0 = Date.now();
  for (;;) {
    const status = await d.rpc("transcript.status", {});
    const last = (status.transcripts ?? []).find((t) => t.session === session) ?? null;
    const fileLines = last ? linesIn(last.path) : null;
    if (last && last.lines > 0 && (fileLines === null || last.lines >= fileLines))
      return { done: true, ms: Date.now() - t0, last, fileLines };
    if (Date.now() - t0 > limit) return { done: false, ms: Date.now() - t0, last, fileLines };
    await sleep(250);
  }
}

exports.files = () => [
  "B09/cursor.md",
  "B10/cursor.md",
  "B10/cursor.png",
  "B17/cursor.md",
  "B17/cursor.png",
  "B17/cursor-none.png",
  "B21/grok-hooks.md",
];

/**
 * EX2 (section 4.6.1): cursor-agent with the content of Connect's hook file in `.grok` and nowhere
 * else. `traced` runs it once and gives the steps LEMON's `record` logged, which is what a hook that
 * ran leaves: the host takes a file out of the spool 250 ms after it came.
 */
async function traced(d, name) {
  const trace = path.join(d.plan.run, `spool-${name}.jsonl`);
  const [command, args] = [
    "cursor-agent",
    ["-p", "--force", "--disable-auto-update", ...F.modelWords(d, "cursor"), d.prompt("grok")],
  ];
  const sessions = (await d.sessions()).length;
  const started = Date.now();
  const { stdout } = await F.runAgent(d, command, args, { LEMON_SPOOL_TRACE: trace });
  const took = Date.now() - started;
  await sleep(3000);
  const lines = (readText(trace) ?? "").split("\n").filter(Boolean);
  const steps = lines.map((l) => JSON.parse(l)).filter((l) => l.who === "record");
  const spool = path.join(d.plan.root, "spool");
  return {
    shown: `${command} ${args.slice(0, -1).join(" ")} "<prompt>"`,
    took,
    reply: stdout.trim().slice(-200),
    // Every program that starts writes "start" first.
    ran: new Set(steps.map((l) => l.pid)).size,
    written: steps.filter((l) => l.step === "published").length,
    spool: (fs.existsSync(spool) ? fs.readdirSync(spool) : []).filter((f) => /\.json/.test(f)),
    sessions: (await d.sessions()).length - sessions,
  };
}

/** The folders with the code of cursor-agent and of the Cursor app, of the installed programs. */
function bundles() {
  const real = (name) => {
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
      const at = path.join(dir, name);
      if (fs.existsSync(at)) return fs.realpathSync(at);
    }
    return null;
  };
  const agent = real("cursor-agent");
  const app = real("cursor");
  return [
    ["cursor-agent", agent && path.dirname(agent)],
    ["the Cursor app", app && path.join(path.dirname(app), "..", "resources", "app")],
  ].filter(([, dir]) => dir && fs.existsSync(dir));
}

function writeGrok(d, { hooks, files, connected, grok }) {
  const code = d.real ? bundles().map(([name, dir]) => [name, dir, grokIn(dir)]) : [];
  const row = (what, r) => [
    what,
    `\`${r.shown}\``,
    r.ran,
    r.written,
    r.spool.length === 0 ? "empty" : r.spool.join(", "),
    r.sessions,
  ];
  d.writeText(
    "B21/grok-hooks.md",
    [
      F.head(d, "Cursor and hook files in .grok", "B21 (section 4.6.1, EX2)"),
      F.section("What was done", [
        `cursor-agent ran twice in the workspace with the same prompt: "${d.prompt("grok")}"`,
        "",
        "1. Connected: LEMON's hooks stood in `~/.cursor/hooks.json`, as Connect Cursor writes them.",
        `2. After Disconnect: \`~/.cursor/hooks.json\` was ${hooks.after}. The content of the file of the first run (sha256 ${hooks.sha256.slice(0, 12)}, ${hooks.steps.length} hooks: ${hooks.steps.join(", ")}) stood in ${files.map((f) => `\`${f}\``).join(" and ")} of the workspace, and in no other hook file.`,
        "",
        "Each run had `LEMON_SPOOL_TRACE` set (section 4.1): LEMON's `record`, which every one of these hooks starts, writes a line there as soon as it runs. The spool was listed 3 s after the agent ended.",
      ]),
      F.section(
        "What ran",
        F.table(
          [row("`~/.cursor/hooks.json`", connected), row("`.grok` only", grok)],
          [
            "Hook file",
            "Command",
            "Hooks that ran",
            "Spool files they wrote",
            "Listing of the spool afterwards",
            "New sessions in LEMON",
          ],
        ),
      ),
      ...(code.length
        ? [
            F.section("What the installed programs say of .grok", [
              "Every path below `.grok` in their scripts, however the code writes it, and every hook file they name with a folder. A path the code joins from a variable is not among them; the run above is what decides.",
              "",
              F.table(
                code.map(([name, dir, c]) => [
                  `${name} (\`${d.rel(dir)}\`)`,
                  c.files,
                  c.grok,
                  c.paths.join(", "),
                  c.hooksBelow.join(", ") || "none",
                  c.hookFiles.join(", "),
                ]),
                [
                  "Program",
                  "Scripts",
                  "Times .grok is named",
                  "Paths below .grok",
                  "Of them about hooks",
                  "Hook files named",
                ],
              ),
            ]),
          ]
        : []),
      F.section("Decision", [
        "Connect Cursor writes no `.grok` file (section 4.6.1); Cursor is recorded through `~/.cursor/hooks.json`.",
      ]),
    ].join("\n"),
  );
  if (connected.ran === 0)
    d.defer(
      "B21: the control run of cursor-agent started none of the hooks of ~/.cursor/hooks.json.",
    );
  if (grok.ran || grok.spool.length || grok.sessions)
    d.defer(
      `B21: cursor-agent ran hooks of .grok (${grok.ran} started, ${grok.sessions} new sessions): section 4.6.1 says it does not.`,
    );
  for (const [name, , c] of code)
    if (c.hooksBelow.length)
      d.defer(`B21: ${name} names ${c.hooksBelow.join(", ")}: section 4.6.1 says it does not.`);
}

/**
 * B17: what Cursor tells of its tokens. Print mode runs no hook that carries them, and the window
 * says so; the same command with stream-json through `lemon cursor-stream` gives the window the
 * counts of its last line.
 */
async function tokens(d, plain) {
  const none = d.l10n("usage.cursor.unreported");
  await d.select(plain.session.id);
  await d.seeText("B17/cursor-none.png", [none]);
  await d.windowShot("B17/cursor-none.png");
  const kept = path.join(d.plan.run, "cursor-stream.jsonl");
  const typedAt = Date.now();
  const { command, shown } = F.cursorCommand(d, d.prompt("stream"), " --output-format stream-json");
  const terminal = await d.terminal("cursor stream");
  const line = `${command} | tee ${JSON.stringify(kept)} | LEMON_ROOT=${JSON.stringify(d.plan.root)} ${JSON.stringify(d.plan.lemonBin)} cursor-stream > /dev/null`;
  d.log(`typed in the terminal: ${shown} | lemon cursor-stream`);
  const exitCode = await d.typeCommand(terminal, line, 180_000);
  terminal.hide();
  const said = fs
    .readFileSync(kept, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .findLast((l) => l.type === "result")?.usage;
  if (!said) throw new Missing("B17: the stream of cursor-agent ended without its tokens");
  const detail = await d.until(
    "the tokens of the cursor-agent stream",
    async () => {
      const row = (await d.sessions()).find(
        (s) => s.tool === "cursor" && s.started >= typedAt - 5000 && s.id !== plain.session.id,
      );
      const x = row && (await d.detail(row.id));
      return x?.session.usage?.reported && x.session.state === "ended" ? x : undefined;
    },
    30_000,
  );
  await d.select(detail.session.id);
  await d.windowShot("B17/cursor.png");
  const words = (await F.tokenWords(d)) ?? [];
  const u = detail.session.usage;
  if (u.output !== said.outputTokens || u.cacheRead !== said.cacheReadTokens || !words.length)
    d.defer(
      `B17: session #${detail.session.id} shows ${JSON.stringify(u)}, the stream said ${JSON.stringify(said)}.`,
    );
  d.writeText(
    "B17/cursor.md",
    [
      F.head(d, "What Cursor reports of its tokens", "B17 (section 17.2)"),
      F.section("Print mode alone", [
        `Session #${plain.session.id}, \`cursor-agent -p\`: no hook of it carries tokens and its transcript has none. The window says "${none}"`,
        "",
        "![No tokens](cursor-none.png)",
      ]),
      F.section("An interactive turn", [
        "Print mode runs neither of the two hooks that carry tokens, `afterAgentResponse` and `stop`; an interactive turn runs both. [cursor-interactive.md](cursor-interactive.md) holds one, typed into Cursor's own agent, with the counts of its hooks beside those LEMON shows. `node tests/ext/cursor-editor.mjs --real` writes it.",
      ]),
      F.section("Print mode with its stream through the lemon command", [
        `The person typed \`${shown} | lemon cursor-stream\` (exit code ${exitCode}). The last line of the stream and session #${detail.session.id}:`,
        "",
        F.table(
          [
            ["Input", `inputTokens ${said.inputTokens}`, u.input],
            ["Output", `outputTokens ${said.outputTokens}`, u.output],
            ["Cache read", `cacheReadTokens ${said.cacheReadTokens}`, u.cacheRead],
            ["Cache write", `cacheWriteTokens ${said.cacheWriteTokens}`, u.cacheWrite],
            ["Reasoning", `reasoningTokens ${said.reasoningTokens}`, u.reasoning],
          ],
          ["Tokens", "The stream's last line", "The session in LEMON"],
        ),
        "",
        "In the window:",
        "",
        ...words.map((w) => `- ${w}`),
        "",
        "![The session's tokens](cursor.png)",
      ]),
    ].join("\n"),
  );
}

exports.run = async (d) => {
  const t0 = Date.now();
  const record = {};
  d.standIn("cursor-agent", d.scenario.plays["cursor-agent"]);
  await d.openWindow();
  const connect = await F.connect(d, "cursor");
  const answers = F.answerer(d, (q) => {
    const at = q.options.findIndex((o) => /no sign/i.test(o.label));
    return { option: at >= 0 ? at : 0 };
  });
  const terminal = await d.terminal("cursor-agent");
  const typedAt = Date.now();
  const { command, shown } = F.cursorCommand(d, d.prompt("main"));
  terminal.sendText(command, true);
  d.log(`typed in the terminal: ${shown}`);
  let session = null;
  let detail = await d.until(
    "the cursor-agent session to end",
    async () => {
      if (!session) {
        session =
          (await d.sessions()).find((s) => s.tool === "cursor" && s.started >= typedAt - 5000) ??
          null;
        if (session) {
          record.seenMs = Date.now() - typedAt;
          answers.watch(session.id);
        }
        return undefined;
      }
      const x = await d.detail(session.id);
      return x.session.state === "ended" ? x : undefined;
    },
    180_000,
    500,
  );
  record.endedMs = Date.now() - typedAt;
  const read = await transcriptRead(d, session.id, TRANSCRIPT_MS);
  const seen = read.last
    ? `${read.last.lines} of ${read.fileLines ?? "?"} lines of its transcript read`
    : "no transcript of the session listed";
  d.log(`transcript.status ${ms(read.ms)} after the session ended: ${seen}`);
  if (!read.done)
    d.defer(
      `B09: ${TRANSCRIPT_MS / 1000} s after session #${session.id} ended, LEMON had not read its transcript (transcript.status: ${seen}), so the hooks and the transcript were not merged.`,
    );
  detail = await d.detail(session.id);
  // The calls of each turn of the transcript, with the paths the journal stores.
  const roots = [d.plan.workspace, fs.realpathSync(d.plan.workspace)];
  const toRel = (p) => {
    if (roots.includes(p)) return ".";
    for (const root of roots)
      if (String(p).startsWith(root + path.sep))
        return String(p)
          .slice(root.length + 1)
          .split(path.sep)
          .join("/");
    return p;
  };
  const text = read.last ? readText(read.last.path) : null;
  const found = duplicates(detail, text === null ? null : cursorCalls(text, toRel));
  await d.select(session.id);
  terminal.show(true);
  await d.windowShot("B10/cursor.png");
  terminal.hide();
  await tokens(d, detail);
  await answers.stop();
  const userFile = path.join(d.plan.home, ".cursor", "hooks.json");
  const content = fs.readFileSync(userFile, "utf8");
  const connected = await traced(d, "connected");
  await F.disconnect(d, connect);
  const grokFiles = [".grok/hooks/lemon.json", ".grok/hooks.json"];
  for (const file of grokFiles) {
    const at = path.join(d.plan.workspace, file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, content);
  }
  const grok = await traced(d, "grok");
  fs.rmSync(path.join(d.plan.workspace, ".grok"), { recursive: true });
  writeGrok(d, {
    hooks: {
      sha256: createHash("sha256").update(content).digest("hex"),
      steps: Object.keys(JSON.parse(content).hooks ?? {}),
      after: fs.existsSync(userFile) ? "as it was before Connect" : "gone",
    },
    files: grokFiles,
    connected,
    grok,
  });
  F.checkConnect(d, connect, "B09");

  const prompt = detail.events.find((e) => e.detail.kind === "prompt");
  const kinds = {};
  for (const e of detail.events) kinds[e.detail.kind] = (kinds[e.detail.kind] ?? 0) + 1;
  d.writeText(
    "B10/cursor.md",
    [
      F.head(
        d,
        "A person's cursor-agent, recorded through Connect's hooks and its transcript",
        "B10 (section 4.6)",
      ),
      F.section("What was done", [
        `After LEMON: Connect Cursor the person typed \`${shown}\` in the VS Code terminal. LEMON showed session #${detail.session.id} (origin ${detail.session.origin}) ${ms(record.seenMs)} after the command; it ended ${ms(record.endedMs)} after it. ${ms(read.ms)} after the end, transcript.status showed ${seen}.`,
        "",
        "cursor-agent sends no beforeSubmitPrompt, afterAgentResponse or stop hook. The prompt and the reply below come from its transcript (section 4.6); the tool calls, edits and the session's start and end from the hooks.",
      ]),
      F.section("Screenshot", ["![The cursor-agent session with the terminal](cursor.png)"]),
      F.section("What no hook of print mode carries: from the transcript", [
        F.table(
          [
            [
              "Prompt",
              prompt ? String(prompt.detail.text ?? prompt.summary).slice(0, 200) : "NONE",
              prompt ? `#${prompt.id}` : "",
            ],
            ...F.unhooked(detail.events, detail.steps).rows,
          ],
          F.UNHOOKED,
        ),
        "",
        `The journal has no event of this session for: ${F.unhooked(detail.events, detail.steps).none.join(", ") || "nothing of these"}. B17/cursor.md says where Cursor's tokens come from.`,
      ]),
      F.section("Events by kind", F.table(Object.entries(kinds), ["Kind", "Events"])),
      F.section("Timeline", F.eventLines(detail, 60)),
    ].join("\n"),
  );

  const mcpRows = [];
  for (const s of (detail.steps ?? []).filter((x) => x.source === "report_step"))
    mcpRows.push(["report_step", s.kind, s.text.slice(0, 100), "step " + s.id]);
  for (const q of detail.questions ?? [])
    mcpRows.push([
      "ask_decision",
      q.question,
      `${q.state}: ${q.answer ?? q.option ?? ""}`,
      q.decision ? "decision " + q.decision : "",
    ]);
  d.writeText(
    "B09/cursor.md",
    [
      F.head(d, "Cursor: MCP through Connect", "B09"),
      F.section("Connect and Disconnect", [
        `LEMON: Connect Cursor (\`lemon.connectCursor\` from the palette) took ${ms(connect.connectMs)}; Disconnect took ${ms(connect.disconnectMs)}. SHA-256 of every file they may write (section 4.14), \`absent\` when the file did not exist:`,
        "",
        F.hashTable(d, connect),
      ]),
      F.section(
        `MCP calls of session #${detail.session.id}, from the journal`,
        F.table(mcpRows, ["Tool", "What", "Result", "Journal"]),
      ),
      F.section("One event per fact in each turn (section 3.3)", [
        read.done
          ? `LEMON had read all ${read.last.lines} lines of the transcript ${ms(read.ms)} after the session ended (transcript.status), so the hooks and the transcript were both merged. Each action may have as many events as the transcript has calls with that tool and input in the turn, each message text one. Cursor's edit tool also reads its file itself, which the hooks report and the transcript does not name: LEMON keeps that read (section 4.6).`
          : `LEMON had not read the transcript ${TRANSCRIPT_MS / 1000} s after the session ended (transcript.status: ${seen}). FAILED: the merge of the hooks and the transcript was not exercised.`,
        "",
        F.table(
          found.turns.flatMap((t) => [
            ...t.actions.map((a) => [
              t.label,
              `\`${short(a.key)}\``,
              a.events.map((s) => `#${s}`).join(", "),
              a.calls ?? "no transcript",
              !a.ok
                ? "FAILED: stored more often than called"
                : a.own
                  ? `once per call, and ${a.own} read the edit tool made itself just before its edit (section 4.6)`
                  : "once per call",
            ]),
            ...t.messages.map((m) => [
              t.label,
              `message "${short(m.text, 60)}"`,
              m.events.map((s, i) => `#${s} ${m.phases[i] ?? "no phase"}`).join(", "),
              "",
              m.ok ? "once" : "FAILED: the same text twice",
            ]),
          ]),
          ["Turn", "Action or message", "Events", "Calls in the transcript", "Result"],
        ),
        ...(found.problems.length || !read.done
          ? [
              "",
              `The runner keeps this run's logs in ${d.plan.keptLogs}/ under the out folder (driver.log, vscode.log, standin.log, and journal.sqlite with its -wal and -shm files).`,
            ]
          : []),
      ]),
      F.section(
        "What the agent did after each answer",
        F.table(F.afterAnswers(detail), ["Question", "Answer", "The agent's next message or edit"]),
      ),
      F.section(
        "Questions answered in the window",
        F.table(
          answers.log.map((a) => [
            a.question,
            a.text,
            a.options.join(" / "),
            a.answer ?? "",
            a.state,
            a.decision ?? "",
            F.waited(a.waitedMs),
          ]),
          ["Question", "Text", "Options", "Answer", "State", "Decision", "Answered in"],
        ),
      ),
    ].join("\n"),
  );

  for (const problem of found.problems)
    d.defer(`B09 (section 3.3, one event per fact): session #${detail.session.id} ${problem}.`);
  if (!prompt)
    throw new Missing(
      "B10: the cursor-agent session has no prompt (the transcript gap of section 4.6 was not filled).",
    );
  if (!detail.events.some((e) => e.detail.kind === "edit" && e.detail.path === "src/money.js"))
    throw new Missing("B10: the edit of src/money.js was not recorded through the hooks.");
  if (!answers.log.some((a) => a.session === detail.session.id && a.state === "answered")) {
    d.defer(
      "B09: the ask_decision of cursor-agent (through the lemon server Connect registers in ~/.cursor/mcp.json) was not answered in the window.",
    );
  }
  d.log(`cursor scenario took ${ms(Date.now() - t0)}`);
};
