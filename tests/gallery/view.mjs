// The `View` of the lines of `tests/ui/table.ts` on the real window. What the main process tells the
// page goes through it, what the host says goes through the file of the played host, and what a
// person does is done with the mouse and the keys: no store of the page is reached (docs/desktop.md
// chapters 10 and 12).
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setLanguage, t } from "../../ui/l10n/index.ts";
import { answerer } from "./player.mjs";

const MINUTE = 60_000;
/** As they stand in the row of tools (ui/pro/map/Tools.tsx). */
const LAYERS = ["activity", "changes", "reach", "checks"];

/** Gives the content of the window this size, as dragging its edge does. `zoom`: of the interface. */
export async function resize({ app, page }, { width, height }, zoom = 1) {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height],
  );
  await page.waitForFunction(
    ([w, h]) => innerWidth === w && innerHeight === h,
    [width / zoom, height / zoom],
  );
}

/** The page of Playwright, whose size is that of the window. */
const inWindow = (running) =>
  new Proxy(running.page, {
    get(page, name) {
      if (name === "setViewportSize") return (size) => resize(running, size);
      const value = page[name];
      return typeof value === "function" ? value.bind(page) : value;
    },
  });

/**
 * The picture of a window with a larger interface. Playwright cuts one out of it that has the size of
 * the page in the page's own pixels.
 */
export async function wholePicture(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { data } = await session.send("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  } finally {
    await session.detach();
  }
}

/** Waits until nothing moves in the window any more, and gives its picture. */
export async function settled(page, ms = 8_000, picture = () => page.screenshot()) {
  const end = Date.now() + ms;
  let last = null;
  for (;;) {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 80))),
    );
    const next = await picture();
    if (last?.equals(next)) return next;
    if (Date.now() > end) throw new Error("The window does not stand still");
    last = next;
  }
}

/** Nothing has the focus and nothing is under the pointer, as the drafts are drawn. */
export async function letGo(page) {
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.mouse.move(0, 0);
}

