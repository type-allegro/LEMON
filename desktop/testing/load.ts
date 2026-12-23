// Vite does not transform .cts files, so the desktop unit tests compile them here, with the same
// transformer Vite uses for .ts, into a temporary folder and import the result.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformWithOxc } from "vite";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const loaded = new Map<string, Promise<unknown>>();
let folder: string | null = null;
let compiled: Promise<string> | null = null;

function remove(): void {
  if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  folder = null;
}
// A run that ends without `afterAll` (a crash, a test that never finishes) leaves nothing either.
process.once("exit", remove);

async function compile(names: string[]): Promise<string> {
  const made = mkdtempSync(join(tmpdir(), "lemon-cts-"));
  folder = made;
  for (const name of names) {
    const source = readFileSync(join(desktop, name + ".cts"), "utf8");
    const out = await transformWithOxc(source, name + ".ts", { lang: "ts", target: "es2023" });
    const code = out.code.replace(/(from\s+")\.\/([a-z-]+)\.cjs(")/g, "$1./$2.mjs$3");
    writeFileSync(join(made, name + ".mjs"), code);
  }
  return made;
}

const ALL = ["shapes", "link-state", "hosts"];

/** Import desktop/<name>.cts as an ES module. The type comes from `typeof import("../<name>.cts")`. */
export async function loadCts<T>(name: "shapes" | "link-state" | "hosts"): Promise<T> {
  let pending = loaded.get(name);
  if (!pending) {
    // One folder for all three modules: each `loadCts` used to make its own and forget the others.
    compiled ??= compile(ALL);
    pending = compiled.then(
      (dir) => import(/* @vite-ignore */ pathToFileURL(join(dir, name + ".mjs")).href),
    );
    loaded.set(name, pending);
  }
  return (await pending) as T;
}

/** Remove the temporary folder. Call from afterAll. */
export function unloadCts(): void {
  remove();
  compiled = null;
  loaded.clear();
}
