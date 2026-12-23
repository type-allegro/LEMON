"use strict";
// The codex scenario: Codex in LEMON, as a person uses it (docs/extension.md section 0: B02, B03,
// B04, B08, B09, B10, B17 and B22). A person's codex in the VS Code terminal is attached through
// the shared daemon and steered from the window (B10/codex-attach.md); its hooks run once the person
// trusts them with /hooks (B10/codex.md, B22 trust notice); then Codex is driven from the composer.
// On the way it checks the header and timeline states of G8-HEADER-1 in English and Korean
// (B03/header-states.md): attached, a header notice, a delivered message and an uncertain command.
// The same steps run with real agents (--real) and with the stand-ins.
const vscode = require("vscode");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { markDaemon } = require("../daemon.cjs");
const { Missing, sleep } = require("../lib.cjs");
const F = require("../flow.cjs");
const { moments, says } = require("../moments.cjs");
const { composeFixes, listing } = require("./claude.cjs");

const ms = (n) => `${(n / 1000).toFixed(1)} s`;
// What the window says while Codex does not run LEMON's hooks (section 19.4).
const TRUST_NOTICE = "session.hooksMissing";

/** B02: the window at each moment of a turn (driver/moments.cjs), named in B02/codex.md. */
const MOMENTS = {
  edit: "B02/codex-edit.png",
  plan: "B02/codex-plan.png",
  card: "B02/codex-waiting.png",
  message: "B02/window-codex.png",
  paused: "B02/codex-paused.png",
  stopped: "B02/codex-stopped.png",
};
/** The events of a session that belong to a piece of its work. */
const OF_AN_EPISODE = (detail) =>
  detail.events.filter((e) => ["prompt", "message", "command", "edit"].includes(e.kind));
/** The command the agent waits on while the person presses Pause, and Stop (scenarios/codex.json). */
const PAUSED = /setTimeout\(Boolean, 6000\)/;
const STOPPED = /setTimeout\(Boolean, 30000\)/;

exports.files = (d) => [
  ...Object.values(MOMENTS),
  "B02/codex.md",
  "B02/latency-codex.json",
  "B02/latency-codex.md",
  "B03/codex-driven.md",
  "B03/codex-direct.png",
  "B03/codex-isolated.png",
  "B03/codex-direct-export.json",
  "B03/codex-isolated-export.json",
  "B04/codex.md",
  "B08/codex.png",
  "B08/codex.md",
  "B09/codex.md",
  "B10/codex.md",
  "B10/codex-terminal.png",
  "B10/codex-attach.md",
  "B10/codex-attach.png",
  "B10/codex-attach-paused.png",
  "B17/usage-codex.png",
  "B17/codex.md",
  "B22/fixes-codex-trust.png",
  "B22/fixes-codex-trust-2-hooks.png",
  "B22/fixes-codex-trust-3-trusted.png",
  "B22/fixes.png",
  // HEADER-1 states (sections 4.11, 4.13, 7.3, 11.6), each in English and Korean.
  ...(d.real ? [] : ["B03/header-notice.en.png", "B03/header-notice.ko.png"]),
  "B03/header-attached.en.png",
  "B03/header-attached.ko.png",
  "B03/timeline-delivered.en.png",
  "B03/timeline-delivered.ko.png",
  "B02/timeline-uncertain.en.png",
  "B02/timeline-uncertain.ko.png",
  "B03/header-states.md",
];

/** B03/header-states.md: the HEADER-1 states and the catalog sentences the window showed. */
function writeHeaderStates(d, h) {
  const row = (state, frame, x, extra) => [
    state,
    x ? `#${x.session}` : "—",
    extra,
    x ? x.seen.en.join(" / ") : "NOT SHOWN",
    x ? x.seen.ko.join(" / ") : "NOT SHOWN",
    x ? `${frame}.en.png, ${frame}.ko.png` : "—",
  ];
  const md = [
    F.head(
      d,
      "What the session header and timeline say about LEMON's reach",
      "B02 and B03 (G8-HEADER-1: sections 4.11, 4.13, 7.3, 11.6)",
    ),
    F.section("How it was checked", [
      "For each state the driver set lemon.language to en and then ko; the window was read through the webview's text (Chrome DevTools protocol, not a picture) until it showed every sentence of that language's catalog (l10n/webview.l10n.json and webview.l10n.ko.json of the installed VSIX), and the frame was taken then.",
    ]),
    F.section(
      "States",
      F.table(
        [
          row(
            "Attached Codex session (section 11.6)",
            "header-attached",
            h.attached,
            h.attached ? `control ${h.attached.control}` : "",
          ),
          row(
            "Header notice: LEMON tools are not available (sections 7.3, 22.2)",
            "header-notice",
            h.notice,
            h.notice
              ? `process ${h.notice.state}, notice ${h.notice.notice?.code}`
              : d.real
                ? "stand-in only"
                : "",
          ),
          row(
            "Observed Codex session, message delivered at the next tool call (section 4.13)",
            "timeline-delivered",
            h.delivered,
            h.delivered
              ? `control ${h.delivered.control}, prompt event #${h.delivered.event} (${h.delivered.summary}) ${ms(h.delivered.deliveredMs)} after the message`
              : "",
          ),
          row(
            "Person's command with low confidence (section 4.11)",
            "../B02/timeline-uncertain",
            h.uncertain,
            h.uncertain ? `event #${h.uncertain.event}: ${h.uncertain.command}` : "",
          ),
        ],
        ["State", "Session", "What the journal says", "English (seen)", "Korean (seen)", "Frames"],
      ),
    ),
    F.section("How each state was made", [
      '- Attached: the person typed codex … "<prompt>" in the VS Code terminal without --no-daemon; LEMON attached through the shared daemon (B10/codex-attach.md).',
      "- Header notice: a Codex task started from the window whose stand-in reports LEMON's MCP server as failed after starting (the stand-in step lemonServer: failed of host/src/standin/codex.rs); the session keeps running and the header shows the notice instead of the red process error.",
      '- Delivered: after /hooks trusted LEMON\'s hooks, the person typed codex --no-daemon … "<prompt>" (observed); while it read, the person typed a message in the window; the next PreToolUse hook carried it to the agent, and the prompt event got the summary code summary.prompt.delivered.',
      "- Uncertain: a terminal whose shell (tests/ext/evidence/standins/plain-shell.cjs) marks prompts and commands with VS Code's shell integration sequences but never sends the command line, so VS Code reads it from the screen with low confidence; LEMON records it in the person session with detail.uncertain.",
    ]),
  ].join("\n");
  d.writeText("B03/header-states.md", md);
}

