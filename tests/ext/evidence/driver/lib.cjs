"use strict";
// The driver's helpers (tests/ext/evidence.mjs): the installed LEMON extension, the paths a person
// uses (the window's webview messages, the commands of the palette, the notifications and quick
// picks, the VS Code terminal), screenshots of the VS Code window, and the evidence files.
// Plain CommonJS: it runs inside VS Code as it is, nothing is compiled.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const Module = require("node:module");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");

const exec = promisify(execFile);
const EXTENSION_ID = "type-allegro.lemon-vscode";
/** The window of the run (tests/ext/evidence.mjs starts Xvfb with a screen of this size). */
const FRAME = { width: 1600, height: 1000 };
/** A frame of a real screen has thousands of colors; a blank or loading one far fewer. */
const MIN_COLORS = 1500;
/** In a page: the words of an element without VS Code's word joiners and with plain spaces. */
const PLAIN = '((s) => (s ?? "").replace(/[\\u2060\\u200b]/g, "").replace(/\\s+/g, " ").trim())';

/** The agents' names, as the window writes them. */
const TOOLS = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** A step the scenario needed and did not see; the message names it. */
class Missing extends Error {}

/**
 * The `vscode` API object of the LEMON extension. VS Code gives each extension its own; a module
 * whose file lies in the extension's folder gets the extension's. The driver answers the
 * notifications, quick picks, input boxes and save dialogs LEMON shows through it, as the person
 * would, and logs each answer.
 */
function apiOf(extensionPath) {
  // A module object that stands for the extension's own entry file (it is not loaded again).
  const id = path.join(extensionPath, "out", "src", "extension.js");
  const probe = new Module(id, module);
  probe.filename = id;
  probe.paths = Module._nodeModulePaths(path.dirname(id));
  return probe.require("vscode");
}

class Driver {
  constructor(plan) {
    this.plan = plan;
    this.files = [];
    this.missing = [];
    this.deferred = [];
    this.queue = [];
    this.shown = [];
    this.started = Date.now();
    this.scenario = JSON.parse(fs.readFileSync(plan.scenarioFile, "utf8"));
    fs.mkdirSync(plan.out, { recursive: true });
  }

  get real() {
    return this.plan.mode === "real";
  }

