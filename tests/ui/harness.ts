// Opens the page of the product, or the page with the parts, in a Chromium without a window, with
// the made-up project of the drafts behind it. For the tests of every screen:
//
//   const harness = await openHarness();
//   const view = await harness.open({ address: "lite:ask", language: "ko", theme: "dark" });
//   await view.page.getByRole("button", { name: "이번만 허용" }).click();
//   assert.equal((await view.calls("approval.decide")).length, 1);
//   assert.deepEqual(await measure(view.page), []);
//   await harness.close();
//
// `open({ scene: "lite-now" })` opens a scene of the reference of the canvas and the timeline in its
// place, with the reference's own story behind it (story/).
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import type {
  Action,
  ActionName,
  AppSettings,
  BridgeEvent,
  HostState,
} from "../../shared/bridge.ts";
import type { AppEvent, AppState } from "../../shared/app.ts";
import { installBridge, type Canned, type Logged } from "./bridge.ts";
import { builtPages, ROOT } from "./build.ts";
import { madeHost } from "./pro/host.ts";
import { addressOf, draftQuery, sampleOf, shownAt, type Language, type Sample } from "./sample.ts";
import { sizeOfScene, time } from "./story/engine.ts";
import { storyOf } from "./story/host.ts";

export interface Size {
  width: number;
  height: number;
}
export type Theme = "light" | "dark";

export interface OpenOptions {
  /**
   * The draft whose moment the made-up host tells: `lite:ask`, `pro:small`, `setup:agents:pro`,
   * `lite:settings:rules`, `pro:ended:narrow`.
   */
  address?: string;
  /**
   * In place of `address`: a scene of the canvas or the timeline by the name the reference gives it,
   * `lite-now` or `pro-change` (`SCENES` of story/engine.ts). It opens at its moment, in its mode.
   */
  scene?: string;
  /** Shows this part alone, from the page with the parts. `*` shows all of them. */
  part?: string;
  size?: Size;
  /** The size of the interface: 2 halves the pixels the page has, as the real window does. */
  zoom?: number;
  /** How many pixels of a picture one of the page has. */
  pixels?: number;
  language?: Language;
  /** The language in which the project and its agents speak; that of the window at first. */
  content?: Language;
  theme?: Theme;
  host?: HostState;
  settings?: Partial<AppSettings>;
  answers?: Record<string, Canned>;
  /** Changes the sample before the page starts. */
  change?: (sample: Sample) => void;
  motion?: boolean;
  /**
   * The pictures are those the browser draws, for a test of their time. Without it the clock of
   * Playwright (`page.clock`) runs the timers, and to it a frame is a timer of 16 ms.
   */
  frames?: boolean;
}

/** What the parts of the workbench call (ui/pro/state.ts). */
type Pro = Omit<typeof import("../../ui/pro/state.ts"), "usePro">;

export interface View {
  page: Page;
  /** Tells the page something, as the main process does. */
  send: (event: BridgeEvent) => Promise<void>;
  /** Changes what the host knows and sends the news of it. */
  put: (change: Partial<AppState>, plans?: Sample["plans"]) => Promise<void>;
  /** More happened in the project of Pro. An event with a known ID takes its place. */
  happen: (events: AppEvent[]) => Promise<void>;
  /** Calls one of these: `view.pro("showReach", "src/io/store.mjs")`. */
  pro: <N extends keyof Pro>(name: N, ...args: Parameters<Pro[N]>) => Promise<void>;
  /** Opens the card of a request, as a click on its row does. */
  openRequest: (id: string) => Promise<void>;
  /** Answers a method this way from now on. */
  answer: (method: string, answer: Canned) => Promise<void>;
  /** What the page asked, from the first to the last. */
  log: () => Promise<Logged[]>;
  calls: (method: string) => Promise<Record<string, unknown>[]>;
  acts: <N extends ActionName>(name: N) => Promise<Extract<Action, { do: N }>[]>;
  /** Errors of the page, and every address outside the package it asked for. */
  problems: string[];
  close: () => Promise<void>;
}

export interface Harness {
  open: (options?: OpenOptions) => Promise<View>;
  /** The approved draft of an address, as it is. */
  openDraft: (
    address: string,
    options?: Pick<OpenOptions, "size" | "language" | "theme">,
  ) => Promise<Page>;
  browser: Browser;
  close: () => Promise<void>;
}

