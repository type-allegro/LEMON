// Builds the page of the commands of a step alone, and shows it in a view of the harness:
//   const view = await openOut(harness, { scene: "pro-now", hash: "#280" });
// Its scripts are served from the address of the harness, below /pages/out/.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { builtPages, ROOT } from "../build.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";

const HERE = import.meta.dirname;
const PLACE = "/pages/out/";
const PAGE = "tests/ui/output/index.html";
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
};

/** The name says what went into it: the parts of the app by the name of their own build, and this folder. */
async function buildPage(): Promise<string> {
  const pages = await builtPages();
  const hash = createHash("sha256");
  for (const name of readdirSync(HERE).sort()) {
    const { mtimeMs, size } = statSync(join(HERE, name));
    hash.update(`${name} ${mtimeMs} ${size}\n`);
  }
  const folder = join(pages, "..", `${basename(pages)}-out-${hash.digest("hex").slice(0, 8)}`);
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

/** Puts this page in the place of the app. The sample and its host stay. */
export async function showOut({ page }: View, hash = ""): Promise<void> {
  const folder = await (built ??= buildPage());
  await page.route(`**${PLACE}**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname).split(PLACE)[1] ?? "";
    const body = await readFile(join(folder, path));
    await route.fulfill({ body, contentType: TYPES[extname(path)] ?? "application/octet-stream" });
  });
  await page.goto(new URL(PLACE + PAGE + hash, page.url()).href);
  await page.locator(".page-out").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

export async function openOut(
  harness: Harness,
  { hash, ...options }: OpenOptions & { hash?: string } = {},
): Promise<View> {
  const view = await harness.open(options);
  await showOut(view, hash);
  return view;
}