  log(line) {
    const text = `[evidence] ${line}`;
    console.log(text);
    try {
      fs.appendFileSync(this.plan.log, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // The log is a convenience.
    }
  }

  // ------------------------------------------------------------------------- the extension

  async start() {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    if (!ext) throw new Error("The LEMON extension is not installed in this VS Code.");
    this.ext = ext;
    this.lemon = ext.isActive ? ext.exports : await ext.activate();
    this.extPath = ext.extensionPath;
    if (!this.extPath.startsWith(path.dirname(this.plan.run))) {
      throw new Error(
        `LEMON runs from ${this.extPath}, not from the scenario's extensions folder.`,
      );
    }
    this.vs = apiOf(this.extPath);
    this.installPrompts();
    this.installModels();
    await this.until(
      "the host connection",
      () => (this.lemon.service.status === "connected" ? true : undefined),
      60_000,
    );
    await this.until("the workspace in the journal", () => this.state(), 60_000);
    await vscode.commands.executeCommand("notifications.clearAll");
    await this.sizeWindow();
    this.log(
      `LEMON ${ext.packageJSON.version} from the VSIX, host connected, workspace ${this.wsId}`,
    );
  }

  /**
   * With --claude-model, --codex-model and --codex-effort every session and Run the window starts
   * asks the host for them, as if they were the person's own defaults: session.start takes a model
   * and an effort (section 7.4), the agents of coderun.start a model only. A model the scenario
   * names itself stays.
   */
  installModels() {
    const { claude, codex, codexEffort } = this.plan.models ?? {};
    if (!claude && !codex && !codexEffort) return;
    const model = (tool) => (tool === "codex" ? codex : claude) ?? undefined;
    const prototype = this.mod("client.js").HostClient.prototype;
    const call = prototype.call;
    prototype.call = function (method, params, ...rest) {
      let sent = params;
      if (method === "session.start") {
        sent = { ...params, model: params.model ?? model(params.tool) };
        if (params.tool === "codex" && codexEffort) sent.effort = params.effort ?? codexEffort;
      } else if (method === "coderun.start") {
        sent = {
          ...params,
          agents: params.agents.map((a) => ({ ...a, model: a.model ?? model(a.tool) })),
        };
      }
      return call.call(this, method, sent, ...rest);
    };
  }

  /** The model options of a command the person types: " --model x" for claude, "" without one. */
  modelFlags(tool, { overrides = true } = {}) {
    const { claude, codex, codexEffort, cursor } = this.plan.models ?? {};
    if (tool === "claude") return claude ? ` --model ${claude}` : "";
    if (tool === "cursor") return cursor ? ` --model ${cursor}` : "";
    return (
      (codex ? ` --model ${codex}` : "") +
      (codexEffort && overrides ? ` -c model_reasoning_effort=${codexEffort}` : "")
    );
  }

  /** A module of the installed extension: the same instance the extension uses. */
  mod(name) {
    return require(path.join(this.extPath, "out", "src", name));
  }

  async until(what, probe, ms = 30_000, interval = 150) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await probe();
      if (value !== undefined && value !== null && value !== false) return value;
      if (Date.now() > end) throw new Missing(`Timed out waiting for ${what}.`);
      await sleep(interval);
    }
  }

  get client() {
    const client = this.lemon.service.client;
    if (!client) throw new Error("The extension is not connected to the host.");
    return client;
  }

  rpc(method, params, timeout = 30_000) {
    return this.client.call(method, params, timeout);
  }

  state() {
    return this.lemon.service.stateList().find((s) => s.workspace && s.id);
  }

  get wsId() {
    return this.state()?.id ?? "";
  }

  /** Every event of the workspace, through journal.since. */
  async events() {
    const out = [];
    let after = 0;
    for (;;) {
      const page = await this.rpc("journal.since", { workspace: this.wsId, after, limit: 1000 });
      out.push(...page.events);
      if (page.events.length === 0 || page.last === after) return out;
      after = page.last;
    }
  }

  async sessions() {
    return (await this.rpc("journal.sessions", { workspace: this.wsId, limit: 500 })).sessions;
  }

  async session(id) {
    return this.rpc("journal.session", { workspace: this.wsId, id, limit: 2000 });
  }

  // ------------------------------------------------------------------------ the window

  get window() {
    return this.lemon.window;
  }

  async openWindow() {
    this.window.open();
    await this.until("the session window", () => this.window.isReady, 30_000);
    await this.window.painted();
  }

  /** A message the window's webview posts (docs/extension.md section 23.3). */
  async post(message) {
    this.log(`window message ${message.type}${message.decision ? " " + message.decision : ""}`);
    await this.window.receive(message);
  }

  async select(session) {
    this.window.open({ selection: { host: "local", session } });
    await this.until(`session ${session} in the window`, () =>
      this.window.state.selected?.session.id === session ? true : undefined,
    );
    await this.window.painted();
  }

  /**
   * Waits until the window shows the pending card of an approval or question of a session: the
   * window answers only what it shows (it drops an approve for an approval not in its detail), so a
   * person clicks a card only once it is on screen.
   */
  async card(session, list, id) {
    await this.until(
      `the card of ${id} in the window`,
      () => {
        const selected = this.window.state.selected;
        if (selected?.session.id !== session) return undefined;
        return selected[list].some((item) => item.id === id && item.state === "pending")
          ? true
          : undefined;
      },
      15_000,
    );
    await this.window.painted();
  }

  /** The window's row of a session. */
  row(predicate) {
    return this.window.state.sessions.find(predicate);
  }

  /** Starts a session from the composer (New task, then Start), as section 6.5 does. */
  async startTask({
    tool,
    mode = "direct",
    prompt,
    tools = { edit: "allow", bash: "ask", web: "ask" },
    during,
  }) {
    await this.openWindow();
    await this.window.key("newTask");
    const known = new Set((await this.sessions()).map((s) => s.id));
    const asked = Date.now();
    const posted = this.post({
      type: "start",
      host: "local",
      workspace: this.wsId,
      tool,
      mode,
      prompt,
      tools,
    });
    // What the person does while the start is under way.
    await during?.(asked);
    await posted;
    // The session Start made: the one driven session of the tool that did not exist before.
    const row = await this.until(
      `the started ${tool} session`,
      () =>
        this.row(
          (r) =>
            !known.has(r.session.id) && r.session.tool === tool && r.session.origin === "driven",
        ),
      30_000,
    );
    const ms = Date.now() - asked;
    this.log(`started ${tool} session ${row.session.id} (${mode}) in ${ms} ms`);
    // The composer's own Start leaves it in Message mode for the session it started (section 6.5).
    await this.press(this.l10n("session.messageTool", { tool: TOOLS[tool] }));
    if (mode === "isolated") {
      // Start shows the tab of the Run, and that tab takes the focus once more when its page is
      // ready: a session window opened before that stands behind it and never paints.
      await this.until(
        "the tab of the started Run",
        () => (this.activeTabs().some((t) => t.endsWith("lemon.run")) ? true : undefined),
        15_000,
      );
      await this.mod("runs.js").activeRunPanels().painted(row.session.run);
    }
    return { row, ms };
  }

  /** The newest detail of a session (what the window reads). */
  async detail(session) {
    return this.rpc("journal.session", { workspace: this.wsId, id: session, limit: 2000 });
  }

  async processState(session) {
    return (await this.detail(session)).session.process?.state ?? null;
  }

  async untilProcess(session, states, ms = 60_000) {
    const wanted = [].concat(states);
    return this.until(
      `session ${session} ${wanted.join(" or ")}`,
      async () => {
        const s = await this.processState(session);
        return wanted.includes(s) ? s : undefined;
      },
      ms,
      250,
    );
  }

  /** The next pending approval of a session, once the host holds it. */
  async approval(session, predicate = () => true, ms = 60_000) {
    return this.until(
      `an approval request of session ${session}`,
      async () =>
        (await this.detail(session)).approvals.find((a) => a.state === "pending" && predicate(a)),
      ms,
      250,
    );
  }

  async question(session, ms = 60_000) {
    return this.until(
      `a question of session ${session}`,
      async () => (await this.detail(session)).questions.find((q) => q.state === "pending"),
      ms,
      250,
    );
  }

  // ---------------------------------------------------------------- prompts of the person

  /**
   * The next notification, quick pick, input box or save dialog of `kind` whose text matches is
   * answered with `reply(args)`. Resolves with what was shown once it is answered.
   */
  expect(kind, match, reply, label = "") {
    return new Promise((resolve) => {
      this.queue.push({ kind, match, reply, label, resolve });
    });
  }

  installPrompts() {
    const w = this.vs.window;
    const driver = this;
    const describe = (kind, args) => {
      if (kind === "pick" || kind === "input") {
        const o = args[kind === "pick" ? 1 : 0] ?? {};
        return [o.title, o.placeHolder, o.prompt].filter(Boolean).join(" | ");
      }
      if (kind === "save") return "save dialog";
      return String(args[0] ?? "");
    };
    /** Takes the first answer waiting for what is shown now, or null. */
    const take = (kind, text) => {
      const index = driver.queue.findIndex(
        (q) =>
          q.kind === kind &&
          (typeof q.match === "string" ? text.includes(q.match) : q.match.test(text)),
      );
      return index < 0 ? null : driver.queue.splice(index, 1)[0];
    };
    const wrap = (kind, original) =>
      function (...args) {
        const text = describe(kind, args);
        driver.shown.push({ kind, text, at: Date.now() });
        const q = take(kind, text);
        if (!q) {
          if (kind === "info" || kind === "warn" || kind === "error")
            driver.log(`shown (${kind}): ${text}`);
          return original.apply(this, args);
        }
        return Promise.resolve(q.reply(args)).then((value) => {
          driver.log(`answered ${kind} "${text}"${q.label ? " with " + q.label : ""}`);
          q.resolve({ text, value });
          return value;
        });
      };
    for (const [name, kind] of [
      ["showInformationMessage", "info"],
      ["showWarningMessage", "warn"],
      ["showErrorMessage", "error"],
      ["showQuickPick", "pick"],
      ["showInputBox", "input"],
      ["showSaveDialog", "save"],
    ]) {
      w[name] = wrap(kind, w[name].bind(w));
    }
    // LEMON shows a list with buttons as its own QuickPick (importSession.ts): when it opens, it is
    // answered like showQuickPick, by choosing the item of the reply and accepting it.
    const create = w.createQuickPick.bind(w);
    w.createQuickPick = () => {
      const pick = create();
      const accepted = [];
      let chosen = null;
      const show = () => {
        const text = [pick.title, pick.placeholder].filter(Boolean).join(" | ");
        driver.shown.push({ kind: "pick", text, at: Date.now() });
        const q = take("pick", text);
        pick.show();
        if (!q) return;
        void Promise.resolve(q.reply([pick.items, pick])).then(
          (value) => {
            driver.log(`answered pick "${text}"${q.label ? " with " + q.label : ""}`);
            chosen = value ? [value] : [];
            if (value) for (const accept of accepted) accept();
            else pick.hide();
            q.resolve({ text, value });
          },
          (error) => {
            driver.defer(`The list "${text}" could not be answered: ${error.message}`);
            pick.hide();
          },
        );
      };
      return new Proxy(pick, {
        get(target, key) {
          if (key === "show") return show;
          if (key === "selectedItems" && chosen) return chosen;
          if (key === "onDidAccept")
            return (listener, ...rest) => {
              accepted.push(listener);
              return target.onDidAccept(listener, ...rest);
            };
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
        set(target, key, value) {
          target[key] = value;
          return true;
        },
      });
    };
  }

  /** The quick pick item whose label matches, for a reply. */
  static async pick(args, match) {
    const items = await args[0];
    const found = items.find((item) =>
      typeof match === "string" ? item.label.includes(match) : match.test(item.label),
    );
    if (!found)
      throw new Error(
        `No quick pick item matches ${match}: ${items.map((i) => i.label).join(", ")}`,
      );
    return found;
  }

  // ---------------------------------------------------------------------- screenshots

  async windowId() {
    const { stdout } = await exec("xdotool", ["search", "--onlyvisible", "--class", "code"]);
    const id = stdout.trim().split("\n").at(-1);
    if (!id) throw new Error("No visible VS Code window.");
    return id;
  }

  async sizeWindow() {
    if (process.platform !== "linux") return;
    const id = await this.windowId();
    await exec("xdotool", [
      "windowmove",
      id,
      "0",
      "0",
      "windowsize",
      id,
      String(FRAME.width),
      String(FRAME.height),
    ]);
    await sleep(800);
  }

  /** The active tab of every visible group: a webview's type, a file's path, or the label. */
  activeTabs() {
    return vscode.window.tabGroups.all.map((g) => {
      const t = g.activeTab;
      if (!t) return "";
      if (t.input instanceof vscode.TabInputWebview) return t.input.viewType;
      if (t.input instanceof vscode.TabInputText) return t.input.uri.fsPath;
      return t.label;
    });
  }

  /**
   * Saves the VS Code window as `<out>/<rel>`. `tab` names the webview type (or file) that must be
   * the active tab of a visible group, so that a frame of the wrong tab fails; `ready` waits for
   * the screen to be painted. A frame of the wrong size or with too few colors fails too.
   */
  async shot(rel, { tab, ready, frame = false, keepNotices = false, drawn = false } = {}) {
    if (!keepNotices) await vscode.commands.executeCommand("notifications.clearAll");
    if (ready) await ready();
    if (tab) {
      await this.until(
        `the ${tab} tab in front for ${rel}`,
        () => (this.activeTabs().some((t) => t.endsWith(tab)) ? true : undefined),
        15_000,
      ).catch((error) => {
        throw new Error(`${error.message} In front: ${this.activeTabs().join(", ") || "nothing"}.`);
      });
    }
    // `drawn`: the caller knows that every LEMON tab has been drawn before.
    if (!drawn) await this.painted(rel);
    const out = path.join(this.plan.out, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await this.picture(out);
    const info = await this.identify(out);
    if (info.width !== FRAME.width || info.height !== FRAME.height) {
      throw new Error(
        `${rel} is ${info.width} x ${info.height}, not ${FRAME.width} x ${FRAME.height}.`,
      );
    }
    if (info.colors < MIN_COLORS)
      throw new Error(`${rel} has ${info.colors} colors: a blank or loading frame.`);
    if (!frame) this.wrote(rel);
    return info;
  }

  /** The window as it is now, into `file`. */
  async picture(file) {
    await exec("import", ["-window", await this.windowId(), file]);
  }

  /**
   * Waits until every LEMON tab has drawn its page: a page that still loads says so with aria-busy
   * (webview/App.tsx), and one that did not start yet has no text.
   */
  async painted(rel) {
    let last = [];
    await this.until(
      `every LEMON tab drawn for ${rel}`,
      async () => {
        last = await this.inWebviews(`(doc) =>
          doc.querySelector('[aria-busy="true"]') ? "loading"
          : (doc.body?.innerText ?? "").trim() ? "drawn" : "empty"`);
        return last.every((state) => state === "drawn") ? true : undefined;
      },
      60_000,
      250,
    ).catch(() => {
      throw new Missing(`${rel}: a LEMON tab is not drawn after 60 s (${last.join(", ")})`);
    });
  }

  /**
   * The text every shown LEMON webview renders now (document.body.innerText of its content frame),
   * read over the DevTools protocol of this VS Code (127.0.0.1, the port in DevToolsActivePort).
   * A webview in a hidden tab has no size and is left out.
   */
  async visibleTexts() {
    const port = fs
      .readFileSync(path.join(this.plan.userData, "DevToolsActivePort"), "utf8")
      .split("\n")[0]
      .trim();
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const frames = targets.filter(
      (t) =>
        t.type === "iframe" &&
        /extensionId=type-allegro\.lemon-vscode/.test(t.url) &&
        t.webSocketDebuggerUrl,
    );
    const texts = [];
    for (const frame of frames) {
      const text = await cdpEvaluate(
        frame.webSocketDebuggerUrl,
        `(() => {
        const inner = document.querySelector("iframe");
        const doc = inner && inner.contentDocument ? inner.contentDocument : document;
        const w = inner ? inner.getBoundingClientRect().width : window.innerWidth;
        return JSON.stringify({ width: w, text: doc.body ? doc.body.innerText : "" });
      })()`,
      ).catch(() => null);
      if (!text) continue;
      const value = JSON.parse(text);
      if (value.width > 0) texts.push(value.text);
    }
    return texts;
  }

  /**
   * Runs an expression in every visible LEMON webview, with `doc` its document, and returns the first
   * value that is not null (JSON).
   */
  async inWebview(expression) {
    return (await this.inWebviews(expression))[0] ?? null;
  }

  /** As inWebview, with the value of every LEMON webview that has one. */
  async inWebviews(expression) {
    const values = [];
    const port = fs
      .readFileSync(path.join(this.plan.userData, "DevToolsActivePort"), "utf8")
      .split("\n")[0]
      .trim();
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    for (const target of targets) {
      if (target.type !== "iframe" || !target.webSocketDebuggerUrl) continue;
      if (!/extensionId=type-allegro\.lemon-vscode/.test(target.url)) continue;
      const value = await cdpEvaluate(
        target.webSocketDebuggerUrl,
        `(() => {
        const inner = document.querySelector("iframe");
        const doc = inner && inner.contentDocument ? inner.contentDocument : document;
        if (inner && inner.getBoundingClientRect().width === 0) return "null";
        return JSON.stringify((${expression})(doc) ?? null);
      })()`,
      ).catch(() => "null");
      if (value !== "null") values.push(JSON.parse(value));
    }
    return values;
  }

  /**
   * Runs an expression in VS Code's own page (the workbench), with `doc` its document: the
   * notifications and the status bar are there, not in a webview. JSON, as inWebview.
   */
  async inWorkbench(expression) {
    const port = fs
      .readFileSync(path.join(this.plan.userData, "DevToolsActivePort"), "utf8")
      .split("\n")[0]
      .trim();
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find(
      (t) => t.type === "page" && /workbench/.test(t.url) && t.webSocketDebuggerUrl,
    );
    if (!page) throw new Missing("VS Code's own page over the DevTools protocol");
    return JSON.parse(
      await cdpEvaluate(
        page.webSocketDebuggerUrl,
        `JSON.stringify((${expression})(document) ?? null)`,
      ),
    );
  }

  /** The notifications on the screen now: their words and their buttons, newest first. */
  async notices() {
    return this.inWorkbench(`(doc) =>
      [...doc.querySelectorAll(".notifications-toasts .notification-list-item")]
        .filter((n) => n.getClientRects().length > 0)
        .map((n) => ({
          text: ${PLAIN}(n.querySelector(".notification-list-item-message")?.innerText),
          buttons: [...n.querySelectorAll(".notification-list-item-buttons-container .monaco-button")]
            .map((b) => ${PLAIN}(b.innerText)).filter(Boolean),
        }))`);
  }

  /** Waits for a notification on the screen that holds every one of `words`. */
  async notice(words, ms = 20_000) {
    const all = [words].flat();
    let seen = [];
    return this.until(
      `a notification with ${all.map((w) => JSON.stringify(w)).join(" and ")}`,
      async () => {
        seen = await this.notices();
        return seen.find((n) => all.every((w) => n.text.includes(w)));
      },
      ms,
      200,
    ).catch((error) => {
      throw new Missing(
        `${error.message} On the screen: ${seen.map((n) => JSON.stringify(n.text)).join(", ") || "none"}`,
      );
    });
  }

  /** Presses a button of the notification that holds `words`, as a person does. */
  async pressNotice(words, button) {
    const pressed = await this.inWorkbench(`(doc) => {
      const plain = ${PLAIN};
      const notice = [...doc.querySelectorAll(".notifications-toasts .notification-list-item")]
        .find((n) => plain(n.querySelector(".notification-list-item-message")?.innerText)
          .includes(${JSON.stringify(words)}));
      const b = [...(notice?.querySelectorAll(".notification-list-item-buttons-container .monaco-button") ?? [])]
        .find((x) => plain(x.innerText) === ${JSON.stringify(button)});
      if (!b) return null;
      b.click();
      return true;
    }`);
    if (!pressed) throw new Missing(`the button "${button}" of the notification "${words}"`);
    this.log(`pressed "${button}" in the notification "${words}"`);
  }

  /** The texts of the status bar's items, as a person reads them. */
  async statusBar() {
    return this.inWorkbench(`(doc) =>
      [...doc.querySelectorAll(".part.statusbar .statusbar-item")]
        .filter((n) => n.getClientRects().length > 0)
        .map((n) => ${PLAIN}(n.innerText)).filter(Boolean)`);
  }

  /** Opens the folds of the LEMON tab whose hidden words match `re`, outermost first, as a person does. */
  async unfold(re) {
    for (let i = 0; i < 4; i += 1) {
      const opened = await this.inWebviews(`(doc) => {
        const re = new RegExp(${JSON.stringify(re.source.replace(/^\^/, ""))});
        const fold = [...doc.querySelectorAll("details:not([open])")].find(
          (n) => n.getClientRects().length > 0 && re.test(n.textContent.replace(/\\s+/g, " ")));
        const line = fold?.querySelector("summary");
        if (!line) return null;
        line.click();
        return line.innerText.replace(/\\s+/g, " ").trim();
      }`);
      if (opened.length === 0) return;
      this.log(`unfolded ${opened.map((x) => JSON.stringify(x)).join(", ")}`);
      await this.window.painted();
      await sleep(200);
    }
  }

  /** Scrolls the words that match `re` to the middle of the LEMON tab, and fails when they are not in it. */
  async reveal(rel, re) {
    const find = (act) => `(doc) => {
      const re = new RegExp(${JSON.stringify(re.source)});
      const own = (n) => n.innerText?.replace(/\\s+/g, " ").trim() ?? "";
      const at = [...doc.querySelectorAll("*")].findLast((n) => n.getClientRects().length > 0 && re.test(own(n)));
      if (!at) return null;
      if (${act}) at.scrollIntoView({ block: "center" });
      const box = at.getBoundingClientRect();
      const top = doc.elementFromPoint(box.left + 4, box.top + box.height / 2);
      return top && (at.contains(top) || top.contains(at)) ? "seen" : "covered";
    }`;
    // The journal has an event before the window has its row.
    let seen = [];
    await this.until(
      `${rel}: ${re} in the window`,
      async () => {
        await this.inWebviews(find(true));
        await sleep(400);
        seen = await this.inWebviews(find(false));
        return seen.includes("seen") ? true : undefined;
      },
      10_000,
      300,
    ).catch(() => {
      throw new Missing(`${rel}: ${re} is ${seen.length ? "covered" : "not in the window"}`);
    });
  }

  /**
   * Presses the button (or link) a person reads as `label` in a LEMON tab, once it can be pressed:
   * the page itself decides when, so the driver keeps no copy of its rules. `last` takes the last one
   * on the page, `within` looks only in one part of it (a selector), `what` for another control than a
   * button, and `times` presses it that often at once. Fails with whether the button was missing or off, and when several tabs have it: a
   * tab behind another keeps its page, and its button is not the one a person sees.
   */
  async press(
    label,
    { ms = 20_000, last = false, times = 1, within = null, what = "button, [role=button], a" } = {},
  ) {
    const find = (act) => `(doc) => {
      const re = ${label instanceof RegExp ? `new RegExp(${JSON.stringify(label.source)})` : null};
      const is = (text) => (re ? re.test(text ?? "") : text === ${JSON.stringify(String(label))});
      const from = ${within ? `doc.querySelector(${JSON.stringify(within)})` : "doc"};
      const all = [...(from?.querySelectorAll(${JSON.stringify(what)}) ?? [])].filter(
        (b) =>
          b.getClientRects().length > 0 &&
          (is(b.innerText.replace(/\\s+/g, " ").trim()) || is(b.getAttribute("aria-label"))),
      );
      const on = all.filter((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true");
      const button = on[${last ? "on.length - 1" : "0"}];
      if (${act} && button) for (let i = 0; i < ${times}; i += 1) button.click();
      return button ? "on" : all.length > 0 ? "off" : null;
    }`;
    let seen = [];
    await this.until(
      `the button "${label}"`,
      async () => {
        seen = await this.inWebviews(find(false));
        return seen.includes("on") ? true : undefined;
      },
      ms,
      300,
    ).catch(() => {
      throw new Missing(
        `the button "${label}" ${seen.length ? "is shown but cannot be pressed" : "is not on the screen"}`,
      );
    });
    if (seen.length > 1)
      throw new Missing(`one tab with the button "${label}" (${seen.length} LEMON tabs have it)`);
    await this.inWebviews(find(true));
    this.log(`pressed "${label}"${times > 1 ? ` ${times} times` : ""}`);
  }

  /** The language LEMON shows: the lemon.language setting, else VS Code's display language. */
  language() {
    const set = vscode.workspace.getConfiguration("lemon").get("language");
    if (set === "en" || set === "ko") return set;
    return vscode.env.language.toLowerCase().startsWith("ko") ? "ko" : "en";
  }

  /**
   * A sentence of the installed extension's catalog (l10n/webview.l10n.json or its .ko file, or
   * the bundle catalog with `{ bundle: true }`) in the language LEMON shows, placeholders filled.
   */
  l10n(key, args = {}, { language, bundle = false } = {}) {
    const lang = language ?? this.language();
    const base = bundle ? "bundle.l10n" : "webview.l10n";
    const file = path.join(
      this.ext.extensionPath,
      "l10n",
      lang === "ko" ? `${base}.ko.json` : `${base}.json`,
    );
    const messages = JSON.parse(fs.readFileSync(file, "utf8"));
    // A plural sentence has the keys <key>#one and <key>#other (the count picks one).
    const plural = typeof args.count === "number" ? (args.count === 1 ? "one" : "other") : "other";
    let text = messages[key] ?? messages[`${key}#${plural}`];
    if (typeof text !== "string") throw new Error(`The ${lang} catalog ${base} has no ${key}.`);
    for (const [name, value] of Object.entries(args))
      text = text.split(`{${name}}`).join(String(value));
    return text;
  }

  /**
   * Fails unless every text is shown in a LEMON webview now (the catalog sentences of the
   * language in use, placeholders already filled by the caller). Returns the texts found.
   */
  async seeText(what, texts, ms = 10_000) {
    let shown = [];
    await this.until(
      `${what}: the window showing ${texts.map((t) => JSON.stringify(t)).join(", ")}`,
      async () => {
        shown = await this.visibleTexts();
        const all = shown.join("\n").replace(/\s+/g, " ");
        return texts.every((t) => all.includes(t.replace(/\s+/g, " "))) ? true : undefined;
      },
      ms,
      500,
    );
    this.log(`seen ${what}: ${texts.map((t) => JSON.stringify(t)).join(", ")}`);
    return texts;
  }

  async identify(file) {
    const { stdout } = await exec("identify", ["-format", "%w %h %k", file]);
    const [width, height, colors] = stdout.trim().split(" ").map(Number);
    return { width, height, colors };
  }

  /** Closes every tab of a webview type (its viewType ends with `suffix`). */
  async closeTabs(suffix) {
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(suffix),
      );
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs, true);
    await sleep(300);
  }

  /** Every tab but the session window's. */
  otherTabs() {
    return vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          !(
            tab.input instanceof vscode.TabInputWebview &&
            tab.input.viewType.endsWith("lemon.session")
          ),
      );
  }

  /**
   * Closes them. Follow files can open the selected session's file again right after the select:
   * what it opens is closed until nothing else is shown.
   */
  async alone() {
    for (let i = 0; i < 4 && this.otherTabs().length > 0; i += 1) {
      await vscode.window.tabGroups.close(this.otherTabs(), true);
      await sleep(700);
    }
  }

  /** The session window, painted, as the only tab (followed files and other tabs are closed first). */
  async windowShot(rel, { unfold = false, reveal, part = false } = {}) {
    const take = (first) => ({
      tab: "lemon.session",
      frame: part,
      ready: async () => {
        await this.window.painted();
        await sleep(400);
        await this.window.painted();
        if (unfold && first) await this.unfold(reveal);
        if (unfold instanceof RegExp && first) await this.unfold(unfold);
        // The picture is taken without it too, and the scenario fails at its end.
        if (reveal) await this.reveal(rel, reveal).catch((error) => this.defer(error.message));
      },
    });
    // An agent that works on can open its next file while the picture is taken: the window is half
    // as wide then and folds its session list away, so the picture is taken again.
    for (let turn = 1; ; turn += 1) {
      await this.alone();
      const info = await this.shot(rel, take(turn === 1));
      if (this.otherTabs().length === 0) return info;
      if (turn === 3) {
        this.defer(`${rel}: ${this.otherTabs()[0].label} stands beside the session window.`);
        return info;
      }
    }
  }

  // ------------------------------------------------------------------------ the files

  /** Records a file of the evidence as written. */
  wrote(rel) {
    if (!this.files.includes(rel)) this.files.push(rel);
    this.log(`wrote ${rel}`);
  }

  /** Writes a text file of the evidence (skipped with --shots-only). */
  writeText(rel, text) {
    if (typeof text !== "string") throw new Error(`${rel}: ${typeof text} given, not a text.`);
    if (text.includes("[object Object]")) throw new Error(`${rel}: an object stands in the text.`);
    if (this.plan.shotsOnly) return;
    const out = path.join(this.plan.out, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, this.scrub(text));
    this.wrote(rel);
  }

  writeJson(rel, value) {
    this.writeText(rel, JSON.stringify(value, null, 2) + "\n");
  }

  /**
   * Paths shown relative to the workspace, the home folder as ~, the journal root as <root>; no
   * user name, account or token is written.
   */
  scrub(text) {
    let out = String(text);
    const pairs = [
      [this.plan.workspace, "."],
      [this.plan.root, "<root>"],
      [this.plan.home, "~"],
      [process.env.HOME ?? "", "~"],
      [this.plan.run, "<run>"],
    ].filter(([from]) => from && from.length > 1);
    for (const [from, to] of pairs) out = out.split(from).join(to);
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/g, "Bearer <hidden>");
    out = out.replace(
      /(token|secret|password|api[_-]?key|authorization)("?\s*[:=]\s*"?)[^"\s,}]+/gi,
      "$1$2<hidden>",
    );
    // What Claude Code's telemetry says about the account and its plugins (B03's exports).
    out = out.replace(
      /("(?:user\.id|user\.account_id|user\.account_uuid|organization\.id|plugin\.name|marketplace\.name)"\s*:\s*")[^"]*/g,
      "$1<hidden>",
    );
    out = out.replace(
      /[A-Za-z0-9._%+-]+@(?!example\.invalid)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
      "<email>",
    );
    return out;
  }

  rel(p) {
    const r = path.relative(this.plan.workspace, p);
    return r.startsWith("..") ? this.scrub(p) : r || ".";
  }

  /** The sha256 of a file, or "absent". */
  hash(file) {
    return fs.existsSync(file) ? sha256(fs.readFileSync(file)) : "absent";
  }

  // -------------------------------------------------------------------- the workspace

  git(...args) {
    return execFileSync("git", args, { cwd: this.plan.workspace, encoding: "utf8" }).trim();
  }

  /** A stand-in agent's scenario (section 7.9), read by the next stand-in of that tool to start. */
  standIn(tool, steps) {
    if (this.real) return;
    // A driven Claude Code runs the hooks LEMON gives it in --settings (section 7.2), as the real
    // agent does: they store each file's version before an edit (section 5.8).
    const scenario = tool === "claude" && Array.isArray(steps) ? { hooks: true, steps } : steps;
    fs.writeFileSync(path.join(this.plan.standin.dir, `${tool}.json`), JSON.stringify(scenario));
  }

  /** The prompt of a scenario: the same fixed text for real and stand-in agents. */
  prompt(name) {
    const text = this.scenario.prompts?.[name];
    if (!text) throw new Error(`The scenario file has no prompt ${name}.`);
    return text;
  }

  /** The `lemon` command of the root (section 21.1). */
  async lemonCli(...args) {
    const { stdout } = await exec(this.plan.lemonBin, args, {
      cwd: this.plan.workspace,
      env: { ...process.env, LEMON_ROOT: this.plan.root },
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  }

  // ---------------------------------------------------------------------- the terminal

  /** A VS Code terminal in the workspace with shell integration. */
  async terminal(name) {
    const terminal = vscode.window.createTerminal({ name, cwd: this.plan.workspace });
    terminal.show(false);
    await this.until(
      `shell integration in the ${name} terminal`,
      () => terminal.shellIntegration,
      30_000,
    );
    return terminal;
  }

  /**
   * Types a command into a terminal as the person does (the keys reach the shell; shell
   * integration reports its start and end) and resolves with its exit code once it ended.
   */
  async typeCommand(terminal, command, ms = 120_000) {
    let exitCode;
    let ended = false;
    // The run is known by its terminal and its time, not by its text: with bash's HISTCONTROL at
    // ignorespace or ignoreboth (Debian's and Ubuntu's .bashrc) VS Code names a pipeline by its
    // first command only.
    let run;
    const starts = vscode.window.onDidStartTerminalShellExecution((event) => {
      if (event.terminal === terminal) run ??= event.execution;
    });
    const ends = vscode.window.onDidEndTerminalShellExecution((event) => {
      if (event.terminal !== terminal || event.execution !== run) return;
      exitCode = event.exitCode;
      ended = true;
    });
    try {
      terminal.show(false);
      terminal.sendText(command, true);
      this.log(`typed in the terminal: ${command}`);
      await this.until(`the end of ${command}`, () => (ended ? true : undefined), ms, 200);
      return exitCode;
    } finally {
      starts.dispose();
      ends.dispose();
    }
  }

  /**
   * Keeps what an agent showed in a terminal beside the driver's log (<run>/terminal-<name>.log,
   * kept with the logs of a failed scenario), scrubbed like every other file.
   */
  keepScreen(name, raw) {
    if (!raw) return;
    const file = path.join(
      path.dirname(this.plan.log),
      `terminal-${name.replace(/\W+/g, "-")}.log`,
    );
    fs.appendFileSync(file, `\n--- ${new Date().toISOString()}\n${this.scrub(raw)}\n`);
  }

  // --------------------------------------------------------------------------- the end

  need(rel) {
    if (!this.files.includes(rel)) this.missing.push(rel);
  }

  /**
   * A failed check that does not stop the scenario: the rest of its evidence is still made, and the
   * scenario fails at the end naming it.
   */
  defer(message) {
    this.deferred.push(message);
    this.log(`FAILED (the scenario goes on and fails at the end): ${message}`);
  }

  finish(error) {
    const messages = [
      ...(error ? [error instanceof Error ? error.message : String(error)] : []),
      ...this.deferred,
    ];
    const result = {
      ok: messages.length === 0 && this.missing.length === 0,
      files: this.files,
      missing: this.missing,
      error: messages.length ? messages.join(" | ") : null,
      ms: Date.now() - this.started,
    };
    fs.writeFileSync(this.plan.result, JSON.stringify(result, null, 2));
    return result;
  }
}

/** Runtime.evaluate over one DevTools target's WebSocket; resolves the value (a string). */
function cdpEvaluate(url, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("DevTools timed out"));
    }, 5000);
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      if (message.result?.result?.type === "string") resolve(message.result.result.value);
      else
        reject(
          new Error(
            JSON.stringify(message.result?.exceptionDetails ?? message.error ?? "no value"),
          ),
        );
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("DevTools socket error"));
    };
  });
}

module.exports = { Driver, Missing, sleep, sha256, FRAME, TOOLS };
