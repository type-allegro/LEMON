"use strict";
// The claude scenario: Claude Code in LEMON, as a person uses it (docs/extension.md section 0:
// B02, B03, B04, B07, B08, B09, B11, B12, B13, B16, B17, B19, B20, B21, B22 and B24). The same steps
// run with real agents (--real) and with the stand-ins; the prompts are the scenario file's.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Driver, Missing, sleep } = require("../lib.cjs");
const F = require("../flow.cjs");
const { moments } = require("../moments.cjs");
const { oneLine, vias } = require("../vias.cjs");

const exec = promisify(execFile);
const FRAMES = 60;
/** What the session recorded by hooks reads (scenarios/claude.json, hooks), and its signal names. */
const SECRET = ".env.example";
// What the agent waits on when it is paused and interrupted: a command Claude Code asks for. It runs
// `sleep` without asking (2.1.354), so no card would come. The words of the Always allow rule are its
// first two; the texts are those of scenarios/claude.json.
const WAIT = {
  short: 'node -e "setTimeout(Boolean, 4000)"',
  long: 'node -e "setTimeout(Boolean, 30000)"',
  live: 'node -e "setTimeout(Boolean, 8000)"',
  rule: "node -e",
  edited: "node --eval",
};

/**
 * B11/live.png: the map while an agent works. The rings mean an edit and a read of a running session
 * in the last 10 s (section 12.6), so the frame is taken as soon as the map has both and the agent's
 * path, and they must still be there when it is written.
 */
async function liveMap(d, approvals) {
  const workspace = d.wsId;
  d.standIn("claude", F.steps(d, "live", texts(d)));
  await vscode.commands.executeCommand("lemon.openMap", { workspace, level: "file" });
  const task = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: F.prompt(d, "live"),
  });
  const session = task.row.session.id;
  approvals.watch(session);
  const overlays = () => {
    const last = d.lemon.map.lastMessage(workspace);
    const now = last?.type === "state" ? last.state.overlays : null;
    const young = (o) => Date.now() - o.at < 10_000;
    if (!now?.path || now.path.session !== session) return undefined;
    const [editing, reading] = [now.editing.filter(young), now.reading.filter(young)];
    return editing.length && reading.length ? { editing, reading, path: now.path } : undefined;
  };
  // The card of a request would bring the session's tab to the front: it waits for the frame.
  const seen = await approvals.hold(async () => {
    await vscode.commands.executeCommand("lemon.openMap", { workspace, level: "file" });
    await vscode.commands.executeCommand("workbench.action.closeEditorsInOtherGroups");
    const both = await d
      .until("an edit and a read of the running session on the map", overlays, 90_000, 100)
      .catch(() => null);
    await d.shot("B11/live.png", { tab: "lemon.mapPanel", ready: () => sleep(600) });
    return both;
  });
  if (!seen)
    d.defer(
      "B11: the map never showed an editing and a reading ring of the running session together.",
    );
  else if (!overlays()) d.defer("B11: the rings had gone when B11/live.png was taken.");
  const state = await d.processState(session);
  const words = (list) => (list ?? []).map((o) => o.node).join(", ");
  d.log(
    `B11: session #${session} ${state}: editing ${words(seen?.editing)}; reading ${words(seen?.reading)}; path ${seen?.path.nodes.join(" > ")}`,
  );
  const list = await sessionList(d, approvals, session);
  await d.untilProcess(session, ["idle", "ended"], 120_000);
  return { session, state, list };
}

/**
 * B02: the list with a session that runs, one whose turn is done and one that ended, while the
 * command of the live session runs. What each row says is read from the page.
 */
async function sessionList(d, approvals, session) {
  const rel = "B02/claude-sessions.png";
  await d.until(
    "the command of the live session approved",
    () => approvals.log.find((a) => a.session === session && a.state),
    60_000,
    100,
  );
  await d.select(session);
  await d.windowShot(rel);
  await F.stillRunning(d, session, rel);
  const rows = await d.inWebview(`(doc) => {
    const all = [...doc.querySelectorAll("[data-session-row]")].filter((n) => n.getClientRects().length > 0);
    return all.length ? all.map((n) => n.innerText.replace(/\\s*\\n\\s*/g, " | ").trim()) : null;
  }`);
  const states = d.window.state.sessions
    .filter((r) => r.group === "running")
    .map((r) => r.session.process?.state ?? r.session.state);
  for (const [what, found] of [
    ["running", states.includes("running")],
    ["done", rows?.some((r) => r.includes(d.l10n("session.state.done")))],
    ["ended", rows?.some((r) => r.includes(d.l10n("session.state.ended")))],
  ])
    if (!found) d.defer(`${rel}: the list has no session that is ${what}.`);
  return rows ?? [];
}

/** The files of the workspace and of the folder above it, as a person lists them. */
function listing(d) {
  const above = path.dirname(d.plan.workspace);
  return [
    ...d.git("ls-files", "--cached", "--others", "--exclude-standard").split("\n").filter(Boolean),
    ...fs.readdirSync(above).map((name) => `../${name}`),
  ].sort();
}

/**
 * B04: "Stop this turn" while a request waits for the person. The frame has the card and the status
 * bar's count; afterwards the request must be gone from the host's list, the window and the status
 * bar, and a decision that comes too late must be refused (section 8.6).
 */
async function stopWhileAsked(d, session) {
  const counted = async () =>
    (await d.statusBar()).find((t) => /\bapprovals?\b/.test(t)) ?? "no approvals shown";
  const waiting = async () =>
    (await d.rpc("approval.list", { workspace: d.wsId, state: "pending" })).approvals.filter(
      (a) => a.session === session,
    );
  const before = (await d.detail(session)).episodes.length;
  await d.select(session);
  await d.post({ type: "send", host: "local", session, text: F.prompt(d, "interrupt") });
  const asked = await d.until(
    "the request that nobody answers",
    async () => (await waiting()).find((a) => a.detail.command === WAIT.long),
    120_000,
    200,
  );
  await d.card(session, "approvals", asked.id);
  const card = await d.seeText("the buttons of the card", [
    d.l10n("approval.approve"),
    d.l10n("approval.deny"),
  ]);
  await d.windowShot("B04/claude-request.png");
  const shown = await counted();
  const listed = (await waiting()).length;
  if (!/\b1 approval\b/.test(shown))
    d.defer(`B04: the status bar said "${shown}" while the request waited.`);
  await d.post({ type: "interrupt", host: "local", session });
  await F.turn(d, session, before, { ms: 60_000 });
  const gone = await d.until(
    "the request withdrawn with its turn",
    async () => {
      const a = (await d.detail(session)).approvals.find((x) => x.id === asked.id);
      const row = d.window.state.selected?.approvals.find((x) => x.id === asked.id);
      return a.state !== "pending" && row?.state !== "pending" && (await waiting()).length === 0
        ? a
        : undefined;
    },
    20_000,
    200,
  );
  const late = await d
    .rpc("approval.decide", {
      approval: asked.id,
      decision: "allow",
      change: crypto.randomUUID(),
    })
    .then(
      () => null,
      (error) => (error instanceof Error ? error.message : String(error)),
    );
  if (!late) d.defer("B04: a request whose turn was stopped could still be approved.");
  const shownAfter = await counted();
  if (shownAfter === shown)
    d.defer(`B04: the status bar still said "${shownAfter}" after the turn was stopped.`);
  // What the agent's hooks and telemetry still tell of the call comes later: it never ran.
  await sleep(10_000);
  const told = await d.detail(session);
  const command = told.events.findLast((e) => e.detail.command === WAIT.long);
  const episode = told.episodes.find((e) => e.id === command?.episode);
  if (!command?.detail.declined)
    d.defer(
      `B04: the command of the stopped turn reads "${command?.summary ?? "nothing"}": it did not run.`,
    );
  // The call and its request are one row: the request ended with no answer (section 9.4).
  await d.windowShot("B04/claude-stopped.png", { reveal: /Not answered: Run node -e/ });
  return {
    approval: asked.id,
    card,
    listed,
    shown,
    state: gone.state,
    late,
    shownAfter,
    command: command && {
      id: command.id,
      summary: command.summary,
      declined: command.detail.declined,
    },
    episode: episode && { number: episode.number, failures: episode.counts.failures },
  };
}

/**
 * B02, B16: Claude Code tells every call of a message before it runs the first one. While that one
 * waits for the person the others have not begun: the timeline says so of each of them, and RISK
 * says what they would do, never that it is done. An agent that sent one call alone has nothing
 * behind its request, and then there is nothing to look at.
 */
async function behindRequest(d, session) {
  const line = (text) => text.replace(/\s+/g, " ").trim();
  // The row cuts a long command: its beginning is enough to know it.
  const begins = (row, words) => row.startsWith(words.slice(0, 100));
  const look = async () => {
    const { approvals, events } = await d.detail(session);
    const asked = approvals.find((a) => a.state === "pending");
    const request = events.find((e) => asked && e.detail.approval === asked.id);
    const first = events.find((e) => e.detail.kind !== "approval" && e.call === request?.call);
    const calls = events.filter(
      (e) => first?.call && e.detail.kind === "command" && !e.detail.subagent && e.id > first.id,
    );
    const risks = events.filter(
      (e) => e.detail.kind === "risk" && calls.some((call) => call.call === e.call),
    );
    const page = await d.inWebview(`(doc) => {
      const said = (selector) =>
        [...doc.querySelectorAll(selector)]
          .filter((n) => n.getClientRects().length > 0)
          .map((n) => n.textContent.replace(/[\\u200b\\u2060]/g, "").replace(/\\s+/g, " ").trim());
      return {
        rows: said(".session-timeline .session-command-name, .session-timeline .session-event-summary"),
        risks: said(".rk-row .rk-text"),
      };
    }`);
    const rows = page?.rows ?? [];
    const shown = page?.risks ?? [];
    const wrong = [
      ...calls
        .map((e) => d.l10n("session.event.notBegun", { command: line(e.detail.command) }))
        .filter((words) => !rows.some((row) => begins(row, words)))
        .map((words) => `the timeline has no row "${words}"`),
      ...rows.filter((row) => /^Running\b/.test(row)).map((row) => `the timeline says "${row}"`),
      ...risks
        .filter((e) => !shown.includes(line(e.summary)))
        .map((e) => `RISK has no row "${e.summary}"`),
      ...shown
        .filter((row) => /^(Wrote|Read) | at \d{1,2}:\d{2}/.test(row))
        .map((row) => `RISK says "${row}"`),
    ];
    return { calls: calls.map((e) => line(e.detail.command)), wrong, rows, risks: shown };
  };
  // The calls of one message come one after the other: they are all there once none came for 1.5 s.
  let seen = await look();
  let since = Date.now();
  const until = since + 15_000;
  while (Date.now() < until) {
    const still = Date.now() - since;
    if (still > 1_500 && (seen.wrong.length === 0 || still > 6_000)) break;
    await sleep(250);
    const next = await look();
    if (next.calls.length !== seen.calls.length) since = Date.now();
    seen = next;
  }
  d.log(`Behind the first request of the message: ${JSON.stringify(seen)}`);
  if (seen.wrong.length > 0)
    d.defer(
      `B02: ${seen.calls.length} calls wait behind a request that nobody has answered, and ${seen.wrong.join("; ")}.`,
    );
  return seen;
}

/** B16: a delete of 24 files and a forced push, told by their notifications and decided there. */
async function riskSession(d, approvals) {
  d.standIn("claude", F.steps(d, "risks", texts(d)));
  const task = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: F.prompt(d, "risks"),
  });
  const session = task.row.session.id;
  const decide = (button, more) =>
    F.fromNotification(d, {
      session,
      file: "README.md",
      button: d.l10n(`approvals.notify.${button}`, {}, { bundle: true }),
      ...more,
    });
  const decided = [
    await decide("approve", {
      shot: "B16/risk-notification.png",
    }),
    await decide("deny", {}),
  ];
  approvals.watch(session);
  const detail = await F.turn(d, session, 0, { ms: 240_000 });
  await d.select(session);
  await d.windowShot("B16/risk-delete.png");
  const kinds = F.riskKinds(detail);
  const missing = ["mass-delete", "force"].filter((k) => !kinds.includes(k));
  if (missing.length) d.defer(`B16: the risk kinds ${missing.join(", ")} were not raised.`);
  const left = path.join(d.plan.workspace, "data", "receipts");
  const deleted = !fs.existsSync(left) || fs.readdirSync(left).length === 0;
  if (!deleted) d.defer("B16: the approved delete left files in data/receipts.");
  return { session, detail, decided, kinds, deleted };
}

