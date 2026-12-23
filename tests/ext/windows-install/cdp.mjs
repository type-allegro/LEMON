// The window of a VS Code started with --remote-debugging-port=0, over the DevTools protocol on
// 127.0.0.1 (tests/ext/windows-install.mjs): what it shows (the text of the workbench and of LEMON's
// webviews), what a person does in it (the mouse and the keyboard, sent to the window's page, which
// routes them to the webview under the pointer or with the focus) and frames of the whole window
// (Page.captureScreenshot of the window's page, which holds its webviews). No other tool is used, so
// the window needs neither the front of the screen nor the person's pointer.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * How long anything on the screen may take before the run gives up. It tells a window that hangs
 * from one that is slow; how long the parts took is in the report's timings.
 */
export const WAIT = 60_000;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A step the run needed and did not see; the message names it. */
export class Missing extends Error {}

/** Polls `probe` until it gives a value that is not undefined, null or false. */
export async function until(what, probe, ms = WAIT, interval = 150) {
  const end = Date.now() + ms;
  let last = null;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined && value !== null && value !== false) return value;
      last = null;
    } catch (error) {
      // A frame can go away between two calls (a webview that is drawn again): ask again.
      if (error instanceof Missing) throw error;
      last = error;
    }
    if (Date.now() > end)
      throw new Missing(
        `Timed out after ${Math.round(ms / 1000)} s waiting for ${what}.${last ? ` Last error: ${last.message}` : ""}`,
      );
    await sleep(interval);
  }
}

const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  F1: { code: "F1", keyCode: 112 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  End: { code: "End", keyCode: 35 },
  Delete: { code: "Delete", keyCode: 46 },
};

/**
 * Runs in a page: the visible text of an element and everything under it. `find` returns the first
 * element of `selector` whose text matches and that has a size; `text` null takes any.
 */
const FIND = `(doc, selector, text, exact) => {
  const squeeze = (s) => String(s ?? "").replace(/\\s+/g, " ").trim();
  for (const el of doc.querySelectorAll(selector)) {
    const shown = squeeze(el.innerText || el.getAttribute("aria-label") || el.value || el.textContent);
    if (text !== null && !(exact ? shown === text : shown.includes(text))) continue;
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) return el;
  }
  return null;
}`;

export class Window {
  /** Connects to the VS Code whose user-data folder is `userData`. */
  static async connect(userData, ms = 3 * WAIT) {
    const file = join(userData, "DevToolsActivePort");
    const port = await until(
      "the DevTools port of VS Code",
      () =>
        existsSync(file) ? Number(readFileSync(file, "utf8").split("\n")[0].trim()) : undefined,
      ms,
    );
    const window = new Window(port);
    await until("the workbench page of VS Code", () => window.attach(), ms, 300);
    return window;
  }

  constructor(port) {
    this.port = port;
    this.next = 1;
    this.waiting = new Map();
    this.sockets = new Map();
  }

