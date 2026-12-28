// An in-memory disk for the Connect tests (docs/extension.md section 4.15): CN1 and CN2 run
// Connect and Disconnect on 800 sandboxes, tens of thousands of file operations, and the other
// tests of status.test.ts, cursor.test.ts and restore.test.ts make sandboxes of their own. On the
// real disk their time is the disk's time under whatever else the machine does, so a busy Windows
// machine took longer than their time limit. A test file that mocks `node:fs` and
// `node:fs/promises` with `memoryFs` and `memoryPromises` serves every path under `disk.root` from
// memory, and every other path from the real modules. memory.test.ts checks this disk against the
// real one. Used by tests only: no module of the app imports it.
//
// This module imports neither `node:fs` nor `node:fs/promises`: the mock factories load it.
import { Buffer } from "node:buffer";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

type Folder = { kind: "folder"; names: Set<string> };
type File = { kind: "file"; data: Buffer; mode: number };
type Entry = Folder | File;

/** The mode of a new file or folder that asks for `mode`; Windows knows only whether it is read-only. */
const made = (mode: number) =>
  process.platform === "win32" ? (mode & 0o200 ? 0o666 : 0o444) : mode & ~process.umask();

/** The error Node throws, with the `code` the code under test looks at. */
function errorOf(code: string, syscall: string, path: string): Error {
  const text: Record<string, string> = {
    EACCES: "permission denied",
    EEXIST: "file already exists",
    EINVAL: "invalid argument",
    EISDIR: "illegal operation on a directory",
    ENOENT: "no such file or directory",
    ENOTDIR: "not a directory",
    ENOTEMPTY: "directory not empty",
    EXDEV: "cross-device link not permitted",
  };
  const error = new Error(`${code}: ${text[code] ?? code}, ${syscall} '${path}'`);
  return Object.assign(error, { code, syscall, path });
}

function fail(code: string, syscall: string, path: string): never {
  throw errorOf(code, syscall, path);
}

/** What `readdir(..., { withFileTypes: true })` answers of an entry. This disk has no links. */
interface MemoryKind {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}
/** What `stat` and `lstat` answer. */
export interface MemoryStat extends MemoryKind {
  /** The permission bits. */
  mode: number;
  uid: number;
  gid: number;
}
export interface MemoryDirent extends MemoryKind {
  name: string;
  parentPath: string;
}

const kindOf = (entry: Entry): MemoryKind => ({
  isDirectory: () => entry.kind === "folder",
  isFile: () => entry.kind === "file",
  isSymbolicLink: () => false,
});
const statOf = (entry: Entry): MemoryStat => ({
  ...kindOf(entry),
  mode: entry.kind === "file" ? entry.mode : made(0o777),
  uid: process.getuid?.() ?? 0,
  gid: process.getgid?.() ?? 0,
});

/**
 * Folders and files under `root`, with the semantics of the real disk that Connect, Disconnect and
 * the sandbox rely on: a missing path is ENOENT, a write needs its folder, `rmdir` removes only an
 * empty folder, `rename` replaces a file. Paths are compared as given (case-sensitive).
 */