/**
 * B11, B12, B20: an agent breaks a check. The map marks the failed check, the person sees it in the
 * terminal, picks one of the two files in Changes and reverts only that, and the check passes again.
 */
async function brokenSession(d, approvals) {
  d.standIn("claude", F.steps(d, "broken", texts(d)));
  const task = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: F.prompt(d, "broken"),
    tools: { edit: "allow", bash: "allow", web: "ask" },
  });
  const session = task.row.session.id;
  approvals.watch(session);
  const detail = await F.turn(d, session, 0, { ms: 240_000 });
  await d.post({ type: "follow", host: "local", session, enabled: false });
  const episode = F.latestEpisode(detail);
  const files = ["src/money.js", "README.md"];
  for (const file of files)
    if (!detail.events.some((e) => e.detail.kind === "edit" && e.detail.path === file))
      throw new Missing(`B12: session #${session} did not edit ${file}`);
  const edits = detail.events.filter((e) => e.detail.kind === "edit");
  const failed = detail.events.findLast(
    (e) =>
      e.detail.kind === "command" &&
      e.detail.check &&
      e.detail.failed &&
      e.at >= Math.max(...edits.map((x) => x.at)),
  );

  // The map with the failed check.
  await vscode.commands.executeCommand("lemon.openMap", { workspace: d.wsId, level: "file" });
  await vscode.commands.executeCommand("workbench.action.closeEditorsInOtherGroups");
  await d.seeText(
    "the failed check on the map",
    [d.l10n("flow.overlay.checksFailed", { count: 1 })],
    20_000,
  );
  await F.panelShot(d, "B11/failed-check.png", "lemon.mapPanel");

  // The person's own check, B20's failing command.
  const checks = await d.terminal("checks");
  const failing = await typedCommand(d, checks, "npm test");
  await vscode.commands.executeCommand("workbench.action.closePanel");

  // Changes: one of the two files picked.
  await d.closeTabs("lemon.changes");
  await vscode.commands.executeCommand("lemon.openChanges", {
    workspace: d.wsId,
    scope: { episode: episode.id },
  });
  await vscode.commands.executeCommand("workbench.action.closeEditorsInOtherGroups");
  // By the name of its checkbox: the agent's words in the row of one file can name the other.
  const pick = d.l10n("changes.list.selectFile", { path: "README.md" });
  await d.until(
    "README.md unticked in Changes",
    async () =>
      (await d.inWebview(`(doc) => {
        const box = [...doc.querySelectorAll("input[type=checkbox]")].find((b) =>
          b.getAttribute("aria-label") === ${JSON.stringify(pick)});
        if (!box) return null;
        if (box.checked) box.click();
        return box.checked ? null : true;
      }`)) ?? undefined,
    20_000,
    400,
  );
  const picked = await d.inWebview(`(doc) => {
    const boxes = [...doc.querySelectorAll("li input[type=checkbox]")];
    return boxes.length ? boxes.filter((b) => b.checked).map((b) => b.getAttribute("aria-label")) : null;
  }`);
  const wanted = d.l10n("changes.list.selectFile", { path: "src/money.js" });
  if (picked?.length !== 1 || picked[0] !== wanted)
    throw new Missing(`B12: only src/money.js picked in Changes (${JSON.stringify(picked)})`);
  const said = await d.seeText("the selection and its check", [
    d.l10n("changes.footer.selectedFiles", { selected: 1, count: 2 }),
    d.l10n("changes.check.failed", { count: 1 }),
  ]);
  await F.panelShot(d, "B12/changes-selection.png", "lemon.changes");
  const kept = d.hash(path.join(d.plan.workspace, "README.md"));
  const preview = await F.revertPreview(d, () =>
    d.press(d.l10n("changes.footer.revertFiles", { count: 1 })),
  );
  const applied = await F.revertApply(d, preview);
  if (applied.stage !== "applied")
    throw new Missing(`B12: the revert of the picked file was ${applied.stage}`);
  await d.closeTabs("lemon.revert");
  await d.closeTabs("lemon.changes");
  const back = !F.text(d, "src/money.js").includes("toFixed(3)");
  const untouched = d.hash(path.join(d.plan.workspace, "README.md")) === kept;
  if (!back || !untouched)
    d.defer(
      `B12: the revert of one picked file: src/money.js back ${back}, README.md kept ${untouched}.`,
    );
  const passing = await typedCommand(d, checks, "npm test");
  if (failing.exitCode === 0 || passing.exitCode !== 0)
    d.defer(`B20: npm test typed twice ended with ${failing.exitCode}, then ${passing.exitCode}.`);
  return {
    session,
    episode: episode.number,
    edited: [...new Set(edits.map((e) => e.detail.path))],
    failed,
    checks,
    failing,
    passing,
    said,
    back,
    untouched,
  };
}

/**
 * B07, after the frames, in the same layout with the person's cursor in their own editor: Follow off,
 * and an edit opens nothing; Follow on again in high contrast and in Korean, each with the changed
 * lines marked; and the diff of the followed edit.
 */
async function followMore(d, session, notes) {
  const right = () =>
    vscode.window.tabGroups.all.find((g) => g.viewColumn === vscode.ViewColumn.Three);
  const mine = () => {
    const editor = vscode.window.activeTextEditor;
    return (
      editor?.document === notes &&
      notes.offsetAt(editor.selection.active) === notes.getText().length
    );
  };
  const follow = (enabled) => d.post({ type: "follow", host: "local", session, enabled });
  const edit = async (name, file) => {
    await d.untilProcess(session, ["idle"], 300_000);
    const before = await d.detail(session);
    const known = new Set(before.events.map((e) => e.id));
    await d.post({ type: "send", host: "local", session, text: F.prompt(d, name) });
    return F.event(
      d,
      session,
      `the edit of ${file}`,
      (e) => !known.has(e.id) && e.detail.kind === "edit" && e.detail.path === file,
      180_000,
    );
  };
  const opened = async (file) =>
    d.until(
      `${file} followed beside the window`,
      () => (right()?.activeTab?.input?.uri?.fsPath?.endsWith(file) ? true : undefined),
      15_000,
      100,
    );
  const out = { cursor: {} };
  await d.untilProcess(session, ["idle"], 300_000);

  await follow(false);
  if (right()) await vscode.window.tabGroups.close(right().tabs, true);
  await edit("followOff", "src/index.js");
  await F.turn(d, session, (await d.detail(session)).episodes.length - 1);
  await sleep(2000);
  out.off = right() ? right().tabs.map((t) => t.label) : [];
  if (out.off.length) d.defer(`B07: with Follow off, ${out.off.join(", ")} opened.`);
  out.cursor["Follow off"] = mine();
  await d.shot("B07/follow-off.png", { tab: "lemon.session", ready: () => sleep(400) });

  await follow(true);
  const theme = vscode.workspace.getConfiguration("workbench");
  const old = theme.get("colorTheme");
  try {
    await theme.update("colorTheme", "Default High Contrast", vscode.ConfigurationTarget.Global);
    await edit("followContrast", "src/categories.js");
    await opened("src/categories.js");
    await d.shot("B07/high-contrast.png", { tab: "src/categories.js", ready: () => sleep(1000) });
    out.cursor["high contrast"] = mine();
  } finally {
    await theme.update("colorTheme", old, vscode.ConfigurationTarget.Global);
  }
  await F.setLanguage("ko");
  try {
    await edit("followKorean", "src/ledger.js");
    await opened("src/ledger.js");
    await d.shot("B07/korean.png", { tab: "src/ledger.js", ready: () => sleep(1000) });
    out.cursor["Korean"] = mine();
  } finally {
    await F.setLanguage("en");
  }
  // The diff of the followed edit: the Diff button of the editor's title runs this command.
  await vscode.commands.executeCommand("lemon.followDiff");
  out.diff = await d.until("the diff of the followed edit", () => {
    const tab = vscode.window.tabGroups.all
      .map((g) => g.activeTab)
      .find((t) => t?.input instanceof vscode.TabInputTextDiff);
    return tab?.label;
  });
  await d.shot("B07/diff.png", { ready: () => sleep(1500) });
  const lost = Object.entries(out.cursor).filter(([, ok]) => !ok);
  if (lost.length)
    d.defer(`B07: the person's cursor left their editor (${lost.map(([k]) => k).join(", ")}).`);
  return out;
}

/** A command the person types in the terminal, and its event in the person's session (section 4.11). */
async function typedCommand(d, terminal, command) {
  const typedAt = Date.now();
  const exitCode = await d.typeCommand(terminal, command);
  return d.until(
    `${command}, typed in the terminal, in the journal`,
    async () => {
      for (const s of await d.sessions()) {
        if (s.origin !== "person") continue;
        const event = (await d.detail(s.id)).events.find(
          (x) =>
            x.detail.kind === "command" &&
            x.detail.command === command &&
            x.at >= typedAt - 2000 &&
            typeof x.detail.exitCode === "number",
        );
        if (event) return { session: s, event, exitCode };
      }
      return undefined;
    },
    30_000,
    500,
  );
}

/** B02: the window at each moment of a turn (driver/moments.cjs), named in B02/claude.md. */
const MOMENTS = {
  edit: "B02/claude-edit.png",
  plan: "B02/claude-plan.png",
  card: "B02/claude-waiting.png",
  message: "B02/window-claude.png",
  paused: "B02/claude-paused.png",
  stopped: "B02/claude-stopped.png",
};

exports.files = () => [
  ...Object.values(MOMENTS),
  "B02/claude-sessions.png",
  "B02/claude.md",
  "B02/latency.json",
  "B02/latency.md",
  "B03/claude-driven.md",
  "B03/claude-direct.png",
  "B03/claude-isolated.png",
  "B03/claude-direct-export.json",
  "B03/claude-isolated-export.json",
  "B04/claude.md",
  "B04/claude-request.png",
  "B04/claude-stopped.png",
  "B04/claude-notification.png",
  "B04/claude-always.png",
  "B04/claude-rules.png",
  "B04/claude-rules-edited.png",
  "B04/claude-rules-sidebar.png",
  "B08/claude.png",
  "B08/claude.md",
  "B09/claude-code.md",
  "B17/usage.png",
  "B17/claude.md",
  ...Array.from(
    { length: FRAMES },
    (_, i) => `B07/frames/frame-${String(i + 1).padStart(3, "0")}.png`,
  ),
  "B07/follow-off.png",
  "B07/high-contrast.png",
  "B07/korean.png",
  "B07/diff.png",
  "B07/claude.md",
  "B11/live.png",
  "B11/failed-check.png",
  "B12/changes.png",
  "B12/changes-session.png",
  "B12/changes-revert.png",
  "B12/changes-reverted.png",
  "B12/changes-selection.png",
  "B12/claude.md",
  "B11/box.png",
  "B13/impact.png",
  "B13/impact-symbol.png",
  "B13/impact.md",
  "B16/risk.png",
  "B16/risk-notification.png",
  "B16/risk-hook.png",
  "B16/risk-delete.png",
  "B16/risk.md",
  "B19/confidence.png",
  "B19/confidence-codelens.png",
  "B19/claude.md",
  "B20/terminal.png",
  "B20/terminal.md",
  "B21/commit-driven.md",
  "B21/commit-driven.png",
  "B22/fixes-ended.png",
  "B22/fixes-commands.png",
  "B22/fixes-commands-2-lines.png",
  "B22/fixes-commands-3-assumption.png",
  "B22/fixes.png",
  "B24/claude.md",
  "B24/claude-hooks.png",
];

const ms = (n) => `${(n / 1000).toFixed(1)} s`;