function texts(d) {
  const ledger = F.text(d, "src/ledger.js");
  return {
    LEDGER_FIXED: ledger.replace(
      "    let sum = 0;\n    for (const entry of this.entries) sum += entry.amount;\n    return sum;",
      "    let cents = 0;\n    for (const entry of this.entries) cents += Math.round(entry.amount * 100);\n    return cents / 100;",
    ),
    REPORT_COMMENTED:
      "// Builds the text report of the ledger: one line per category, then the total.\n" +
      F.text(d, "src/report.js"),
  };
}

exports.run = async (d) => {
  const t0 = Date.now();
  const T = {};
  const mark = (key) => (T[key] = Date.now() - t0);
  const record = {};
  d.standIn("codex-tui", d.scenario.plays["codex-tui"]);
  await d.openWindow();

  // ---------------------------------------------------------------------- Connect
  mark("connect");
  const trustNotice = d.expect("info", /trust|hooks/i, () => undefined, "the Codex trust notice");
  const connect = await F.connect(d, "codex");
  await Promise.race([trustNotice, sleep(5000)]);
  record.trustNotice = d.shown.find((s) => /trust|hooks/i.test(s.text ?? ""))?.text ?? null;

  // --------------------------------- the person's codex in the terminal, attached (B10)
  mark("attach");
  const answers = F.answerer(d, (q) => {
    const at = q.options.findIndex((o) => /cents/i.test(o.label));
    return { option: at >= 0 ? at : 0 };
  });
  const b02 = moments(d, "codex", MOMENTS);
  const approvals = F.approver(d, [
    {
      match: (a) => /\bcurl\b/.test(F.commandOf(a)),
      waiting: (session) => b02.take(session, "card"),
      decision: "deny",
      reason: "No network access in this task: work offline.",
    },
  ]);
  // The codex daemon is not on the machine before this terminal, and goes after it (daemon.cjs).
  if (d.real)
    markDaemon({
      out: d.plan.out,
      codexHome: process.env.CODEX_HOME || path.join(d.plan.home, ".codex"),
      run: d.plan.run,
    });
  const terminal = await d.terminal("codex");
  const person = F.terminalPerson(d, terminal);
  const typedAt = Date.now();
  const typedAttach = F.codexCommand(d, d.prompt("attach"));
  record.attachCommand = typedAttach.shown;
  terminal.sendText(typedAttach.command, true);
  d.log(`typed in the terminal: ${typedAttach.shown} (the daemon on: no --no-daemon)`);
  const attached = await d
    .until(
      "the terminal codex attached through the daemon",
      async () =>
        (await d.sessions()).find(
          (s) => s.tool === "codex" && s.origin !== "driven" && s.started >= typedAt - 5000,
        ),
      60_000,
      500,
    )
    .catch((error) => {
      d.keepScreen(terminal.name, person.raw());
      throw error;
    });
  record.attachMs = Date.now() - typedAt;
  const thread = attached.id;
  approvals.watch(thread);
  answers.watch(thread);
  await d.select(thread);
  const asked = await d.until(
    "the approval of npm test through the daemon",
    async () => approvals.log.find((a) => a.session === thread && /npm test/.test(String(a.what))),
    120_000,
    300,
  );
  record.attachApproval = asked;
  // Steer the running turn from the window: Message sends turn/steer (section 11.6). At once after
  // the approval: the agent may end its turn long before the 60 s of the hook notice are over.
  // The transcript brings the person's own prompt; a message sent before it would stand above it.
  await d
    .until(
      "the prompt typed in the terminal in the attached session",
      async () =>
        (await d.detail(thread)).events.some(
          (e) => e.detail.kind === "prompt" && e.detail.text === d.prompt("attach"),
        ) || undefined,
      30_000,
      200,
    )
    .catch(() =>
      d.defer("B10: the prompt typed in the terminal was not in the attached session after 30 s."),
    );
  const beforeSteer = await d.detail(thread);
  record.steeredWhile = beforeSteer.session.process?.state ?? beforeSteer.session.state;
  if (!["running", "waiting"].includes(record.steeredWhile))
    d.defer(
      `B10: the attached turn had ended (${record.steeredWhile}) before the message was typed, so nothing was steered.`,
    );
  const steerAt = Date.now();
  await d.post({ type: "send", host: "local", session: thread, text: d.prompt("steer") });
  const steered = await d.until(
    "the steer message in the attached session",
    async () => {
      const detail = await d.detail(thread);
      return (
        detail.events.find(
          (e) =>
            !beforeSteer.events.some((x) => x.id === e.id) &&
            (e.detail.kind === "prompt" || e.detail.kind === "message") &&
            String(e.detail.text ?? e.summary).includes("Keep the comment to one line"),
        ) ?? undefined
      );
    },
    60_000,
    300,
  );
  record.steerMs = Date.now() - steerAt;
  // Section 19.4: no hook ran (the hooks are not trusted yet), so after 60 s the session is marked.
  const missingAt = await d
    .until(
      "hooksMissing on the attached session (section 19.4)",
      async () => ((await d.detail(thread)).session.hooksMissing ? Date.now() : undefined),
      90_000,
      1000,
    )
    .catch(() => null);
  record.hooksMissingMs = missingAt ? missingAt - typedAt : null;
  if (missingAt) {
    await d.select(thread);
    await d.seeText("the trust notice", [d.l10n(TRUST_NOTICE)]);
    await d.windowShot("B22/fixes-codex-trust.png");
  } else {
    d.defer(
      "B22: the attached Codex session, with no hook event for 90 s, never got hooksMissing or its trust notice (section 19.4).",
    );
  }
  const attachDone = await d.until(
    "the attached turn to end",
    async () => {
      const detail = await d.detail(thread);
      return detail.events.some(
        (e) => e.id > steered.id && e.detail.kind === "message" && e.detail.phase === "final",
      ) && !["running", "waiting"].includes(detail.session.process?.state)
        ? detail
        : undefined;
    },
    240_000,
    500,
  );
  mark("attached");
  await F.needTokens(d, attachDone.session, "B17 (attached)");
  const steers = attachDone.events.filter(
    (e) => e.detail.kind === "prompt" && e.detail.text === d.prompt("steer"),
  );
  if (steers.length !== 1)
    d.defer(
      `B10 (section 3.3): the message sent to the attached session is stored ${steers.length} times (${steers.map((e) => `#${e.id} ${e.detail.via}`).join(", ")}).`,
    );
  await d.select(thread);
  terminal.show(true);
  await d.windowShot("B10/codex-attach.png");
  record.attachPaused = await pauseAttached(d, thread, terminal);
  writeAttach(d, { record, detail: await d.detail(thread), steered });
  // HEADER-1: the header of the attached session names its control (section 11.6), in en and ko.
  const L = (key, lang, args = {}) => d.l10n(key, args, { language: lang });
  record.header = {};
  record.header.attached = {
    session: thread,
    control: attachDone.session.control,
    seen: await F.bilingual(d, "B03/header-attached", (lang) => [
      L("session.control.attached", lang),
    ]),
  };
  if (attachDone.session.control !== "attached") {
    throw new Missing(
      `HEADER-1: the codex attached through the daemon has control ${attachDone.session.control}, not attached (section 11.6).`,
    );
  }

  // -------------------------------- the person trusts the hooks, then a hooked turn (B10, B09)
  mark("hooks");
  await F.trustCodexHooks(d, terminal, person, () =>
    d.shot("B22/fixes-codex-trust-2-hooks.png", {
      tab: "lemon.session",
      ready: () => sleep(500),
    }),
  );
  const hooksAt = Date.now();
  await F.say(terminal, d.prompt("hooks"));
  d.log("typed in the terminal: the hooks prompt");
  const hooked = await d.until(
    "the hooked turn of the terminal codex",
    async () => {
      for (const s of (await d.sessions()).filter(
        (x) => x.tool === "codex" && x.origin !== "driven",
      ))
        answers.watch(s.id);
      const detail = await d.detail(thread);
      const edited = detail.events.some(
        (e) => e.detail.kind === "edit" && e.detail.path === "README.md" && e.at >= hooksAt - 1000,
      );
      const final = detail.events.some(
        (e) => e.detail.kind === "message" && e.detail.phase === "final" && e.at >= hooksAt - 1000,
      );
      return edited && final ? detail : undefined;
    },
    120_000,
    500,
  );
  record.hooksMs = Date.now() - hooksAt;
  const spooled = await d
    .until(
      "a --source codex hook event",
      async () => {
        const detail = await d.detail(thread);
        return detail.session.hooksMissing === false ? true : undefined;
      },
      30_000,
      500,
    )
    .catch(() => false);
  record.hooksCleared = spooled === true;
  // B22: the notice has gone after the first hook of the session that was attached before.
  if (record.hooksCleared) {
    await d.select(thread);
    const notice = d.l10n(TRUST_NOTICE);
    await d
      .until(
        "the trust notice gone from the window",
        async () => ((await d.visibleTexts()).join("\n").includes(notice) ? undefined : true),
        15_000,
        300,
      )
      .catch(() => d.defer("B22: the trust notice stayed in the window after the hooks ran."));
    await d.windowShot("B22/fixes-codex-trust-3-trusted.png");
  }
  await d.select(thread);
  terminal.show(true);
  await d.windowShot("B10/codex-terminal.png");
  await person.stop();
  await F.say(terminal, "/exit");
  const exitAt = Date.now();
  const ended = await d
    .until(
      "the terminal codex to end",
      async () => {
        const detail = await d.detail(thread);
        return detail.session.state === "ended" ? detail : undefined;
      },
      60_000,
      500,
    )
    .catch(() => null);
  record.exit = { ended: ended !== null, ms: Date.now() - exitAt };
  terminal.hide();
  if (d.real) await daemonGone(d);

  // -------- an observed codex (--no-daemon): a message from the window delivered by its hooks (4.13)
  mark("observed");
  const observedTerminal = await d.terminal("codex observed");
  const observedPerson = F.terminalPerson(d, observedTerminal);
  const observedAt = Date.now();
  const typedObserved = F.codexCommand(d, d.prompt("observed"), { daemon: false });
  observedTerminal.sendText(typedObserved.command, true);
  d.log(`typed in the terminal: ${typedObserved.shown} (hooks trusted)`);
  const observed = await d.until(
    "the observed terminal codex",
    async () =>
      (await d.sessions()).find(
        (s) =>
          s.tool === "codex" &&
          s.origin !== "driven" &&
          s.id !== thread &&
          s.started >= observedAt - 5000,
      ),
    60_000,
    300,
  );
  approvals.watch(observed.id);
  answers.watch(observed.id);
  await d.select(observed.id);
  const deliverAt = Date.now();
  await d.post({ type: "send", host: "local", session: observed.id, text: d.prompt("delivered") });
  const delivered = await d.until(
    "the message delivered at the agent's next tool call",
    async () => {
      const x = await d.detail(observed.id);
      return (
        x.events.find(
          (e) => e.detail.kind === "prompt" && e.summaryCode?.code === "summary.prompt.delivered",
        ) ?? undefined
      );
    },
    60_000,
    300,
  );
  const observedDone = await d.until(
    "the observed turn to end",
    async () => {
      const x = await d.detail(observed.id);
      return x.events.some((e) => e.detail.kind === "edit" && e.detail.path === "src/categories.js")
        ? x
        : undefined;
    },
    60_000,
    300,
  );
  await d.select(observed.id);
  observedTerminal.show(true);
  record.header.delivered = {
    session: observed.id,
    control: observedDone.session.control,
    event: delivered.id,
    summary: delivered.summary,
    deliveredMs: Date.now() - deliverAt,
    seen: await F.bilingual(d, "B03/timeline-delivered", (lang) => [
      L("session.observedCodex", lang),
      L("session.deliveredAtToolCall", lang),
    ]),
  };
  await observedPerson.stop();
  await F.say(observedTerminal, "/exit");
  await sleep(1000);
  observedTerminal.dispose();
  // Its hooks and its rollout tell each other's events again: every one stands in its episode.
  record.observed = await d.detail(observed.id);
  for (const e of OF_AN_EPISODE(record.observed).filter((e) => e.episode === null))
    d.defer(`B10: event #${e.id} (${e.kind}) of the observed session is in no episode.`);

  // -------- a person's command VS Code could not read reliably (section 4.11): (command text uncertain)
  mark("uncertain");
  const plain = vscode.window.createTerminal({
    name: "plain shell",
    shellPath: d.plan.node,
    shellArgs: [path.join(d.plan.repo, "tests", "ext", "evidence", "standins", "plain-shell.cjs")],
    cwd: d.plan.workspace,
  });
  plain.show(true);
  await sleep(2000);
  const plainAt = Date.now();
  plain.sendText("git status --short", true);
  d.log("typed in the plain shell terminal: git status --short");
  const uncertain = await d.until(
    "the person's command recorded as uncertain",
    async () => {
      const person = (await d.sessions()).find((s) => s.actor === "person");
      if (!person) return undefined;
      const x = await d.detail(person.id);
      const e = x.events.find(
        (ev) =>
          ev.detail.kind === "command" && ev.detail.uncertain === true && ev.at >= plainAt - 1000,
      );
      return e ? { person, e } : undefined;
    },
    30_000,
    300,
  );
  await d.select(uncertain.person.id);
  record.header.uncertain = {
    session: uncertain.person.id,
    event: uncertain.e.id,
    command: uncertain.e.detail.command,
    seen: await F.bilingual(d, "B02/timeline-uncertain", (lang) => [
      L("session.commandUncertain", lang),
    ]),
  };
  plain.dispose();

  // ------------------------------------------------------------ the driven session (B03, B04)
  mark("driven");
  const T2 = texts(d);
  const before = {
    status: (await d.git("status", "--porcelain=v1", "--untracked-files=all")).trim(),
    files: listing(d),
  };
  d.standIn("codex", F.steps(d, "main", T2));
  const started = await d.startTask({ tool: "codex", mode: "direct", prompt: d.prompt("main") });
  const main = started.row.session.id;
  record.startMs = started.ms;
  approvals.watch(main);
  answers.watch(main);
  // The terminal of the person's codex would take half of the window.
  await vscode.commands.executeCommand("workbench.action.closePanel");
  // B02: the plan and the edit, while they are under way. Then the message, mid-turn.
  await b02.catchUntil(
    main,
    ["plan", "edit"],
    F.event(
      d,
      main,
      "the edit of src/ledger.js",
      (e) => e.detail.kind === "edit" && e.detail.path === "src/ledger.js",
      180_000,
    ),
    6_000,
  );
  const steerMain = Date.now();
  await d.post({ type: "send", host: "local", session: main, text: d.prompt("midturn") });
  const midturn = await F.event(
    d,
    main,
    "the message sent during the turn",
    (e) => e.detail.kind === "prompt" && e.detail.text === d.prompt("midturn"),
    60_000,
  );
  const first = await F.turn(d, main, 0, { ms: 240_000 });
  record.steer = F.steerTimes(steerMain, midturn, first);
  if (!record.steer.inside) d.defer("B03: the message to Codex did not reach a running turn.");
  mark("turn1");
  const status = (await d.git("status", "--porcelain=v1", "--untracked-files=all")).trim();
  const rates = fs.existsSync(path.join(d.plan.workspace, "data", "rates.json"));
  const after = { files: listing(d) };
  await d.select(main);
  await F.stepsShot(d, "B08/codex.png");
  await F.needSteps(d, await d.detail(main), "B08");
  await F.tokensShot(
    d,
    main,
    "B17/codex.md",
    "B17/usage-codex.png",
    "Tokens and cost of a Codex session",
  );
  await d.windowShot("B03/codex-direct.png");

  // The person's next message makes the agent wait on a command of its own. Codex runs a plain
  // "sleep" with a tool of its own (clock.sleep), which asks for nothing and leaves no command.
  const waitOn = async (name, command) => {
    const before = await d.detail(main);
    await d.post({ type: "send", host: "local", session: main, text: d.prompt(name) });
    await d.until(
      `the command of the ${name} step approved`,
      () => approvals.log.find((a) => a.session === main && command.test(String(a.what))),
      180_000,
      200,
    );
    return before;
  };
  // Pause during the first: the session stands still after it, and Continue goes on with a message.
  const beforePause = await waitOn("pause", PAUSED);
  const pauseAt = Date.now();
  await d.post({ type: "pause", host: "local", session: main });
  await d.untilProcess(main, ["paused"], 60_000);
  record.pauseMs = Date.now() - pauseAt;
  await b02.take(main, "paused");
  await d.post({ type: "continue", host: "local", session: main, text: d.prompt("continued") });
  await F.turn(d, main, beforePause.episodes.length + 1, { ms: 120_000 });

  // Stop this turn during the second.
  const beforeInterrupt = await waitOn("interrupt", STOPPED);
  await sleep(1500);
  // B02: the window while the agent works, after a turn that filled every region of section 6.2.
  await d.select(main);
  await b02.take(main, "message");
  await F.stillRunning(d, main, MOMENTS.message);
  const interruptAt = Date.now();
  await d.post({ type: "interrupt", host: "local", session: main });
  const interrupted = await F.turn(d, main, beforeInterrupt.episodes.length, { ms: 60_000 });
  const interruptedEpisode = F.latestEpisode(interrupted);
  record.interruptMs = interruptedEpisode.ended - interruptAt;
  await b02.take(main, "stopped");
  mark("interrupted");

  // End session, then Resume.
  const stopAt = Date.now();
  await d.post({ type: "stop", host: "local", session: main });
  await d.untilProcess(main, ["ended"], 30_000);
  record.stopMs = Date.now() - stopAt;
  const beforeStop = (await d.detail(main)).episodes.length;
  d.standIn("codex", F.steps(d, "resumed"));
  const resumeAt = Date.now();
  await d.post({ type: "resume", host: "local", session: main });
  await d.untilProcess(main, ["idle", "running", "waiting"], 60_000);
  record.resumeMs = Date.now() - resumeAt;
  // Resume sends "Continue." by itself: its turn first, then the person's own message.
  const beforeResumed = await F.turn(d, main, beforeStop, { ms: 120_000 });
  await d.post({ type: "send", host: "local", session: main, text: d.prompt("resumed") });
  const resumed = await F.turn(d, main, beforeResumed.episodes.length, { ms: 120_000 });
  record.resumedReply = await F.replyTo(d, main, d.prompt("resumed"), "B03");
  record.resumedStep = resumed.steps.find(
    (s) => s.source === "report_step" && s.episode === F.latestEpisode(resumed).id,
  );
  if (!record.resumedStep) d.defer("B03: no report_step of Codex was recorded after the resume.");
  mark("resumed");

  // Isolated mode.
  d.standIn("codex", F.steps(d, "isolated", texts(d)));
  // B03: while this one starts, the first session is ended: a start holds up no other session.
  const stops = {};
  const iso = await d.startTask({
    tool: "codex",
    mode: "isolated",
    prompt: d.prompt("isolated"),
    during: async (asked) => {
      stops.asked = Date.now() - asked;
      await d.post({ type: "stop", host: "local", session: main });
      await d.untilProcess(main, ["ended"], 30_000);
      stops.ended = Date.now() - asked;
    },
  });
  const isolated = iso.row.session.id;
  await d.untilProcess(isolated, ["running", "waiting", "idle"], 60_000);
  record.concurrent = { ...stops, startMs: iso.ms };
  approvals.watch(isolated);
  const isoTurn = F.turn(d, isolated, 0, { ms: 240_000 });
  // A second chance for the picture of an edit that the first session was too quick for.
  await b02.catchUntil(isolated, ["edit"], isoTurn);
  const isoDone = await isoTurn;
  F.needEdit(d, isoDone, "src/report.js", "B03/codex-isolated.png");
  await d.select(isolated);
  record.isoEdit = isoDone.events.find(
    (e) => e.detail.kind === "edit" && e.detail.path === "src/report.js",
  );
  await d.windowShot("B03/codex-isolated.png");
  record.isolated = await F.steerStopResume(d, isolated, {
    tool: "codex",
    prompts: { wait: "pause", steer: "midturn", interrupt: "interrupt", resumed: "resumed" },
    commands: { wait: PAUSED, interrupt: STOPPED },
  });
  mark("isolated");

  // HEADER-1: LEMON's MCP server of a new thread fails (stand-in step lemonServer), so the header
  // says LEMON tools are not available, without stopping the session (sections 7.3 and 22.2).
  if (!d.real) {
    d.standIn("codex", [
      { lemonServer: "failed" },
      { expect: "user" },
      { text: "I'll read README.md." },
      { result: "The project tracks expenses from the command line." },
    ]);
    const noticed = await d.startTask({
      tool: "codex",
      mode: "direct",
      prompt: d.prompt("notice"),
    });
    const nid = noticed.row.session.id;
    const withNotice = await d.until(
      "the header notice of the thread without LEMON tools",
      async () => {
        const x = await d.detail(nid);
        return x.session.process?.notice?.code === "session.lemonToolsUnavailable" ? x : undefined;
      },
      30_000,
      300,
    );
    await d.select(nid);
    await vscode.commands.executeCommand("workbench.action.closePanel");
    record.header.notice = {
      session: nid,
      state: withNotice.session.process.state,
      notice: withNotice.session.process.notice,
      seen: await F.bilingual(d, "B03/header-notice", (lang) => [
        L("session.lemonToolsUnavailable", lang),
      ]),
    };
    await d.post({ type: "stop", host: "local", session: nid });
    await d.untilProcess(nid, ["ended"], 30_000).catch(() => undefined);
  }

  // ------------------------------------------------------------------ Disconnect
  await approvals.stop();
  await answers.stop();
  // The numbers of "LEMON: Show Event Latency", whose dialog the claude scenario goes through.
  d.writeText(
    "B02/latency-codex.json",
    JSON.stringify(d.lemon.service.latency.toJSON(), null, 2) + "\n",
  );
  await F.latencyTable(d, "B02/latency-codex.json", "B02/latency-codex.md");
  await F.disconnect(d, connect);
  F.checkConnect(d, connect, "B09");

  // -------------------------------------------------------------------- the files
  const mainDetail = await d.detail(main);
  const isoDetail = await d.detail(isolated);
  const hookedDetail = await d.detail(thread);
  for (const [id, rel] of [
    [main, "B03/codex-direct-export.json"],
    [isolated, "B03/codex-isolated-export.json"],
  ]) {
    d.writeJson(rel, await F.exportSession(d, id));
  }
  writeB03(d, { record, T, main, isolated, mainDetail, isoDetail, interruptedEpisode });
  writeB04(d, { log: approvals.log, before, after, status, rates, mainDetail });
  F.writeSteps(d, "B08/codex.md", {
    title: "Codex: the steps of one session, each with its provenance and source",
    detail: mainDetail,
    picture: "codex.png",
    exported: "../B03/codex-direct-export.json",
  });
  writeB09(d, { connect, hookedDetail, mainDetail, answers: answers.log });
  writeB10(d, { record, detail: hookedDetail });
  b02.write("B02/codex.md");
  writeHeaderStates(d, record.header);
  await composeFixes(d);

  // Checks that name what a real agent did not do.
  const risk = F.riskKinds(mainDetail);
  if (!risk.includes("network"))
    d.defer("B08: the curl request of the driven Codex session raised no network risk.");
  if (!mainDetail.approvals.some((a) => a.state === "denied" && a.reason))
    d.defer("B04: no Codex request was denied with a reason.");
  if (!mainDetail.approvals.some((a) => a.state === "approved"))
    d.defer("B04: no Codex request was approved.");
  if (rates) d.defer("B04: the denied curl wrote data/rates.json.");
  if (mainDetail.session.usage) F.needTokens(d, mainDetail.session, "B17");
  else d.defer("B17: the driven Codex session has no usage.");
  if (!record.hooksCleared)
    d.defer("B10: no --source codex hook event arrived after /hooks trusted the hooks.");
};

