"use strict";
// The import scenario (docs/extension.md section 0: B18/import.md): two sessions of each tool made
// before Connect, outside VS Code (claude -p, codex exec, cursor-agent -p in the workspace), one of
// them chosen from the list and imported with LEMON: Import a Past Session (lemon.importSession: the
// tool, then the session). The same steps run with real agents (--real).
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { Driver, Missing, sleep } = require("../lib.cjs");
const F = require("../flow.cjs");

const ms = (n) => `${(n / 1000).toFixed(1)} s`;

exports.files = () => [
  "B18/import.md",
  "B18/import.png",
  ...TOOLS.map((tool) => `B18/list-${tool.id}.png`),
];

const TOOLS = [
  {
    id: "claude-code",
    label: "Claude Code",
    prompt: "claude",
    file: "src/budget.js",
    argv: (p, m) => ["claude", ["-p", "--permission-mode", "acceptEdits", ...m, p]],
  },
  {
    id: "codex",
    label: "Codex",
    prompt: "codex",
    file: "src/storage.js",
    argv: (p, m) => ["codex", ["exec", "--sandbox", "workspace-write", ...m, p]],
  },
  {
    id: "cursor",
    label: "Cursor",
    prompt: "cursor",
    file: "src/categories.js",
    argv: (p, m) => ["cursor-agent", ["-p", "--force", "--disable-auto-update", ...m, p]],
  },
];

