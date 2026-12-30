// Builds the page of the time board and shows it in a view of the harness, in the place of the app:
//   const view = await openBoard(harness, { scene: "pro-now", language: "ko", wide: true });
// Its scripts are served from the address of the harness, below /pages/board/.
import { createHash } from "node:crypto";
import { existsSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import type { Chosen } from "../../../ui/timeline/state.ts";
import { builtPages, ROOT } from "../build.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { momentOf, time } from "../story/engine.ts";

const HERE = import.meta.dirname;
const PLACE = "/pages/board/";
const PAGE = "tests/ui/board/index.html";
const SOURCES = ["index.html", "main.tsx", "page.css"];
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
};

/** The name says what went into it: the parts of the app by the name of their own build, and this page. */
async function buildPage(): Promise<string> {
  const pages = await builtPages();
  const hash = createHash("sha256");
  for (const name of SOURCES) {
    const { mtimeMs, size } = statSync(join(HERE, name));
    hash.update(`${name} ${mtimeMs} ${size}\n`);
  }
  const folder = join(pages, "..", `${basename(pages)}-board-${hash.digest("hex").slice(0, 8)}`);
  const isDone = () => existsSync(join(folder, "done"));
  if (isDone()) return folder;
  const mine = `${folder}-${process.pid}`;
  await build({
    root: ROOT,
    configFile: false,
    logLevel: "error",
    plugins: [react()],
    base: "./",
    build: {
      outDir: mine,
      emptyOutDir: true,
      target: "chrome144",
      rolldownOptions: { input: join(ROOT, PAGE) },
    },
  });
  writeFileSync(join(mine, "done"), "");
  try {
    renameSync(mine, folder);
  } catch (error) {
    // Another test file was quicker. Its build is of the same sources.
    if (!isDone()) throw error;
    rmSync(mine, { recursive: true, force: true });
  }
  return folder;
}

let built: Promise<string> | undefined;

export interface BoardOptions extends Omit<OpenOptions, "part"> {
  /** What the person chose. */
  chosen?: Partial<Chosen>;
  wide?: boolean;
}

/** The board is there when it has a clip or a name, and what it asked for has come. */
export async function openBoard(
  harness: Harness,
  { chosen = {}, wide = false, ...options }: BoardOptions = {},
): Promise<View> {
  const { scene = "pro-now", frames = false } = options;
  const view = await harness.open({ ...options, scene });
  const folder = await (built ??= buildPage());
  const { page } = view;
  await page.route(`**${PLACE}**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname).split(PLACE)[1] ?? "";
    const body = await readFile(join(folder, path));
    await route.fulfill({ body, contentType: TYPES[extname(path)] ?? "application/octet-stream" });
  });
  const { away, minute, heard } = momentOf(scene);
  // The window hears everything first, and the host goes away then.
  if (away && !frames) await page.clock.setFixedTime(time(heard));
  await page.goto(new URL(`${PLACE}${PAGE}`, page.url()).href);
  await page.locator(".tl-board").waitFor({ state: "attached" });
  await page.evaluate((all) => window.timeline.setState(all), { ...chosen, wide });
  await page.locator(".tl-clock").waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  if (away) {
    await view.send({ type: "host", host: { state: "away" } });
    if (!frames) await page.clock.setFixedTime(time(minute));
    // The clock of the window is asked each second.
    await page.waitForTimeout(1_200);
  }
  await settled(view);
  return view;
}

/** Waits until the page asks for nothing more: a part of it asks once another one is there. */
export async function settled({ page, log }: View): Promise<void> {
  let [asked, before] = [(await log()).length, -1];
  while (asked !== before) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    [asked, before] = [(await log()).length, asked];
  }
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}