/**
 * B10: Pause and Continue of a session LEMON is attached to: the person asks from the window for a
 * command of 6 s, presses Pause while it runs, and Continue with a message.
 */
async function pauseAttached(d, thread, terminal) {
  const before = await d.detail(thread);
  await d.post({ type: "send", host: "local", session: thread, text: d.prompt("pause") });
  await d.until(
    "the command of the attached session running",
    async () => {
      const x = await d.detail(thread);
      // Not the whole of `now`: its WHY holds the words of the prompt, which name the command too.
      return (
        PAUSED.test(String(x.session.now?.command ?? "")) ||
        x.events.some((e) => e.detail.kind === "command" && PAUSED.test(e.detail.command ?? ""))
      );
    },
    120_000,
    150,
  );
  const pressed = Date.now();
  await d.post({ type: "pause", host: "local", session: thread });
  await d.until(
    "the attached session paused",
    async () => (await d.detail(thread)).session.process?.state === "paused",
    60_000,
    150,
  );
  const out = { ms: Date.now() - pressed };
  await d.select(thread);
  terminal.show(true);
  await d.windowShot("B10/codex-attach-paused.png");
  const said = await says(d);
  if (!said?.state.includes(d.l10n("session.state.paused")))
    d.defer(`B10: the paused attached session does not say so: ${JSON.stringify(said)}.`);
  await d.post({ type: "continue", host: "local", session: thread, text: d.prompt("continued") });
  await d
    .until(
      "the answer after Continue",
      async () => {
        const { events } = await d.detail(thread);
        const sent = events.findLast(
          (e) => e.detail.kind === "prompt" && e.detail.text === d.prompt("continued"),
        );
        return (
          sent &&
          events.some(
            (e) =>
              e.episode === sent.episode &&
              e.detail.kind === "message" &&
              e.detail.phase === "final",
          )
        );
      },
      120_000,
      300,
    )
    .catch(() => {}); // Said by replyTo below.
  out.reply = await F.replyTo(d, thread, d.prompt("continued"), "B10");
  const after = await d.detail(thread);
  out.event = after.events.find(
    (e) =>
      e.detail.kind === "session" &&
      e.detail.phase === "paused" &&
      !before.events.some((x) => x.id === e.id),
  );
  if (!out.event) d.defer("B10: the pause of the attached session is not in the journal.");
  return out;
}