exports.run = async (d) => {
  for (const name of ["claude-tui", "codex-tui", "cursor-agent"])
    d.standIn(name, d.scenario.plays[name]);
  await d.openWindow();
  const rows = [];
  // Before Connect: each agent runs twice in the workspace, outside VS Code. The first session changes
  // nothing and is there to be left in the list.
  for (const tool of TOOLS) {
    // A change up to 2 s after a session ended can still be its last command's (section 4.8). The
    // stand-ins take milliseconds: without a pause the next agent's change falls into those 2 s.
    if (rows.length > 0) await sleep(2500);
    const words = F.modelWords(d, tool.prompt);
    await F.runAgent(d, ...tool.argv(d.prompt("other"), words));
    const before = d.hash(path.join(d.plan.workspace, tool.file));
    const [cmd, args] = tool.argv(d.prompt(tool.prompt), words);
    const started = Date.now();
    await F.runAgent(d, cmd, args);
    const changed = d.hash(path.join(d.plan.workspace, tool.file)) !== before;
    if (!changed) throw new Missing(`B18: ${cmd} did not change ${tool.file}.`);
    rows.push({
      tool,
      command: `${cmd} ${args.slice(0, -1).join(" ")} "<prompt>"`,
      runMs: Date.now() - started,
      ended: Date.now(),
    });
    d.log(`ran ${cmd} before Connect: ${tool.file} changed`);
  }
  await sleep(2500);
  // Nothing is connected: no file Connect writes names this LEMON, and its journal has no session.
  const files = [...new Set(TOOLS.flatMap((tool) => F.connectFiles(d, tool.prompt)))];
  const connected = files.filter(
    (f) => fs.existsSync(f) && fs.readFileSync(f, "utf8").includes(d.plan.root),
  );
  const unconnected = {
    at: Date.now(),
    files: files.map((f) => d.rel(f)),
    sessions: (await d.sessions()).length,
  };
  if (connected.length || unconnected.sessions)
    throw new Missing(
      `B18: before the import nothing may be connected (${connected.map((f) => d.rel(f)).join(", ")}) and no session recorded (${unconnected.sessions}).`,
    );
  // Import each one from the palette.
  for (const row of rows) {
    const known = new Set(
      (await d.sessions()).filter((s) => s.origin === "import").map((s) => s.id),
    );
    const pickTool = d.expect(
      "pick",
      /./,
      (args) => Driver.pick(args, row.tool.label),
      row.tool.label,
    );
    const pickSession = d.expect(
      "pick",
      /./,
      async ([given, pick]) => {
        const items = await given;
        row.listed = items.map((i) => i.label);
        const want = d.prompt(row.tool.prompt).slice(0, 30);
        const item = items.find((i) => [i.label, i.description, i.detail].join(" ").includes(want));
        // The list as it stands on the screen, with the row the person takes.
        if (item && pick) {
          pick.ignoreFocusOut = true;
          pick.activeItems = [item];
          await sleep(500);
          await d.shot(`B18/list-${row.tool.id}.png`, { keepNotices: true });
        }
        return item ?? items[0];
      },
      `the ${row.tool.label} session`,
    );
    const at = Date.now();
    const none = (s) => s.at >= at && s.kind === "info" && s.text.startsWith("No past ");
    const command = vscode.commands.executeCommand("lemon.importSession");
    await pickTool;
    // The list opens, or a message says that there is no past session: a failure of its own, and the
    // next tool still has its turn.
    const answer = await d.until(
      `the list of past ${row.tool.label} sessions`,
      () => {
        if (row.listed !== undefined) return "listed";
        return d.shown.some(none) ? "none" : undefined;
      },
      60_000,
    );
    if (answer === "none") {
      const said = d.shown.filter(none).at(-1).text;
      d.queue = d.queue.filter((q) => q.kind !== "pick");
      d.defer(
        `B18: the session ${row.command} made just before was not offered: LEMON said "${said}"`,
      );
      continue;
    }
    await Promise.all([command, pickSession]);
    const session = await d.until(
      `the imported ${row.tool.label} session`,
      async () =>
        (await d.sessions()).find(
          (s) => s.origin === "import" && s.tool === row.tool.id && !known.has(s.id),
        ),
      60_000,
      500,
    );
    row.importMs = Date.now() - at;
    row.detail = await d.detail(session.id);
  }
  const imported = rows.filter((r) => r.detail);
  // Each agent changed one file, and all three files changed before the first import: a change of
  // another file in an imported session is another agent's. The host looks for changes made by
  // commands 1.5 s after it stored them (section 4.8), so the sessions are read again after that.
  await sleep(6000);
  for (const row of imported) {
    row.detail = await d.detail(row.detail.session.id);
    const others = row.detail.events.filter(
      (e) => e.detail.kind === "edit" && e.detail.path !== row.tool.file,
    );
    if (others.length)
      d.defer(
        `B18: the imported ${row.tool.label} session #${row.detail.session.id} claims changes it did not make: ${others.map((e) => `#${e.id} "${e.summary}"`).join("; ")}`,
      );
  }
  await d.select(imported[0].detail.session.id);
  await d.windowShot("B18/import.png");

  const md = [
    F.head(d, "Sessions made before Connect, imported", "B18 (section 11.5)"),
    F.section("What was done", [
      "In the workspace, outside VS Code, each agent ran twice, one session after the other: once with a short question that changes nothing, once with the scenario's fixed prompt.",
      "",
      `Then, at ${new Date(unconnected.at).toISOString()}, nothing was connected: none of the files Connect writes (${unconnected.files.map((f) => `\`${f}\``).join(", ")}) named this LEMON, and its journal had ${unconnected.sessions} sessions.`,
      "",
      "LEMON: Import a Past Session (the palette) then listed the sessions of the tool the person chose, and imported the one the person took from the list. The other one of each tool stayed out of LEMON.",
    ]),
    F.section(
      "Sessions",
      F.table(
        imported.map((r) => {
          const edits = r.detail.events.filter((e) => e.detail.kind === "edit");
          return [
            r.tool.label,
            `\`${r.command}\``,
            ms(r.runMs),
            new Date(r.ended).toISOString().slice(11, 19),
            r.listed?.length ?? "",
            `#${r.detail.session.id}`,
            r.detail.episodes.length,
            r.detail.events.length,
            edits
              .map(
                (e) =>
                  `${e.detail.path} (${e.confidence?.level ?? "?"}${e.confidence?.percent ? " " + e.confidence.percent + "%" : ""})`,
              )
              .join(", "),
            ms(r.importMs),
          ];
        }),
        [
          "Tool",
          "Run before Connect",
          "Took",
          "Ended at",
          "Sessions listed",
          "Imported as",
          "Episodes",
          "Events",
          "Edits (confidence)",
          "Import took",
        ],
      ),
    ),
    F.section("The lists, with the session the person took", [
      ...imported.flatMap((r) => [
        `${r.tool.label}: ${r.listed.map((l) => `"${l}"`).join(", ")}`,
        "",
        `![The past sessions of ${r.tool.label}](list-${r.tool.id}.png)`,
        "",
      ]),
    ]),
    F.section("Screenshot", ["![The imported sessions](import.png)"]),
    ...imported.map((r) =>
      F.section(
        `${r.tool.label}: timeline of session #${r.detail.session.id}`,
        F.eventLines(r.detail, 30),
      ),
    ),
  ].join("\n");
  d.writeText("B18/import.md", md);
  for (const r of imported)
    if (r.listed.length < 2)
      d.defer(`B18: the list of ${r.tool.label} held ${r.listed.length} session(s), 2 were made.`);
  const all = (await d.sessions()).length;
  if (all !== imported.length)
    d.defer(`B18: LEMON has ${all} sessions after ${imported.length} imports.`);
  for (const r of imported) {
    if (!r.detail.events.some((e) => e.detail.kind === "edit" && e.detail.path === r.tool.file)) {
      throw new Missing(`B18: the imported ${r.tool.label} session has no edit of ${r.tool.file}.`);
    }
  }
};
