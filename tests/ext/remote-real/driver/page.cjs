"use strict";
// What the person sees and presses in this VS Code, over the DevTools protocol of its own window
// (127.0.0.1, the port in <user-data>/DevToolsActivePort): LEMON's webviews, VS Code's dialogs,
// input boxes, lists and notifications, and a picture of the window. It needs no focus and touches
// no other window, so it works on a computer a person is using.
const fs = require("node:fs");
const path = require("node:path");

const LEMON_VIEW = /extensionId=type-allegro\.lemon-vscode/;

/** Shared by every function that runs in a page. */
const HELPERS = String.raw`
  const clean = (text) => (text ?? "").replace(/\s+/g, " ").trim();
  const shown = (el) => el.getClientRects().length > 0;
  const off = (el) => el.disabled === true || el.getAttribute("aria-disabled") === "true";
`;

class Page {
  constructor(userData) {
    this.userData = userData;
  }

  async targets() {
    const port = fs
      .readFileSync(path.join(this.userData, "DevToolsActivePort"), "utf8")
      .split("\n")[0]
      .trim();
    return (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  }

  /** Runs calls of the protocol against one target. */
  async session(target, run, ms = 20_000) {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const waiting = new Map();
    let next = 0;
    const failAll = (reason) => {
      for (const { reject } of waiting.values()) reject(new Error(reason));
      waiting.clear();
    };
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("DevTools did not answer"));
    });
    socket.onclose = () => failAll("DevTools closed");
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    };
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = (next += 1);
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    const timer = setTimeout(() => {
      failAll("DevTools timed out");
      socket.close();
    }, ms);
    try {
      return await run(send);
    } finally {
      clearTimeout(timer);
      socket.close();
    }
  }

  async evaluate(target, expression) {
    return this.session(target, async (send) => {
      const answer = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (answer.exceptionDetails)
        throw new Error(
          answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text,
        );
      return answer.result?.value;
    });
  }

  // -------------------------------------------------------------------- VS Code's own parts

  async workbench() {
    const page = (await this.targets()).find(
      (t) => t.type === "page" && /workbench/.test(t.url) && t.webSocketDebuggerUrl,
    );
    if (!page) throw new Error("The window of VS Code has no page.");
    return page;
  }

  async inWorkbench(fn, ...args) {
    const call = "(() => {" + HELPERS + "return (" + fn + ")(..." + JSON.stringify(args) + ");})()";
    return this.evaluate(await this.workbench(), call);
  }

  /** The dialog in front: its text and its buttons, or null. */
  dialog() {
    return this.inWorkbench(
      `() => {
        const box = [...document.querySelectorAll(".monaco-dialog-box")].filter(shown).at(-1);
        if (!box) return null;
        return {
          text: clean((box.querySelector(".dialog-message-container") ?? box).innerText),
          buttons: [...box.querySelectorAll(".dialog-buttons .monaco-button")].filter(shown).map((b) => clean(b.innerText)),
        };
      }`,
    );
  }

  pressDialog(label) {
    return this.inWorkbench(
      `(label) => {
        const box = [...document.querySelectorAll(".monaco-dialog-box")].filter(shown).at(-1);
        const button = box && [...box.querySelectorAll(".dialog-buttons .monaco-button")].filter(shown).find((b) => clean(b.innerText) === label);
        if (!button) return null;
        button.click();
        return true;
      }`,
      label,
    );
  }

  /** The input box or list VS Code shows at the top, or null. */
  quickInput() {
    return this.inWorkbench(
      `() => {
        const widget = [...document.querySelectorAll(".quick-input-widget")].filter(shown).at(-1);
        if (!widget) return null;
        const input = widget.querySelector(".quick-input-box input, .quick-input-filter input");
        return {
          title: clean(widget.querySelector(".quick-input-title")?.innerText),
          text: clean(widget.innerText),
          value: input ? input.value : "",
          items: [...widget.querySelectorAll(".quick-input-list .monaco-list-row")].map((row) => clean(row.innerText)),
        };
      }`,
    );
  }

  /** Types into the input box in front (over what it holds) and presses a key. */
  async quickType(text, key = "Enter") {
    return this.session(await this.workbench(), async (send) => {
      // Keys reach the page also when another program has the keyboard.
      await send("Emulation.setFocusEmulationEnabled", { enabled: true });
      if (text !== null) {
        await send("Runtime.evaluate", {
          expression:
            '(() => { const w = [...document.querySelectorAll(".quick-input-widget")].filter((e) => e.getClientRects().length > 0).at(-1); const i = w.querySelector(".quick-input-box input, .quick-input-filter input"); i.focus(); i.select(); })()',
        });
        await send("Input.insertText", { text });
        await new Promise((done) => setTimeout(done, 250));
      }
      await pressKey(send, key);
    });
  }

  /** The texts of the notifications on screen. */
  notices() {
    return this.inWorkbench(
      `() => [...document.querySelectorAll(".notification-list-item-message")].filter(shown).map((el) => clean(el.innerText))`,
    );
  }

  /** Unfolds the notifications on screen, so that a long one shows its whole text. */
  expandNotices() {
    return this.inWorkbench(
      `() => {
        const open = [...document.querySelectorAll(".notifications-toasts .notification-list-item")].filter(shown);
        for (const item of open) item.querySelector(".codicon-notifications-expand")?.click();
        return open.length > 0;
      }`,
    );
  }

  statusBar() {
    return this.inWorkbench(
      `() => clean([...document.querySelectorAll(".statusbar-item")].filter(shown).map((el) => el.innerText).join(" | "))`,
    );
  }

  /** The window as a PNG. */
  async picture() {
    const { data } = await this.session(
      await this.workbench(),
      (send) => send("Page.captureScreenshot", { format: "png" }),
      60_000,
    );
    return Buffer.from(data, "base64");
  }

  // ----------------------------------------------------------------------- LEMON's webviews

  /**
   * The first answer that is not null of fn(doc, win, ...args) over the LEMON webviews on screen.
   * A webview in a hidden tab has no size and is left out.
   */
  async inViews(fn, ...args) {
    const frames = (await this.targets()).filter(
      (t) => t.type === "iframe" && LEMON_VIEW.test(t.url) && t.webSocketDebuggerUrl,
    );
    for (const frame of frames) {
      const call =
        "(() => {" +
        HELPERS +
        'const frame = document.querySelector("iframe#active-frame") ?? document.querySelector("iframe");' +
        "const doc = frame?.contentDocument?.body ? frame.contentDocument : document;" +
        "const width = frame ? frame.getBoundingClientRect().width : window.innerWidth;" +
        "if (!(width > 0)) return null;" +
        "return (" +
        fn +
        ")(doc, doc.defaultView, ..." +
        JSON.stringify(args) +
        ") ?? null;})()";
      const value = await this.evaluate(frame, call).catch((error) => {
        // A webview that closes while it is asked is not an answer.
        if (/DevTools|Inspected target|context/.test(String(error))) return null;
        throw error;
      });
      if (value !== null && value !== undefined) return value;
    }
    return null;
  }

  /** Whether the first element of the selector with this text is there: its text and whether it is off. */
  see(selector, text = "") {
    return this.inViews(
      `(doc, win, selector, text) => {
        const el = [...doc.querySelectorAll(selector)].filter(shown).find((e) => clean(e.innerText).includes(text));
        return el ? { text: clean(el.innerText), off: off(el) } : null;
      }`,
      selector,
      text,
    );
  }

  /**
   * Scrolls the first element of the selector with this text into view, as a person does who looks
   * for it. Null until its middle is really on the screen, not behind the edge of its list.
   */
  reveal(selector, text = "") {
    return this.inViews(
      `(doc, win, selector, text) => {
        const el = [...doc.querySelectorAll(selector)].filter(shown).find((e) => clean(e.innerText).includes(text));
        if (!el) return null;
        const box = el.getBoundingClientRect();
        const there = doc.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (there && el.contains(there)) return clean(el.innerText);
        el.scrollIntoView({ block: "center" });
        return null;
      }`,
      selector,
      text,
    );
  }

  /** Presses the first element of the selector with this text; null while it is missing or off. */
  press(selector, text = "") {
    return this.inViews(
      `(doc, win, selector, text) => {
        const el = [...doc.querySelectorAll(selector)].filter(shown).find((e) => clean(e.innerText).includes(text));
        if (!el || off(el)) return null;
        el.click();
        return clean(el.innerText) || true;
      }`,
      selector,
      text,
    );
  }

  /** Writes into the nth field of the selector, as typing does (React hears an input event). */
  fill(selector, value, nth = 0) {
    return this.inViews(
      `(doc, win, selector, value, nth) => {
        const el = [...doc.querySelectorAll(selector)].filter(shown)[nth];
        if (!el || off(el)) return null;
        const kind = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement : win.HTMLInputElement;
        el.focus();
        Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(el, value);
        el.dispatchEvent(new win.Event("input", { bubbles: true }));
        return el.value === value ? true : null;
      }`,
      selector,
      value,
      nth,
    );
  }

  /** Chooses the option of the nth list of the selector whose value starts so. */
  choose(selector, value, nth = 0) {
    return this.inViews(
      `(doc, win, selector, value, nth) => {
        const el = [...doc.querySelectorAll(selector)].filter((e) => e.tagName === "SELECT")[nth];
        const option = el && [...el.options].find((o) => o.value === value);
        if (!option || off(el)) return null;
        Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value").set.call(el, option.value);
        el.dispatchEvent(new win.Event("change", { bubbles: true }));
        return clean(option.label || option.text) || option.value;
      }`,
      selector,
      value,
      nth,
    );
  }

  /** Scrolls the box the element lies in, and nothing around that box, as a wheel over it does. */
  scrollTo(selector) {
    return this.inViews(
      `(doc, win, selector) => {
        const el = doc.querySelector(selector);
        if (!el) return null;
        let box = el.parentElement;
        while (box && !(/auto|scroll/.test(win.getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
        if (box) {
          const at = el.getBoundingClientRect();
          const around = box.getBoundingClientRect();
          box.scrollTop += (at.top + at.bottom) / 2 - (around.top + around.bottom) / 2;
        }
        return true;
      }`,
      selector,
    );
  }

  /**
   * How far LEMON's page is scrolled as a whole and how far it could be: it fills the window and
   * only its own lists scroll, so both are 0. Else names what lies below the window's edge.
   */
  outerScroll() {
    return this.inViews(
      `(doc, win) => {
        const page = doc.scrollingElement;
        const could = page.scrollHeight - page.clientHeight;
        const below = could > 0
          ? [...doc.body.querySelectorAll("*")]
              .filter((el) => win.getComputedStyle(el).position === "absolute" && el.getBoundingClientRect().bottom + page.scrollTop > page.clientHeight)
              .map((el) => el.tagName.toLowerCase() + "." + [...el.classList].join("."))
          : [];
        return { by: page.scrollTop, could, below: [...new Set(below)].slice(0, 8) };
      }`,
    );
  }

  /** Everything the LEMON webviews on screen say. */
  async texts() {
    const frames = (await this.targets()).filter(
      (t) => t.type === "iframe" && LEMON_VIEW.test(t.url),
    );
    const out = [];
    for (const frame of frames) {
      const text = await this.evaluate(
        frame,
        '(() => { const f = document.querySelector("iframe#active-frame") ?? document.querySelector("iframe"); const w = f ? f.getBoundingClientRect().width : innerWidth; const d = f?.contentDocument?.body ? f.contentDocument : document; return w > 0 ? d.body.innerText : ""; })()',
      ).catch(() => "");
      if (text) out.push(text.replace(/\s+/g, " "));
    }
    return out.join("\n");
  }
}

const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
};

async function pressKey(send, name) {
  const key = KEYS[name];
  await send("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...key });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...key, text: undefined });
}

module.exports = { Page };
