// The published VS Code extension's own Connect, taken out of this repository's history at run time
// (docs/desktop.md section 2.3). Its files go into a temporary folder and never into this tree.
// A copy of the repository that was given out has no history, so it has nothing to take them from.
import "./guard.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { transformWithOxc } from "vite";
import { REPOSITORY } from "./support.mjs";

/** The commit the extension 1.0 was published from. */
const PUBLISHED = "7a077de4";

/** Whether this repository has that commit. */
export const hasExtension = () =>
  spawnSync("git", ["cat-file", "-e", PUBLISHED + "^{commit}"], { cwd: REPOSITORY }).status === 0;

/** The files of a tar archive as `git archive` writes it. */
function* filesOf(tar) {
  const text = (at, length) => tar.toString("utf8", at, at + length).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = Number.parseInt(text(at + 124, 12), 8);
    const kind = text(at + 156, 1);
    const prefix = text(at + 345, 155);
    const name = (prefix ? prefix + "/" : "") + text(at, 100);
    if (kind === "0" || kind === "") yield { name, text: text2(tar, at + 512, size) };
    at += 512 + Math.ceil(size / 512) * 512;
  }
}
const text2 = (tar, at, size) => tar.toString("utf8", at, at + size);

/** Loads the extension's `connect/` into `folder`. It has no import of `vscode`. */
export async function loadExtension(folder) {
  const tar = execFileSync(
    "git",
    ["archive", "--format=tar", PUBLISHED, "extension/src/connect", "extension/src/paths.ts"],
    { cwd: REPOSITORY, maxBuffer: 64 * 1024 * 1024 },
  );
  writeFileSync(join(folder, "package.json"), '{ "type": "module" }');
  for (const { name, text } of filesOf(tar)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
    const { code } = await transformWithOxc(text, name, { sourcemap: false });
    const file = join(folder, name.replace(/\.ts$/, ".js"));
    mkdirSync(dirname(file), { recursive: true });
    // Its bundler finds a file without the ending; Node does not.
    writeFileSync(file, code.replace(/(from\s*["']\.{1,2}\/[^"']+)(["'])/g, "$1.js$2"));
  }
  const load = (name) =>
    import(pathToFileURL(join(folder, "extension", "src", "connect", `${name}.js`)).href);
  const { connectTool, disconnectTool } = await load("run");
  const { filesOf: files } = await load("tools");
  const { toolStatus } = await load("status");
  return {
    connect: connectTool,
    disconnect: disconnectTool,
    status: async (tool, plan) => toolStatus(files(tool, plan)),
  };
}
