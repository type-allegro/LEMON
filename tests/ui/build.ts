// Builds the page of the product and the page with the parts, below out/. The test files run at the
// same time, so a build has the name of what went into it: the first one makes it, the others use it.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

export const ROOT = join(import.meta.dirname, "..", "..");
const OUT = join(ROOT, "out", "ui-pages");
const SOURCES = [
  "ui",
  "shared",
  "tests/ui/parts",
  "tests/ui/reach.ts",
  "index.html",
  "vite.config.ts",
  "package-lock.json",
];
/** Builds of older sources are kept this long: another test file may still read them. */
const OLD_MS = 60 * 60 * 1000;

/** A name that changes with every source file. */
function nameOfSources(): string {
  const hash = createHash("sha256");
  const add = (path: string) => {
    const { mtimeMs, size } = statSync(join(ROOT, path));
    hash.update(`${path} ${mtimeMs} ${size}\n`);
  };
  for (const source of SOURCES) {
    if (!statSync(join(ROOT, source)).isDirectory()) {
      add(source);
      continue;
    }
    for (const file of readdirSync(join(ROOT, source), { recursive: true, withFileTypes: true }))
      if (file.isFile()) add(join(file.parentPath, file.name).slice(ROOT.length + 1));
  }
  return hash.digest("hex").slice(0, 16);
}

const isDone = (folder: string) => existsSync(join(folder, "done"));

function removeOld(): void {
  if (!existsSync(OUT)) return;
  for (const name of readdirSync(OUT)) {
    const folder = join(OUT, name);
    // Another test file may take it away in the same moment.
    const made = statSync(folder, { throwIfNoEntry: false })?.mtimeMs;
    if (made !== undefined && Date.now() - made > OLD_MS)
      rmSync(folder, { recursive: true, force: true });
  }
}

/** Puts reach.ts into both pages, before the scripts of their own. */
const reach: Plugin = {
  name: "reach",
  transformIndexHtml: {
    order: "pre",
    handler: () => [
      {
        tag: "script",
        attrs: { type: "module", src: "/tests/ui/reach.ts" },
        injectTo: "head-prepend",
      },
    ],
  },
};

/** The folder with both pages. */
export async function builtPages(): Promise<string> {
  const folder = join(OUT, nameOfSources());
  if (isDone(folder)) return folder;
  removeOld();
  const mine = `${folder}-${process.pid}`;
  await build({
    root: ROOT,
    configFile: false,
    logLevel: "error",
    plugins: [react(), reach],
    base: "./",
    build: {
      outDir: mine,
      emptyOutDir: true,
      target: "chrome144",
      rolldownOptions: {
        input: {
          app: join(ROOT, "index.html"),
          parts: join(ROOT, "tests", "ui", "parts", "index.html"),
        },
      },
    },
  });
  writeFileSync(join(mine, "done"), "");
  try {
    renameSync(mine, folder);
  } catch (error) {
    // Another test file was quicker. Its build is of the same sources.
    if (!isDone(folder)) throw error;
    rmSync(mine, { recursive: true, force: true });
  }
  return folder;
}
