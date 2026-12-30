// Builds the page of the parts and shows it in a view of the harness, in the place of the app:
//   const view = await openKit(harness, { theme: "dark", language: "ko" });
// Its scripts are served from the address of the harness, below /pages/kit/.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { builtPages, ROOT } from "../build.ts";
import type { Harness, Theme, View } from "../harness.ts";
import type { Language } from "../sample.ts";

const HERE = import.meta.dirname;
const PLACE = "/pages/kit/";
const PAGE = "tests/ui/kit/index.html";
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
};
/** Tall enough for every part: nothing has to be scrolled to. */
const SIZE = { width: 1440, height: 1800 };

/** The name says what went into it: the parts of the app by the name of their own build, and this folder. */
async function buildPage(): Promise<string> {
  const pages = await builtPages();
  const hash = createHash("sha256");
  for (const name of readdirSync(HERE).sort()) {
    const { mtimeMs, size } = statSync(join(HERE, name));
    hash.update(`${name} ${mtimeMs} ${size}\n`);
  }
  const folder = join(pages, "..", `${basename(pages)}-kit-${hash.digest("hex").slice(0, 8)}`);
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

export async function openKit(
  harness: Harness,
  { theme = "light", language = "en" }: { theme?: Theme; language?: Language } = {},
): Promise<View> {
  const view = await harness.open({ size: SIZE, theme, language });
  const folder = await (built ??= buildPage());
  const { page } = view;
  await page.route(`**${PLACE}**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname).split(PLACE)[1] ?? "";
    const body = await readFile(join(folder, path));
    await route.fulfill({ body, contentType: TYPES[extname(path)] ?? "application/octet-stream" });
  });
  await page.goto(new URL(`${PLACE}${PAGE}#${theme}-${language}`, page.url()).href);
  await page.locator(".sheets").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return view;
}
