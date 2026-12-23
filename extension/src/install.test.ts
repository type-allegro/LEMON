import {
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBinary, installedCli } from "./install";

let dir: string;
let root: string;
let bundled: string;
const logs: string[] = [];
const log = (line: string) => void logs.push(line);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lemon-install-"));
  root = join(dir, "root");
  bundled = join(dir, "bundled-host");
  writeFileSync(bundled, "binary v1");
  logs.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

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
    expect(readFileSync(join(root, "bin", "version"), "utf8").trim()).toBe("1.0.0");
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the installed binary while the version matches", async () => {
    await installBinary(base());
    writeFileSync(bundled, "binary changed");
    const r = await installBinary(base());
    expect(r.action).toBe("kept");
    expect(readFileSync(r.binary, "utf8")).toBe("binary v1");
  });

  it("follows a development source that changed without a version change", async () => {
    const dev = { ...base(), followSource: true };
    expect((await installBinary(dev)).action).toBe("copied");
    // The same bytes and an older source keep the copy.
    expect((await installBinary(dev)).action).toBe("kept");
    // A rebuilt source differs in size.
    writeFileSync(bundled, "binary v1 rebuilt");
    const again = await installBinary(dev);
    expect(again.action).toBe("copied");
    expect(readFileSync(again.binary, "utf8")).toBe("binary v1 rebuilt");
    // Newer with the same size.
    writeFileSync(bundled, "binary v1 REBUILT");
    const later = new Date(Date.now() + 60_000);
    utimesSync(bundled, later, later);
    expect((await installBinary(dev)).action).toBe("copied");
    expect(readFileSync(again.binary, "utf8")).toBe("binary v1 REBUILT");
    expect(readFileSync(join(root, "bin", "version"), "utf8").trim()).toBe("1.0.0");
  });

  it("replaces it when the version differs", async () => {
    await installBinary(base());
    writeFileSync(bundled, "binary v2");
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

  it("on Windows stops the running host and retries the rename", async () => {
    await installBinary({ ...base(), platform: "win32" });
    writeFileSync(bundled, "binary v2");
    let renames = 0;
    let shutdowns = 0;
    const flaky = async (from: string, to: string) => {
      renames += 1;
      if (renames === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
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

  it("on Windows keeps the old binary when the rename keeps failing", async () => {
    const first = await installBinary({ ...base(), platform: "win32" });
    writeFileSync(bundled, "binary v2");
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
    expect(readFileSync(join(root, "bin", "version"), "utf8").trim()).toBe("1.0.0");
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

  it("writes the lemon command next to the host program, as the same bytes", async () => {
    const r = await installBinary(base());
    expect(r.cli).toBe("written");
    const cli = installedCli(root, process.platform);
    expect(cli).toBe(join(root, "bin", process.platform === "win32" ? "lemon.exe" : "lemon"));
    expect(readFileSync(cli, "utf8")).toBe("binary v1");
    if (process.platform !== "win32") {
      expect(statSync(cli).mode & 0o111).not.toBe(0);
    }
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the lemon command while the version matches, and writes it when it is missing", async () => {
    await installBinary(base());
    const cli = installedCli(root, process.platform);
    writeFileSync(cli, "edited");
    expect((await installBinary(base())).cli).toBe("kept");
    expect(readFileSync(cli, "utf8")).toBe("edited");
    rmSync(cli);
    const again = await installBinary(base());
    expect(again.action).toBe("kept");
    expect(again.cli).toBe("written");
    expect(readFileSync(cli, "utf8")).toBe("binary v1");
  });

  it("replaces the lemon command with the host program on a new version", async () => {
    await installBinary(base());
    writeFileSync(bundled, "binary v2");
    const r = await installBinary({ ...base(), version: "2.0.0" });
    expect(r.cli).toBe("written");
    expect(readFileSync(installedCli(root, process.platform), "utf8")).toBe("binary v2");
  });

  it("names the command lemon.exe on Windows and lemon elsewhere", () => {
    expect(installedCli("/r", "win32")).toMatch(/lemon\.exe$/);
    expect(installedCli("/r", "linux")).toMatch(/lemon$/);
    expect(installedCli("/r", "darwin")).toMatch(/lemon$/);
  });

  it("leaves the host program installed when the lemon command cannot be written", async () => {
    let renames = 0;
    const r = await installBinary({
      ...base(),
      rename: async (from, to) => {
        renames += 1;
        // The host binary and its version file move; the lemon command is busy.
        if (to.endsWith("lemon") || to.endsWith("lemon.exe")) {
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        await rename(from, to);
      },
    });
    expect(renames).toBe(3);
    expect(r.action).toBe("copied");
    expect(r.cli).toBe("failed");
    expect(readFileSync(r.binary, "utf8")).toBe("binary v1");
    expect(readdirSync(join(root, "bin")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(logs.some((l) => l.includes("lemon command could not be written"))).toBe(true);
  });
});