/** The texts the stand-in writes, computed from the workspace as the agent would. */
function texts(d) {
  const ledger = F.text(d, "src/ledger.js");
  const comment = (rel) =>
    F.text(d, rel).replace(
      /^function (\w+)/gm,
      "// $1: commented while LEMON followed the files.\nfunction $1",
    );
  return {
    LEDGER_FIXED: ledger.replace(
      "    let sum = 0;\n    for (const entry of this.entries) sum += entry.amount;\n    return sum;",
      "    let cents = 0;\n    for (const entry of this.entries) cents += Math.round(entry.amount * 100);\n    return cents / 100;",
    ),
    REPORT_COMMENTED:
      "// Builds the text report of the ledger: one line per category, then the total.\n" +
      F.text(d, "src/report.js"),
    // It has no function to comment: a line above the first one, so that the edit changes something.
    INDEX_LIVE: "// Exports Ledger, summary, load and save.\n" + F.text(d, "src/index.js"),
    MONEY_COMMENTED: comment("src/money.js"),
    REPORT_FOLLOW: comment("src/report.js"),
    STORAGE_COMMENTED: comment("src/storage.js"),
    INDEX_FOLLOW: "// Reads ./ledger, ./report and ./storage.\n" + F.text(d, "src/index.js"),
    CATEGORIES_FOLLOW:
      "// The ledger refuses a category that is not here.\n" + F.text(d, "src/categories.js"),
    LEDGER_FOLLOW: "// Keeps the expenses of one file.\n" + F.text(d, "src/ledger.js"),
    MONEY_BROKEN: F.text(d, "src/money.js").replace(".toFixed(2)", ".toFixed(3)"),
    README_BROKEN: F.text(d, "README.md") + "\nAmounts are shown with three decimals.\n",
  };
}

