"use strict";
// The three scenario (docs/extension.md section 0: B24/three-tools.json and B24/three-tools.png):
// Claude Code and Codex started from the window and a person's cursor-agent in the VS Code
// terminal, after Connect Cursor, work at the same time in one workspace within 10 minutes; the
// window lists the three running, the Project Map has a ring of each of them
// (B24/three-tools-map.png), and `lemon events --json` (section 21) gives what they did.
const vscode = require("vscode");
const F = require("../flow.cjs");
const { Missing, sleep } = require("../lib.cjs");

const TOOLS = ["claude-code", "codex", "cursor"];
const ms = (n) => `${(n / 1000).toFixed(1)} s`;

exports.files = () => ["B24/three-tools.json", "B24/three-tools.png", "B24/three-tools-map.png"];

/**
 * B24/three-tools-map.png: the map at file level with a ring in the color of each tool, which means
 * an edit or a read of its running session in the last 10 s (section 12.7). The map and the card of a
 * request take the same place of the window, so one stands there at a time: the map leaves for a
 * request that waits, and comes back when it is decided. Returns the rings that were there before and
 * after the picture, or null when the three did not coincide; the picture is there then too.
 */
async function litMap(d, approvals, atWork) {
  const open = () =>
    vscode.commands.executeCommand("lemon.openMap", { workspace: d.wsId, level: "file" });
  const rings = () => {
    const last = d.lemon.map.lastMessage(d.wsId);
    if (last?.type !== "state") return null;
    const now = Date.now();
    const list = ["editing", "reading"].flatMap((does) =>
      last.state.overlays[does]
        .filter((o) => now - o.at < 9_500)
        .map((o) => ({ tool: o.tool, does, file: o.path ?? o.node, ageMs: now - o.at })),
    );
    return TOOLS.every((t) => list.some((o) => o.tool === t)) ? list : null;
  };
  const take = () =>
    d.shot("B24/three-tools-map.png", { tab: "lemon.mapPanel", ready: () => sleep(400) });
  while (await atWork()) {
    const lit = await approvals.hold(async () => {
      while ((await atWork()) && !(await approvals.waiting())) {
        if (!d.activeTabs().some((t) => t.endsWith("lemon.mapPanel"))) await open();
        if (rings()) {
          await take();
          const seen = rings();
          if (seen) return seen;
        }
        await sleep(150);
      }
      return null;
    });
    if (lit) return lit;
    await approvals.settle();
  }
  await approvals.hold(async () => {
    await open();
    await take();
  });
  return null;
}

