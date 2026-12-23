// windows-install.md of tests/ext/windows-install.mjs: what was run, on what, how long each part took,
// what was observed, the frames and the sha256 of every settings file. Paths of the run are written
// as <root>, <workspace> and ~.
import { COMMANDS, TEXTS } from "./steps.mjs";

const cell = (value) =>
  String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ");

function table(columns, rows) {
  return [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

const fence = (text) => "```text\n" + (text.trimEnd() || "(nothing)") + "\n```";

export function report(run) {
  const { versions, real, driven, recorded, error } = run;
  const out = [
    "# LEMON on Windows: install, a driven session and a recorded one",
    "",
    "Evidence for B25 (docs/extension.md sections 0 and 20.2), written by `tests/ext/windows-install.mjs`.",
    "",
    `- Result: ${error ? `FAILED: ${error}` : "passed"}`,
    `- Date: ${run.date}`,
    `- Windows: ${versions.windows}`,
    `- VS Code: ${versions.vscode}`,
    `- LEMON: ${run.version}, from \`${run.vsixName}\` (sha256 ${run.vsixHash})`,
    `- Claude Code: ${versions.claude}`,
    `- Agents: ${real ? `the installed, signed-in Claude Code, on ${run.model}` : "the stand-ins of docs/extension.md section 7.9 (LEMON_EXTERNAL_PROVIDERS=off, a home folder of the run); no model was called"}`,
    `- Repository: a new git repository from \`tests/ext/windows-install/template\`, opened as \`${run.folders.workspace}\``,
    `- LEMON's data folder \`<root>\`: ${real ? "a temporary folder in the person's profile (the setting `lemon.root`), so that the person's own LEMON was not used" : "the default one, `%LOCALAPPDATA%\\lemon-vscode`, of the run's home folder"}`,
    "",
    "## Commands",
    "",
    fence(
      [
        "node scripts/package-extension.mjs --target win32-x64",
        `node tests/ext/windows-install.mjs${real ? " --real" : ""} --out <folder>`,
        "",
        "which runs:",
        `code --user-data-dir <temporary> --extensions-dir <temporary> --install-extension ${run.vsixName} --force`,
        `Code.exe ${run.launch.join(" ")}`,
      ].join("\n"),
    ),
    "",
    "The person's part is done with the mouse and the keyboard, sent to the window over the DevTools protocol (`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText`). The frames are `Page.captureScreenshot` of the window's page on the same connection, on a port of 127.0.0.1 that Chromium picks (`--remote-debugging-port=0`): the picture is the whole VS Code window with LEMON's webviews, taken while the window lies under the person's other windows.",
    ...(real
      ? [
          "",
          "Claude Code in the terminal ran with `IS_DEMO=1`, which keeps the account out of its first screen, and the terminal with a PowerShell that loads no profile. The model was chosen with `ANTHROPIC_MODEL`.",
        ]
      : []),
    "",
    "## Timings",
    "",
    table(["Part", "Time"], run.times),
    "",
    "## What was observed",
    "",
    ...run.seen.lines.map((line) => `- ${line}`),
    "",
  ];
  if (driven)
    out.push(
      `## The driven session (#${driven.id}, ${driven.model})`,
      "",
      fence(
        [
          `Task: ${TEXTS.task}`,
          `Message while it ran: ${TEXTS.message}`,
          `After the stop: ${TEXTS.next}`,
        ].join("\n"),
      ),
      "",
      "Requests, as the journal holds them:",
      "",
      table(
        ["Request", "Decision", "Reason"],
        driven.approvals.map((a) => [`\`${a.asks}\``, a.state, a.reason]),
      ),
      "",
      `\`git status --porcelain\` before \`${COMMANDS.denied}\` was denied:`,
      "",
      fence(driven.statusBefore),
      "",
      "and at the end of the session:",
      "",
      fence(driven.statusAfter),
      "",
      "`node cli/main.js list --month 2026-11` then printed:",
      "",
      fence(driven.listed),
      "",
    );
  if (recorded)
    out.push(
      `## The session typed in the terminal (#${recorded.id}, ${recorded.model})`,
      "",
      fence(`claude "${TEXTS.terminal}"`),
      "",
      `The person answered Yes ${recorded.answers === 1 ? "once" : `${recorded.answers} times`} in the terminal (the folder's trust, and the edits and commands Claude Code asks about). LEMON recorded through the hooks and the transcript:`,
      "",
      table(["Kind of event", "Events"], recorded.counts),
      "",
      "Events:",
      "",
      ...recorded.events.map((line) => `- ${cell(line)}`),
      "",
      "Steps:",
      "",
      ...recorded.steps.map((line) => `- ${cell(line)}`),
      "",
      "The file it changed (`git diff --stat`):",
      "",
      fence(recorded.diff),
      "",
    );
  if (run.restored)
    out.push(
      "## Settings",
      "",
      "The sha256 of each settings file at the start of the run, right before Connect, while connected, after Disconnect and at the end of the run. A Claude Code session writes `~/.claude.json` itself, so the driven session can change it before Connect:",
      "",
      table(
        [
          "File",
          "Start of the run",
          "Before Connect",
          "Connected",
          "Disconnected",
          "End of the run",
        ],
        Object.entries(run.hashes).map(([name, h]) => [
          `\`${name}\``,
          h.start,
          h.before,
          h.connected,
          h.disconnected,
          h.end,
        ]),
      ),
      "",
      ...run.restored.map(
        (line) =>
          `- \`${line.name}\`: ${line.note ?? (line.after === line.before ? "at the end of the run it is byte for byte what it was before the run" : "DIFFERS from before the run")}.`,
      ),
      "",
    );
  out.push("## Frames", "");
  for (const frame of run.frames)
    out.push(`${frame.caption}`, "", `![${frame.caption}](frames/${frame.file})`, "");
  out.push("## Afterwards", "", ...run.after.map((line) => `- ${line}`), "");
  return out.join("\n");
}