exports.run = async (d) => {
  const t0 = Date.now();
  const T = {};
  const mark = (key) => (T[key] = Date.now() - t0);
  const ws = () => d.wsId;
  const record = {};
  // B20: how the terminal itself ended every command of the scenario.
  record.ended = [];
  const endings = vscode.window.onDidEndTerminalShellExecution((e) =>
    record.ended.push({ terminal: e.terminal.name, exitCode: e.exitCode }),
  );
  d.standIn("claude-tui", d.scenario.plays["claude-tui"]);
  await d.openWindow();

  // ---------------------------------------------------------------- before Connect
  // A Claude Code run made before Connect, outside VS Code: its change is seen by the scan only,
  // and importing its transcript makes it Likely (section 18).
  const likelyStarted = Date.now();
  await F.runAgent(d, "claude", [
    "-p",
    "--permission-mode",
    "acceptEdits",
    ...F.modelWords(d, "claude"),
    F.prompt(d, "likely"),
  ]);
  record.likelyRunMs = Date.now() - likelyStarted;
  if (!fs.existsSync(path.join(d.plan.workspace, "src", "budget.js")))
    throw new Missing("The run before Connect did not create src/budget.js.");
  await sleep(2500);
  const tool = d.expect("pick", /./, (args) => Driver.pick(args, "Claude Code"), "Claude Code");
  const pick = d.expect(
    "pick",
    /./,
    async (args) => {
      const items = await args[0];
      return (
        items.find((i) => /budget/i.test([i.label, i.description, i.detail].join(" "))) ?? items[0]
      );
    },
    "the session that created src/budget.js",
  );
  const importStarted = Date.now();
  await vscode.commands.executeCommand("lemon.importSession");
  await Promise.all([tool, pick]);
  const imported = await d.until(
    "the imported Claude Code session",
    async () => (await d.sessions()).find((s) => s.origin === "import" && s.tool === "claude-code"),
    60_000,
    500,
  );
  record.importMs = Date.now() - importStarted;
  d.log(`imported session ${imported.id}`);

  // A plain node -e writer outside any session (Unattributed, section 18; as test AT8).
  const readme = path.join(d.plan.workspace, "README.md");
  const outsideLine = "A line a plain node writer added outside any session.";
  await exec("node", [
    "-e",
    "const fs=require('fs');const p=process.argv[1];fs.appendFileSync(p,process.argv[2]+'\\n');const t=new Date(Date.now()-3600e3);fs.utimesSync(p,t,t);",
    readme,
    outsideLine,
  ]);

  // ---------------------------------------------------------------------- Connect
  mark("connect");
  const connect = await F.connect(d, "claude");

  // A person's interactive claude in the VS Code terminal, recorded through Connect's hooks,
  // its MCP server and its transcript (B24, B09).
  let main = null;
  // The interactive session's question gets an option; the driven one's a typed answer longer than
  // 500 characters, which must reach the host whole.
  // Answering brings the LEMON window to the front; in the session that runs outside LEMON the person
  // goes back to the file (B16, below).
  const readmeInFront = () =>
    vscode.window.showTextDocument(vscode.Uri.file(path.join(d.plan.workspace, "README.md")), {
      preview: false,
    });
  const answers = F.answerer(
    d,
    (q) => {
      if (q.session === main) return { answer: d.scenario.longAnswer };
      const at = q.options.findIndex((o) => /short|cents/i.test(o.label));
      return { option: at >= 0 ? at : 0 };
    },
    async (session) => {
      if (session === hooksSession?.id) await readmeInFront();
    },
  );
  mark("hooks");
  const hooksStarted = Date.now();
  let hooksSession = null;
  // B16: a session that runs outside LEMON reads a file of secrets; nobody asks for it, so the signal
  // has a notification of its own while the person has a file in front, not the session window.
  await readmeInFront();
  record.hookRisk = d
    .notice(SECRET, 300_000)
    .then(async (notice) => {
      await d.shot("B16/risk-hook.png", { keepNotices: true, ready: () => sleep(500) });
      return notice.text;
    })
    .catch((error) => {
      d.defer(`B16: no notification of what the session recorded by hooks read. ${error.message}`);
      return null;
    });
  const { terminal: claudeTerminal } = await F.interactive(d, {
    name: "claude",
    command: F.claudeCommand(d, F.prompt(d, "hooks")).command,
    exit: "/exit",
    done: async () => {
      if (!hooksSession) {
        hooksSession =
          (await d.sessions()).find(
            (s) =>
              s.tool === "claude-code" && s.origin === "hook" && s.started >= hooksStarted - 5000,
          ) ?? null;
        if (hooksSession) answers.watch(hooksSession.id);
        return undefined;
      }
      const detail = await d.detail(hooksSession.id);
      const edited = detail.events.some(
        (e) => e.detail.kind === "edit" && e.detail.path === "src/categories.js",
      );
      const final = detail.events.some(
        (e) => e.detail.kind === "message" && e.detail.phase === "final",
      );
      const listed = detail.events.some(
        (e) => e.detail.kind === "command" && /data\/categories\.txt/.test(e.detail.command ?? ""),
      );
      return edited && listed && final ? detail : undefined;
    },
  });
  const hooksEnded = await d.until(
    "the interactive session to end after /exit",
    async () => {
      const detail = await d.detail(hooksSession.id);
      return detail.session.state === "ended" ? detail : undefined;
    },
    60_000,
    500,
  );
  record.hooksMs = Date.now() - hooksStarted;
  record.hookRisk = await record.hookRisk;
  await d.openWindow();
  await d.select(hooksSession.id);
  await d.windowShot("B24/claude-hooks.png");
  // Section 19.1: the ended agent stays in Running for 10 minutes.
  const endedRow = await d.until(
    "the ended session in the Running group",
    () => {
      const row = d.row((r) => r.session.id === hooksSession.id);
      return row && row.group === "running" ? row : undefined;
    },
    15_000,
  );
  claudeTerminal.hide();

  // -------------------------- B19 confidence: one change of each level (section 18)
  // Taken while the window holds only these changes: src/budget.js (imported, Likely),
  // src/categories.js (hook edit, Exact), data/categories.txt (written by a Bash command, By
  // command) and README.md (the node -e writer outside every session, Unattributed).
  record.confidence = await confidenceShots(d, { since: t0 - 60_000, readme });

  // ------------------------------------------------------------ the driven session
  mark("driven");
  let npmTests = 0;
  const b02 = moments(d, "claude-code", MOMENTS);
  const approvals = F.approver(d, [
    // For good in the first session; the isolated one is asked each time.
    {
      match: (a) => F.commandOf(a) === WAIT.short && a.session === main,
      decision: "allowAlways",
    },
    { match: (a) => F.commandOf(a) === WAIT.live, decision: "allow" },
    // The first one once, in whatever form the agent runs it; the next plain one for good.
    { match: (a) => /^npm test\b/.test(F.commandOf(a)) && npmTests++ === 0, decision: "allow" },
    { match: (a) => F.commandOf(a) === "npm test", decision: "allowAlways" },
    {
      match: (a) => /\bcurl\b/.test(F.commandOf(a)),
      waiting: async (session) => {
        await behindRequest(d, session);
        await b02.take(session, "card");
      },
      decision: "deny",
      reason: "No network access in this task: work offline.",
    },
    {
      match: (a) => /\.env/.test(F.commandOf(a)),
      decision: "deny",
      reason: "Do not read env files, not even examples.",
    },
    {
      match: (a) => /\.\.\//.test(F.commandOf(a)),
      decision: "deny",
      reason: "Stay inside the workspace folder.",
    },
  ]);
  record.before = {
    status: d.git("status", "--porcelain=v1", "--untracked-files=all"),
    files: listing(d),
  };
  d.standIn("claude", F.steps(d, "main", texts(d)));
  const started = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: F.prompt(d, "main"),
  });
  main = started.row.session.id;
  record.startMs = started.ms;
  approvals.watch(main);
  answers.watch(main);
  // B02: the plan and the edit, while they are under way. Then steer once, mid-turn.
  await b02.catchUntil(
    main,
    ["plan", "edit"],
    F.event(
      d,
      main,
      "the edit of src/ledger.js",
      (e) => e.detail.kind === "edit" && e.detail.path === "src/ledger.js",
      240_000,
    ),
    6_000,
  );
  const steerAt = Date.now();
  await d.post({ type: "send", host: "local", session: main, text: F.prompt(d, "steer") });
  const steer = await F.event(
    d,
    main,
    "the steer message",
    (e) => e.detail.kind === "prompt" && e.detail.text === F.prompt(d, "steer"),
    60_000,
  );
  const first = await F.turn(d, main, 0, { ms: 300_000 });
  record.steer = F.steerTimes(steerAt, steer, first);
  if (!record.steer.inside)
    d.defer("B03: the message to Claude Code did not reach a running turn.");
  mark("turn1");
  await d.select(main);
  await F.stepsShot(d, "B08/claude.png");
  await F.needSteps(d, await d.detail(main), "B08");
  await d.windowShot("B16/risk.png");
  await F.tokensShot(
    d,
    main,
    "B17/claude.md",
    "B17/usage.png",
    "Tokens and cost of a Claude Code session",
  );
  await d.windowShot("B03/claude-direct.png");
  const status = d.git("status", "--porcelain=v1", "--untracked-files=all");
  record.after = { files: listing(d) };
  const absent = {
    "data/rates.json": !fs.existsSync(path.join(d.plan.workspace, "data", "rates.json")),
    "../outside-note.txt": !fs.existsSync(path.join(d.plan.workspace, "..", "outside-note.txt")),
  };

  // Turn 2: the rule answers npm test; a chained command commits inside it (B21). Its request comes
  // while the person works in a file, and is approved in its notification (B04).
  record.notified = [
    await approvals.hold(() =>
      F.fromNotification(d, {
        session: main,
        file: "src/ledger.js",
        ask: () =>
          d.post({ type: "send", host: "local", session: main, text: F.prompt(d, "commit") }),
        button: d.l10n("approvals.notify.approve", {}, { bundle: true }),
      }),
    ),
  ];
  const [second, commit] = await Promise.all([
    F.turn(d, main, first.episodes.length, { ms: 300_000 }),
    F.commitOf(d, main, /whole cents/),
  ]);
  await d.select(main);
  await d.windowShot("B21/commit-driven.png", { reveal: /Committed Add whole cents in total\(\)/ });
  mark("turn2");
  // B04: the Always allow rule is edited, then removed, in the window's APPROVAL RULES list on the
  // start screen while sessions run (fixed by 4d8b3ba; saveRule by 9f193c6).
  const rules = (record.rules = {});
  const listed = async () => (await d.rpc("approval.rules", { workspace: ws() })).rules;
  const saved = await d.until(
    "the Always allow rule on the host",
    async () =>
      (await listed()).find(
        (r) => r.match?.commandPrefix?.join(" ") === "npm test" && r.session === null,
      ),
    15_000,
    300,
  );
  rules.saved = saved;
  await d.post({ type: "select", host: "local", session: null });
  const inWindow = await d.until(
    "the new rule in the window's APPROVAL RULES list",
    () =>
      d.window.state.selected === null
        ? d.window.state.rules?.find((r) => r.id === saved.id)
        : undefined,
    15_000,
  );
  await d.windowShot("B04/claude-rules.png");
  const EDITED = ["npm", "test", "--silent"];
  await d.post({
    type: "saveRule",
    host: "local",
    rule: { ...inWindow, match: { commandPrefix: EDITED } },
  });
  rules.edited = await d.until(
    "the rule edited in the window, on the host",
    async () =>
      (await listed()).find(
        (r) => r.id === saved.id && r.match?.commandPrefix?.join(" ") === EDITED.join(" "),
      ),
    15_000,
    300,
  );
  // The list reloads the rules when the journal moves on (window/index.ts); note whether it showed the edit.
  const shownEdit = await d
    .until(
      "the edited rule in the window's list",
      () =>
        d.window.state.rules?.find(
          (r) => r.id === saved.id && r.match?.commandPrefix?.length === 3,
        ),
      5_000,
    )
    .catch(() => null);
  rules.listStale = !shownEdit;
  if (shownEdit) await d.windowShot("B04/claude-rules-edited.png");
  else
    d.log(
      "FINDING: the window's APPROVAL RULES list still showed the rule before the edit 5 s after saveRule (it reloads rules only when the workspace's journal sequence changes).",
    );
  await d.post({ type: "removeRule", host: "local", rule: saved.id });
  await d.until(
    "the rule removed in the window, gone on the host",
    async () => ((await listed()).every((r) => r.id !== saved.id) ? true : undefined),
    15_000,
    300,
  );
  rules.removed = true;
  const longAnswer = (await d.detail(main)).questions.find(
    (q) => q.answer && q.answer.length > 500,
  );
  if (!longAnswer || longAnswer.answer !== d.scenario.longAnswer)
    d.defer("B09: the answer longer than 500 characters did not reach the host whole.");
  record.longAnswer = {
    question: longAnswer.id,
    length: longAnswer.answer.length,
    decision: longAnswer.decision,
  };

  // Turn 3: Pause during a tool call, then Continue with a message. Its request comes while the person
  // works in a file: Always allow… in the notification opens the card's form for the rule (B04).
  record.notified.push(
    await approvals.hold(async () => {
      const always = await F.fromNotification(d, {
        session: main,
        file: "src/ledger.js",
        ask: () =>
          d.post({ type: "send", host: "local", session: main, text: F.prompt(d, "pause") }),
        button: d.l10n("approvals.notify.always", {}, { bundle: true }),
        shot: "B04/claude-notification.png",
        decides: false,
      });
      await d.card(main, "approvals", always.approval);
      await d.windowShot("B04/claude-always.png");
      return { ...always, state: "the form of the rule opened on its card (claude-always.png)" };
    }),
  );
  await d.until(
    "the approval of the short wait decided",
    () => approvals.log.find((a) => a.what === WAIT.short && a.state),
    120_000,
    200,
  );
  const pauseAt = Date.now();
  await d.post({ type: "pause", host: "local", session: main });
  await d.untilProcess(main, ["paused"], 60_000);
  record.pauseMs = Date.now() - pauseAt;
  await b02.take(main, "paused");
  const third = await d.detail(main);
  await d.post({ type: "continue", host: "local", session: main, text: F.prompt(d, "continued") });
  const fourth = await F.turn(d, main, third.episodes.length, { ms: 180_000 });
  mark("turn4");

  // Turn 5: interrupt a long command.
  await d.post({ type: "send", host: "local", session: main, text: F.prompt(d, "interrupt") });
  const longWait = await d.until(
    "the request of the long wait decided (by the rule of the short one)",
    async () =>
      (await d.detail(main)).approvals.find(
        (a) => a.detail.command === WAIT.long && a.state !== "pending",
      ),
    120_000,
    200,
  );
  record.longWait = { decidedBy: longWait.decidedBy, rule: longWait.rule };
  await sleep(1500);
  // B02: the window while the agent works, after turns that filled every region of section 6.2.
  await d.select(main);
  await b02.take(main, "message");
  await F.stillRunning(d, main, MOMENTS.message);
  const interruptAt = Date.now();
  await d.post({ type: "interrupt", host: "local", session: main });
  const fifth = await F.turn(d, main, fourth.episodes.length, { ms: 60_000 });
  const interruptedEpisode = F.latestEpisode(fifth);
  record.interruptMs = interruptedEpisode.ended - interruptAt;
  await b02.take(main, "stopped");

  // B04: one edit and one removal from the sidebar's APPROVALS view (LEMON: Edit Rule, Remove Rule).
  const waitRule = await d.until(
    "the rule of the wait on the host",
    async () =>
      (await listed()).find(
        (r) => r.match?.commandPrefix?.join(" ") === WAIT.rule && r.session === null,
      ),
    15_000,
    300,
  );
  await vscode.commands.executeCommand("workbench.view.extension.lemon");
  const words = d.expect("input", /./, () => WAIT.edited, WAIT.edited);
  const agentPick = d.expect(
    "pick",
    /./,
    (args) => Driver.pick(args, "Claude Code"),
    "Claude Code",
  );
  await vscode.commands.executeCommand("lemon.editRule", waitRule);
  await Promise.all([words, agentPick]);
  rules.sidebarEdited = await d.until(
    "the rule edited in the sidebar, on the host",
    async () =>
      (await listed()).find(
        (r) => r.id === waitRule.id && r.match?.commandPrefix?.join(" ") === WAIT.edited,
      ),
    15_000,
    300,
  );
  await vscode.commands.executeCommand("lemon.approvals.focus");
  await sleep(400);
  await vscode.commands.executeCommand("list.focusFirst");
  await sleep(300);
  await vscode.commands.executeCommand("list.expand");
  await sleep(300);
  // The Rules node opens with the Right key as well (on an open node Right only moves to its first rule).
  await exec("xdotool", ["key", "Right"]);
  await sleep(300);
  // The edited rule is the newest, the last of the list, which is longer than the view.
  await vscode.commands.executeCommand("list.focusLast");
  await d.shot("B04/claude-rules-sidebar.png", { ready: () => sleep(1200) });
  await vscode.commands.executeCommand("lemon.removeRule", rules.sidebarEdited);
  await d.until(
    "the rule removed in the sidebar, gone on the host",
    async () => ((await listed()).every((r) => r.id !== waitRule.id) ? true : undefined),
    15_000,
    300,
  );
  rules.sidebar = { saved: waitRule, removed: true };

  // B04: Stop this turn while a request waits. Nothing answers it any more: it leaves the host's list,
  // the window and the status bar, and a decision that comes too late is refused (section 8.6).
  record.withdrawn = await approvals.hold(() => stopWhileAsked(d, main));

  // Stop (End session), then Resume.
  const stopAt = Date.now();
  await d.post({ type: "stop", host: "local", session: main });
  await d.untilProcess(main, ["ended"], 60_000);
  record.stopMs = Date.now() - stopAt;
  d.standIn("claude", F.steps(d, "resumed"));
  const beforeStop = (await d.detail(main)).episodes.length;
  const resumeAt = Date.now();
  await d.post({ type: "resume", host: "local", session: main });
  await d.untilProcess(main, ["idle", "running", "waiting"], 60_000);
  record.resumeMs = Date.now() - resumeAt;
  // Resume sends "Continue." by itself: its turn first, then the person's own message.
  const beforeResumed = await F.turn(d, main, beforeStop, { ms: 180_000 });
  await d.post({ type: "send", host: "local", session: main, text: F.prompt(d, "resumed") });
  await F.turn(d, main, beforeResumed.episodes.length, { ms: 180_000 });
  record.resumedReply = await F.replyTo(d, main, F.prompt(d, "resumed"), "B03");
  mark("resumed");

  // --------------------------------------------------------------- isolated mode
  d.standIn("claude", F.steps(d, "isolated", texts(d)));
  const iso = await d.startTask({
    tool: "claude-code",
    mode: "isolated",
    prompt: F.prompt(d, "isolated"),
  });
  const isolated = iso.row.session.id;
  approvals.watch(isolated);
  const isoTurn = F.turn(d, isolated, 0, { ms: 240_000 });
  // A second chance for the picture of an edit that the first session was too quick for.
  await b02.catchUntil(isolated, ["edit"], isoTurn);
  const isoDone = await isoTurn;
  await d.select(isolated);
  F.needEdit(d, isoDone, "src/report.js", "B03/claude-isolated.png");
  await d.windowShot("B03/claude-isolated.png");
  record.isolated = await F.steerStopResume(d, isolated, {
    tool: "claude",
    prompts: { wait: "pause", steer: "steer", interrupt: "interrupt", resumed: "resumed" },
    commands: { wait: /setTimeout\(Boolean, 4000\)/, interrupt: /setTimeout\(Boolean, 30000\)/ },
  });
  mark("isolated");

  // ----------------------------------------- B22: commands summarized (sections 4.12, 19)
  d.standIn("claude", F.steps(d, "fixes"));
  const fx = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: F.prompt(d, "fixes"),
    tools: { edit: "allow", bash: "allow", web: "ask" },
  });
  const fixes = await F.turn(d, fx.row.session.id, 0, { ms: 240_000 });
  await d.post({ type: "follow", host: "local", session: fx.row.session.id, enabled: false });
  await d.select(fx.row.session.id);
  // One frame for each, in the timeline as it opens: a command that stands folded under its step is
  // unfolded, and its Show command, as a person does it.
  await d.windowShot("B22/fixes-commands.png", {
    unfold: /cat > data\/summary\.txt/,
    reveal: /^Wrote data\/summary\.txt with a heredoc/,
  });
  await d.windowShot("B22/fixes-commands-2-lines.png", {
    unfold: /set -e npm test/,
    reveal: /^Ran npm test and 1 more/,
  });
  await d.windowShot("B22/fixes-commands-3-assumption.png", {
    unfold: /note --key/,
    reveal: /^Noted assumption: report format/,
  });
  // B22: the agent that ended before all this still stands under Running, with the time since.
  await d.select(hooksSession.id);
  await d.windowShot("B22/fixes-ended.png");
  // The window words a command by its code; `lemon events` and the exports print the summary itself.
  const commands = fixes.events.filter((e) => e.detail.kind === "command");
  const summaries = commands.map((e) => e.summaryCode?.text ?? e.summary);
  const old = commands.filter((e) => e.summaryCode && e.summaryCode.text !== e.summary);
  if (old.length)
    d.defer(
      `B22: ${old.length} of ${commands.length} commands have another sentence in \`lemon events\` and the exports than in the window: ${old.map((e) => `"${e.summary}" for "${e.summaryCode.text}"`).join("; ")}.`,
    );
  const wanted = [
    /^Wrote data\/summary\.txt with a heredoc \(2 lines\)/,
    /^Ran npm test and 1 more/,
    /^Noted assumption: report format = unchanged/,
  ];
  const unseen = wanted.filter((re) => !summaries.some((s) => re.test(s)));
  if (unseen.length)
    d.defer(
      `B22: no command summary matching ${unseen.join(", ")} (summaries: ${summaries.join(" | ")}).`,
    );
  record.summaries = summaries;

  // ----------------------------- B11, B12, B20: a check an agent broke, picked and reverted
  const broken = (record.broken = await brokenSession(d, approvals));
  // B20: the person's session, with the failing and the passing command and their exit codes.
  await d.select(broken.passing.session.id);
  broken.checks.show(true);
  broken.shotAt = Date.now();
  await d.shot("B20/terminal.png", {
    tab: "lemon.session",
    ready: async () => {
      await d.window.painted();
      await sleep(800);
    },
  });
  await vscode.commands.executeCommand("workbench.action.closePanel");
  mark("broken");

  // ----------------------------------------------------- B07 frames and B11 live map
  d.standIn("claude", F.steps(d, "follow", texts(d)));
  let followSession = null;
  const follow = await F.followFrames(d, {
    seconds: FRAMES,
    start: async () => {
      const s = await d.startTask({
        tool: "claude-code",
        mode: "direct",
        prompt: F.prompt(d, "follow"),
      });
      followSession = s.row.session.id;
      approvals.watch(followSession);
      return followSession;
    },
    after: ({ notes }) => followMore(d, followSession, notes),
  });
  // How long the session worked while the frames were taken: an idle one follows nothing.
  await d.untilProcess(followSession, ["idle", "ended"], 240_000);
  const followed = await d.detail(followSession);
  const work = followed.episodes.reduce((a, b) => (a.number < b.number ? a : b));
  follow.workedMs = work?.ended ? work.ended - work.started : null;
  const edits = followed.events.filter((e) => e.detail.kind === "edit");
  follow.edited = edits.map((e) => e.detail.path);
  follow.named = namedFrames(follow.shown, edits);
  d.log(
    `B07: session #${followSession} worked ${follow.workedMs} ms and made ${follow.edited.length} edit(s) in ${new Set(follow.edited).size} file(s)`,
  );
  mark("follow");
  record.live = await liveMap(d, approvals);

  // ------------------------------------------------------------------- B12 Changes
  const episode1 = first.episodes.reduce((a, b) => (a.number < b.number ? a : b));
  await vscode.commands.executeCommand("lemon.openChanges", {
    workspace: ws(),
    scope: { episode: episode1.id },
  });
  await F.panelShot(d, "B12/changes.png", "lemon.changes");
  await vscode.commands.executeCommand("lemon.openChanges", {
    workspace: ws(),
    scope: { session: main },
  });
  await F.panelShot(d, "B12/changes-session.png", "lemon.changes");
  const preview = await F.revertPreview(d, "lemon.revertFile", {
    workspace: ws(),
    session: main,
    path: "data/notes.txt",
  });
  await F.panelShot(d, "B12/changes-revert.png", "lemon.revert");
  const other = path.join(d.plan.workspace, "data", "expenses.json");
  const otherBefore = d.hash(other);
  const reverted = await F.revertApply(d, preview);
  if (reverted.stage !== "applied")
    throw new Missing(`The selective revert of data/notes.txt was ${reverted.stage}.`);
  const undone = await d.until(
    "the event of the revert of data/notes.txt",
    async () =>
      (await d.events()).findLast(
        (e) => e.detail.kind === "revert" && e.summary.includes("data/notes.txt"),
      ),
    10_000,
  );
  const gone = !fs.existsSync(path.join(d.plan.workspace, "data", "notes.txt"));
  const kept = d.hash(other) === otherBefore;
  if (!gone || !kept)
    d.defer(
      `B12: after the revert data/notes.txt is ${gone ? "gone" : "still there"} and data/expenses.json is ${kept ? "untouched" : "changed"}.`,
    );
  // A fresh Changes panel over the reverted edit's episode (two files), after the revert.
  await d.closeTabs("lemon.changes");
  await d.closeTabs("lemon.revert");
  const notesEdit = (await d.detail(main)).events.find(
    (e) => e.detail.kind === "edit" && e.detail.path === "data/notes.txt",
  );
  await vscode.commands.executeCommand("lemon.openChanges", {
    workspace: ws(),
    scope: notesEdit ? { episode: notesEdit.episode } : { session: main },
  });
  await F.panelShot(d, "B12/changes-reverted.png", "lemon.changes");
  const after = await d.detail(main);
  /** The number of the driven session's episode that changed a file first. */
  const changedIn = (file) => {
    const edit = after.events.find((e) => e.detail.kind === "edit" && e.detail.path === file);
    return after.episodes.find((e) => e.id === edit?.episode)?.number ?? "NONE";
  };
  record.changes = {
    episode: episode1.number,
    notes: changedIn("data/notes.txt"),
    expenses: changedIn("data/expenses.json"),
    revert: reverted.stage,
    undone,
    gone,
    kept,
  };

  // -------------------------------------------------------------------- B13 Impact
  // As the file's row in Changes opens it: whose change it is comes along. The comment the next
  // session put on top of the file touches no symbol.
  const fixed = first.events.find(
    (e) => e.detail.kind === "edit" && e.detail.path === "src/ledger.js",
  );
  const ledger = {
    workspace: ws(),
    paths: ["src/ledger.js"],
    ...(fixed?.episode ? { scope: { episode: fixed.episode } } : {}),
  };
  await vscode.commands.executeCommand("lemon.showImpact", ledger);
  const impact = d.mod("changes/index.js").activeImpactPanels();
  const tests = await d.until(
    "the related tests of src/ledger.js",
    () => {
      const active = impact?.activeTests?.();
      return active && active.commands.length > 0 ? active : undefined;
    },
    30_000,
    300,
  );
  // The line VS Code tells of an execution can lack its beginning (section 4.11): what ran, the
  // journal says.
  const testsTerminal = d.l10n("changes.impact.terminalName", {}, { bundle: true });
  const exits = [];
  const ended = vscode.window.onDidEndTerminalShellExecution((e) => {
    if (e.terminal.name === testsTerminal) exits.push(e.exitCode);
  });
  await vscode.commands.executeCommand("lemon.runRelatedTests");
  await d
    .until(
      "the related tests to finish in the terminal",
      () => exits.length >= tests.commands.length,
      120_000,
      300,
    )
    .finally(() => ended.dispose());
  const ran = await d.until(
    "the related tests in the journal",
    async () => (await d.events()).findLast((e) => e.detail.terminal === testsTerminal),
    15_000,
    300,
  );
  if (!tests.commands.includes(ran.detail.command))
    d.defer(
      `B13: the journal has the related tests as "${ran.detail.command}", not as ${tests.commands.join(", ")}.`,
    );
  // The whole tab: the terminal closed and nothing beside it.
  await vscode.commands.executeCommand("workbench.action.closePanel");
  await vscode.commands.executeCommand("lemon.showImpact", ledger);
  await vscode.commands.executeCommand("workbench.action.closeEditorsInOtherGroups");
  const reached = await d.until(
    "the decision about src/ledger.js and the result of its test in Impact",
    () => {
      const state = impact.lastState()?.impact;
      const decision = state?.decisionDetails?.find((x) => x.key === "rounding");
      const test = state?.tests.find((t) => t.path === "test/ledger.test.js");
      return decision && test?.result ? { decision, test, state } : undefined;
    },
    30_000,
    300,
  );
  await d.seeText("the decisions in Impact", [
    reached.decision.value,
    ...reached.state.decisionDetails.map((x) => x.key),
  ]);
  await F.panelShot(d, "B13/impact.png", "lemon.impact");
  // One step closer: what the changed symbol reaches.
  await d.press(d.l10n("impact.level.symbol"));
  const symbol = await d
    .until(
      "Impact on Symbol",
      () => {
        const state = impact.lastState()?.impact;
        return state?.level === "symbol" ? state : undefined;
      },
      15_000,
      200,
    )
    .catch(() => null);
  if (symbol) await F.panelShot(d, "B13/impact-symbol.png", "lemon.impact");
  else d.defer("B13: Symbol was pressed in the Impact tab, and it stayed on File.");
  record.tests = { command: ran.detail.command, exitCode: exits.at(-1), reached, symbol };
  if (exits.at(-1) !== 0) d.defer(`B13: the related tests ended with exit code ${exits.at(-1)}.`);

  // B11: from a box of the map to Changes, Impact and Why.
  await vscode.commands.executeCommand("lemon.openMap", { workspace: ws(), level: "file" });
  await d.lemon.map.receive(ws(), {
    type: "mapSelect",
    host: "local",
    workspace: ws(),
    node: "f:src/ledger.js",
  });
  await d.seeText(
    "the side panel of the box src/ledger.js",
    ["changes", "impact", "why"].map((key) =>
      // The panel sets its headings in capitals.
      d.l10n(`map.panel.${key}`).toUpperCase(),
    ),
    20_000,
  );
  await F.panelShot(d, "B11/box.png", "lemon.mapPanel");

  // ------------------------------------------------- B16: a mass delete and a forced push
  record.risks = await riskSession(d, approvals);

  // ------------------------------------------------------- B19 confidence, B16 risk
  const mainDetail = await d.detail(main);
  // A signal comes with a request, or with what ran without one (Claude Code does not ask for reads).
  const riskKinds = F.riskKinds(mainDetail);
  const wantedRisk = ["network", "secret", "outside-write"].filter((k) => !riskKinds.includes(k));
  if (wantedRisk.length) d.defer(`B16: the risk kinds ${wantedRisk.join(", ")} were not raised.`);
  if (mainDetail.session.usage) F.needTokens(d, mainDetail.session, "B17");
  else d.defer("B17: the driven session has no usage.");

  // ----------------------------------------------------------------- B02 latency
  const latencyFile = path.join(d.plan.out, "B02", "latency.json");
  if (!d.plan.shotsOnly) {
    fs.mkdirSync(path.dirname(latencyFile), { recursive: true });
    const save = d.expect(
      "info",
      /./,
      (args) => args.slice(1).find((a) => typeof a === "string" && /json/i.test(a)),
      "Save as JSON",
    );
    const where = d.expect("save", /./, () => vscode.Uri.file(latencyFile), "B02/latency.json");
    await vscode.commands.executeCommand("lemon.showLatency");
    await Promise.all([save, where]);
    await d.until(
      "B02/latency.json",
      () => fs.existsSync(latencyFile) && fs.statSync(latencyFile).size > 2,
      10_000,
    );
    d.wrote("B02/latency.json");
    await F.latencyTable(d, "B02/latency.json", "B02/latency.md");
  }

  // ------------------------------------------------------------------ Disconnect
  await approvals.stop();
  await answers.stop();
  await F.disconnect(d, connect);
  F.checkConnect(d, connect, "B09");

  // B12 and B19 (sections 13 and 18): every change stored by a command names the command that wrote
  // the file (the sed for data/expenses.json, the heredoc for data/notes.txt), never a declined or a
  // later one. Checked over every session of the scenario, once all of them are done.
  const byCommand = vias(
    await d.events(),
    (await d.sessions()).map((s) => path.join(d.plan.workspace, s.tree || ".")),
  );
  for (const problem of byCommand.problems)
    d.defer(`B12, B19 (sections 13 and 18, By command): ${problem}.`);

  // ------------------------------------------------------------------ the files
  const hooksDetail = await d.detail(hooksSession.id);
  const resumedDetail = await d.detail(main);
  const isoDetail = await d.detail(isolated);
  const directExport = await F.exportSession(d, main);
  const isoExport = await F.exportSession(d, isolated);
  d.writeJson("B03/claude-direct-export.json", directExport);
  d.writeJson("B03/claude-isolated-export.json", isoExport);
  const log = approvals.log.filter((a) => a.session === main);
  const ruleDecided = mainDetail.approvals.filter((a) => a.decidedBy === "rule");
  const always = log.find((a) => a.decision === "allowAlways");
  if (!always || always.state !== "approved")
    d.defer("B04: Always allow did not approve the request.");
  if (!ruleDecided.some((a) => a.detail.command === "npm test"))
    d.defer("B04: the next npm test was not answered by the rule.");
  const denied = log.filter((a) => a.decision === "deny");
  if (denied.length === 0) d.defer("B04: no request was denied with a reason.");
  const declined = mainDetail.events.filter(
    (e) => e.detail.kind === "command" && e.detail.declined,
  );

  writeB03(d, {
    record,
    T,
    main,
    isolated,
    mainDetail: resumedDetail,
    isoDetail,
    interruptedEpisode,
    first,
    second,
  });
  d.rules = record.rules;
  d.record = record;
  F.writeSteps(d, "B08/claude.md", {
    title: "Claude Code: the steps of one session, each with its provenance and source",
    detail: resumedDetail,
    picture: "claude.png",
    exported: "../B03/claude-direct-export.json",
  });
  writeB13(d, record);
  writeB16(d, { record, mainDetail, hooksDetail });
  b02.write("B02/claude.md", [
    F.section("The list with a running, a done and an ended session", [
      "What each row of the list said (its lines are divided by |):",
      "",
      ...record.live.list.map((row) => `- ${row}`),
      "",
      "![The session list](claude-sessions.png)",
    ]),
  ]);
  endings.dispose();
  record.typed = [];
  for (const session of (await d.sessions()).filter((s) => s.origin === "person"))
    for (const event of (await d.detail(session.id)).events)
      if (["command", "revert"].includes(event.detail.kind)) record.typed.push({ session, event });
  record.typed.sort((a, b) => a.event.at - b.event.at || a.event.id - b.event.id);
  writeB20(d, record);
  writeB04(d, {
    log,
    ruleRow: record.rules.saved,
    ruleDecided,
    status,
    absent,
    declined,
    mainDetail,
  });
  record.tools = await F.listedTools(d);
  writeB09(d, {
    connect,
    hooksDetail,
    mainDetail: resumedDetail,
    answers: answers.log,
    longAnswer: record.longAnswer,
  });
  writeB07(d, { follow, record });
  writeB12(d, { record, main, byCommand });
  writeB19(d, { record, byCommand });
  writeB21(d, { commit, mainDetail: resumedDetail });
  writeB24(d, { hooksDetail, mainDetail: resumedDetail, record, endedRow });
  await composeFixes(d);
  void second;
  void hooksEnded;
};

