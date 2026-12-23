// The VS Code window of the demo (tests/ext/demo.mjs), used the way a person uses it: real mouse and
// key events through the DevTools port on 127.0.0.1, into the workbench and into the pages of the
// extension, and full-window frames of what is on the screen. Nothing here calls the extension or
// posts a message for it: a button is pressed where it is drawn.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The size every frame has: 1920x1200 drawn at 1.25, so a frame is 2400x1500 pixels. */
export const SIZE = { width: 1920, height: 1200, scale: 1.25 };

/** Waits until `check` gives something true; throws with what it waited for. */
export async function until(what, check, ms = 30_000, every = 200) {
  const end = Date.now() + ms;
  let last = null;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
      last = null;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end)
      throw new Error(
        `Waited ${Math.round(ms / 1000)} s for ${what}${last ? ` (${last.message})` : ""}.`,
      );
    await sleep(every);
  }
}

/** A virtual display of this driver's own; resolves { display, stop }. */
export async function startDisplay() {
  const child = spawn(
    "Xvfb",
    ["-displayfd", "3", "-screen", "0", "2560x1600x24", "-nolisten", "tcp"],
    { stdio: ["ignore", "ignore", "ignore", "pipe"] },
  );
  const display = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Xvfb ended before it named its display.")));
    child.stdio[3].once("data", (data) => resolve(":" + String(data).trim()));
  });
  return { display, pid: child.pid, stop: () => child.kill("SIGTERM") };
}

/**
 * Starts VS Code on `folder` with a DevTools port the system chooses (127.0.0.1 only) and resolves
 * its window. `profile` is the name of the VS Code profile the window opens in. With `asks` the
 * questions the desktop would draw are answered by their buttons, through VS Code's own inspector.
 */
export async function launch({ vscode, userData, extensions, profile, folder, env, log, asks }) {
  const portFile = join(userData, "DevToolsActivePort");
  rmSync(portFile, { force: true });
  rmSync(log, { force: true });
  const args = [
    folder,
    ...(userData ? [`--user-data-dir=${userData}`] : []),
    ...(extensions ? [`--extensions-dir=${extensions}`] : []),
    "--profile",
    profile,
    "--new-window",
    "--remote-debugging-port=0",
    "--ozone-platform=x11",
    "--disable-gpu",
    `--force-device-scale-factor=${SIZE.scale}`,
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
    "--no-sandbox-warning",
    // The folder is the demo's own; the setting would have to be one of the whole program.
    "--disable-workspace-trust",
    ...(asks ? ["--inspect=127.0.0.1:0"] : []),
  ];
  const child = spawn(vscode, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => writeFileSync(log, data, { flag: "a" }));
  let ended = false;
  child.once("exit", () => (ended = true));
  const port = await until(
    "the DevTools port of VS Code",
    () => {
      if (ended) throw new Error("VS Code ended.");
      return existsSync(portFile) && readFileSync(portFile, "utf8").split("\n")[0];
    },
    60_000,
  );
  const client = await connect(port);
  const page = await until("the VS Code window", async () =>
    (await client.targets()).find(
      (t) => t.type === "page" && /\/workbench(-dev)?\.html/.test(t.url),
    ),
  );
  const window = new Window(client, await client.attach(page.targetId));
  const inspector = asks
    ? await connect(await until("the inspector", () => inspectorIn(log)))
    : null;
  if (inspector) {
    await inspector.evaluate(undefined, `(${holdQuestions})()`);
    window.native = (label) =>
      inspector.evaluate(undefined, `globalThis.__lemonAsks(${JSON.stringify(label)})`);
  }
  await window.prepare();
  await until("the workbench", () => window.page("!!document.querySelector('.monaco-workbench')"));
  return {
    window,
    pid: child.pid,
    kill: () => child.kill("SIGTERM"),
    /** Quits as a person does, with the key; VS Code saves the state of its window then. */
    async quit() {
      // The page is gone before it can answer the key.
      window.key("ctrl+q").catch(() => undefined);
      if (inspector) {
        // The person's settings may ask before VS Code quits. At the end the program waits until its
        // debugger lets go, and says so in its log.
        const done = () => ended || /Waiting for the debugger/.test(readFileSync(log, "utf8"));
        await until("VS Code to close its window", async () => {
          for (const label of ["Exit", "Quit"])
            if (!done())
              await Promise.race([window.question(label).catch(() => false), sleep(400)]);
          return done();
        });
        inspector.close();
      }
      await until("VS Code to quit", () => ended, 30_000);
      client.close();
    },
    async stop() {
      inspector?.close();
      client.close();
      if (!ended) child.kill("SIGTERM");
      await until("VS Code to end", () => ended, 20_000).catch(() => child.kill("SIGKILL"));
    },
  };
}

