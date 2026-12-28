// The page of the packaged window, over the protocol of Chromium's own tools. The window is started as
// a person or a hook starts it, with one switch more, so what is measured is the program as it is
// given out: nothing is loaded into it and no part of it is replaced.
import { setTimeout as delay } from "node:timers/promises";

/** How long something may take to come on screen before the row gives up. */
const PATIENCE = 30_000;

/** Runs in the page before its own scripts: what the rows of the table look at it with. */
function inPage() {
  if (globalThis.measure) return;
  const frame = () => new Promise(requestAnimationFrame);
  const measure = {
    /** What was asked for with `await`, by its name: the page can be asked for it later. */
    found: {},
    /**
     * Waits until `test` holds and gives its answer with the time of the frame that shows it: the
     * page is looked at when something in it changed, in the next frame, and the frame after that
     * says that the one with the change was drawn. The time is that of the computer's clock, which
     * the measuring process reads too. `late`: it was there at the first look, so it came earlier.
     */
    seen(test, { timeout = 30_000 } = {}) {
      return new Promise((resolve, reject) => {
        let asked = false;
        let looks = 0;
        const end = () => {
          watch.disconnect();
          clearTimeout(timer);
        };
        const look = () => {
          asked = false;
          looks += 1;
          let value;
          try {
            value = test();
          } catch {
            // The page is not that far yet.
          }
          if (!value) return;
          end();
          const late = looks === 1;
          requestAnimationFrame(() => resolve({ at: Date.now(), late, value }));
        };
        const ask = () => {
          if (asked) return;
          asked = true;
          requestAnimationFrame(look);
        };
        const watch = new MutationObserver(ask);
        const timer = setTimeout(() => {
          watch.disconnect();
          reject(new Error("It was not on screen within " + timeout + " ms"));
        }, timeout);
        watch.observe(document, {
          ...{ subtree: true, childList: true, attributes: true, characterData: true },
        });
        ask();
      });
    },
    /** Starts to wait for something and remembers it under `name`. */
    watch(name, test, options) {
      measure.found[name] = measure.seen(test, options);
      measure.found[name].catch(() => {});
    },
    /** The time between two frames, for `ms`. */
    async frames(ms) {
      const gaps = [];
      let last = await frame();
      const until = last + ms;
      while (last < until) {
        const next = await frame();
        gaps.push(next - last);
        last = next;
      }
      return gaps;
    },
  };
  globalThis.measure = measure;
}

/** A connection to the tools of a browser: requests with an answer, and events. */
class Tools {
  #socket;
  #next = 0;
  #asked = new Map();
  #hears = new Set();

  static async open(url) {
    const tools = new Tools();
    const socket = new WebSocket(url);
    tools.#socket = socket;
    await new Promise((done, failed) => {
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", () => failed(new Error("No connection")), { once: true });
    });
    socket.addEventListener("message", ({ data }) => tools.#take(JSON.parse(data)));
    socket.addEventListener("close", () => {
      for (const { failed } of tools.#asked.values()) failed(new Error("The window is gone"));
      tools.#asked.clear();
    });
    return tools;
  }

  #take(message) {
    if (message.id === undefined) {
      for (const hear of this.#hears) hear(message);
      return;
    }
    const asked = this.#asked.get(message.id);
    this.#asked.delete(message.id);
    if (message.error) asked?.failed(new Error(asked.method + ": " + message.error.message));
    else asked?.done(message.result);
  }

  ask(method, params = {}, sessionId) {
    return new Promise((done, failed) => {
      if (this.#socket.readyState !== WebSocket.OPEN)
        return failed(new Error("The window is gone"));
      const id = ++this.#next;
      this.#asked.set(id, { done, failed, method });
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });
  }

  on(hear) {
    this.#hears.add(hear);
    return () => this.#hears.delete(hear);
  }

  close() {
    this.#socket.close();
  }
}

/** One page: `evaluate` runs a function in it, `send` asks its tools. */
class Page {
  constructor(tools, session) {
    this.tools = tools;
    this.session = session;
  }

  send(method, params) {
    return this.tools.ask(method, params, this.session);
  }

  async evaluate(body, ...args) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression: "(" + body + ")(..." + JSON.stringify(args) + ")",
      ...{ awaitPromise: true, returnByValue: true },
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /**
   * The frame in which `test` holds, as `measure.seen` answers it. A page that is still starting is
   * asked again: the empty one it begins with goes away together with the question.
   */
  async sees(test, ...args) {
    const until = Date.now() + PATIENCE;
    for (;;) {
      try {
        return await this.evaluate(
          "(...args) => measure.seen(() => (" + test + ")(...args), { timeout: " + PATIENCE + " })",
          ...args,
        );
      } catch (error) {
        if (!/context|navigated|measure is not defined/i.test(error.message) || Date.now() > until)
          throw error;
        await delay(5);
      }
    }
  }

  close() {
    this.tools.close();
  }
}

/** The address of the browser's tools, asked for until it answers. */
async function addressOf(port, until) {
  for (;;) {
    try {
      const answer = await fetch("http://127.0.0.1:" + port + "/json/version");
      return (await answer.json()).webSocketDebuggerUrl;
    } catch {
      if (Date.now() > until) throw new Error("The window did not start");
      await delay(2);
    }
  }
}

/** Joins the window whose tools listen on `port`, while it starts or later. */
export async function joinPage(port, { timeout = 60_000 } = {}) {
  const tools = await Tools.open(await addressOf(port, Date.now() + timeout));
  const met = new Promise((done, failed) => {
    const timer = setTimeout(() => failed(new Error("The window has no page")), timeout);
    tools.on(({ method, params }) => {
      if (method !== "Target.attachedToTarget" || params.targetInfo.type !== "page") return;
      clearTimeout(timer);
      done(params.sessionId);
    });
  });
  const options = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
  await tools.ask("Target.setAutoAttach", options);
  const page = new Page(tools, await met);
  const source = "(" + inPage + ")()";
  await page.send("Page.enable");
  // For the page as it is, and for the one that takes its place while the window starts.
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
  await page.send("Runtime.evaluate", { expression: source });
  return page;
}