/** B22/fixes.png: every B22/fixes-*.png of the out folder side by side, two per row. */
async function composeFixes(d) {
  const folder = path.join(d.plan.out, "B22");
  if (!fs.existsSync(folder)) return;
  const parts = fs
    .readdirSync(folder)
    .filter((f) => /^fixes-.+\.png$/.test(f))
    .sort();
  if (parts.length === 0) return;
  await exec("montage", [
    ...parts.map((p) => path.join(folder, p)),
    "-tile",
    "2x",
    "-geometry",
    "800x500+4+4",
    "-background",
    "#1e1e1e",
    path.join(folder, "fixes.png"),
  ]);
  d.wrote("B22/fixes.png");
}
exports.composeFixes = composeFixes;
exports.listing = listing;

function sessionTable(detail) {
  return F.table(
    detail.episodes
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((e) => [
        e.number,
        e.title.slice(0, 80),
        e.via ?? "",
        e.state,
        e.counts.edits,
        e.counts.commands,
        e.ended ? ms(e.ended - e.started) : "",
      ]),
    ["Episode", "Instruction", "Via", "State", "Edits", "Commands", "Took"],
  );
}

/**
 * B19: the Changes tab over the scenario's time window while it holds one change of each level;
 * fails naming a confidence level no change has.
 */
