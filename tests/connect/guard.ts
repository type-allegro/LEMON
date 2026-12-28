// The Connect tests write settings files of agents and start programs named like them. This guard
// makes a test fail when it reaches for the real ones: importing it closes the settings folders of
// the person, the data folders of LEMON and its extension, and every agent program that is not in
// a temporary folder.
import child from "node:child_process";
import fs from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRoot } from "../../desktop/host/paths.ts";

const home = homedir();
const windows = process.platform === "win32";
const spelled = (path: string) => (windows ? path.toLowerCase() : path);

const data = resolveRoot({
  env: { ...process.env, LEMONADE_ROOT: undefined },
  platform: process.platform,
  home,
});

/** The folders and files no test may look at. */
export const CLOSED: readonly string[] = [
  ...[".claude", ".claude.json", ".codex", ".cursor", ".agents"].map((name) => join(home, name)),
  data,
  join(data, "..", "lemon"),
].map((path) => resolve(path));

const closed = CLOSED.map(spelled);
const { LEMON_TEST_TEMP = tmpdir() } = process.env;
const temporary = [tmpdir(), fs.realpathSync(tmpdir()), LEMON_TEST_TEMP].map((path) =>
  spelled(resolve(path)),
);

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);

type Fn = (...args: unknown[]) => unknown;

function checkPath(name: string, value: unknown): void {
  const text =
    value instanceof URL && value.protocol === "file:"
      ? fileURLToPath(value)
      : Buffer.isBuffer(value)
        ? value.toString()
        : value;
  if (typeof text !== "string") return;
  const path = spelled(resolve(text));
  if (closed.some((folder) => inside(path, folder)))
    throw new Error(`A Connect test called ${name} on ${text}, which is the person's own.`);
}

const AGENTS = /^(claude|codex|cursor|cursor-agent|lemonade-host|lemon-host|lemonade)(\.\w+)?$/i;

function checkProgram(name: string, args: unknown[]): void {
  const options = args.find((arg) => typeof arg === "object" && arg && !Array.isArray(arg)) as
    { env?: Record<string, unknown> } | undefined;
  // A `.cmd` file reaches `cmd.exe` in this variable (desktop/agents/run.ts).
  for (const value of [args[0], options?.env?.LEMONADE_SCRIPT, options?.env?.LEMONADE_PROGRAM]) {
    if (typeof value !== "string" || !AGENTS.test(win32.basename(value))) continue;
    if (!temporary.some((folder) => inside(spelled(resolve(value)), folder)))
      throw new Error(`A Connect test called ${name} for ${value}, which is no stand-in.`);
  }
}

function close(module: object, check: (name: string, args: unknown[]) => void, only?: string[]) {
  const target = module as Record<string, unknown>;
  for (const name of only ?? Object.keys(target)) {
    const original = target[name];
    if (typeof original !== "function" || /^[A-Z_]/.test(name)) continue;
    const guarded: Fn = (...args) => {
      check(name, args);
      return (original as Fn)(...args);
    };
    target[name] = Object.assign(guarded, original);
  }
}

const paths = (name: string, args: unknown[]) => {
  checkPath(name, args[0]);
  checkPath(name, args[1]);
};
close(fs, paths);
close(promises, paths);
close(child, checkProgram, [
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);
syncBuiltinESMExports();