/**
 * Stops the daemon the terminal codex started and removes what it installed, in a process beside the
 * window. What it could not do fails the run; the runner tries again on its way out.
 */
async function daemonGone(d) {
  const script = path.join(d.plan.repo, "tests", "ext", "evidence", "driver", "daemon.cjs");
  const said = await promisify(execFile)(d.plan.node, [script, d.plan.out, "codex"]).catch(
    (error) => {
      d.defer("The codex daemon of this run could not be removed.");
      return error;
    },
  );
  for (const line of String(said.stdout ?? "").split("\n")) if (line) d.log(line);
}

function writeAttach(d, { record, detail, steered }) {
  const md = [
    F.head(
      d,
      "Attaching to a terminal Codex through its daemon, and steering it",
      "B10 (section 11.6)",
    ),
    F.section("What was done", [
      "1. LEMON: Connect Codex from the palette. Codex runs a new hook only after the person trusts it, so the hooks did not run yet.",
      `2. In the VS Code terminal the person typed \`${record.attachCommand}\` without \`--no-daemon\`: the TUI serves the shared app-server daemon on \`$CODEX_HOME/app-server-control/app-server-control.sock\`. LEMON attached to its thread ${ms(record.attachMs)} after the command was typed (it looks for the socket every 10 s): session #${detail.session.id}, origin ${detail.session.origin}.`,
      `3. The thread asked to run \`npm test\`; the request reached the window as an approval card through the daemon and was answered there (${record.attachApproval.decision}, ${record.attachApproval.state}, ${F.waited(record.attachApproval.waitedMs)} after it was asked).`,
      `4. The person typed a message in the window while the turn was ${record.steeredWhile}; LEMON sent it${["running", "waiting"].includes(record.steeredWhile) ? " as \`turn/steer\`" : " as a new turn"} and it was in the journal ${ms(record.steerMs)} later (event #${steered.id}: ${steered.summary}).`,
      record.hooksMissingMs !== null
        ? `5. No hook event arrived for the session, so ${ms(record.hooksMissingMs)} after the command LEMON set hooksMissing and showed the trust notice (section 19.4; frame B22/fixes-codex-trust.png).`
        : "5. FAILED: no hook event arrived for the session, yet 90 s after the command LEMON had not set hooksMissing nor shown the trust notice of section 19.4.",
    ]),
    F.section("Pause and Continue in the attached session", [
      `The person typed the next message in the window: \`${d.prompt("pause")}\`. Pause, pressed while the command ran, held the session ${ms(record.attachPaused.ms)} later, once the command had ended (event #${record.attachPaused.event?.id ?? "NONE"}); Continue sent "${d.prompt("continued")}" as the next turn: ${record.attachPaused.reply}.`,
    ]),
    F.section("Screenshots", [
      "![The attached session with the terminal](codex-attach.png)",
      "",
      "![The attached session, paused](codex-attach-paused.png)",
    ]),
    F.section("Episodes", F.episodeTable(detail)),
    F.section("Timeline", F.eventLines(detail, 40)),
  ].join("\n");
  d.writeText("B10/codex-attach.md", md);
}