/** `running`: the window, `host`: the played host, `draft`, `language`: what is shown. */
export function viewOf(running, host, { language }) {
  const page = inWindow(running);
  /** What was done, for the table of the pictures. */
  const steps = [];
  const did = (what) => void steps.push(what);
  const say = (key, args) => {
    setLanguage(language);
    return t(key, args);
  };
  const problem = (what) => new Error(`${what} cannot be reached in the window`);

  const click = async (locator, what, options) => {
    await locator.first().click(options);
    did(`click ${what}`);
  };
  const press = async (keys, what) => {
    await page.keyboard.press(keys);
    did(`press ${keys}${what ? ` (${what})` : ""}`);
  };
  const tab = (row, id) => click(page.locator(`#${row}-tab-${id}`), `the tab ${id}`);

  const rowOf = (request) =>
    page.locator(".asks-row").filter({ has: page.locator(`[data-request="${request}"]`) });
  /** A file on the map, else its row in the tree. */
  const fileAt = async (path) => {
    for (const place of [`.pro-centre [data-path="${path}"]`, `[data-file="${path}"]`]) {
      const found = page.locator(place).first();
      if (await found.isVisible()) return found;
    }
    throw problem(path);
  };
  /** The name of a track. The wheel over the names brings those that are not on screen. */
  const trackAt = async (key) => {
    const list = page.locator(".timeline-list");
    const track = page.locator(`[data-track="${key}"] [data-names]`).first();
    const box = await list.boundingBox();
    if (!box) throw problem(`The track ${key}`);
    await page.mouse.move(box.x + 40, box.y + 20);
    await page.mouse.wheel(0, -10_000);
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(50);
      const place = (await track.count()) > 0 && (await track.boundingBox());
      if (place && place.y >= box.y && place.y + place.height <= box.y + box.height) return track;
      await page.mouse.wheel(0, 40);
    }
    throw problem(`The track ${key}`);
  };

  /** The dialog with the result of a Run: a press on its row, or on its card when that is open. */
  const openResult = async (run) => {
    const row = rowOf(run);
    if ((await row.count()) > 0) return click(row, `the row of the request ${run}`);
    const name = say("ask.apply.look");
    await click(page.locator(".asks").getByRole("button", { name }), `"${name}"`);
  };

  const steer = {
    selectFile: async (path) => click(await fileAt(path), path),
    selectTask: async (key) => click(await trackAt(key), `the track ${key}`),
    async showReach(path) {
      await click(await fileAt(path), `${path} with the right button`, { button: "right" });
      const name = say("pro.file.reach");
      await click(page.getByRole("menuitem", { name }), `"${name}"`);
    },
    async setLayer(layer, on) {
      const toggle = page.locator(".pro-centre .ui-tools .ui-toggle").nth(LAYERS.indexOf(layer));
      if ((await toggle.getAttribute("aria-pressed")) === String(on)) return;
      await click(toggle, `the layer ${layer}`);
    },
    chooseBottom: (id) => tab("timeline", id),
    /** By the minute, as Shift and the arrow move the line of time (15.4). */
    async showAt(at) {
      const now = await page.evaluate(() => Date.now());
      const minutes = Math.round((now - at) / MINUTE);
      if (now - at !== minutes * MINUTE) throw problem(`The time ${at}`);
      await page.locator(".timeline-line-time").focus();
      for (let i = 0; i < minutes; i++) await page.keyboard.press("Shift+ArrowLeft");
      did(`Shift+ArrowLeft ${minutes} times on the line of time`);
    },
    async openChanges(task, path) {
      await steer.selectTask(task);
      await tab("pro", "changes");
      await click(page.locator(`.set-file[data-tip="${path}"]`), path);
    },
    async openDecisions(id) {
      await tab("pro", "decisions");
      const state = host.read();
      const { decisions } = await answerer(state)("journal.decisions", {
        workspace: state.sample.settings.project,
      });
      const { value } = decisions.find((decision) => decision.id === id);
      // As the table writes it: no signs around a name and no stop at the end.
      const text = value.replaceAll("`", "").replace(/\.$/, "");
      await click(page.locator("[data-row]").filter({ hasText: text }), `"${text}"`);
    },
    /** The card of a request has the tab with its versions there. */
    async openCompare({ path }) {
      await tab("pro", "compare");
      await page.locator(".start-compare").waitFor();
      did(`the versions of ${path}`);
    },
    async openDialog({ kind, run, target }) {
      if (kind === "task") return press("Control+n", "new task");
      if (kind === "apply") return openResult(run);
      if (kind !== "undo") throw problem(`The dialog ${kind}`);
      await steer.selectTask(target.scope.task);
      await tab("pro", "changes");
      const name = say("changes.undoAll");
      await click(page.locator(".set-about").getByRole("button", { name }), `"${name}"`);
    },
    setFinding: () => press("Control+k", "find"),
  };

  /** What a step of the table told the page of its events, in the place of a host. */
  const told = () =>
    page.evaluate(async () => {
      if (!window.madeHost) return null;
      const every = { includes: () => true };
      return (await window.madeHost("app.events", { kinds: every }))?.result.events ?? null;
    });

  const view = {
    page,
    steps,
    /** The window closes or its host is gone for good: the next state needs a new program. */
    isSpent: false,
    async send(event) {
      if (event.type === "host" && event.host.state === "away") {
        view.isSpent = true;
        host.kill();
        did("the host ends and none starts");
        return running.page.locator('.window[data-host="away"]').waitFor();
      }
      if (event.type === "closing") {
        view.isSpent = true;
        await view.put({ running: event.running });
        return click(page.locator(".ui-title button").last(), "the button that closes the window");
      }
      if (event.type === "show" && event.request) return view.openRequest(event.request);
      throw problem(`The event ${event.type}`);
    },
    async put(change, plans) {
      const events = await told();
      host.put(change, plans, events ? { told: events } : {});
      did("the host says more");
    },
    happen: async (events) => host.happen(events),
    /**
     * The host answers `method` so from now on. What the window's own program does is not said but
     * made: the files that Connect cannot write are there and may not be written.
     */
    async answer(method, canned) {
      if (method !== "connect")
        return host.put({}, {}, { answers: { ...host.read().answers, [method]: canned } });
      view.isSpent = true;
      for (const { path } of canned.result.failed) {
        const file = join(running.box.person, path.slice("~/".length));
        mkdirSync(dirname(file), { recursive: true });
        if (!existsSync(file)) writeFileSync(file, file.endsWith(".json") ? "{}\n" : "");
        chmodSync(file, 0o444);
        did(`${path} may not be written`);
      }
    },
    async pro(name, ...args) {
      if (!steer[name]) throw problem(name);
      await steer[name](...args);
      if (name !== "setFinding" && name !== "openDialog") await letGo(page);
    },
    async openRequest(id) {
      await click(rowOf(id), `the row of the request ${id}`);
      await letGo(page);
    },
  };
  return view;
}
