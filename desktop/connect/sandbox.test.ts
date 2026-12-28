// Helpers of the Connect tests (docs/desktop.md section 4): a sandbox with its own home, Codex home
// and data folder, byte snapshots, and seeded generators of JSON and TOML files. Tests only: no
// module of the app imports it.
import "../../tests/connect/guard.ts";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import type { Tool } from "../../shared/journal.ts";
import { hostOf } from "./command.ts";
import { standardFolder, type Folder } from "./folders.ts";
import {
  connectFiles,
  disconnectFiles,
  type Context,
  type FileSpec,
  type Outcome,
} from "./restore.ts";
import { readTexts } from "./skills.ts";
import { specsOf } from "./tools.ts";

export const TOOLS: readonly Tool[] = ["claude-code", "codex", "cursor"];

/** The texts of the app as they are shipped. */
export const TEXTS_FOLDER = join(process.cwd(), "texts");
export const TEXTS = await readTexts(TEXTS_FOLDER);

export const forward = (path: string) => path.split("\\").join("/");

/** A small seeded generator, so a failing case can be replayed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T,
  };
}
export type Rng = ReturnType<typeof rng>;

export class Sandbox {
  readonly base: string;
  readonly root: string;
  readonly home: string;
  readonly codexHome: string;
  platform: NodeJS.Platform = process.platform;

  /**
   * `parent` is the folder the sandbox is made in: the system's temporary folder, or the root of
   * the memory disk of a test file that mocks the file system with it (desktop/testing/memoryDisk.ts).
   */
  constructor(parent: string = tmpdir()) {
    this.base = mkdtempSync(join(parent, "lemon-connect-"));
    this.root = join(this.base, "lemon root");
    this.home = join(this.base, "home");
    this.codexHome = join(this.base, "codex home");
    for (const dir of [this.root, this.home]) mkdirSync(dir, { recursive: true });
  }

  /** The host program as the settings files name it. */
  get bin(): string {
    return hostOf(this.root, this.platform).program;
  }

  /** The folder of an agent: Codex has a named one here, the others the default. */
  folder(tool: Tool): Folder {
    return tool === "codex"
      ? { path: this.codexHome, standard: false, named: true }
      : standardFolder(tool, this.home);
  }

  ctx(tool: Tool): Context {
    return { root: this.root, tool, running: async () => false };
  }

  /** The files of an agent, as the LEMON in the data folder `root` writes them. */
  files(tool: Tool, root = this.root): FileSpec[] {
    const host = hostOf(root, this.platform);
    return specsOf(tool, this.folder(tool), { host, texts: TEXTS, home: this.home });
  }

  /** The file of `tool` with this name. */
  file(tool: Tool, name: string): string {
    const found = this.files(tool).find((spec) => basename(spec.path) === name);
    if (!found) throw new Error(`${tool} has no ${name}`);
    return found.path;
  }

  connect(tool: Tool): Promise<Outcome> {
    return connectFiles(this.ctx(tool), this.files(tool));
  }

  disconnect(tool: Tool): Promise<Outcome> {
    return disconnectFiles(this.ctx(tool), this.files(tool));
  }

  write(path: string, content: string | Uint8Array): string {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  }

  read(path: string): string {
    return readFileSync(path, "utf8");
  }

  /** Every file and folder of the person's side (home, Codex home) with its bytes. */
  snapshot(): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (dir: string, top: string) => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names.sort()) {
        const path = join(dir, name);
        const key = relative(this.base, path);
        if (statSync(path).isDirectory()) {
          out.set(key + "/", "");
          walk(path, top);
        } else out.set(key, readFileSync(path).toString("base64"));
      }
    };
    for (const dir of [this.home, this.codexHome]) walk(dir, dir);
    return out;
  }

  dispose(): void {
    rmSync(this.base, { recursive: true, force: true });
  }

  // The same three operations through `node:fs/promises`, the module Connect and Disconnect use.

  async writeAsync(path: string, content: string | Uint8Array): Promise<string> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    return path;
  }

  /** What `snapshot` returns, read without blocking: one listing per folder, all files at once. */
  async snapshotAsync(): Promise<Map<string, string>> {
    const found: { key: string; dir: boolean; path: string }[] = [];
    for (const top of [this.home, this.codexHome]) {
      let entries;
      try {
        entries = await readdir(top, { recursive: true, withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const path = join(entry.parentPath, entry.name);
        found.push({ key: relative(this.base, path), dir: entry.isDirectory(), path });
      }
    }
    const contents = await Promise.all(
      found.map((f) => (f.dir ? "" : readFile(f.path).then((b) => b.toString("base64")))),
    );
    const out = new Map<string, string>();
    for (const [at, f] of found.entries())
      out.set(f.dir ? f.key + "/" : f.key, contents[at] as string);
    return out;
  }

  async disposeAsync(): Promise<void> {
    await rm(this.base, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------- JSON files

const WORDS = [
  "alpha",
  "beta",
  "gamma",
  "name",
  "value",
  "path",
  "mode",
  "ünï",
  "日本",
  "a b",
  "x/y",
  'q"t',
];

export function genValue(r: Rng, depth = 0): unknown {
  const kind = r.int(depth >= 2 ? 5 : 7);
  if (kind === 0) return r.pick(WORDS) + (r.chance(0.2) ? "\n\t\\" : "");
  if (kind === 1) return r.int(1000) - 500;
  if (kind === 2) return r.chance(0.5);
  if (kind === 3) return null;
  if (kind === 4) return r.chance(0.5) ? 1.5e3 : "";
  if (kind === 5) return Array.from({ length: r.int(4) }, () => genValue(r, depth + 1));
  const out: Record<string, unknown> = {};
  for (let i = r.int(4); i > 0; i--) out[r.pick(WORDS) + r.int(9)] = genValue(r, depth + 1);
  return out;
}

/** The program of the entries another LEMON root left in the generated files. */
export const OLD_HOST = "/old/bin/lemonade-host";
const oldLine = (agent: string) => `"${OLD_HOST}" hook ${agent} --root "/old"`;

/** The hook entry of another LEMON root, in the shape LEMON wrote it for each tool. */
const OLD_ENTRY = {
  "claude-code": {
    matcher: "Write|Edit|MultiEdit|NotebookEdit",
    hooks: [
      {
        type: "command",
        command: OLD_HOST,
        args: ["hook", "claude-code", "--root", "/old"],
        timeout: 10,
      },
    ],
  },
  codex: { hooks: [{ type: "command", command: oldLine("codex"), timeout: 10 }] },
  cursor: { command: oldLine("cursor"), timeout: 10 },
};

export interface JsonFileOptions {
  comments: boolean;
  /** The tool whose hooks the file holds, among them some of another LEMON root. */
  hooks?: keyof typeof OLD_ENTRY;
  /** Extra members. */
  members?: Record<string, unknown>;
}

/** A JSON object file in a random style: indentation, newline, trailing newline, comments. */
export function genJsonFile(r: Rng, o: JsonFileOptions): string {
  const value: Record<string, unknown> = {};
  for (let i = r.int(5); i > 0; i--) value[r.pick(WORDS) + r.int(9)] = genValue(r);
  if (o.hooks && r.chance(0.6)) {
    const hooks: Record<string, unknown> = {};
    const own = (command: string) =>
      o.hooks === "cursor"
        ? { command }
        : { matcher: r.pick(["Bash", "Edit", "*"]), hooks: [{ type: "command", command }] };
    for (const event of ["PreToolUse", "Stop", "Notification", "SessionStart"]) {
      if (!r.chance(0.4)) continue;
      const entries: unknown[] = [];
      for (let i = r.int(3); i > 0; i--) entries.push(own("my-" + r.int(9)));
      // LEMON has no hook for a notification.
      if (event !== "Notification" && r.chance(0.3))
        entries.splice(r.int(entries.length + 1), 0, OLD_ENTRY[o.hooks]);
      const name = o.hooks === "cursor" ? event[0]?.toLowerCase() + event.slice(1) : event;
      hooks[name] = entries;
    }
    value.hooks = hooks;
  }
  Object.assign(value, o.members);
  const style = r.int(4);
  const unit = style === 0 ? "\t" : style === 1 ? "    " : style === 2 ? "  " : undefined;
  let text = JSON.stringify(value, null, unit);
  if (o.comments && unit !== undefined && r.chance(0.6)) {
    text = text.replace(/^\{/, "{ // a note about this file").replace(/\}$/, "/* the end */}");
    if (Object.keys(value).length > 0 && r.chance(0.5)) text = text.replace(/\n/, "\n// first\n");
  }
  const nl = r.chance(0.35) ? "\r\n" : "\n";
  text = text.replace(/\n/g, nl);
  if (r.chance(0.7)) text += nl;
  if (r.chance(0.1)) text = "\uFEFF" + text;
  return text;
}

// ---------------------------------------------------------------------- TOML files

function tomlScalar(r: Rng, multiline = true): string {
  switch (multiline ? r.int(10) : [0, 1, 2, 3, 4, 5, 8, 9][r.int(8)]) {
    case 0:
      return JSON.stringify(r.pick(WORDS));
    case 1:
      return `'${r.pick(["C:\\Users\\x", "plain", "a b"])}'`;
    case 2:
      return String(r.int(100000) - 5);
    case 3:
      return r.pick(["1.5", "-0.25", "6.02e23", "inf", "nan", "1_000"]);
    case 4:
      return r.chance(0.5) ? "true" : "false";
    case 5:
      return r.pick(["1979-05-27", "1979-05-27T07:32:00Z", "1979-05-27 07:32:00", "07:32:00"]);
    case 6:
      return '"""\nline one\nline "two"\\\n   still two\n"""';
    case 7:
      return "'''\nraw \\ text\n'''";
    case 8:
      return "0xDEADBEEF";
    default:
      return `{ a = ${r.int(9)}, b = "x", c = [1, 2] }`;
  }
}

function tomlValue(r: Rng): string {
  if (r.chance(0.2)) {
    const items = Array.from({ length: r.int(4) }, () => tomlScalar(r, false));
    return r.chance(0.5)
      ? `[${items.join(", ")}]`
      : items.length === 0
        ? "[\n]"
        : `[\n  ${items.join(",\n  ")}, # trailing\n]`;
  }
  return tomlScalar(r);
}

export interface TomlFileOptions {
  /** Whether the file may already hold other `mcp_servers` tables or an old `lemon` table. */
  servers?: boolean;
}

/** A TOML file with tables, comments and values of every kind, in a random newline style. */
export function genTomlFile(r: Rng, o: TomlFileOptions = {}): string {
  const lines: string[] = [];
  if (r.chance(0.4)) lines.push("# a comment at the top");
  let n = 0;
  const keys = (count: number) => {
    for (let i = 0; i < count; i++) {
      lines.push(`key${n++} = ${tomlValue(r)}${r.chance(0.2) ? " # why" : ""}`);
      if (r.chance(0.15)) lines.push("");
    }
  };
  keys(r.int(4));
  const names = ["server", "tools.x", "projects", "model_providers.p"];
  for (let t = r.int(4); t > 0; t--) {
    if (r.chance(0.2)) lines.push("");
    lines.push(`[${names[t % names.length]}${t}]`);
    keys(r.int(4));
  }
  if (r.chance(0.2)) {
    lines.push("", "[[hooks]]", 'event = "x"');
    lines.push("[[hooks]]", 'event = "y"');
  }
  if (o.servers && r.chance(0.5)) {
    lines.push("", "[mcp_servers.other]", 'command = "other"', "args = []");
  }
  if (o.servers && r.chance(0.25)) {
    lines.push(
      "",
      "# Added by LEMON. Disconnect Codex in LEMON to remove it.",
      "[mcp_servers.lemonade]",
      'command = "/old/bin/lemonade-host"',
      'args = ["mcp", "--root", "/old"]',
    );
    if (r.chance(0.5)) lines.push("", "[after]", "x = 1");
  }
  const nl = r.chance(0.35) ? "\r\n" : "\n";
  let text = lines.join(nl);
  if (r.chance(0.75) && text !== "") text += nl;
  return text;
}

describe("the test helpers", () => {
  it("generate the same files for the same seed", () => {
    expect(genJsonFile(rng(5), { comments: true, hooks: "codex" })).toBe(
      genJsonFile(rng(5), { comments: true, hooks: "codex" }),
    );
    expect(genTomlFile(rng(5), { servers: true })).toBe(genTomlFile(rng(5), { servers: true }));
  });

  it("snapshot the user's side and clean up", () => {
    const sb = new Sandbox();
    sb.write(join(sb.home, "a", "b.txt"), "x");
    expect([...sb.snapshot().keys()]).toEqual([
      join("home", "a") + "/",
      join("home", "a", "b.txt"),
    ]);
    sb.dispose();
  });
});