export const WINDOW: Size = { width: 1440, height: 900 };

/** The size the draft of an address is drawn at. */
export function sizeOf(address: string): Size {
  const { mode, view, narrow } = addressOf(address);
  if (mode === "setup") return { width: 1120, height: 700 };
  return view === "small" || narrow ? { width: 480, height: 900 } : WINDOW;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Serves the built pages under /pages/ and the drafts under /drafts/, on this computer only. */
/**
 * The ports above 1023 that Chromium opens no page on (ERR_UNSAFE_PORT). A system whose free ports
 * begin low can give one of them.
 */
const REFUSED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);

/** Listens at a free port of this computer that the browser takes. */
async function listen(server: Server): Promise<number> {
  for (;;) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    if (!REFUSED_PORTS.has(port)) return port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function serve(pages: string): Promise<{ server: Server; origin: string }> {
  const folders: Record<string, string> = {
    pages,
    drafts: join(ROOT, "docs", "design", "app"),
  };
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://harness");
    const [, name = "", ...rest] = decodeURIComponent(pathname).split("/");
    const folder = folders[name];
    const file = folder && normalize(join(folder, ...rest));
    if (!folder || !file?.startsWith(folder + sep)) return response.writeHead(404).end();
    readFile(file).then(
      (body) => {
        const type = TYPES[extname(file)] ?? "application/octet-stream";
        response.writeHead(200, { "content-type": type }).end(body);
      },
      () => response.writeHead(404).end(),
    );
  });
  return { server, origin: `http://127.0.0.1:${await listen(server)}` };
}

/** Runs in the page: its date stands still, its timers and its frames stay the browser's own. */
function fixDate(now: number): void {
  const Real = window.Date;
  window.Date = new Proxy(Real, {
    construct: (_, args: [number]) => new Real(...(args.length > 0 ? args : ([now] as const))),
    get: (of, key) => (key === "now" ? () => now : (Reflect.get(of, key) as unknown)),
  });
}

/** The mode of a page with parts: that of the address, so Lite and Pro sizes can both be seen. */
const DEFAULT_ADDRESS = "lite:ask";

/**
 * Runs in the page before anything else. The tests press Ctrl and read Ctrl, the keys of Linux and
 * Windows. The browser of a Mac says that it is on one, and the page would wait for Cmd there
 * (ui/state/keys.ts): it is told the system of the tests. What the page does on a Mac is tried in
 * access/system.test.mjs on every computer, and the browser's own keys for a text are in keys.ts.
 */
function keysOfTheTests(): void {
  if (navigator.platform.startsWith("Mac"))
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "Linux x86_64" });
}