export class MemoryDisk {
  private readonly entries = new Map<string, Entry>();
  private made = 0;
  /** How many operations the disk served, so a test can tell it ran in memory. */
  served = 0;
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    this.entries.set(root, { kind: "folder", names: new Set() });
  }

  /** Whether `path` is the disk's to serve. */
  owns(path: unknown): path is string {
    if (typeof path !== "string") return false;
    const at = resolve(path);
    return at === this.root || at.startsWith(this.root + sep);
  }

  /** Every path below the root, sorted. */
  paths(): string[] {
    return [...this.entries.keys()].filter((p) => p !== this.root).sort();
  }

  private get(path: string, syscall: string): Entry {
    const entry = this.entries.get(path);
    if (!entry) fail("ENOENT", syscall, path);
    return entry;
  }

  /** The folder `path` goes in. */
  private parent(path: string, syscall: string): Folder {
    const entry = this.entries.get(dirname(path));
    if (!entry) fail("ENOENT", syscall, path);
    if (entry.kind !== "folder") fail("ENOTDIR", syscall, path);
    return entry;
  }

  private add(path: string, entry: Entry, syscall: string): void {
    this.parent(path, syscall).names.add(basename(path));
    this.entries.set(path, entry);
  }

  private drop(path: string): void {
    const entry = this.entries.get(path);
    if (entry?.kind === "folder") for (const name of [...entry.names]) this.drop(join(path, name));
    this.entries.delete(path);
    const up = this.entries.get(dirname(path));
    if (up?.kind === "folder") up.names.delete(basename(path));
  }

  exists(path: string): boolean {
    this.served++;
    return this.entries.has(resolve(path));
  }

  /** Like `mkdir`: returns the first folder it created when `recursive`, else undefined. */
  mkdir(path: string, recursive: boolean): string | undefined {
    this.served++;
    const at = resolve(path);
    const found = this.entries.get(at);
    if (found) {
      if (recursive && found.kind === "folder") return undefined;
      fail("EEXIST", "mkdir", at);
    }
    if (!recursive) {
      this.add(at, { kind: "folder", names: new Set() }, "mkdir");
      return undefined;
    }
    const missing: string[] = [];
    let up = at;
    while (!this.entries.has(up)) {
      missing.unshift(up);
      if (dirname(up) === up) fail("ENOENT", "mkdir", at);
      up = dirname(up);
    }
    for (const folder of missing) this.add(folder, { kind: "folder", names: new Set() }, "mkdir");
    return missing[0];
  }

  /** Like `mkdtemp`: a new folder whose name is `prefix` and six more characters. */
  mkdtemp(prefix: string): string {
    this.served++;
    const at = resolve(prefix + String(++this.made).padStart(6, "0"));
    this.add(at, { kind: "folder", names: new Set() }, "mkdtemp");
    return at;
  }

  /** Like `writeFile`: a file that exists keeps its mode, and with the flag `wx` it is EEXIST. */
  writeFile(
    path: string,
    data: string | Uint8Array,
    options: { flag?: string; mode?: number } = {},
  ): void {
    this.served++;
    const at = resolve(path);
    const found = this.entries.get(at);
    if (found && options.flag === "wx") fail("EEXIST", "open", at);
    if (found?.kind === "folder") fail("EISDIR", "open", at);
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    if (found) this.entries.set(at, { ...found, data: bytes });
    else this.add(at, { kind: "file", data: bytes, mode: made(options.mode ?? 0o666) }, "open");
  }

  /** Like `chmod` of a file. */
  chmod(path: string, mode: number): void {
    this.served++;
    const at = resolve(path);
    const entry = this.get(at, "chmod");
    if (entry.kind === "file")
      entry.mode = process.platform === "win32" ? made(mode) : mode & 0o7777;
  }

  /** Like `access`, for the owner of everything here. */
  access(path: string, mode: number): void {
    this.served++;
    const at = resolve(path);
    const entry = this.get(at, "access");
    if (entry.kind === "file" && mode & 2 && !(entry.mode & 0o200)) fail("EACCES", "access", at);
  }

  /** Like `readlink`: nothing here is a link. */
  readlink(path: string): never {
    this.served++;
    const at = resolve(path);
    this.get(at, "readlink");
    fail("EINVAL", "readlink", at);
  }

  realpath(path: string): string {
    this.served++;
    const at = resolve(path);
    this.get(at, "realpath");
    return at;
  }

  readFile(path: string): Buffer {
    this.served++;
    const at = resolve(path);
    const entry = this.get(at, "open");
    if (entry.kind === "folder") fail("EISDIR", "read", at);
    return Buffer.from(entry.data);
  }

  stat(path: string): MemoryStat {
    this.served++;
    const at = resolve(path);
    return statOf(this.get(at, "stat"));
  }

  /** The names in a folder, or with `recursive` every path below it relative to it. */
  readdir(path: string, recursive: boolean): MemoryDirent[] {
    this.served++;
    const at = resolve(path);
    const entry = this.get(at, "scandir");
    if (entry.kind !== "folder") fail("ENOTDIR", "scandir", at);
    const out: MemoryDirent[] = [];
    const walk = (folder: string, names: Set<string>) => {
      for (const name of [...names].sort()) {
        const child = this.entries.get(join(folder, name)) as Entry;
        out.push({ name, parentPath: folder, ...kindOf(child) });
        if (recursive && child.kind === "folder") walk(join(folder, name), child.names);
      }
    };
    walk(at, entry.names);
    return out;
  }

  rm(path: string, options: { recursive?: boolean; force?: boolean } = {}): void {
    this.served++;
    const at = resolve(path);
    const entry = this.entries.get(at);
    if (!entry) {
      if (options.force) return;
      fail("ENOENT", "rm", at);
    }
    if (entry.kind === "folder" && !options.recursive) fail("EISDIR", "rm", at);
    this.drop(at);
  }

  rmdir(path: string): void {
    this.served++;
    const at = resolve(path);
    const entry = this.get(at, "rmdir");
    if (entry.kind !== "folder") fail("ENOTDIR", "rmdir", at);
    if (entry.names.size > 0) fail("ENOTEMPTY", "rmdir", at);
    this.drop(at);
  }

  /** Moves a file, replacing a file at `to`. */
  rename(from: string, to: string): void {
    this.served++;
    const source = resolve(from);
    const target = resolve(to);
    const entry = this.get(source, "rename");
    if (entry.kind !== "file") fail("EISDIR", "rename", source);
    this.parent(target, "rename");
    if (this.entries.get(target)?.kind === "folder") fail("EISDIR", "rename", target);
    this.drop(source);
    if (this.entries.has(target)) this.entries.set(target, entry);
    else this.add(target, entry, "rename");
  }
}

/** The disk of the test file that loads this module, at a path the real disk does not hold. */
export const disk = new MemoryDisk(join(tmpdir(), `lemon-memory-disk-${process.pid}`));

