import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holds, isWindows } from "../files.test.ts";
import { FIRST_SETTINGS } from "./settings.ts";
import { SettingsStore } from "./store.ts";
import { readJson, writeJson } from "./write.ts";

let folder = "";
let file = "";
let lines: string[] = [];
const open = () => new SettingsStore(file, (line) => lines.push(line));
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "lemon settings 설정 "));
  file = join(folder, "settings.json");
  lines = [];
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("the file of the settings", () => {
  it("is made by the first change and read by the next start", () => {
    const store = open();
    expect(store.current).toEqual(FIRST_SETTINGS);
    expect(existsSync(file)).toBe(false);
    expect(store.change({ mode: "pro", zoom: 1.5 })).toMatchObject({ mode: "pro", zoom: 1.5 });
    expect(open().current).toEqual({ ...FIRST_SETTINGS, mode: "pro", zoom: 1.5 });
    expect(readdirSync(folder)).toEqual(["settings.json"]);
    expect(lines).toEqual([]);
  });

  it("starts anew when it is broken, and the next change makes it whole", () => {
    writeFileSync(file, '{"mode": "pro", ');
    const store = open();
    expect(store.current).toEqual(FIRST_SETTINGS);
    expect(lines).toHaveLength(1);
    store.change({ language: "ko" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...FIRST_SETTINGS, language: "ko" });
  });

  it("keeps what another version wrote through every change", () => {
    writeFileSync(file, '{"mode": "pro", "later": [1]}');
    const store = open();
    store.change({ zoom: 2 });
    store.change({ zoom: 1 });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ mode: "pro", later: [1] });
  });

  it("holds the settings also when they cannot be written", () => {
    rmSync(folder, { recursive: true });
    const store = open();
    expect(store.change({ mode: "pro" }).mode).toBe("pro");
    expect(store.current.mode).toBe("pro");
    expect(lines).toHaveLength(1);
  });

  describe.runIf(isWindows)("while another program holds it for a moment", () => {
    it("is read all the same, and keeps a change", async () => {
      writeFileSync(file, '{"mode": "pro", "zoom": 1.5}');
      await holds(file, 100);
      const store = open();
      expect(store.current).toMatchObject({ mode: "pro", zoom: 1.5 });
      await holds(file, 100);
      store.change({ language: "ko" });
      const kept = { ...FIRST_SETTINGS, mode: "pro", zoom: 1.5, language: "ko" };
      expect(open().current).toEqual(kept);
      expect(readdirSync(folder)).toEqual(["settings.json"]);
      expect(lines).toEqual([]);
    });

    it("is never written over by who could not read it", async () => {
      writeFileSync(file, '{"mode": "pro", "zoom": 1.5}');
      const letGo = await holds(file);
      const store = open();
      expect(store.current).toEqual(FIRST_SETTINGS);
      expect(store.change({ language: "ko" })).toEqual({ ...FIRST_SETTINGS, language: "ko" });
      await letGo();
      const kept = { ...FIRST_SETTINGS, mode: "pro", zoom: 2, language: "ko" };
      expect(store.change({ zoom: 2 })).toEqual(kept);
      expect(open().current).toEqual(kept);
      expect(readdirSync(folder)).toEqual(["settings.json"]);
    });

    it("keeps what it said when it stays held, and nothing else is left", async () => {
      writeJson(file, { a: 1 });
      const letGo = await holds(file);
      expect(() => writeJson(file, { a: 2 })).toThrow();
      expect(readdirSync(folder)).toEqual(["settings.json"]);
      await letGo();
      expect(readJson(file)).toEqual({ a: 1 });
    });
  });
});