/** `bars`: with the scroll bars of the theme, which the browser of the tests does not draw by itself. */
export async function openHarness({ bars = false } = {}): Promise<Harness> {
  const { server, origin } = await serve(await builtPages());
  const browser = await chromium.launch(bars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {});

  const open = async (options: OpenOptions = {}): Promise<View> => {
    const {
      scene,
      address = scene === undefined ? DEFAULT_ADDRESS : `${scene.split("-")[0]}:ask`,
      part,
      size = part !== undefined ? WINDOW : scene ? sizeOfScene(scene) : sizeOf(address),
      zoom = 1,
      pixels = 1,
      language = "en",
      content = language,
      theme,
      host = { state: "ready", version: "1.0.0" },
      settings,
      answers: given = {},
      change,
      motion = false,
      frames = false,
    } = options;
    const where = addressOf(address);
    const story = scene === undefined ? null : storyOf(scene, content);
    // Lite asks for little; the workbench has a host that knows the whole day.
    const made = story?.host ?? (where.mode === "pro" ? madeHost(shownAt(where), content) : null);
    const answers = {
      ...(!made && { "coderun.preview": { result: { files: [], digest: "d-1" } } }),
      ...given,
    };
    const sample = story?.sample ?? sampleOf(where, content);
    if (theme) sample.settings.brightness = theme;
    Object.assign(sample.settings, settings);
    change?.(sample);

    const context = await browser.newContext({
      viewport: { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) },
      deviceScaleFactor: zoom * pixels,
      reducedMotion: motion ? "no-preference" : "reduce",
      locale: language,
    });
    // The page is on this computer: what is not there after this will not come.
    context.setDefaultTimeout(8_000);
    const page = await context.newPage();
    // A pause of a test runs by the clock of the page. What it waits for is timed there, such as the
    // moment in which a card takes no answer or the one after which the focus goes on, and a page
    // that was held up is behind the clock of the test.
    page.waitForTimeout = (ms) =>
      page.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), ms);
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(`console: ${message.text()}`);
    });
    page.on("request", (request) => {
      if (!request.url().startsWith(origin) && !request.url().startsWith("data:"))
        problems.push(`outside: ${request.url()}`);
    });
    await page.addInitScript(keysOfTheTests);
    if (frames) await page.addInitScript(fixDate, sample.now);
    else await page.clock.setFixedTime(sample.now);
    if (made) await page.exposeFunction("madeHost", made.answer);
    await page.addInitScript(installBridge, {
      sample,
      host,
      language,
      dark: theme === "dark",
      answers,
      // The scene is also what the person chose there: a tab, a view, a level of the zoom.
      ...(story && part === undefined && { shown: story.shown }),
    });
    const path = part === undefined ? "index.html" : `tests/ui/parts/index.html#${part}`;
    await page.goto(`${origin}/pages/${path}`);
    await page.locator("#root > *").first().waitFor();
    if (part === undefined) {
      // A screen is a file of its own and comes a moment after the window.
      await page.locator(".app-screen > *").first().waitFor({ state: "attached" });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    }
    await page.evaluate(() => document.fonts.ready);
    if (story?.moment.away) {
      // The host went away at the last thing the window heard, and the clock of the window went on.
      await page.evaluate(() => window.harness.send({ type: "host", host: { state: "away" } }));
      if (!frames) {
        await page.clock.setFixedTime(time(story.moment.minute));
        // The page reads its clock once a second (ui/base/now.ts). Until then it draws the scene at the
        // time it heard last, so a test that began in that second saw another scale than one that did not.
        await page.waitForTimeout(1_100);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      }
    }

    const log = () => page.evaluate(() => window.harness.log);
    const put: View["put"] = (state, plans) =>
      page.evaluate(
        ({ state, plans }) => {
          const { sample: now, send } = window.harness;
          const seq = now.state.seq + 1;
          now.state = { ...now.state, ...state, seq, runs: seq };
          if (plans) now.plans = { ...now.plans, ...plans };
          send({ type: "news", seq });
        },
        { state, plans },
      );
    return {
      page,
      problems,
      send: (event) => page.evaluate((sent) => window.harness.send(sent), event),
      put,
      async happen(events) {
        // A test names what matters to it. The host gives these lists with every event.
        const whole = events.map((event) => ({ ...{ created: [], deleted: [] }, ...event }));
        made?.add(whole, 1 + (await page.evaluate(() => window.harness.sample.state.seq)));
        await put({});
      },
      pro: (name, ...args) =>
        page.evaluate(
          async ({ name, args }) => {
            const all = (await window.harness.app!.pro()) as unknown as Record<
              string,
              (...args: unknown[]) => void
            >;
            all[name]!(...args);
          },
          { name: String(name), args },
        ),
      openRequest: (id) =>
        page.evaluate(
          async (id) => (await window.harness.app!.view()).useView.getState().openRequest(id),
          id,
        ),
      answer: (method, answer) =>
        page.evaluate(({ method, answer }) => void (window.harness.answers[method] = answer), {
          method,
          answer,
        }),
      log,
      calls: async (method) =>
        (await log()).flatMap((one) =>
          one.kind === "call" && one.method === method ? [one.params] : [],
        ),
      acts: async <N extends ActionName>(name: N) =>
        (await log()).flatMap((one) =>
          one.kind === "act" && one.action.do === name
            ? [one.action as Extract<Action, { do: N }>]
            : [],
        ),
      close: () => context.close(),
    };
  };

  return {
    browser,
    open,
    async openDraft(address, { size = sizeOf(address), language = "en", theme = "light" } = {}) {
      const context = await browser.newContext({ viewport: size, reducedMotion: "reduce" });
      const page = await context.newPage();
      const query = draftQuery(addressOf(address), language, theme);
      await page.goto(`${origin}/drafts/screens/index.html${query}`);
      await page.evaluate(() => document.fonts.ready);
      return page;
    },
    async close() {
      await browser.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