exports.run = async (d) => {
  const t0 = Date.now();
  const comment = (rel, line) => line + "\n" + F.text(d, rel);
  const texts = {
    MONEY: comment(
      "src/money.js",
      "// Rounds and formats money amounts for the ledger and the report.",
    ),
    STORAGE: comment("src/storage.js", "// Loads and saves the expenses file."),
  };
  d.standIn("claude", F.steps(d, "claude", texts));
  d.standIn("codex", F.steps(d, "codex", texts));
  d.standIn("cursor-agent", d.scenario.plays["cursor-agent"]);
  await d.openWindow();
  const connect = await F.connect(d, "cursor");
  const before = (await d.journalSeq?.()) ?? 0;

  // cursor-agent needs the longest until it works, so it is typed first.
  const ids = { "claude-code": null, codex: null, cursor: null };
  const terminal = await d.terminal("cursor-agent");
  const typedAt = Date.now();
  const typed = F.cursorCommand(d, d.prompt("cursor"));
  terminal.sendText(typed.command, true);
  d.log(`typed in the terminal: ${typed.shown}`);
  ids.cursor = await d.until(
    "the session of the person's cursor-agent",
    async () =>
      (await d.sessions()).find((s) => s.tool === "cursor" && s.started >= typedAt - 5000)?.id,
    60_000,
    200,
  );

  const claude = await d.startTask({
    tool: "claude-code",
    mode: "direct",
    prompt: d.prompt("claude"),
  });
  const codex = await d.startTask({ tool: "codex", mode: "direct", prompt: d.prompt("codex") });
  ids["claude-code"] = claude.row.session.id;
  ids.codex = codex.row.session.id;
  // The picture shows the list of sessions, which a file that Follow opens beside it folds away.
  for (const { row } of [claude, codex])
    await d.post({ type: "follow", host: "local", session: row.session.id, enabled: false });
  // A real agent may ask before it runs a command: the person allows it in the window.
  const approvals = F.approver(d, []);
  approvals.watch(claude.row.session.id);
  approvals.watch(codex.row.session.id);

  // The three at once: each session running in the same workspace.
  const atWork = async () => {
    const all = await d.sessions();
    const rows = TOOLS.map((t) => all.find((s) => s.id === ids[t]));
    return rows.every((s) => s && s.state === "running") ? rows : undefined;
  };
  const running = await d.until("the three tools running at once", atWork, 60_000, 300);
  const togetherAt = Date.now();
  let rows = null;
  await approvals.hold(async () => {
    await d.select(ids["claude-code"]);
    terminal.show(true);
    await d.windowShot("B24/three-tools.png");
    rows = await d.inWebview(`(doc) =>
      [...doc.querySelectorAll("[data-session-row]")]
        .filter((row) => row.getClientRects().length > 0)
        .map((row) => row.innerText.replace(/\\s+/g, " ").trim())`);
  });
  if ((rows ?? []).length < TOOLS.length)
    d.defer(`B24/three-tools.png: the window lists ${(rows ?? []).length} session(s), not three.`);

  terminal.hide();
  const lit = await litMap(d, approvals, atWork);
  if (!lit) d.defer("B24: the map never had a ring of each of the three tools at once.");

  // All three finish.
  const done = {};
  await d.until(
    "the three tools done",
    async () => {
      for (const t of TOOLS) {
        if (done[t]) continue;
        const detail = await d.detail(ids[t]);
        const finished =
          t === "cursor"
            ? detail.session.state === "ended"
            : ["idle", "ended"].includes(detail.session.process?.state);
        const edited = detail.events.some((e) => e.detail.kind === "edit" && e.actor !== "person");
        if (finished && edited) done[t] = detail;
      }
      return TOOLS.every((t) => done[t]) ? true : undefined;
    },
    300_000,
    500,
  );
  const finishedAt = Date.now();
  await approvals.stop();
  for (const t of ["claude-code", "codex"])
    await d.post({ type: "stop", host: "local", session: ids[t] });
  await F.disconnect(d, connect);

  const out = await d.lemonCli("events", "--json");
  const events = out
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const check = JSON.parse(await d.lemonCli("events", "--check", "--json"));
  const ofTool = (t) => events.filter((e) => e.session === ids[t]);
  const spans = Object.fromEntries(
    TOOLS.map((t) => {
      const list = ofTool(t);
      return [
        t,
        {
          session: ids[t],
          events: list.length,
          first: Math.min(...list.map((e) => e.at)),
          last: Math.max(...list.map((e) => e.at)),
          kinds: [...new Set(list.map((e) => e.kind))],
        },
      ];
    }),
  );
  const startAll = Math.max(...TOOLS.map((t) => spans[t].first));
  const endAll = Math.min(...TOOLS.map((t) => spans[t].last));
  const window =
    Math.max(...TOOLS.map((t) => spans[t].last)) - Math.min(...TOOLS.map((t) => spans[t].first));
  d.writeJson("B24/three-tools.json", {
    item: "B24 (docs/extension.md section 0)",
    date: new Date().toISOString(),
    mode: d.plan.mode,
    versions: d.plan.versions,
    commands: [
      `the VS Code terminal: ${typed.shown} (prompt cursor) after LEMON: Connect Cursor`,
      "the window: New task, This folder, Claude Code, Start (prompt claude)",
      "the window: New task, This folder, Codex, Start (prompt codex)",
      "lemon events --json",
      "lemon events --check --json",
    ],
    prompts: d.scenario.prompts,
    observed: {
      threeRunningAtOnce: running.map((s) => ({ session: s.id, tool: s.tool, state: s.state })),
      windowLists: rows,
      mapRings: lit,
      approvals: approvals.log,
      threeRunningAfterMs: togetherAt - t0,
      allDoneAfterMs: finishedAt - t0,
      overlapMs: endAll - startAll,
      windowMs: window,
      spans,
      check,
    },
    events,
  });
  if (endAll - startAll <= 0)
    throw new Missing("B24: the three tools' events do not overlap in time.");
  if (window > 10 * 60_000)
    throw new Missing(`B24: the three tools took ${ms(window)}, more than 10 minutes.`);
  if (check.gaps !== 0 || check.duplicates !== 0)
    throw new Missing(
      `B24: lemon events --check found ${check.gaps} gap(s) and ${check.duplicates} duplicate(s).`,
    );
  for (const t of TOOLS)
    if (spans[t].events === 0)
      throw new Missing(`B24: lemon events listed no event of the ${t} session.`);
};