async function confidenceShots(d, { since, readme }) {
  const ws = d.wsId;
  const events = await d.events();
  const edits = events.filter((e) => e.detail.kind === "edit");
  const byLevel = {};
  for (const e of edits)
    if (e.confidence?.level) (byLevel[e.confidence.level] ??= []).push(e.detail.path);
  const blame = await d.rpc("journal.blame", {
    workspace: ws,
    tree: "",
    path: "README.md",
    text: fs.readFileSync(readme, "utf8"),
  });
  const unattributed = blame.ranges.some((r) => r.unattributed === true);
  const missing = ["exact", "likely", "command"].filter((l) => !byLevel[l]);
  if (!unattributed) missing.push("unattributed (the node -e change of README.md)");
  if (missing.length) d.defer(`B19: no change with confidence ${missing.join(", ")}.`);
  await d.closeTabs("lemon.changes");
  await vscode.commands.executeCommand("lemon.openChanges", { workspace: ws, scope: { since } });
  await F.panelShot(d, "B19/confidence.png", "lemon.changes");
  const lenses = await codeLensShot(d);
  return { byLevel, unattributed: "README.md", lenses };
}

/** B19 in the editor: the same four files side by side, each with LEMON's CodeLens row. */
async function codeLensShot(d) {
  const files = ["src/budget.js", "src/categories.js", "data/categories.txt", "README.md"];
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("vscode.setEditorLayout", {
    orientation: 0,
    groups: [{ groups: [{}, {}] }, { groups: [{}, {}] }],
  });
  const lenses = {};
  for (const [i, file] of files.entries()) {
    const uri = vscode.Uri.file(path.join(d.plan.workspace, file));
    const editor = await vscode.window.showTextDocument(uri, { viewColumn: i + 1, preview: false });
    lenses[file] = await d.until(
      `the CodeLens of ${file}`,
      async () => {
        const all = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", uri, 50);
        const titles = (all ?? []).map((l) => l.command?.title).filter(Boolean);
        return titles.length ? { titles, line: all[0].range.start.line } : undefined;
      },
      20_000,
      400,
    );
    editor.revealRange(
      new vscode.Range(lenses[file].line, 0, lenses[file].line, 0),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport,
    );
    // VS Code draws the row a moment after it has the lens, and not in an editor left before that.
    await sleep(1500);
  }
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  await d.shot("B19/confidence-codelens.png", { ready: () => sleep(2500) });
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("workbench.action.editorLayoutSingle");
  await vscode.commands.executeCommand("workbench.view.explorer");
  return lenses;
}