  async targets() {
    return (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
  }

  async attach() {
    const page = (await this.targets()).find(
      (t) => t.type === "page" && /workbench\.(esm\.)?html/.test(t.url),
    );
    if (!page) return false;
    this.page = page.webSocketDebuggerUrl;
    // The page acts as a focused one without the window coming to the front of the screen.
    await this.call(this.page, "Emulation.setFocusEmulationEnabled", { enabled: true });
    return this.evaluate(`!!document.querySelector(".monaco-workbench .activitybar")`);
  }

  socket(url) {
    const open = this.sockets.get(url);
    if (open) return open;
    const ready = new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.onopen = () => resolve(socket);
      socket.onerror = () => reject(new Error("DevTools socket error"));
      socket.onclose = () => {
        this.sockets.delete(url);
        for (const [id, call] of this.waiting)
          if (call.url === url) {
            this.waiting.delete(id);
            call.reject(new Error("The DevTools connection closed."));
          }
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        const call = this.waiting.get(message.id);
        if (!call) return;
        this.waiting.delete(message.id);
        if (message.error) call.reject(new Error(`${call.method}: ${message.error.message}`));
        else call.resolve(message.result);
      };
    });
    this.sockets.set(url, ready);
    ready.catch(() => this.sockets.delete(url));
    return ready;
  }

  async call(url, method, params = {}, ms = WAIT) {
    const socket = await this.socket(url);
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${method} did not answer in ${ms / 1000} s.`));
      }, ms);
      const done = (settle) => (value) => {
        clearTimeout(timer);
        settle(value);
      };
      this.waiting.set(id, { url, method, resolve: done(resolve), reject: done(reject) });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, url = this.page) {
    const answer = await this.call(url, "Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (answer.exceptionDetails)
      throw new Error(
        answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text,
      );
    return answer.result.value;
  }

  // ------------------------------------------------------------------------------- webviews

  /**
   * LEMON's webviews that show now: `{ view, url, x, y, width, height }`, `view` being the page's
   * data-view (session, map, changes, …) and x, y where its content starts in the window.
   */
  async webviews() {
    const frames = (await this.targets()).filter(
      (t) => t.type === "iframe" && /extensionId=type-allegro\.lemon-vscode/.test(t.url),
    );
    const out = [];
    for (const frame of frames) {
      const id = /[?&]id=([^&]+)/.exec(frame.url)?.[1];
      if (!id || !frame.webSocketDebuggerUrl) continue;
      // The hidden webviews of other tabs stay in the page without a size.
      const box = await this.evaluate(`(() => {
        for (const el of document.querySelectorAll("iframe.webview")) {
          if (!el.src.includes(${JSON.stringify(id)}) && el.name !== ${JSON.stringify(id)}) continue;
          const b = el.getBoundingClientRect();
          const shown = getComputedStyle(el).visibility !== "hidden" && b.width > 0 && b.height > 0;
          return shown ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
        }
        return null;
      })()`);
      if (!box) continue;
      const view = await this.evaluate(
        `document.querySelector("iframe#active-frame")?.contentDocument?.body?.dataset.view ?? null`,
        frame.webSocketDebuggerUrl,
      ).catch(() => null);
      if (view) out.push({ view, url: frame.webSocketDebuggerUrl, ...box });
    }
    return out;
  }

  async webview(view) {
    return (await this.webviews()).find((w) => w.view === view) ?? null;
  }

  /** Evaluates `(doc) => …` in the document of a LEMON webview; undefined when it does not show. */
  async inView(view, body) {
    const frame = await this.webview(view);
    if (!frame) return undefined;
    return this.evaluate(
      `((doc) => { ${body} })(document.querySelector("iframe#active-frame").contentDocument)`,
      frame.url,
    );
  }

  /** The text a LEMON webview shows, white space squeezed; "" when it does not show. */
  async text(view, selector = "body") {
    const text = await this.inView(
      view,
      `return doc.querySelector(${JSON.stringify(selector)})?.innerText ?? "";`,
    );
    return String(text ?? "").replace(/\s+/g, " ");
  }

  /** Everything the window shows as text: the workbench, the terminal's rows and each webview. */
  async allText() {
    const parts = [
      await this.evaluate(
        `document.title + "\\n" + document.body.innerText + "\\n" + [...document.querySelectorAll(".xterm-rows > div")].map((d) => d.textContent).join("\\n") + "\\n" + [...document.querySelectorAll("[aria-label],[title]")].filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.getAttribute("aria-label") ?? "") + " " + (e.getAttribute("title") ?? "")).join("\\n")`,
      ),
    ];
    for (const { view } of await this.webviews())
      parts.push(String((await this.inView(view, "return doc.body.innerText;")) ?? ""));
    return parts.join("\n");
  }

  // ------------------------------------------------------------------- the mouse and the keys

  async mouse(x, y) {
    const at = { x, y, button: "left", clickCount: 1 };
    await this.call(this.page, "Input.dispatchMouseEvent", {
      ...at,
      type: "mouseMoved",
      button: "none",
      clickCount: 0,
    });
    await this.call(this.page, "Input.dispatchMouseEvent", { ...at, type: "mousePressed" });
    await this.call(this.page, "Input.dispatchMouseEvent", { ...at, type: "mouseReleased" });
  }

  /** Clicks the element of the workbench itself (not of a webview) that matches. */
  async clickWorkbench(selector, text = null, { exact = false, ms = WAIT } = {}) {
    const at = await until(
      `${text ?? selector} in the VS Code window`,
      () =>
        this.evaluate(`(() => {
          const el = (${FIND})(document, ${JSON.stringify(selector)}, ${JSON.stringify(text)}, ${exact});
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        })()`),
      ms,
    );
    await this.mouse(at.x, at.y);
  }

  /**
   * Clicks the element of a LEMON webview that matches, once it is enabled, in the view and has
   * kept its place for two reads, so that a click never lands on what moved under the pointer.
   */
  async click(view, selector, text = null, { exact = false, ms = WAIT } = {}) {
    let before = null;
    const at = await until(
      `${text ?? selector} in LEMON's ${view} page`,
      async () => {
        const frame = await this.webview(view);
        if (!frame) return undefined;
        const box = await this.evaluate(
          `(() => {
            const doc = document.querySelector("iframe#active-frame").contentDocument;
            const el = (${FIND})(doc, ${JSON.stringify(selector)}, ${JSON.stringify(text)}, ${exact});
            if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return null;
            const w = doc.defaultView;
            let b = el.getBoundingClientRect();
            if (b.top < 0 || b.bottom > w.innerHeight) {
              el.scrollIntoView({ block: "center" });
              b = el.getBoundingClientRect();
            }
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            const top = doc.elementFromPoint(x, y);
            return top && (el === top || el.contains(top) || top.contains(el)) ? { x, y } : null;
          })()`,
          frame.url,
        );
        if (!box) return undefined;
        const now = { x: Math.round(frame.x + box.x), y: Math.round(frame.y + box.y) };
        const same = before && before.x === now.x && before.y === now.y;
        before = now;
        return same ? now : undefined;
      },
      ms,
      120,
    );
    await this.mouse(at.x, at.y);
    return at;
  }

  async press(key, { ctrl = false, shift = false, alt = false } = {}) {
    const known = KEYS[key] ?? {
      code: `Key${key.toUpperCase()}`,
      keyCode: key.toUpperCase().charCodeAt(0),
    };
    const event = {
      key,
      code: known.code,
      windowsVirtualKeyCode: known.keyCode,
      modifiers: (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0),
    };
    await this.call(this.page, "Input.dispatchKeyEvent", {
      ...event,
      type: known.text ? "keyDown" : "rawKeyDown",
      ...(known.text ? { text: known.text } : {}),
    });
    await this.call(this.page, "Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  }

  /** Types into what has the focus. */
  async type(text) {
    await this.call(this.page, "Input.insertText", { text });
  }

  /**
   * Runs a command by its title: a click on the search box in the title bar, `>` and the title. The
   * mouse reaches the box wherever the keyboard focus is; right after a webview opened, the focus
   * can be in a frame that passes no key on to VS Code. VS Code closes the box when the focus moves,
   * as it does when the panel of a terminal that has just ended closes right after the click: the
   * box is clicked again until it stands at two looks in a row.
   */
  async command(title) {
    let clicked = 0;
    let looks = 0;
    await until("the search box of the title bar", async () => {
      const stands = await this.evaluate(
        `(() => { const i = document.querySelector(".quick-input-widget input"); return !!i && document.activeElement === i && i.getBoundingClientRect().width > 0; })()`,
      );
      looks = stands ? looks + 1 : 0;
      if (!stands && Date.now() - clicked > 2000) {
        await this.clickWorkbench(".command-center .command-center-quick-pick");
        clicked = Date.now();
      }
      return looks > 1;
    });
    await this.press("a", { ctrl: true });
    await this.type(`>${title}`);
    // Not always the first row: VS Code puts "Close All Editor Groups" before "Close Editor".
    await this.clickWorkbench(".quick-input-list .monaco-list-row .label-name", title, {
      exact: true,
    });
    await until("the command palette to close", () =>
      this.evaluate(
        `(() => { const w = document.querySelector(".quick-input-widget"); return !w || getComputedStyle(w).display === "none"; })()`,
      ),
    );
  }

  // -------------------------------------------------------------------------------- frames

  /** A PNG of the whole window. */
  async capture() {
    const { data } = await this.call(this.page, "Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  }

  async size() {
    return this.evaluate(`({ width: window.innerWidth, height: window.innerHeight })`);
  }

  async close() {
    for (const socket of this.sockets.values()) (await socket.catch(() => null))?.close();
    this.sockets.clear();
  }
}