/** The port of the inspector VS Code named in its log. */
function inspectorIn(log) {
  if (!existsSync(log)) return null;
  return /Debugger listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(readFileSync(log, "utf8"))?.[1];
}

/** What runs in VS Code's main process: a question of the desktop waits until its button is named. */
function holdQuestions() {
  const { dialog } = process
    .getBuiltinModule("node:module")
    .createRequire(process.resourcesPath + "/app/package.json")("electron");
  const plain = (button) => button.replace(/[_&]/g, "");
  const questions = [];
  dialog.showMessageBox = (...args) =>
    new Promise((resolve) => questions.push({ ...args.at(-1), resolve }));
  globalThis.__lemonAsks = (label) => {
    const found = questions.findIndex((q) => q.buttons.some((b) => plain(b).includes(label)));
    if (found < 0) return false;
    const [{ buttons, resolve }] = questions.splice(found, 1);
    const response = buttons.findIndex((b) => plain(b).includes(label));
    resolve({ response, checkboxChecked: false });
    return true;
  };
}

const KEYS = {
  enter: ["Enter", "Enter", 13, "\r"],
  escape: ["Escape", "Escape", 27],
  tab: ["Tab", "Tab", 9],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  up: ["ArrowUp", "ArrowUp", 38],
  down: ["ArrowDown", "ArrowDown", 40],
  left: ["ArrowLeft", "ArrowLeft", 37],
  right: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  f1: ["F1", "F1", 112],
  f6: ["F6", "F6", 117],
};

function keyOf(name) {
  const known = KEYS[name.toLowerCase()];
  if (known) return { key: known[0], code: known[1], vk: known[2], text: known[3] };
  const upper = name.toUpperCase();
  const code = /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(name) ? `Digit${name}` : "";
  return { key: name, code, vk: upper.charCodeAt(0), text: name };
}

/** Runs in a page: finds the shown elements of a selector, by their words too. */
const FINDER = `(doc, q) => {
  const words = (e) => (e.innerText ?? e.textContent ?? "").replace(/\\s+/g, " ").trim();
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    const s = doc.defaultView.getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const scope = q.within ? doc.querySelector(q.within) : doc;
  if (!scope) return [];
  let all = [...scope.querySelectorAll(q.css)].filter(shown);
  if (q.text !== undefined) all = all.filter((e) => words(e) === q.text);
  if (q.has !== undefined) all = all.filter((e) => words(e).includes(q.has));
  if (q.label !== undefined)
    all = all.filter((e) => (e.getAttribute("aria-label") ?? "").includes(q.label));
  return all;
}`;

export class Window {
  constructor(client, session) {
    this.client = client;
    this.session = session;
    this.attached = new Map();
    /** The size the page is laid out at when the window itself could not be made that size. */
    this.laidOut = null;
    /** Answers a question the desktop draws: (label) => true when there was one. */
    this.native = null;
  }

  /** An expression's value in the workbench page. */
  page(expression) {
    return this.client.evaluate(this.session, expression);
  }

