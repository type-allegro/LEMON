import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { licensesOf } from "./licenses.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "lemon licenses 라이선스 "));
  mkdirSync(join(folder, "scripts"));
  writeFileSync(join(folder, "LICENSE.txt"), "of LEMON");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("the licenses", () => {
  it("lie beside a packaged program", async () => {
    writeFileSync(join(folder, "THIRD-PARTY-NOTICES.txt"), "of all");
    const execPath = join(folder, "lemonade-bin");
    const packaged = { packaged: true, execPath, appPath: folder, platform: "linux" } as const;
    expect(await licensesOf(packaged)).toBe("of all");
    rmSync(join(folder, "THIRD-PARTY-NOTICES.txt"));
    expect(await licensesOf(packaged)).toBe("of LEMON");
  });

  it("lie in the resources of a bundle on macOS", async () => {
    const contents = join(folder, "LEMON.app", "Contents");
    mkdirSync(join(contents, "Resources"), { recursive: true });
    writeFileSync(join(contents, "Resources", "THIRD-PARTY-NOTICES.txt"), "of all");
    const execPath = join(contents, "MacOS", "lemonade-app");
    const bundle = { packaged: true, execPath, appPath: folder, platform: "darwin" } as const;
    expect(await licensesOf(bundle)).toBe("of all");
  });

  it("are made in a checkout, and are those of LEMON alone when they cannot be", async () => {
    const checkout = { packaged: false, execPath: process.execPath, appPath: folder };
    const script = join(folder, "scripts", "notices.mjs");
    writeFileSync(script, 'process.stdout.write("made " + process.env.ELECTRON_RUN_AS_NODE)');
    expect(await licensesOf(checkout)).toBe("made 1");
    writeFileSync(script, "process.exit(1)");
    expect(await licensesOf(checkout)).toBe("of LEMON");
  });
});
