import {
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holds, isWindows } from "../files.test.ts";
import { buildOf, installBinary, installedCli } from "./install.ts";

/** How many of the next calls find their file held by another program, by the name of the call. */
const held = vi.hoisted((): Record<string, number> => ({}));
vi.mock("node:fs/promises", async (actual) => {
  const real = await actual<typeof import("node:fs/promises")>();
  const holding = <A extends unknown[], T>(name: string, call: (...args: A) => Promise<T>) => {
    return async (...args: A): Promise<T> => {
      const left = held[name] ?? 0;
      held[name] = Math.max(left - 1, 0);
      if (left > 0) throw Object.assign(new Error("held"), { code: "EBUSY" });
      return call(...args);
    };
  };
  return {
    ...real,
    copyFile: holding("copyFile", real.copyFile),
    open: holding("open", real.open),
    readFile: holding("readFile", real.readFile as (...args: unknown[]) => Promise<unknown>),
    unlink: holding("unlink", real.unlink),
  };
});

let dir: string;
let root: string;
let bundled: string;
const logs: string[] = [];
const log = (line: string) => void logs.push(line);

let made = 0;
/** Writes the program a window comes with. Those of two builds never have the same time. */
function build(text: string): void {
  writeFileSync(bundled, text);
  const at = new Date(1_760_000_000_000 + (made += 2_000));
  utimesSync(bundled, at, at);
}
/** What another window leaves that installed the same build; `text` can tell its file from ours. */
function theirs(program: string, version: string, text = readFileSync(bundled, "utf8")): void {
  writeFileSync(program, text);
  const { mtime } = statSync(bundled);
  utimesSync(program, mtime, mtime);
  writeFileSync(join(root, "bin", "version"), `${version}\n`);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lemon-install-"));
  root = join(dir, "root");
  bundled = join(dir, "bundled-host");
  build("binary v1");
  logs.length = 0;
  for (const name of Object.keys(held)) held[name] = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const versionIn = (folder: string) =>
  readFileSync(join(folder, "bin", "version"), "utf8").split("\n")[0];

const base = () => ({
  bundled,
  root,
  version: "1.0.0",
  platform: process.platform,
  log,
  shutdown: async () => undefined,
});

describe("installBinary", () => {
  it("copies the binary and writes the version when the file is missing", async () => {
    const r = await installBinary(base());
    expect(r.action).toBe("copied");
    expect(readFileSync(r.binary, "utf8")).toBe("binary v1");
    expect(versionIn(root)).toBe("1.0.0");
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("makes a copy that is the same build, and keeps it", async () => {
    const { binary } = await installBinary(base());
    expect(buildOf(binary)).toBe(buildOf(bundled));
    expect(buildOf(installedCli(root, process.platform))).toBe(buildOf(bundled));
    expect((await installBinary(base())).action).toBe("kept");
  });

  it("goes by the program itself and not by what stands beside it", async () => {
    const { binary } = await installBinary(base());
    // A window that ended between the two files.
    rmSync(join(root, "bin", "version"));
    expect((await installBinary(base())).action).toBe("kept");
    expect(versionIn(root)).toBe("1.0.0");
    // A program that is not whole, with the right version beside it.
    writeFileSync(binary, "binary");
    expect((await installBinary(base())).action).toBe("copied");
    expect(readFileSync(binary, "utf8")).toBe("binary v1");
  });

  it("replaces another build of the same version", async () => {
    const { binary } = await installBinary(base());
    // Another size.
    build("binary v1 rebuilt");
    expect((await installBinary(base())).action).toBe("copied");
    expect(readFileSync(binary, "utf8")).toBe("binary v1 rebuilt");
    expect(readFileSync(installedCli(root, process.platform), "utf8")).toBe("binary v1 rebuilt");
    // The same size and another time, here an earlier one.
    writeFileSync(bundled, "binary v1 REBUILT");
    const before = new Date(1_700_000_000_000);
    utimesSync(bundled, before, before);
    expect((await installBinary(base())).action).toBe("copied");
    expect(readFileSync(binary, "utf8")).toBe("binary v1 REBUILT");
  });

  it("replaces it when the version differs", async () => {
    await installBinary(base());
    build("binary v2");
    const r = await installBinary({ ...base(), version: "2.0.0" });
    expect(r.action).toBe("copied");
    expect(readFileSync(r.binary, "utf8")).toBe("binary v2");
  });

  it("copies again when the binary is missing but the version file is there", async () => {
    const first = await installBinary(base());
    rmSync(first.binary);
    expect((await installBinary(base())).action).toBe("copied");
  });

  it("reports a missing bundled binary", async () => {
    expect((await installBinary({ ...base(), bundled: null })).action).toBe("missing");
    expect((await installBinary({ ...base(), bundled: join(dir, "nope") })).action).toBe("missing");
  });

  it("on Windows leaves the program alone that another window just put there and started", async () => {
    const r = await installBinary({
      ...base(),
      platform: "win32",
      rename: async (from, to) => {
        if (!to.endsWith("lemonade-host.exe")) return rename(from, to);
        // The other window is done at this moment, and its host runs.
        theirs(to, "1.0.0");
        throw Object.assign(new Error("busy"), { code: "EPERM" });
      },
    });
    expect([r.action, r.cli]).toEqual(["kept", "written"]);
    expect(readdirSync(join(root, "bin")).sort()).toEqual([
      "lemonade-host.exe",
      "lemonade.exe",
      "version",
    ]);
  });

  it("on Windows puts the old program back when the new one cannot take its place", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    const r = await installBinary({
      ...base(),
      platform: "win32",
      version: "2.0.0",
      rename: async (from, to) => {
        if (from.endsWith(".tmp")) throw Object.assign(new Error("busy"), { code: "EPERM" });
        await rename(from, to);
      },
      wait: async () => undefined,
      retryMs: 0,
    });
    expect(r.action).toBe("failed");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v1");
    expect(readdirSync(join(root, "bin")).sort()).toEqual([
      "lemonade-host.exe",
      "lemonade.exe",
      "version",
    ]);
  });

  /** Another window has just installed the new build. */
  const anotherWindow = () => theirs(join(root, "bin", "lemonade-host.exe"), "2.0.0");
  const busy = () => Object.assign(new Error("busy"), { code: "EPERM" });
  type Moves = Pick<
    Partial<Parameters<typeof installBinary>[0]>,
    "rename" | "link" | "retryMs" | "shutdown"
  >;
  const renews = (more: Moves) =>
    installBinary({
      ...base(),
      platform: "win32",
      version: "2.0.0",
      wait: async () => undefined,
      ...more,
    });

  it("on Windows leaves the program alone that another window put there while it tried", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    let tries = 0;
    const r = await renews({
      rename: async (from, to) => {
        if (String(to).endsWith("lemonade.exe")) return rename(from, to);
        if (++tries === 3) anotherWindow();
        throw busy();
      },
    });
    expect([r.action, r.cli, tries]).toEqual(["kept", "written", 3]);
    expect(readFileSync(first.binary, "utf8")).toBe("binary v2");
    expect(readdirSync(join(root, "bin")).sort()).toEqual([
      "lemonade-host.exe",
      "lemonade.exe",
      "version",
    ]);
  });

  it("on Windows never puts the old program over the one of another window", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    let news = 0;
    const r = await renews({
      rename: async (from, to) => {
        if (!String(from).endsWith(".tmp") || !String(to).endsWith("lemonade-host.exe"))
          return rename(from, to);
        // The other window was quicker, between the two names.
        if (++news === 2) anotherWindow();
        throw busy();
      },
    });
    expect(r.action).toBe("kept");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v2");
  });

  /** The new program never gets its place by its name. */
  const newIsHeld = async (from: string, to: string) => {
    if (from.endsWith(".tmp")) throw busy();
    await rename(from, to);
  };

  it("on Windows never puts the old program over one that comes at that very moment", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    const r = await renews({
      rename: newIsHeld,
      link: async (from, to) => {
        anotherWindow();
        linkSync(from, to);
      },
    });
    expect(r.action).toBe("kept");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v2");
  });

  it("on Windows always leaves a program there, also where a file can have no second name", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    const r = await renews({
      rename: newIsHeld,
      link: async () => {
        throw Object.assign(new Error("not here"), { code: "ENOTSUP" });
      },
      retryMs: 0,
    });
    expect(r.action).toBe("failed");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v1");
    expect(readdirSync(join(root, "bin")).filter((name) => /old|tmp/.test(name))).toEqual([]);
  });

  it("on Windows writes the new program there when the old one cannot come back", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    const r = await renews({
      rename: async (from, to) => {
        if (from.endsWith(".tmp") && /lemonade(-host)?\.exe$/.test(to)) throw busy();
        await rename(from, to);
      },
      link: async (from) => {
        if (from.endsWith(".old")) rmSync(from);
        throw busy();
      },
      retryMs: 0,
    });
    expect(r.action).toBe("copied");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v2");
    expect(versionIn(root)).toBe("2.0.0");
  });

  // A hook can start the program at any moment, so it is never there in part.
  it("on Windows has the new program there whole at once, or that of another window", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    const goes = (isOther: boolean) =>
      renews({
        rename: async (from, to) => {
          if (from.endsWith(".tmp") && /lemonade(-host)?\.exe$/.test(to)) throw busy();
          await rename(from, to);
        },
        link: async (from, to) => {
          if (from.endsWith(".old")) {
            rmSync(from);
            throw busy();
          }
          if (isOther) theirs(to, "2.0.0", "binary V2");
          linkSync(from, to);
        },
        retryMs: 0,
      });
    expect((await goes(true)).action).toBe("kept");
    expect(readFileSync(first.binary, "utf8")).toBe("binary V2");
    build("binary v3");
    expect((await goes(false)).action).toBe("copied");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v3");
    expect(readdirSync(join(root, "bin")).filter((name) => /old|tmp/.test(name))).toEqual([]);
  });

  it("on Windows stops the running host when its program cannot even be renamed", async () => {
    await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    let shutdowns = 0;
    const flaky = async (from: string, to: string) => {
      if (shutdowns === 0) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      await rename(from, to);
    };
    const r = await installBinary({
      ...base(),
      platform: "win32",
      version: "2.0.0",
      rename: flaky,
      shutdown: async () => void (shutdowns += 1),
      wait: async () => undefined,
    });
    expect(r.action).toBe("copied");
    expect(shutdowns).toBe(1);
    expect(readFileSync(r.binary, "utf8")).toBe("binary v2");
  });

  it("on Windows puts it beside a program that runs on, and deletes that one later", async () => {
    const windows = { ...base(), platform: "win32" as const };
    const first = await installBinary(windows);
    build("another build");
    let shutdowns = 0;
    // Nothing is written over a program that runs, but it can have another name.
    const running = async (from: string, to: string) => {
      if (to.endsWith(".exe") && existsSync(to))
        throw Object.assign(new Error("runs"), { code: "EPERM" });
      await rename(from, to);
    };
    const r = await installBinary({
      ...windows,
      rename: running,
      shutdown: async () => void (shutdowns += 1),
    });
    expect([r.action, r.cli, shutdowns]).toEqual(["copied", "written", 0]);
    expect(readFileSync(first.binary, "utf8")).toBe("another build");
    expect(readFileSync(installedCli(root, "win32"), "utf8")).toBe("another build");
    // One that could not be deleted then goes when it has ended. What is not ours stays.
    writeFileSync(`${first.binary}.0123456789ab.old`, "binary v1");
    writeFileSync(`${first.binary}.1766650000000.4242.old`, "of a build that named it by the time");
    writeFileSync(join(root, "bin", "mine.old"), "of somebody");
    expect((await installBinary(windows)).action).toBe("kept");
    expect(readdirSync(join(root, "bin")).sort()).toEqual([
      "lemonade-host.exe",
      "lemonade.exe",
      "mine.old",
      "version",
    ]);
  });

  /** What stands in `bin` besides the two programs and the version. */
  const more = () =>
    readdirSync(join(root, "bin")).filter(
      (name) => !/^(lemonade(-host)?\.exe|version)$/.test(name),
    );

  it("on Windows waits while others look at what it installs", async () => {
    let shutdowns = 0;
    let versions = 0;
    const install = () =>
      renews({
        rename: async (from, to) => {
          if (to.endsWith("version") && ++versions % 3) throw busy();
          await rename(from, to);
        },
        shutdown: async () => void (shutdowns += 1),
      });
    for (const text of ["binary v2", "binary v3, longer"]) {
      build(text);
      Object.assign(held, { copyFile: 2, open: 3, readFile: 2 });
      expect(await install()).toMatchObject({ action: "copied", cli: "written" });
      expect(readFileSync(join(root, "bin", "lemonade-host.exe"), "utf8")).toBe(text);
      expect(buildOf(join(root, "bin", "lemonade-host.exe"))).toBe(buildOf(bundled));
      expect(versionIn(root)).toBe("2.0.0");
      expect(more()).toEqual([]);
    }
    expect(shutdowns).toBe(0);
  });

  it("on Windows leaves nothing when they look for too long, and is done at the next start", async () => {
    Object.assign(held, { open: 1000, unlink: 2 });
    expect((await renews({ retryMs: 100 })).action).toBe("failed");
    expect(readdirSync(join(root, "bin"))).toEqual([]);
    held.open = 0;
    expect((await renews({})).action).toBe("copied");
    expect(more()).toEqual([]);
  });

  it("on Windows never takes a version it cannot read for none", async () => {
    const windows = { ...base(), platform: "win32" as const, wait: async () => undefined };
    const { binary } = await installBinary({ ...windows, version: "2.0.0" });
    build("an older one");
    held.readFile = 3;
    expect((await installBinary(windows)).action).toBe("newer");
    held.readFile = 1000;
    expect((await installBinary({ ...windows, retryMs: 100 })).action).toBe("failed");
    expect(readFileSync(binary, "utf8")).toBe("binary v1");
    expect(versionIn(root)).toBe("2.0.0");
  });

  it.runIf(isWindows)("asks no host to stop when only the new program is held", async () => {
    await installBinary(base());
    build("binary v2");
    let shutdowns = 0;
    let isFirst = true;
    const r = await installBinary({
      ...base(),
      rename: async (from, to) => {
        if (isFirst) await holds(from, 100);
        isFirst = false;
        await rename(from, to);
      },
      shutdown: async () => void (shutdowns += 1),
    });
    expect([r.action, r.cli, shutdowns]).toEqual(["copied", "written", 0]);
    expect(readFileSync(r.binary, "utf8")).toBe("binary v2");
    expect(more()).toEqual([]);
  });

  it("deletes what a killed window left there, and nothing of one that installs now", async () => {
    await installBinary(base());
    const bin = join(root, "bin");
    const left = ["lemonade-host.exe", "lemonade-host", "lemonade.exe", "lemonade", "version"].map(
      (name) => `${name}.0123456789ab.tmp`,
    );
    for (const name of [...left, "mine.tmp"]) writeFileSync(join(bin, name), "half");
    // The time of a program is that of its build.
    utimesSync(join(bin, left[0] ?? ""), 1_700_000_000, 1_700_000_000);
    const there = () => readdirSync(bin).filter((name) => name.endsWith(".tmp"));
    await installBinary(base());
    expect(there().sort()).toEqual([...left, "mine.tmp"].sort());
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
    try {
      await installBinary(base());
    } finally {
      vi.useRealTimers();
    }
    expect(there()).toEqual(["mine.tmp"]);
  });

  it("on Windows keeps the old binary when the rename keeps failing", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    build("binary v2");
    const r = await installBinary({
      ...base(),
      platform: "win32",
      version: "2.0.0",
      rename: async () => {
        throw Object.assign(new Error("busy"), { code: "EPERM" });
      },
      wait: async () => undefined,
      retryMs: 0,
    });
    expect(r.action).toBe("failed");
    expect(readFileSync(first.binary, "utf8")).toBe("binary v1");
    expect(versionIn(root)).toBe("1.0.0");
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(logs.some((l) => l.includes("Keeping the old one"))).toBe(true);
  });

  it("does not retry on other systems", async () => {
    mkdirSync(join(root, "bin"), { recursive: true });
    let shutdowns = 0;
    const r = await installBinary({
      ...base(),
      platform: "linux",
      rename: async () => {
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      },
      shutdown: async () => void (shutdowns += 1),
    });
    expect(r.action).toBe("failed");
    expect(shutdowns).toBe(0);
    expect(readdirSync(join(root, "bin"))).toEqual([]);
    expect(existsSync(r.binary)).toBe(false);
  });

  it("writes the lemonade command next to the host program, as the same bytes", async () => {
    const r = await installBinary(base());
    expect(r.cli).toBe("written");
    const cli = installedCli(root, process.platform);
    expect(cli).toBe(join(root, "bin", process.platform === "win32" ? "lemonade.exe" : "lemonade"));
    expect(readFileSync(cli, "utf8")).toBe("binary v1");
    if (process.platform !== "win32") {
      expect(statSync(cli).mode & 0o111).not.toBe(0);
    }
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the lemonade command while it is the host program, and writes it when it is missing", async () => {
    const { binary } = await installBinary(base());
    const cli = installedCli(root, process.platform);
    expect([statSync(cli).size, Math.trunc(statSync(cli).mtimeMs)]).toEqual([
      statSync(binary).size,
      Math.trunc(statSync(binary).mtimeMs),
    ]);
    expect((await installBinary(base())).cli).toBe("kept");
    rmSync(cli);
    const again = await installBinary(base());
    expect(again.action).toBe("kept");
    expect(again.cli).toBe("written");
    expect(readFileSync(cli, "utf8")).toBe("binary v1");
  });

  it("replaces the lemonade command with the host program on a new version", async () => {
    await installBinary(base());
    build("binary v2");
    const r = await installBinary({ ...base(), version: "2.0.0" });
    expect(r.cli).toBe("written");
    expect(readFileSync(installedCli(root, process.platform), "utf8")).toBe("binary v2");
  });

  it("writes a lemonade command at the next start that could not be replaced before", async () => {
    await installBinary(base());
    build("another build");
    const busy = async (from: string, to: string) => {
      if (/lemonade(\.exe)?$/.test(to)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      await rename(from, to);
    };
    const cli = installedCli(root, process.platform);
    expect((await installBinary({ ...base(), rename: busy })).cli).toBe("failed");
    expect(readFileSync(cli, "utf8")).toBe("binary v1");
    const next = await installBinary(base());
    expect([next.action, next.cli]).toEqual(["kept", "written"]);
    expect(readFileSync(cli, "utf8")).toBe("another build");
  });

  it("names the command lemonade.exe on Windows and lemonade elsewhere", () => {
    expect(installedCli("/r", "win32")).toMatch(/lemonade\.exe$/);
    expect(installedCli("/r", "linux")).toMatch(/lemonade$/);
    expect(installedCli("/r", "darwin")).toMatch(/lemonade$/);
  });

  it("leaves the host program installed when the lemonade command cannot be written", async () => {
    let renames = 0;
    const r = await installBinary({
      ...base(),
      rename: async (from, to) => {
        renames += 1;
        // The host binary and its version file move; the lemonade command is busy.
        if (to.endsWith("lemonade") || to.endsWith("lemonade.exe")) {
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        await rename(from, to);
      },
    });
    // On Windows a program that is in use is tried once more, under another name.
    expect(renames).toBe(process.platform === "win32" ? 4 : 3);
    expect(r.action).toBe("copied");
    expect(r.cli).toBe("failed");
    expect(readFileSync(r.binary, "utf8")).toBe("binary v1");
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(logs.some((l) => l.includes("lemonade command could not be written"))).toBe(true);
  });
});