/**
 * What followed the person's /exit. Codex's daemon can keep the thread of a TUI that has gone: the
 * session is then open until the scenario stops the daemon (`daemonGone`), and that end says why.
 */
function exitLine(exit, detail) {
  if (exit.ended) return `/exit ended the session: the journal had its end ${ms(exit.ms)} later.`;
  const end = detail.events.findLast(
    (e) => e.detail.kind === "session" && e.detail.phase === "end",
  );
  const kept = `/exit closed the TUI, and Codex's daemon kept the thread: ${ms(exit.ms)} later the session had not ended.`;
  return end
    ? `${kept} It ended when the daemon was stopped (event #${end.id}: ${end.summary}${end.detail.reason ? `, "${end.detail.reason}"` : ""}).`
    : `${kept} The journal has NO end of it.`;
}

function writeB10(d, { record, detail }) {
  const kinds = {};
  for (const e of detail.events) kinds[e.detail.kind] = (kinds[e.detail.kind] ?? 0) + 1;
  const { rows, none } = F.unhooked(detail.events, detail.steps);
  const { observed } = record;
  const numbers = new Map(observed.episodes.map((e) => [e.id, `#${e.number}`]));
  const md = [
    F.head(
      d,
      "A person's Codex in the terminal, recorded through its hooks and its rollout",
      "B10",
    ),
    F.section("What was done", [
      `After Connect Codex the person typed /hooks in the same codex TUI and trusted LEMON's hooks there, then typed a second task. Hooks ran from then on (${record.hooksCleared ? "hooksMissing cleared" : "hooksMissing NOT cleared"}); the turn took ${ms(record.hooksMs)} from the prompt to its last event.`,
      "",
      exitLine(record.exit, detail),
      "",
      "The hooks carry the prompt, the tool calls (apply_patch and Bash with their output) and the turn's end.",
    ]),
    F.section("What no hook carries: from the rollout and the daemon (sections 11.3 and 11.6)", [
      F.table(rows, F.UNHOOKED),
      "",
      `The journal has no event of this session for: ${none.join(", ") || "nothing of these"}.`,
      "",
      "The session's tokens in the end:",
      "",
      F.fence("json", JSON.stringify(detail.session.usage ?? null, null, 2)),
    ]),
    F.section("Screenshot", ["![The session with the terminal](codex-terminal.png)"]),
    F.section("Events by kind", F.table(Object.entries(kinds), ["Kind", "Events"])),
    F.section("Episodes", F.episodeTable(detail)),
    F.section("Timeline", F.eventLines(detail, 60)),
    F.section(`The episodes of session #${observed.session.id}, a codex --no-daemon`, [
      "LEMON hears of this session through its hooks and its rollout alone. Its prompts, messages, commands and edits, each with its episode:",
      "",
      F.table(
        OF_AN_EPISODE(observed).map((e) => [
          `#${e.id}`,
          e.kind,
          numbers.get(e.episode) ?? "NONE",
          new Date(e.at).toISOString().slice(11, 23),
        ]),
        ["Event ID", "Kind", "Episode", "Time (UTC)"],
      ),
    ]),
  ].join("\n");
  d.writeText("B10/codex.md", md);
}

