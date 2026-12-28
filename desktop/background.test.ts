import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hasConsole } from "./background.ts";

describe("a program that has a console", () => {
  const base = mkdtempSync(join(tmpdir(), "lemon background 프로그램 "));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  /** The begin of a program whose header lies at `at` and says `subsystem`. */
  const program = (name: string, subsystem: number, at = 0x80) => {
    const bytes = Buffer.alloc(at + 200);
    bytes.write("MZ", 0, "latin1");
    bytes.writeUInt32LE(at, 0x3c);
    bytes.write("PE\0\0", at, "latin1");
    bytes.writeUInt16LE(subsystem, at + 92);
    writeFileSync(join(base, name), bytes);
    return join(base, name);
  };

  it("is known by the header of its file", () => {
    expect(hasConsole(program("subl.exe", 3))).toBe(true);
    expect(hasConsole(program("far.exe", 3, 0x1f8))).toBe(true);
    expect(hasConsole(program("zed.exe", 2))).toBe(false);
  });

  it("is none that is no program, is cut off or is not there", () => {
    const text = join(base, "text.exe");
    writeFileSync(text, "MZ, but only by its first two letters");
    expect(hasConsole(text)).toBe(false);
    writeFileSync(text, readFileSync(program("whole.exe", 3)).subarray(0, 0x90));
    expect(hasConsole(text)).toBe(false);
    expect(hasConsole(join(base, "none.exe"))).toBe(false);
    expect(hasConsole(base)).toBe(false);
  });

  it.runIf(process.platform === "win32")("is told of the programs of Windows", () => {
    const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    expect(hasConsole(join(system, "cmd.exe"))).toBe(true);
    expect(hasConsole(join(system, "notepad.exe"))).toBe(false);
  });
});

it("is the one place that starts programs, beside the editors a person sees", () => {
  const folder = import.meta.dirname;
  const starts = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.c?ts$/.test(name) && !name.endsWith(".test.ts"))
    .filter((name) =>
      /import (?!type)[^;]*"(node:)?child_process"/.test(readFileSync(join(folder, name), "utf8")),
    )
    .map((name) => name.replaceAll("\\", "/"));
  expect(starts.sort()).toEqual(["background.ts", "open/editors.ts"]);
});
