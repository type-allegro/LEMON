"use strict";
// Installed only into the temporary extensions folder of tests/ext/cursor-editor.mjs. A release build
// of Cursor starts with no DevTools port, so the run asks through files: it writes
// <LEMON_CURSOR_BOX>/<n>.ask.json and reads <n>.answer.json. An ask is a command of the Command
// Palette, or a question about the open tabs, the command list, a file in front or its CodeLens.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");

const tabs = () =>
  vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.map((tab) => ({
      label: tab.label,
      type: tab.input?.viewType ?? tab.input?.uri?.fsPath ?? null,
      front: tab.isActive,
    })),
  );

const ASKS = {
  tabs,
  /** Runs a command; `wait: false` for one that ends only when a person closes it. */
  async run({ command, args = [], wait = true }) {
    const done = vscode.commands.executeCommand(command, ...args);
    if (!wait) {
      done.then(undefined, () => undefined);
      return "started";
    }
    await done;
    return "done";
  },
  commands: () => vscode.commands.getCommands(true),
  about: () => ({
    app: vscode.env.appName,
    vscode: vscode.version,
    language: vscode.env.language,
    lemon: vscode.extensions.getExtension("type-allegro.lemon-vscode")?.isActive ?? null,
    extensions: vscode.extensions.all
      .filter((e) => !e.packageJSON.isBuiltin)
      .map((e) => e.id + "@" + e.packageJSON.version),
  }),
  async open({ file, line }) {
    const at = new vscode.Position(line ?? 0, 0);
    await vscode.window.showTextDocument(vscode.Uri.file(file), {
      preview: false,
      selection: new vscode.Range(at, at),
    });
    return "open";
  },
  /** What stands above the lines of a file (CodeLens), as { line, title }. */
  async lenses({ file }) {
    const found = await vscode.commands.executeCommand(
      "vscode.executeCodeLensProvider",
      vscode.Uri.file(file),
      100,
    );
    return (found ?? []).map((lens) => ({
      line: lens.range.start.line + 1,
      title: lens.command?.title ?? "",
    }));
  },
};

exports.activate = (context) => {
  const box = process.env.LEMON_CURSOR_BOX;
  if (!box) return;
  // After a reload of the window the asks of before are done already.
  const seen = new Set(
    fs.existsSync(box) ? fs.readdirSync(box).filter((n) => n.endsWith(".ask.json")) : [],
  );
  const timer = setInterval(async () => {
    let names = [];
    try {
      names = fs.readdirSync(box).filter((n) => n.endsWith(".ask.json") && !seen.has(n));
    } catch {
      return;
    }
    for (const name of names.sort()) {
      seen.add(name);
      let answer;
      try {
        const ask = JSON.parse(fs.readFileSync(path.join(box, name), "utf8"));
        answer = { ok: true, value: await ASKS[ask.what](ask) };
      } catch (error) {
        answer = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const out = path.join(box, name.replace(".ask.", ".answer."));
      fs.writeFileSync(out + ".tmp", JSON.stringify(answer));
      fs.renameSync(out + ".tmp", out);
    }
  }, 200);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
};
exports.deactivate = () => undefined;