function writeB03(d, { record, T, main, isolated, mainDetail, isoDetail, interruptedEpisode }) {
  const md = [
    F.head(d, "Codex driven from the composer", "B03 (section 7.10)"),
    F.section("What was done", [
      "In a throwaway repository (the template copy), from the session window's composer:",
      "",
      `1. Started a Codex session in direct mode (New task, This folder, Start) with the scenario's main prompt: session #${main}, started in ${ms(record.startMs)}.`,
      `2. Steered it once mid-turn (a message right after its edit of src/ledger.js, sent as turn/steer): ${record.steer.words}`,
      `3. Paused it during \`node -e "setTimeout(Boolean, 6000)"\` (Pause): paused ${ms(record.pauseMs)} later, after the command had ended; Continue sent the next message as a new turn.`,
      `4. Interrupted it during \`node -e "setTimeout(Boolean, 30000)"\` (Stop this turn, turn/interrupt): episode ${interruptedEpisode?.number} ended ${interruptedEpisode?.state} ${ms(record.interruptMs)} after the click.`,
      `5. Ended it (End session, ${ms(record.stopMs)}) and resumed it (Resume, thread/resume, ${ms(record.resumeMs)}), then sent the next message in the same session: ${record.resumedReply}. It called report_step there (step ${record.resumedStep?.id ?? "NONE"}, "${record.resumedStep?.text ?? ""}").`,
      `6. Started a second Codex session in isolated mode (New task, Isolated Run, Start): session #${isolated}, in its own worktree. The start took ${ms(record.concurrent.startMs)}; End session on session #${main}, pressed ${ms(record.concurrent.asked)} after Start, ended it ${ms(record.concurrent.ended)} after Start. Then the same in the isolated session: ${record.isolated.words}`,
      `7. Billing of both, as the window names it: ${[mainDetail, isoDetail].map((x) => `#${x.session.id} ${x.session.usage?.billing ?? "none"}`).join(", ")}.`,
    ]),
    F.section("Screenshots", [
      "![The direct session](codex-direct.png)",
      "",
      "![The isolated session](codex-isolated.png)",
    ]),
    F.section("Direct session: episodes", F.episodeTable(mainDetail)),
    F.section("Direct session: steps", F.stepLines(mainDetail)),
    F.section("Isolated session", [
      `${record.isoEdit ? `Its edit in the worktree: ${record.isoEdit.summary} (event #${record.isoEdit.id}).` : "It edited nothing."}`,
      "",
      `Run: ${isoDetail.session.run ?? "none"}; tree \`${isoDetail.session.tree || "."}\`; branch ${isoDetail.session.branch ?? "none"}.`,
      "",
      F.episodeTable(isoDetail),
    ]),
    F.section("Session exports", [
      "Written by `lemon sessions export <session> --workspace .` (section 21.1):",
      "",
      F.exportsTable(d, [
        ["codex-direct-export.json", "B03/codex-direct-export.json"],
        ["codex-isolated-export.json", "B03/codex-isolated-export.json"],
      ]),
      "",
      "The table is read back from the two files.",
    ]),
    F.section(
      "Timings",
      F.table(
        Object.entries(T).map(([k, v]) => [k, ms(v)]),
        ["Step reached", "After the start of the scenario"],
      ),
    ),
  ].join("\n");
  d.writeText("B03/codex-driven.md", md);
}

function writeB04(d, { log, before, after, status, rates, mainDetail }) {
  const mine = log.filter((a) => a.session === mainDetail.session.id);
  const md = [
    F.head(d, "Codex approvals", "B04"),
    F.section(
      "Decisions made in the window's approval card",
      F.table(
        mine.map((a) => [
          a.approval,
          `\`${String(a.what).replace(/\n/g, " ⏎ ")}\``,
          a.kind,
          (a.risk ?? []).join(", ") || "none",
          a.decision,
          a.reason ?? "",
          a.state,
          F.waited(a.waitedMs),
        ]),
        ["Approval", "Request", "Kind", "Risk", "Decision", "Reason", "Result", "Answered after"],
      ),
    ),
    F.section("The denied action had no effect", [
      "The denial as the agent's own rollout has it:",
      "",
      ...mine
        .filter((a) => a.reason)
        .map((a) => {
          const heard = F.agentHeard(d, mainDetail.session, a.reason);
          if (d.real && !heard)
            d.defer(`B04: Codex's rollout does not hold the reason "${a.reason}".`);
          return `- \`${a.what}\`: ${heard ? `"${heard}"` : "a stand-in keeps no rollout"}`;
        }),
      "",
      "`git status --porcelain=v1 --untracked-files=all` before the session:",
      "",
      F.fence("text", before.status || "(clean)"),
      "",
      "Right after the turn:",
      "",
      F.fence("text", status || "(clean)"),
      "",
      `- \`data/rates.json\` (the target of the denied curl): ${rates ? "EXISTS" : "does not exist (the denied command did not run)"}`,
      `- Files listed before the session: ${before.files.length}, after the turn: ${after.files.length}; new: ${after.files.filter((f) => !before.files.includes(f)).join(", ") || "none"}.`,
    ]),
    F.section("Timeline of the session", F.eventLines(mainDetail, 60)),
  ].join("\n");
  d.writeText("B04/codex.md", md);
}

function writeB09(d, { connect, hookedDetail, mainDetail, answers }) {
  const rows = (detail) => {
    const out = [];
    for (const s of (detail.steps ?? []).filter((x) => x.source === "report_step"))
      out.push(["report_step", s.kind, s.text.slice(0, 100), "step " + s.id]);
    for (const q of detail.questions ?? [])
      out.push([
        "ask_decision",
        q.question,
        `${q.state}: ${q.answer ?? ""}`,
        q.decision ? "decision " + q.decision : "",
      ]);
    return out;
  };
  const md = [
    F.head(d, "Codex: MCP through Connect", "B09"),
    F.section("Connect and Disconnect", [
      `LEMON: Connect Codex (\`lemon.connectCodex\` from the palette) took ${ms(connect.connectMs)}; Disconnect took ${ms(connect.disconnectMs)}. SHA-256 of every file they may write (section 4.14), \`absent\` when the file did not exist:`,
      "",
      F.hashTable(d, connect),
    ]),
    F.section(
      `MCP calls of the terminal session #${hookedDetail.session.id} (lemon server of config.toml)`,
      F.table(rows(hookedDetail), ["Tool", "What", "Result", "Journal"]),
    ),
    F.section(
      `MCP calls of the driven session #${mainDetail.session.id}`,
      F.table(rows(mainDetail), ["Tool", "What", "Result", "Journal"]),
    ),
    F.section(
      "What the agent did after each answer",
      F.table(
        [...F.afterAnswers(hookedDetail), ...F.afterAnswers(mainDetail)],
        ["Question", "Answer", "The agent's next message or edit"],
      ),
    ),
    F.section(
      "Questions answered in the window",
      F.table(
        answers.map((a) => [
          a.question,
          a.session,
          a.text,
          a.options.join(" / "),
          a.answer ?? "",
          a.state,
          a.decision ?? "",
          F.waited(a.waitedMs),
        ]),
        ["Question", "Session", "Text", "Options", "Answer", "State", "Decision", "Answered in"],
      ),
    ),
  ].join("\n");
  d.writeText("B09/codex.md", md);
  if (!answers.some((a) => a.session === hookedDetail.session.id && a.state === "answered")) {
    d.defer(
      "B09: the ask_decision of the terminal Codex (through the lemon server Connect registers in config.toml) was not answered in the window.",
    );
  }
}