type Fn = (...args: never[]) => unknown;
const encodingOf = (options: unknown): BufferEncoding | undefined =>
  typeof options === "string"
    ? (options as BufferEncoding)
    : ((options as { encoding?: BufferEncoding } | undefined)?.encoding ?? undefined);
const writeOptions = (options: unknown) =>
  typeof options === "object" && options !== null
    ? (options as { flag?: string; mode?: number })
    : {};
const recursiveOf = (options: unknown) =>
  typeof options === "object" && options !== null && "recursive" in options
    ? Boolean(options.recursive)
    : false;

/** `readdir`'s answer for `options`: names, relative paths, or entries. */
function listing(entries: MemoryDirent[], at: string, options: unknown): unknown[] {
  const typed =
    typeof options === "object" && options !== null && "withFileTypes" in options
      ? Boolean(options.withFileTypes)
      : false;
  return typed ? entries : entries.map((e) => relative(resolve(at), join(e.parentPath, e.name)));
}

/**
 * Overrides `actual`'s functions with `memory`'s for the paths `d` owns. A rename between the
 * disk and the real one fails as between two devices: thrown, or for `promises` rejected.
 */
function routed<T extends object>(
  d: MemoryDisk,
  actual: T,
  memory: Record<string, Fn>,
  promises: boolean,
): T {
  const overrides: Record<string, Fn> = {};
  const real = actual as unknown as Record<string, Fn>;
  for (const [name, own] of Object.entries(memory)) {
    const original = real[name] as Fn;
    overrides[name] = ((...args: unknown[]) => {
      const paths = name === "rename" ? args.slice(0, 2) : args.slice(0, 1);
      const mine = paths.filter((p) => d.owns(p)).length;
      if (mine === 0) return (original as (...a: unknown[]) => unknown)(...args);
      if (mine !== paths.length) {
        const error = errorOf("EXDEV", name, String(args[0]));
        if (promises) return Promise.reject(error);
        throw error;
      }
      return (own as (...a: unknown[]) => unknown)(...args);
    }) as Fn;
  }
  const base = (actual as { default?: object }).default;
  return { ...actual, ...overrides, ...(base ? { default: { ...base, ...overrides } } : {}) };
}

/** `node:fs` with the paths under `d.root` in memory. */
export function memoryFs<T extends object>(d: MemoryDisk, actual: T): T {
  return routed(
    d,
    actual,
    {
      existsSync: (path: string) => d.exists(path),
      mkdirSync: (path: string, options?: unknown) => d.mkdir(path, recursiveOf(options)),
      mkdtempSync: (prefix: string) => d.mkdtemp(prefix),
      readFileSync: (path: string, options?: unknown) => {
        const bytes = d.readFile(path);
        const encoding = encodingOf(options);
        return encoding ? bytes.toString(encoding) : bytes;
      },
      readdirSync: (path: string, options?: unknown) =>
        listing(d.readdir(path, recursiveOf(options)), path, options),
      rmSync: (path: string, options?: { recursive?: boolean; force?: boolean }) =>
        d.rm(path, options),
      realpathSync: (path: string) => d.realpath(path),
      statSync: (path: string, options?: { throwIfNoEntry?: boolean }) =>
        options?.throwIfNoEntry === false && !d.exists(path) ? undefined : d.stat(path),
      writeFileSync: (path: string, data: string | Uint8Array, options?: unknown) =>
        d.writeFile(path, data, writeOptions(options)),
    },
    false,
  );
}

/** `node:fs/promises` with the paths under `d.root` in memory. */
export function memoryPromises<T extends object>(d: MemoryDisk, actual: T): T {
  return routed(
    d,
    actual,
    {
      access: async (path: string, mode?: number) => d.access(path, mode ?? 0),
      chmod: async (path: string, mode: number) => d.chmod(path, mode),
      chown: async (path: string) => void d.stat(path),
      lstat: async (path: string) => d.stat(path),
      mkdir: async (path: string, options?: unknown) => d.mkdir(path, recursiveOf(options)),
      mkdtemp: async (prefix: string) => d.mkdtemp(prefix),
      readFile: async (path: string, options?: unknown) => {
        const bytes = d.readFile(path);
        const encoding = encodingOf(options);
        return encoding ? bytes.toString(encoding) : bytes;
      },
      readdir: async (path: string, options?: unknown) =>
        listing(d.readdir(path, recursiveOf(options)), path, options),
      readlink: async (path: string) => d.readlink(path),
      realpath: async (path: string) => d.realpath(path),
      rename: async (from: string, to: string) => d.rename(from, to),
      rm: async (path: string, options?: { recursive?: boolean; force?: boolean }) =>
        d.rm(path, options),
      rmdir: async (path: string) => d.rmdir(path),
      stat: async (path: string) => d.stat(path),
      writeFile: async (path: string, data: string | Uint8Array, options?: unknown) =>
        d.writeFile(path, data, writeOptions(options)),
    },
    true,
  );
}
