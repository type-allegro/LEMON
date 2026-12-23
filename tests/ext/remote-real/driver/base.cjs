"use strict";
// What the drivers of both computers share: the installed LEMON extension, waiting, what the window
// holds, and the actions a person takes in it (through page.cjs). Plain CommonJS: VS Code runs it
// as it is, nothing is compiled.
const vscode = require("vscode");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { Page } = require("./page.cjs");

const exec = promisify(execFile);
const EXTENSION_ID = "type-allegro.lemon-vscode";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A step the scenario needed and did not see; the message names it. */
class Missing extends Error {}

class Driver {
  constructor(plan) {
    this.plan = plan;
    this.page = new Page(plan.userData);
    this.facts = {};
    this.problems = [];
    this.files = [];
  }

  log(line) {
    try {
      fs.appendFileSync(this.plan.log, new Date().toISOString() + " " + line + "\n");
    } catch {
      // The log is a convenience.
    }
  }

  /** A failed check that does not stop the scenario: it goes on and fails at the end naming it. */
  problem(text) {
    this.problems.push(text);
    this.log("PROBLEM: " + text);
  }

  result() {
    return { facts: this.facts, problems: this.problems, files: this.files };
  }

  async until(what, probe, ms = 30_000, interval = 150) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await probe();
      if (value !== undefined && value !== null && value !== false) return value;
      if (Date.now() > end)
        throw new Missing("Timed out after " + ms / 1000 + " s waiting for " + what + ".");
      await sleep(interval);
    }
  }

  // ------------------------------------------------------------------------- the extension

  async start() {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    if (!ext) throw new Error("The LEMON extension is not installed in this VS Code.");
    this.ext = ext;
    this.lemon = ext.isActive ? ext.exports : await ext.activate();
    if (!ext.extensionPath.toLowerCase().startsWith(this.plan.extensions.toLowerCase()))
      throw new Error(
        "LEMON runs from " + ext.extensionPath + ", not from this run's extensions folder.",
      );
    await this.until(
      "the host connection",
      () => (this.lemon.service.status === "connected" ? true : undefined),
      90_000,
    );
    await this.until("the workspace in the journal", () => this.wsId || undefined, 60_000);
    await this.until("the DevTools port", () =>
      fs.existsSync(path.join(this.plan.userData, "DevToolsActivePort")),
    );
    await vscode.commands.executeCommand("notifications.clearAll");
    this.log("LEMON " + ext.packageJSON.version + ", host connected");
  }

  /** A module of the installed extension: the same instance the extension uses. */
  mod(name) {
    return require(path.join(this.ext.extensionPath, "out", "src", name));
  }

  rpc(method, params = {}, timeout = 30_000) {
    const client = this.lemon.service.client;
    if (!client) throw new Error("The extension is not connected to the host.");
    return client.call(method, params, timeout);
  }

  get window() {
    return this.lemon.window;
  }

  get wsId() {
    return this.lemon.service.stateList().find((s) => s.workspace && s.id)?.id ?? "";
  }

  /** A sentence of the installed catalogs in English, its placeholders filled. */
  l10n(key, args = {}, { webview = true } = {}) {
    const file = path.join(
      this.ext.extensionPath,
      "l10n",
      webview ? "webview.l10n.json" : "bundle.l10n.json",
    );
    const messages = JSON.parse(fs.readFileSync(file, "utf8"));
    let text = messages[key] ?? messages[key + (args.count === 1 ? "#one" : "#other")];
    if (typeof text !== "string") throw new Error("The catalog has no " + key + ".");
    for (const [name, value] of Object.entries(args))
      text = text.split("{" + name + "}").join(String(value));
    return text;
  }

  /** The part of a sentence before its first placeholder: what a screen always shows of it. */
  l10nHead(key, options) {
    return this.l10n(key, {}, options).split("{")[0].trim();
  }

  async openWindow() {
    this.window.open();
    await this.until("the session window", () => this.window.isReady, 45_000);
    await this.window.painted();
  }

  // ------------------------------------------------------------------------ what is pressed

  async press(what, selector, text = "", ms = 20_000) {
    const pressed = await this.until(what, () => this.page.press(selector, text), ms, 200);
    this.log("pressed " + what);
    return pressed;
  }

  async fill(what, selector, value, nth = 0) {
    await this.until(what, () => this.page.fill(selector, value, nth), 20_000, 200);
    this.log("wrote " + what);
  }

  async choose(what, selector, value, nth = 0) {
    const label = await this.until(what, () => this.page.choose(selector, value, nth), 20_000, 200);
    this.log("chose " + what + ": " + label);
    return label;
  }

  /** Waits for a dialog of VS Code whose text holds this, and presses its button. */
  async dialog(what, holds, button, ms = 30_000) {
    const seen = await this.until(
      what,
      async () => {
        const box = await this.page.dialog();
        return box && box.text.includes(holds) ? box : undefined;
      },
      ms,
      200,
    );
    if (button) {
      await this.until(what + ": " + button, () => this.page.pressDialog(button), 10_000, 200);
      this.log("pressed " + button + " in the dialog: " + what);
      await this.until(
        what + " closed",
        async () => ((await this.page.dialog()) ? undefined : true),
        10_000,
      );
    }
    return seen;
  }

  /** Waits for an input box or list of VS Code whose text or value holds this. */
  quick(what, holds, ms = 30_000) {
    return this.until(
      what,
      async () => {
        const input = await this.page.quickInput();
        return input && (input.text + " " + input.value).includes(holds) ? input : undefined;
      },
      ms,
      200,
    );
  }

  notice(what, holds, ms = 30_000) {
    return this.until(
      what,
      async () => (await this.page.notices()).find((text) => text.includes(holds)),
      ms,
      200,
    );
  }

  /**
   * Starts a task from the composer, as section 6.5 does: New task, the agent and its model, the
   * computer, the text, Start. Resolves once the message left the page.
   */
  async compose({ host, tool, model, prompt }) {
    const composer = "form.session-composer ";
    await this.fill("the task", composer + "textarea", prompt);
    await this.choose(
      "the agent",
      composer + 'select[aria-label="' + this.l10n("session.agentModel") + '"]',
      tool + "\n" + (model ?? ""),
    );
    if (
      host !== "local" ||
      (await this.page.see(composer + 'select[aria-label="' + this.l10n("session.host") + '"]'))
    )
      await this.choose(
        "the computer",
        composer + 'select[aria-label="' + this.l10n("session.host") + '"]',
        host,
      );
    await this.press("Start", composer + "button[type=submit]", this.l10n("session.start"));
  }

  // ------------------------------------------------------------------------------ programs

  /** A command of the lemon program of the run's root (section 21.1). */
  async lemonCli(...args) {
    const program = path.join(
      this.plan.root,
      "bin",
      process.platform === "win32" ? "lemon.exe" : "lemon",
    );
    try {
      const { stdout } = await exec(program, [...args, "--root", this.plan.root], {
        cwd: this.plan.workspace,
        maxBuffer: 256 * 1024 * 1024,
        timeout: 90_000,
        windowsHide: true,
      });
      return { code: 0, stdout, stderr: "" };
    } catch (error) {
      return {
        code: typeof error.code === "number" ? error.code : 1,
        stdout: String(error.stdout ?? ""),
        stderr: String(error.stderr || error.stdout || error.message),
      };
    }
  }

  hash(file) {
    return fs.existsSync(file)
      ? crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
      : "absent";
  }

  /** The scenario of the next stand-in of a tool to start (section 7.9). */
  standIn(tool, steps) {
    if (!this.plan.standins) return;
    // A driven Claude Code runs the hooks LEMON gives it, as the real one does.
    const scenario = tool === "claude" ? { hooks: true, steps } : steps;
    fs.writeFileSync(
      path.join(this.plan.standins.scenarios, tool + ".json"),
      JSON.stringify(scenario),
    );
  }
}

module.exports = { Driver, Missing, sleep, exec };