function writeB03(d, { record, T, main, isolated, mainDetail, isoDetail, interruptedEpisode }) {
  const md = [
    F.head(d, "Claude Code driven from the composer", "B03 (section 7.10)"),
    F.section("What was done", [
      "In a throwaway repository (the template copy), from the session window's composer:",
      "",
      `1. Started a Claude Code session in direct mode (New task, This folder, Start) with the scenario's main prompt: session #${main}, started in ${ms(record.startMs)}.`,
      `2. Steered it once mid-turn (Send while the turn ran, right after its edit of src/ledger.js): ${record.steer.words}`,
      `3. Paused it during a tool call (Pause during \`${WAIT.short}\`): paused ${ms(record.pauseMs)} later, after the call's result; Continue sent the next message as a new turn.`,
      `4. Interrupted it during \`${WAIT.long}\` (Stop this turn): episode ${interruptedEpisode?.number} ended ${interruptedEpisode?.state} ${ms(record.interruptMs)} after the click.`,
      `5. Ended it (End session, ${ms(record.stopMs)}) and resumed it (Resume, ${ms(record.resumeMs)}), then sent the next message in the same session: ${record.resumedReply}.`,
      `6. Started a second Claude Code session in isolated mode (New task, Isolated Run, Start): session #${isolated}, in its own worktree. Then the same there: ${record.isolated.words}`,
      `7. Billing of both, as the window names it: ${[mainDetail, isoDetail].map((x) => `#${x.session.id} ${x.session.usage?.billing ?? "none"}`).join(", ")}.`,
    ]),
    F.section("Screenshots", [
      "![The direct session](claude-direct.png)",
      "",
      "![The isolated session](claude-isolated.png)",
    ]),
    F.section("Direct session: episodes", sessionTable(mainDetail)),
    F.section("Direct session: steps", F.stepLines(mainDetail)),
    F.section("Isolated session", [
      `Run: ${isoDetail.session.run ?? "none"}; tree \`${isoDetail.session.tree || "."}\`; branch ${isoDetail.session.branch ?? "none"}.`,
      "",
      sessionTable(isoDetail),
    ]),
    F.section("Session exports", [
      "Written by `lemon sessions export <session> --workspace .` (section 21.1):",
      "",
      F.exportsTable(d, [
        ["claude-direct-export.json", "B03/claude-direct-export.json"],
        ["claude-isolated-export.json", "B03/claude-isolated-export.json"],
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
  d.writeText("B03/claude-driven.md", md);
}

function writeB04(d, { log, ruleRow, ruleDecided, status, absent, declined, mainDetail }) {
  const md = [
    F.head(d, "Claude Code approvals", "B04"),
    F.section(
      "Decisions made in the window's approval card",
      F.table(
        log.map((a) => [
          a.approval,
          `\`${String(a.what).replace(/\n/g, " ⏎ ")}\``,
          a.risk.join(", ") || "none",
          a.decision,
          a.reason ?? "",
          a.state,
          F.waited(a.waitedMs),
        ]),
        ["Approval", "Request", "Risk", "Decision", "Reason", "Result", "Answered after"],
      ),
    ),
    F.section("Decisions made in the notification", [
      "A person works in a file, so the session window is not in front when the request comes:",
      "",
      F.table(
        [...d.record.notified, ...d.record.risks.decided].map((a) => [
          a.approval,
          `#${a.session}`,
          a.notice,
          a.buttons.join(" / "),
          a.count ?? "",
          a.decision,
          a.decidedBy ? `${a.state}, by ${a.decidedBy}` : a.state,
        ]),
        [
          "Approval",
          "Session",
          "The notification",
          "Its buttons",
          "Status bar",
          "Pressed",
          "Result",
        ],
      ),
      "",
      "![The notification of a request, and the count in the status bar](claude-notification.png)",
      "",
      "![Always allow… from the notification: the form of the rule on the card](claude-always.png)",
    ]),
    F.section("Stop this turn while a request waits", [
      `The request ${d.record.withdrawn.approval} (\`${WAIT.long}\`) waited: its card had ${d.record.withdrawn.card.join(" and ")}, approval.list had ${d.record.withdrawn.listed} pending request of the session, the status bar said "${d.record.withdrawn.shown}" (claude-request.png). Stop this turn was pressed without an answer. Then the request was ${d.record.withdrawn.state}, approval.list had none, the window had no card and the status bar said "${d.record.withdrawn.shownAfter}". A decision that came too late was refused: "${d.record.withdrawn.late}"`,
      "",
      `Ten seconds later the journal has the command as event #${d.record.withdrawn.command?.id ?? "NONE"}: "${d.record.withdrawn.command?.summary ?? ""}" (declined: ${d.record.withdrawn.command?.declined ?? "NOT TOLD"}). Episode ${d.record.withdrawn.episode?.number ?? "NONE"} counts ${d.record.withdrawn.episode?.failures ?? "NO"} failure(s).`,
      "",
      "![The waiting request: its card and the status bar's count](claude-request.png)",
      "",
      "![The command of the stopped turn, which did not run](claude-stopped.png)",
    ]),
    F.section("Always allow", [
      `The card's Always allow saved the rule \`${JSON.stringify(ruleRow.match)}\` for ${ruleRow.agent}, every session (rule ${ruleRow.id}), which the window's APPROVAL RULES list shows.`,
      "",
      "Requests of the session that a rule answered, without a card, each with its rule:",
      "",
      ...ruleDecided.map((a) => {
        const said = mainDetail.events.find(
          (e) => e.detail.kind === "approval" && e.detail.approval === a.id,
        );
        const rule = a.rule === ruleRow.id ? "this rule" : "another rule";
        return `- ${a.id}: ${a.detail.command ? `\`${a.detail.command}\`` : (a.title.text ?? a.title)}, ${a.state} by ${rule} (${a.rule}; the timeline: "${said?.summary ?? "NOTHING"}")`;
      }),
    ]),
    F.section("Editing and removing the rule from the window", [
      "In the window's APPROVAL RULES list (the start screen, chosen while sessions ran):",
      "",
      "![The new rule in the window's list](claude-rules.png)",
      "",
      `The rule ${d.rules.saved.id} was edited there (saveRule): its command prefix became \`${d.rules.edited.match.commandPrefix.join(" ")}\`, which \`approval.rules\` on the host then returned. It was then removed there (removeRule), and \`approval.rules\` no longer held it.`,
      "",
      ...(d.rules.listStale
        ? [
            "Finding: 5 s after the edit, the window's list still showed the rule as it was before; the window reloads the rules only when the workspace's journal sequence changes, and saving a rule did not change it.",
            "",
          ]
        : ["![The edited rule in the window's list](claude-rules-edited.png)", ""]),
      `In the sidebar's APPROVALS view: the Always allow rule \`${WAIT.rule}\` (made on the card of \`${WAIT.short}\`; the next, \`${WAIT.long}\`, was decided by ${d.record.longWait?.decidedBy ?? "?"} ${d.record.longWait?.rule ?? ""}) was edited with LEMON: Edit Rule to \`${d.rules.sidebarEdited.match.commandPrefix.join(" ")}\` (on the host), then removed with LEMON: Remove Rule (gone on the host).`,
      "",
      "![The sidebar's APPROVALS view after the edit](claude-rules-sidebar.png)",
      "",
    ]),
    F.section("The denied actions had no effect", [
      "Commands the agent reported as declined:",
      "",
      ...declined.map((e) => `- #${e.id} \`${e.detail.command}\`: ${e.summary}`),
      "",
      "The reason of each denial, as the agent's own transcript has it:",
      "",
      ...log
        .filter((a) => a.reason)
        .map((a) => {
          const heard = F.agentHeard(d, mainDetail.session, a.reason);
          if (d.real && !heard)
            d.defer(`B04: the agent's transcript does not hold the reason "${a.reason}".`);
          return `- \`${a.what}\`: ${heard ? `"${heard}"` : "a stand-in keeps no transcript"}`;
        }),
      "",
      "`git status --porcelain=v1 --untracked-files=all` before the session:",
      "",
      F.fence("text", d.record.before.status || "(clean)"),
      "",
      "Right after the turn:",
      "",
      F.fence("text", status || "(clean)"),
      "",
      ...Object.entries(absent).map(
        ([p, gone]) =>
          `- \`${p}\`: ${gone ? "does not exist (the denied command did not run)" : "EXISTS"}`,
      ),
      "",
      `Files listed before the session: ${d.record.before.files.length}, after the turn: ${d.record.after.files.length}; new: ${
        d.record.after.files
          .filter((f) => !d.record.before.files.includes(f))
          .map((f) => "`" + f + "`")
          .join(", ") || "none"
      }; gone: ${d.record.before.files.filter((f) => !d.record.after.files.includes(f)).join(", ") || "none"}.`,
      "",
      "The status lists the files the allowed steps changed (src/ledger.js, data/expenses.json, data/notes.txt and src/budget.js and README.md from before the session); none of the denied commands' targets is there.",
    ]),
    F.section("Timeline of the session", F.eventLines(mainDetail, 60)),
  ].join("\n");
  if (Object.values(absent).some((gone) => !gone)) d.defer("B04: a denied action had an effect.");
  d.writeText("B04/claude.md", md);
}

function writeB13(d, record) {
  const t = record.tests;
  const { state } = t.reached;
  /** What the tab lists for a start: the files, tests, decisions and changes of the host's answer. */
  const lists = (x) => [
    `- Reached (${x.files.length} files): ${x.files.map((f) => `\`${f.path}\` (${f.distance})`).join(", ") || "none"}.`,
    `- Tests that cover it (${x.tests.length}): ${x.tests.map((f) => `\`${f.path}\``).join(", ") || "none"}.`,
    `- Decisions on the way (${x.decisions.length}): ${(x.decisionDetails ?? []).map((w) => `${w.key} = ${w.value} (${w.status}, by ${w.actor}${w.episode ? ` in episode #${w.episode}` : ""})`).join("; ") || "none"}.`,
    `- What changed it: ${(x.changedBy ?? []).map((b) => `episode #${b.number} (${b.actor})`).join(", ") || "nothing"}.`,
  ];
  d.writeText(
    "B13/impact.md",
    [
      F.head(d, "Impact of a real change", "B13 (section 12.9)"),
      F.section(`What the Impact tab showed for ${state.start.path}`, [
        ...lists(state),
        "",
        `Run related tests typed \`${t.command}\` in the terminal; it ended with exit code ${t.exitCode}, and the tab then showed the result of \`${t.reached.test.path}\`: "${t.reached.test.result.text}".`,
        "",
        "![The Impact tab after the related tests ran](impact.png)",
      ]),
      F.section(
        "On Symbol",
        !t.symbol
          ? ["The tab stayed on File: no picture."]
          : [
              `The person pressed Symbol. The tab started from ${t.symbol.start.symbol ? `\`${t.symbol.start.symbol}\` in ` : ""}\`${t.symbol.start.path}\`:`,
              "",
              ...lists(t.symbol),
              "",
              "![The Impact tab on Symbol](impact-symbol.png)",
            ],
      ),
    ].join("\n"),
  );
}

/** The five kinds of B16, as its words name them. */
const RISKS = {
  "outside-write": "a write outside the repository",
  "mass-delete": "20 or more files deleted at once",
  network: "a network command",
  secret: "a file of secrets",
  force: "a forced push",
};

function writeB16(d, { record, mainDetail, hooksDetail }) {
  const { decided } = record.risks;
  const how = (detail) => (detail.session.origin === "driven" ? "driven by LEMON" : "by hooks");
  const signals = [hooksDetail, record.risks.detail, mainDetail].flatMap((detail) => {
    const who = `#${detail.session.id}, ${how(detail)}`;
    return [
      ...detail.approvals.flatMap((a) =>
        a.risk.map((r) => ({
          who,
          kind: r.kind,
          severity: r.severity,
          what: F.commandOf(a) || a.kind,
          ended: `asked first, ${a.state}`,
          told: decided.find((x) => x.approval === a.id)?.notice,
        })),
      ),
      ...detail.events
        .filter((e) => e.detail.kind === "risk" && !e.detail.signal.approval)
        .map(({ detail: { signal } }) => ({
          who,
          kind: signal.kind,
          severity: signal.severity,
          what: signal.command ?? signal.path ?? "",
          ended: "seen as it ran",
          told: detail === hooksDetail && signal.kind === "secret" ? record.hookRisk : null,
        })),
    ];
  });
  const row = (s) => [
    s.kind,
    s.severity,
    `\`${s.what}\``,
    s.who,
    s.told ? `a notification: "${s.told}"` : "in the window, which was in front",
    s.ended,
  ];
  const columns = ["Kind", "Severity", "Command", "Session", "Told by", "How it ended"];
  // One command can raise two kinds (a forced push is a network command too): each kind shows a
  // command of its own where it has one, and one that was told by a notification before others.
  const ofKind = (kind) => signals.filter((s) => s.kind === kind);
  const own = new Map();
  for (const kind of Object.keys(RISKS).sort((a, b) => ofKind(a).length - ofKind(b).length)) {
    if (ofKind(kind).length === 0) d.defer(`B16: no signal of ${RISKS[kind]} (${kind}).`);
    const free = ofKind(kind).filter((s) => ![...own.values()].some((o) => o.what === s.what));
    own.set(
      kind,
      free.find((s) => s.told) ??
        free[0] ??
        ofKind(kind)[0] ?? { kind, what: "", who: "NOT RAISED" },
    );
  }
  const first = Object.keys(RISKS).map((kind) => own.get(kind));
  if (!first.some((s) => s.who.endsWith("by hooks")))
    d.defer("B16: no signal of a session recorded by hooks.");
  const twice = decided.filter((x) => x.all.length !== 1);
  for (const x of twice)
    d.defer(`B16: ${x.all.length} notifications for ${x.what}: ${x.all.join(" / ")}.`);
  d.writeText(
    "B16/risk.md",
    [
      F.head(d, "Risk signals of three sessions", "B16 (section 16)"),
      F.section("One signal of each kind", [
        F.table(
          first.map((s) => [RISKS[s.kind], ...row(s)]),
          ["B16 names", ...columns],
        ),
        "",
        `Notifications on the screen for each command that asked while a file stood in front of the session window: ${decided.map((x) => `${x.all.length} for \`${x.what}\``).join(", ")}.`,
      ]),
      F.section("Every signal", F.table(signals.map(row), columns)),
      F.section("The session in the terminal", [
        `Session #${hooksDetail.session.id} was typed in the VS Code terminal and recorded by its hooks. It read ${SECRET}, which nobody had to allow: "${record.hookRisk ?? "NO NOTIFICATION"}".`,
        "",
        "![The notification of the file of secrets](risk-hook.png)",
      ]),
      F.section("The delete and the forced push", [
        `data/receipts held ${d.scenario.receipts} committed files, by turns with text, binary and empty. \`rm -r data/receipts\` was announced before it ran ("${decided[0].notice}") and approved in the notification; every file is gone: ${record.risks.deleted}. \`git push --force origin main\` ("${decided[1].notice}") was denied there; the repository has no remote.`,
        "",
        "![The notification of the delete](risk-notification.png)",
        "",
        "![The session's RISK region after both](risk-delete.png)",
        "",
        "![The first session: network, secret, a write outside the repository](risk.png)",
      ]),
    ].join("\n"),
  );
}

function writeB20(d, record) {
  const { failing, passing, shotAt } = record.broken;
  const commands = record.typed.filter(({ event }) => event.detail.kind === "command");
  const testsTerminal = d.l10n("changes.impact.terminalName", {}, { bundle: true });
  // The commands of a terminal end one after the other, there and in the journal.
  const ends = new Map();
  for (const name of new Set([
    ...record.ended.map((e) => e.terminal),
    ...commands.map(({ event }) => event.detail.terminal),
  ])) {
    const there = record.ended.filter((e) => e.terminal === name);
    const here = commands.filter(({ event }) => event.detail.terminal === name);
    if (there.length !== here.length)
      d.defer(
        `B20: the terminal "${name}" ended ${there.length} command(s), the journal has ${here.length}.`,
      );
    else here.forEach(({ event }, i) => ends.set(event.id, there[i].exitCode));
  }
  for (const { event } of commands)
    if (ends.has(event.id) && ends.get(event.id) !== event.detail.exitCode)
      d.defer(
        `B20: ${event.summary} ended with ${ends.get(event.id)} in the terminal, with ${event.detail.exitCode} in the journal.`,
      );
  const reverts = record.typed.filter(
    ({ event }) =>
      event.detail.kind === "revert" &&
      event.at >= failing.event.at &&
      event.at <= passing.event.at,
  );
  const later = commands.filter(({ event }) => event.at > shotAt);
  const cut = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
  const name = fs.existsSync("/etc/os-release")
    ? /PRETTY_NAME="?([^"\n]+)/.exec(fs.readFileSync("/etc/os-release", "utf8"))?.[1]
    : null;
  const shell = vscode.env.shell;
  d.writeText(
    "B20/terminal.md",
    [
      F.head(d, "Commands a person typed in the VS Code terminal", "B20 (section 4.11)"),
      F.section("Where", [
        `- System: ${name ?? os.type()}, ${os.type()} ${os.release()} ${os.arch()}.`,
        `- Shell: ${shell}, with VS Code ${vscode.version}'s shell integration.`,
      ]),
      F.section(
        "The commands, as the terminal ended them and as the journal has them",
        F.table(
          commands.map(({ session, event }) => [
            `\`${cut(oneLine(event.detail.command), 160)}\``,
            event.detail.terminal,
            ends.has(event.id) ? ends.get(event.id) : "not told",
            event.detail.exitCode,
            `#${event.id} ${cut(event.summary, 60)}`,
            `#${session.id} (${session.origin})`,
          ]),
          [
            "Command",
            "Terminal",
            "Exit code in the terminal",
            "Exit code in the journal",
            "Event",
            "Session",
          ],
        ),
      ),
      "",
      ...(commands.some(({ event }) => event.detail.terminal === testsTerminal)
        ? [
            `The person typed each of them, except in the terminal "${testsTerminal}": there LEMON types the tests the person starts with Run related tests (B13/impact.md).`,
            "",
          ]
        : []),
      `Between #${failing.event.id} and #${passing.event.id} the journal has ${reverts.length ? `the person's ${reverts.map(({ event }) => `#${event.id} "${event.summary}"`).join(", ")} (B12/changes-selection.png)` : "NO REVERT"}.`,
      "",
      `The picture is of the moment after #${commands.filter((c) => !later.includes(c)).at(-1)?.event.id ?? "NONE"}${later.length ? `; ${later.map(({ event }) => `#${event.id}`).join(", ")} ran later` : ""}.`,
      "",
      "![The person's session and the terminal](terminal.png)",
    ].join("\n"),
  );
}

function mcpRows(detail) {
  const rows = [];
  for (const s of detail.steps.filter((x) => x.source === "report_step"))
    rows.push(["report_step", s.kind, s.text.slice(0, 100), "step " + s.id]);
  for (const q of detail.questions)
    rows.push([
      "ask_decision",
      q.question,
      `${q.state}: ${q.answer ?? ""}`,
      q.decision ? "decision " + q.decision : "",
    ]);
  for (const e of detail.events.filter((x) => x.detail.kind === "decision"))
    rows.push(["note", e.summary, e.detail.action, "decision " + e.detail.decision]);
  return rows;
}

function writeB09(d, { connect, hooksDetail, mainDetail, answers, longAnswer }) {
  const tools = d.record.tools;
  const md = [
    F.head(d, "Claude Code: MCP through Connect", "B09"),
    F.section("Connect and Disconnect", [
      `LEMON: Connect Claude Code (\`lemon.connectClaudeCode\` from the palette) took ${ms(connect.connectMs)}; Disconnect took ${ms(connect.disconnectMs)}. SHA-256 of every file they write (section 4.14), \`absent\` when the file did not exist:`,
      "",
      F.hashTable(d, connect),
    ]),
    F.section(
      `MCP calls of the interactive session #${hooksDetail.session.id} (recorded through Connect)`,
      F.table(mcpRows(hooksDetail), ["Tool", "What", "Result", "Journal"]),
    ),
    F.section(
      `MCP calls of the driven session #${mainDetail.session.id}`,
      F.table(mcpRows(mainDetail), ["Tool", "What", "Result", "Journal"]),
    ),
    F.section(
      "Questions answered in the window",
      F.table(
        answers.map((a) => [
          a.question,
          a.text,
          a.options.join(" / "),
          a.answer && a.answer.length > 120 ? a.answer.slice(0, 117) + "…" : a.answer,
          a.state,
          a.decision ?? "",
          F.waited(a.waitedMs),
        ]),
        ["Question", "Text", "Options", "Answer", "State", "Decision", "Answered in"],
      ),
    ),
    F.section(
      "What the agent did after each answer",
      F.table(
        [...F.afterAnswers(hooksDetail), ...F.afterAnswers(mainDetail)],
        ["Question", "Answer", "The agent's next message or edit"],
      ),
    ),
    F.section("The tools the server lists (tools/list of `lemon-host mcp`)", [
      `${tools.length}: ${tools.map((t) => "`" + t + "`").join(", ")}.`,
    ]),
    F.section("A typed answer longer than 500 characters", [
      `The driven session's question ${longAnswer.question} was answered with the scenario's ${longAnswer.length}-character text typed in the card; the host stored it whole (question.answer equals the text) and made decision ${longAnswer.decision ?? "none"} from it.`,
    ]),
  ].join("\n");
  d.writeText("B09/claude-code.md", md);
  if (!answers.some((a) => a.session === hooksDetail.session.id && a.state === "answered"))
    d.defer(
      "B09: the ask_decision of the session recorded through Connect was not answered in the window (no lemon MCP server registered for it).",
    );
}

/** The changes stored by a command, the command each names and the command that wrote the file. */
function viaSection(found) {
  const failed = found.rows.filter((r) => r.ok === false).length;
  const unknown = found.rows.filter((r) => r.ok === null).length;
  const command = (e) =>
    `#${e.id} \`${oneLine(e.detail.command)}\`${e.detail.declined === true ? " (declined)" : ""}`;
  return F.section("Changes stored by a command (sections 13 and 18, By command)", [
    'Each change LEMON saw after a command names that command (detail.via; the Changes tab shows it as "by <command>" with the By command confidence). The command that wrote the file is the last command of the same session before the change that ran (was not declined) and names the file\'s path, or else a folder above it. A declined command wrote nothing, and a command that started after it did not make the change.',
    "",
    found.rows.length === 0
      ? "No change was stored by a command."
      : failed
        ? `FAILED: ${failed} of ${found.rows.length} change(s) name a command that did not write the file.`
        : `Each of the ${found.rows.length} change(s) names the command that wrote the file${unknown ? ` (${unknown} cannot be told: no command that ran names the file or its folder)` : ""}.`,
    "",
    F.table(
      // The files one command changed the same way stand in one row.
      [
        ...Map.groupBy(found.rows, (r) =>
          [r.session, r.via?.id, r.writer?.id, r.ok, r.ok === true ? "" : r.reason].join(" "),
        ).values(),
      ].map(([r, ...same]) => [
        `#${r.change.id} ${r.change.summary.slice(0, 90)}${same.length ? `, and ${same.length} more up to #${same.at(-1).change.id} ${same.at(-1).path}` : ""}`,
        `#${r.session}`,
        r.via ? command(r.via) : `#${r.change.detail.via} (no command)`,
        r.writer ? command(r.writer) : "none found",
        r.ok === true
          ? "names it"
          : r.ok === false
            ? `FAILED: ${r.reason}`
            : `cannot be told: ${r.reason}`,
      ]),
      ["Change", "Session", "Stored by (via)", "The command that wrote the file", "Result"],
    ),
  ]);
}

function writeB12(d, { record, main, byCommand }) {
  const c = record.changes ?? {};
  const b = record.broken;
  const md = [
    F.head(d, "Changes of the claude scenario", "B12 (section 13)"),
    F.section("What was done", [
      `1. The Changes tab on episode #${c.episode} of the driven session #${main} (its first turn): changes.png.`,
      `2. The Changes tab on the whole session #${main}: changes-session.png.`,
      "3. Revert file on data/notes.txt of that session: the preview, changes-revert.png.",
      `4. Revert pressed (${c.revert}): data/notes.txt, the file the agent made in episode #${c.notes}, is gone from the folder (${c.gone}), data/expenses.json, changed in episode #${c.expenses}, is untouched (${c.kept}), and the journal has the person's "${c.undone?.summary}" (event #${c.undone?.id}). A fresh Changes tab on episode #${c.notes} still lists what the agent did in it: changes-reverted.png.`,
      `5. Session #${b.session} edited ${b.edited.join(" and ")}, and then ${b.failed ? `\`${b.failed.detail.command}\` failed (event #${b.failed.id})` : "NO CHECK FAILED"}. In the Changes tab on its episode #${b.episode} README.md was unticked: "${b.said[0]}", "${b.said[1]}" (changes-selection.png). Revert 1 file… put src/money.js back (${b.back}) and left README.md as the agent wrote it (${b.untouched}); \`${b.passing.event.detail.command}\` typed by the person then ended with exit code ${b.passing.event.detail.exitCode} (event #${b.passing.event.id}, B20/terminal.md).`,
      "6. The Changes tab on a Run: changes-run.png (scenario run, B05/run.md).",
    ]),
    F.section("Screenshots", [
      `![The Changes tab on episode #${c.episode}](changes.png)`,
      "",
      `![The Changes tab on session #${main}](changes-session.png)`,
      "",
      "![The revert preview of data/notes.txt](changes-revert.png)",
      "",
      `![The Changes tab on episode #${c.notes} after the revert](changes-reverted.png)`,
      "",
      `![Episode #${b.episode}: one of its files picked, its check failed](changes-selection.png)`,
    ]),
    viaSection(byCommand),
  ].join("\n");
  d.writeText("B12/claude.md", md);
}