  /**
   * The window at the size of the frames, and as if it had the keyboard's focus. The window itself
   * is made that size; where the desktop does not allow it (a Wayland window of the person's own),
   * the page is laid out at that size instead.
   */
  async prepare(size = SIZE) {
    await this.client.send("Emulation.setFocusEmulationEnabled", { enabled: true }, this.session);
    if (this.client.grow) {
      await this.client.grow();
      await until("a window of 1600x1000 pixels or more", () =>
        this.page(
          "innerWidth >= 1500 && innerWidth * devicePixelRatio >= 1600 && innerHeight * devicePixelRatio >= 1000",
        ),
      );
      await sleep(500);
      return;
    }
    const fits = () =>
      this.page(
        `innerWidth === ${size.width} && innerHeight === ${size.height} && devicePixelRatio === ${size.scale}`,
      );
    await this.page(`window.moveTo(0, 0), window.resizeTo(${size.width}, ${size.height})`);
    for (let i = 0; i < 20 && !(await fits()); i += 1) await sleep(100);
    if (await fits()) return;
    this.laidOut = size;
    await this.layOut();
  }

  /** The page at `laidOut`, whatever the window's own size is. */
  async layOut() {
    const { width, height, scale } = this.laidOut;
    await this.client.send(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: scale, mobile: false },
      this.session,
    );
  }

  // ------------------------------------------------------------------------- the extension's pages

  /** The extension's pages on the screen: { view, session, x, y, width, height }. */
  async views() {
    const targets = (await this.client.targets()).filter(
      (t) => t.type === "iframe" && t.url.startsWith("vscode-webview://"),
    );
    const out = [];
    for (const target of targets) {
      const id = /[?&]id=([^&]+)/.exec(target.url)?.[1];
      if (!id) continue;
      const box = await this.page(`(() => {
        const frame = [...document.querySelectorAll("iframe.webview")].find((f) => f.src.includes("id=${id}"));
        if (!frame) return null;
        const r = frame.getBoundingClientRect();
        const s = getComputedStyle(frame);
        const wrap = frame.parentElement ? getComputedStyle(frame.parentElement) : s;
        if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || wrap.visibility === "hidden") return null;
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      })()`);
      if (!box) continue;
      if (!this.attached.has(target.targetId))
        this.attached.set(target.targetId, await this.client.attach(target.targetId));
      const session = this.attached.get(target.targetId);
      const view = await this.client
        .evaluate(
          session,
          'document.getElementById("active-frame")?.contentDocument?.body?.dataset.view ?? null',
        )
        .catch(() => null);
      if (view) out.push({ view, session, ...box });
    }
    return out;
  }

  /** The shown page of one kind (`session`, `mapPanel`, `changes`, ...), or null. */
  async view(kind) {
    return (await this.views()).find((v) => v.view === kind) ?? null;
  }

  /** Runs `fn(doc, arg)` in a page of the extension that is on the screen. */
  async inView(kind, fn, arg = null) {
    const view = await this.view(kind);
    if (!view) return null;
    return this.client.evaluate(
      view.session,
      `(${fn})(document.getElementById("active-frame").contentDocument, ${JSON.stringify(arg)})`,
    );
  }

  /** The words of a page of the extension, as a person reads them. */
  async words(kind, css = "body") {
    return (
      (await this.inView(
        kind,
        '(doc, css) => [...doc.querySelectorAll(css)].map((e) => e.innerText).join("\\n")',
        css,
      )) ?? ""
    );
  }

  /** Where a control is on the screen, or null; `where` is "workbench" or the kind of a page. */
  async locate(where, query) {
    const run = (doc) => `(() => {
      const [found] = (${FINDER})(${doc}, ${JSON.stringify(query)}).slice(${query.nth ?? 0});
      if (!found) return null;
      // The session window fills its page and only its parts scroll, so the page itself stays.
      const page = found.ownerDocument.querySelector(".session-window") && found.ownerDocument.scrollingElement;
      const top = page?.scrollTop;
      found.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (page) page.scrollTop = top;
      const r = found.getBoundingClientRect();
      return {
        x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height,
        disabled: found.disabled === true || found.getAttribute("aria-disabled") === "true",
      };
    })()`;
    if (where === "workbench") return this.page(run("document"));
    const view = await this.view(where);
    if (!view) return null;
    const at = await this.client.evaluate(
      view.session,
      run('document.getElementById("active-frame").contentDocument'),
    );
    return at && { ...at, x: at.x + view.x, y: at.y + view.y };
  }

  // ------------------------------------------------------------------------------ mouse and keys

  async mouse(type, x, y, extra = {}) {
    await this.client.send("Input.dispatchMouseEvent", { type, x, y, ...extra }, this.session);
  }

  async clickAt(x, y, { count = 1, button = "left", modifiers = 0 } = {}) {
    await this.mouse("mouseMoved", x, y, { modifiers });
    for (let i = 1; i <= count; i += 1) {
      await this.mouse("mousePressed", x, y, { button, clickCount: i, modifiers });
      // A press that closes its own page can take the answer to the release with it: the release was
      // sent, and what it did is what the caller looks for on the screen.
      const released = this.mouse("mouseReleased", x, y, { button, clickCount: i, modifiers });
      released.catch(() => undefined);
      await Promise.race([released, sleep(2000)]);
    }
  }

  /**
   * Presses `label` in a question of VS Code when one is on the screen. window.dialogStyle belongs to
   * the default profile, so in a person's VS Code the desktop may draw the question instead: that one
   * is `native`'s, which `launch` and person.mjs give.
   */
  async question(label) {
    const at = await this.locate("workbench", {
      css: ".monaco-dialog-box .monaco-button",
      has: label,
    });
    if (at) await this.clickAt(at.x, at.y);
    return at ? true : ((await this.native?.(label)) ?? false);
  }

  async confirm(label) {
    await until(`the question with ${label}`, () => this.question(label), 15_000);
  }

  /** Waits for a control that can be pressed and presses it. */
  async click(where, query, { ms = 15_000, ...options } = {}) {
    const at = await until(
      `${JSON.stringify(query)} in ${where}`,
      async () => {
        const found = await this.locate(where, query);
        return found && !found.disabled ? found : null;
      },
      ms,
    );
    // A notification lies over the target: a person closes it first.
    const covered = await this.page(
      `!!document.elementFromPoint(${at.x}, ${at.y})?.closest(".notifications-toasts")`,
    );
    if (covered && !query.css.includes("notification")) await this.closeToasts();
    await this.clickAt(at.x, at.y, options);
    return at;
  }

  /** Drags with the left button, as a person moves the border between two editors. */
  async drag(from, to) {
    await this.mouse("mouseMoved", from.x, from.y);
    await this.mouse("mousePressed", from.x, from.y, { button: "left", clickCount: 1 });
    for (let i = 1; i <= 12; i += 1) {
      await this.mouse(
        "mouseMoved",
        from.x + ((to.x - from.x) * i) / 12,
        from.y + ((to.y - from.y) * i) / 12,
        {
          button: "left",
          buttons: 1,
        },
      );
      await sleep(16);
    }
    await this.mouse("mouseReleased", to.x, to.y, { button: "left", clickCount: 1 });
  }

  /** Opens a file of the folder with Go to File; `side` opens it beside the active editor. */
  async openFile(path, { side = false } = {}) {
    await this.key("ctrl+p");
    await until("Go to File", () =>
      this.page(
        "!!document.querySelector('.quick-input-widget:not([style*=\"display: none\"]) input')",
      ),
    );
    await this.paste(path);
    const name = path.split("/").pop();
    await until(`${path} in Go to File`, () =>
      this.page(`(() => {
        const row = document.querySelector(".quick-input-widget .monaco-list-row.focused");
        return !!row && row.innerText.includes(${JSON.stringify(name)});
      })()`),
    );
    // The button of the row, not Ctrl+Enter: LEMON's own Send has that key while its window is active.
    if (side)
      await this.click("workbench", {
        css: ".quick-input-widget .monaco-list-row.focused .action-label",
        label: "Open to the Side",
      });
    else await this.key("enter");
    await until(`the tab of ${name}`, async () =>
      (await this.tabs()).some((t) => t.active && t.name === name),
    );
    // When Go to File closes, VS Code gives the focus back to the page that had it, and with a page
    // of the extension that can come after the file has opened: the caret is then in the hidden page.
    // Or the caret is in the text and the page's group is still the active one: a click into the text
    // changes nothing then. A person clicks the tab, and into the text.
    await sleep(900);
    if (!(await this.editorFocused())) {
      await this.click("workbench", {
        css: `.tabs-container .tab.active[data-resource-name=${JSON.stringify(name)}]`,
      });
      await this.clickText(name);
    }
    await until(`the focus in ${name}`, () => this.focusInEditor());
  }

  /** A click behind the text of the first line of the editor whose tab is `name`. */
  async clickText(name) {
    const at = await this.page(`(() => {
      const group = [...document.querySelectorAll(".editor-group-container")].find((e) =>
        e.querySelector(".tab.active")?.getAttribute("data-resource-name") === ${JSON.stringify(name)});
      const editor = group?.querySelector(".monaco-editor");
      const [first] = [...(editor?.querySelectorAll(".view-line") ?? [])]
        .map((e) => e.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      if (!first) return null;
      const box = editor.querySelector(".lines-content").parentElement.getBoundingClientRect();
      return { x: box.right - 160, y: first.y + first.height / 2 };
    })()`);
    if (at) await this.clickAt(at.x, at.y);
  }

  /** The caret at the end of a line of the active editor, by Go to Line. */
  async goToLine(line) {
    const input = ".quick-input-widget:not([style*='display: none']) input";
    await this.key("ctrl+g");
    await until("Go to Line", () =>
      this.page(`!!document.querySelector(${JSON.stringify(input)})`),
    );
    await this.key("ctrl+a");
    await this.paste(`:${line}`);
    await sleep(300);
    await this.key("enter");
    await until(`the caret on line ${line}`, () =>
      this.page(`!document.querySelector(${JSON.stringify(input)}) &&
        /^Ln ${line}, /.test(document.querySelector("[id='status.editor.selection']")?.innerText ?? "")`),
    );
    await until("the focus in the editor", () => this.focusInEditor());
    await this.key("end");
  }

  /** The boxes of the editor groups, left to right and top to bottom. */
  groups() {
    return this.page(`[...document.querySelectorAll(".editor-group-container")].map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, active: e.classList.contains("active"),
        tab: e.querySelector(".tab.active")?.getAttribute("data-resource-name") ?? "" };
    }).sort((a, b) => a.x - b.x || a.y - b.y)`);
  }

  /** The pointer leaves what it pressed, so no frame shows a hover or a tooltip. */
  async rest() {
    await this.mouse("mouseMoved", SIZE.width / 2, 3);
  }

  /** A key with its modifiers, as `ctrl+shift+p`. */
  async key(chord) {
    const parts = chord.split("+");
    const { key, code, vk, text } = keyOf(parts.pop());
    const modifiers = parts.reduce(
      (sum, m) => sum + ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[m.toLowerCase()] ?? 0),
      0,
    );
    const common = { key, code, windowsVirtualKeyCode: vk, modifiers };
    const typed = text !== undefined && (modifiers & 7) === 0 ? { text } : {};
    await this.client.send(
      "Input.dispatchKeyEvent",
      { type: typed.text ? "keyDown" : "rawKeyDown", ...common, ...typed },
      this.session,
    );
    await this.client.send("Input.dispatchKeyEvent", { type: "keyUp", ...common }, this.session);
  }

  /** Text into what has the focus, at once, as a paste. */
  async paste(text) {
    await this.client.send("Input.insertText", { text }, this.session);
  }

  /** Text key by key, as a person types it. */
  async type(text, every = 45) {
    for (const letter of text) {
      if (letter === "\n") await this.key("enter");
      else
        await this.client.send(
          "Input.dispatchKeyEvent",
          { type: "char", text: letter, key: letter },
          this.session,
        );
      await sleep(every);
    }
  }

  /** A command from the Command Palette, chosen by its title. */
  async command(title) {
    await this.key("f1");
    await until("the Command Palette", () =>
      this.page(
        "!!document.querySelector('.quick-input-widget:not([style*=\"display: none\"]) input')",
      ),
    );
    await this.paste(title);
    // The palette puts what was used last first, so the row is chosen by its whole name.
    const row = await until(`the command ${title}`, () =>
      this.page(`(() => {
        const name = (row) => (row.querySelector(".label-name") ?? row).innerText.trim();
        const row = [...document.querySelectorAll(".quick-input-widget .monaco-list-row")].find(
          (row) => name(row) === ${JSON.stringify(title)},
        );
        const box = row?.getBoundingClientRect();
        return box && box.height > 0
          ? { x: box.x + Math.min(box.width / 2, 120), y: box.y + box.height / 2 }
          : null;
      })()`),
    );
    await this.clickAt(row.x, row.y);
    // Closed, or already the list the command itself asks with.
    await until("the Command Palette closed", () =>
      this.page(
        "!document.querySelector('.quick-input-widget:not([style*=\"display: none\"]) input')?.value.startsWith('>')",
      ),
    );
  }

  // ------------------------------------------------------------------------------------- reading

  /** Closes the notifications on the screen, each by its own button. */
  async closeToasts() {
    for (let i = 0; i < 8; i += 1) {
      const box = await this.locate("workbench", {
        css: ".notifications-toasts .notification-list-item",
      });
      if (!box) return;
      await this.mouse("mouseMoved", box.x, box.y);
      await sleep(200);
      const close = await this.locate("workbench", {
        css: ".notifications-toasts .codicon-notifications-clear",
      });
      if (close) await this.clickAt(close.x, close.y);
      await sleep(350);
    }
  }

  /** The notifications on the screen: their words and their buttons. */
  toasts() {
    return this
      .page(`[...document.querySelectorAll(".notifications-toasts .notification-list-item")].map((e) => ({
      text: e.querySelector(".notification-list-item-message")?.innerText ?? "",
      source: e.querySelector(".notification-list-item-source")?.innerText ?? "",
      buttons: [...e.querySelectorAll(".monaco-button")].map((b) => b.innerText),
    }))`);
  }

  /** The titles of the editor tabs, the active one of each group marked. */
  tabs() {
    return this.page(`[...document.querySelectorAll(".tabs-container .tab")].map((e) => ({
      name: e.getAttribute("data-resource-name") ?? e.innerText.trim(),
      active: e.classList.contains("active"),
    }))`);
  }

  /** The words of the status bar. */
  status() {
    return this.page('document.querySelector(".part.statusbar")?.innerText ?? ""');
  }

  /**
   * Whether the focus is in a text editor of the workbench (not in a page of the extension), and VS
   * Code takes the editor's group for the active one: Ctrl+S and the status bar go by the group.
   */
  editorFocused() {
    return this.page(
      '!!document.activeElement?.closest?.(".editor-group-container.active .monaco-editor")',
    );
  }

  /** The same for a wait, which says at its end where the focus is instead. */
  async focusInEditor() {
    if (await this.editorFocused()) return true;
    const where = await this.page(`(() => {
      const e = document.activeElement;
      const group = document.querySelector(".editor-group-container.active .tab.active");
      return [document.hasFocus() ? "" : "the window has no focus;", e?.tagName, e?.className,
        "and the active group shows", group?.getAttribute("data-resource-name")].join(" ");
    })()`);
    throw new Error(`the focus is in: ${where.trim()}`);
  }

  // -------------------------------------------------------------------------------------- frames

  /** The whole window as a PNG file. */
  async shot(path) {
    const { data } = await this.client.send(
      "Page.captureScreenshot",
      { format: "png", captureBeyondViewport: false },
      this.session,
    );
    writeFileSync(path, Buffer.from(data, "base64"));
    if (this.laidOut) {
      // After a picture of a page laid out at another size, Chromium sends no click to the pages
      // inside it until that size is set anew.
      await this.client.send("Emulation.clearDeviceMetricsOverride", {}, this.session);
      await sleep(200);
      await this.layOut();
      await sleep(400);
    }
    return path;
  }
}