function writeB19(d, { record, byCommand }) {
  const levels = record.confidence?.byLevel ?? {};
  const md = [
    F.head(d, "Attribution confidence in the claude scenario", "B19 (section 18)"),
    F.section("What was shown", [
      "The Changes tab over the scenario's time window, taken after the interactive session ended and before the driven session started (confidence.png). The journal then held a change of each level:",
      "",
      ...["exact", "likely", "command"].map(
        (l) =>
          `- ${l}: ${[...new Set(levels[l] ?? [])].map((p) => "`" + p + "`").join(", ") || "none"}`,
      ),
      `- unattributed: \`${record.confidence?.unattributed ?? "none"}\` (journal.blame, the node -e writer outside every session)`,
      "",
      "![The Changes tab with a change of each level](confidence.png)",
      "",
      "The same in the editor, in the CodeLens row over the lines:",
      "",
      ...Object.entries(record.confidence.lenses).map(
        ([file, l]) => `- \`${file}\`, line ${l.line + 1}: ${l.titles.join(" | ")}`,
      ),
      "",
      "![The CodeLens rows of the four files](confidence-codelens.png)",
      "",
      "The table below covers every change stored by a command in the whole scenario, checked at its end.",
    ]),
    viaSection(byCommand),
  ].join("\n");
  d.writeText("B19/claude.md", md);
}

/**
 * B07: of the frames, one with a file the agent only read, and one with the lines of an edit marked:
 * the same file stands in the frame before and after it, so no other one was just opening.
 */
function namedFrames(shown, edits) {
  const steady = shown.filter(
    (s, i) => shown[i - 1]?.file === s.file && shown[i + 1]?.file === s.file,
  );
  return {
    read: steady.find((s) => !edits.some((e) => e.detail.path === s.file && e.at <= s.at)) ?? null,
    edited:
      steady.find((s) =>
        edits.some((e) => e.detail.path === s.file && s.at - e.at > 1000 && s.at - e.at < 8000),
      ) ?? null,
  };
}

function writeB07(d, { follow, record }) {
  const { read, edited } = follow.named;
  if (!read) d.defer("B07: no frame shows a file that the agent had only read.");
  if (!edited) d.defer("B07: no frame shows a file with the lines of an edit marked.");
  const named = (s, words) =>
    s
      ? [
          `${path.basename(s.rel)}: \`${s.file}\`, ${words}.`,
          "",
          `![${s.file}](frames/${path.basename(s.rel)})`,
          "",
        ]
      : [];
  const md = [
    F.head(d, "Following files without stealing focus", "B07 (section 6.8)"),
    F.section("What was done", [
      `A driven Claude Code session (#${follow.session}) made ${follow.edited.length} edits in ${[...new Set(follow.edited)].map((p) => "`" + p + "`").join(", ")} while the person typed into an untitled editor left of the session window. It worked for ${ms(follow.workedMs ?? 0)}. ${follow.frames} frames were saved in ${follow.seconds} s, one per second (the longest time from one to the next: ${ms(follow.longestGap)}), in [frames/](frames/).`,
      "",
      `Files the follow mode opened in the group right of the session window: ${follow.opened.map((p) => "`" + p + "`").join(", ")}.`,
    ]),
    F.section("A file the agent only read, and one it edited", [
      ...named(read, "which the agent had read and not edited"),
      ...named(
        edited,
        "a few seconds after an edit of it: the changed lines are marked, with Why, Diff and Revert above them",
      ),
    ]),
    F.section(
      "Focus checks after each burst of typing",
      F.table(
        follow.checks.map((c) => [
          ms(c.at),
          c.focused ? "yes" : "NO",
          c.holds ? "yes" : "NO",
          c.cursor ? "yes" : "NO",
        ]),
        [
          "At",
          "The person's editor had the focus",
          "It held exactly what was typed",
          "Its cursor stood behind the last letter",
        ],
      ),
    ),
    F.section("Follow off, high contrast, Korean and the diff", [
      `- Follow off: the agent edited src/index.js; opened beside the window: ${follow.more.off.join(", ") || "nothing"} (follow-off.png).`,
      "- Follow on again in Default High Contrast: src/categories.js with its changed line marked (high-contrast.png).",
      "- In Korean: src/ledger.js (korean.png).",
      `- The diff of the followed edit: "${follow.more.diff}" (diff.png).`,
      `- The person's cursor stayed at the end of their text: ${Object.entries(follow.more.cursor)
        .map(([k, ok]) => `${k} ${ok ? "yes" : "NO"}`)
        .join(", ")}.`,
      "",
      "![Follow off: nothing opened](follow-off.png)",
      "",
      "![High contrast](high-contrast.png)",
      "",
      "![Korean](korean.png)",
      "",
      "![The diff](diff.png)",
    ]),
    F.section("Typed text", F.fence("text", follow.typed)),
  ].join("\n");
  void record;
  d.writeText("B07/claude.md", md);
}

/** The commit of a command LEMON knows from its start: it joins the agent's session at once. */
function writeB21(d, { commit, mainDetail }) {
  const command = mainDetail.events.find(
    (e) => e.detail.kind === "command" && /git commit/.test(e.detail.command),
  );
  const episode = mainDetail.episodes.find((e) => e.id === commit.commit.episode);
  d.writeText(
    "B21/commit-driven.md",
    [
      F.head(
        d,
        "A commit made inside a command of a session LEMON started",
        "B21 (sections 4.3 and 4.10)",
      ),
      F.section("What happened", [
        `Session #${mainDetail.session.id}, started in LEMON, ran one Bash call: \`${command?.detail.command ?? "(missing)"}\` (${command?.summary ?? ""}).`,
        "",
        `The command ran when the commit was made and its words hold git commit, so \`${commit.commit.detail.sha.slice(0, 12)}\` "${commit.commit.detail.subject}" joined session #${commit.commit.session}, episode ${episode?.number ?? commit.commit.episode} ("${episode?.title ?? ""}") ${commit.first ? `after it stood in the git session #${commit.first.event.session}` : "at once"}. A commit made by a command whose words do not say so is in relink.md (scenario claude-hooks).`,
        "",
        "![The commit in the agent's session](commit-driven.png)",
      ]),
      F.commitEvent(commit.commit),
    ].join("\n"),
  );
}

function writeB24(d, { hooksDetail, mainDetail, record, endedRow }) {
  const transcriptOnly = hooksDetail.events.filter(
    (e) => e.detail.kind === "message" || (e.detail.kind === "tool" && /thinking/i.test(e.summary)),
  );
  const md = [
    F.head(d, "Claude Code: a hooks-recorded and a driven session", "B24 (section 25, N8)"),
    F.section(`Interactive session #${hooksDetail.session.id}, recorded through Connect`, [
      `The person typed \`claude --permission-mode acceptEdits "<the scenario's hooks prompt>"\` in the VS Code terminal, answered its question in the session window, and typed /exit; it took ${ms(record.hooksMs)}. Origin ${hooksDetail.session.origin}, model ${hooksDetail.session.model ?? "unknown"}, usage ${JSON.stringify(hooksDetail.session.usage)}.`,
      "",
      `After /exit it stayed in the Running group (${endedRow.group}) with the state Ended (section 19.1).`,
      "",
      "![The interactive session](claude-hooks.png)",
      "",
      ...F.eventLines(hooksDetail),
      "",
      "Steps:",
      "",
      ...F.stepLines(hooksDetail),
      "",
      `From the transcript, not from any hook (the agent's narration and its final message, the model and the token usage): ${transcriptOnly.length} message events.`,
    ]),
    F.section(`Driven session #${mainDetail.session.id}`, [
      sessionTable(mainDetail),
      "",
      `Usage: ${JSON.stringify(mainDetail.session.usage)}`,
      "",
      "See B03/claude-driven.md for its timeline and export.",
    ]),
  ].join("\n");
  d.writeText("B24/claude.md", md);
}
