import { describe, expect, it } from "vitest";
import { givesWay, programOf } from "./program.ts";

describe("the program that starts this window again", () => {
  const linux = { platform: "linux", packaged: true, appPath: "/opt/l a/resources/app" } as const;

  it("is the launcher of the package on Linux, which looks at the sandbox itself", () => {
    for (const noSandbox of [true, false])
      expect(programOf({ ...linux, execPath: "/opt/l a/lemonade-bin", noSandbox })).toEqual({
        program: "/opt/l a/lemonade-app",
        args: [],
      });
  });

  it("is the packaged program itself on the others", () => {
    const execPath = "C:\\Programs\\lemonade\\lemonade-app.exe";
    const own = { packaged: true, appPath: "x", noSandbox: false, platform: "win32" } as const;
    expect(programOf({ ...own, execPath })).toEqual({ program: execPath, args: [] });
  });

  it("is Electron with the checkout, as it runs now", () => {
    const own = { ...linux, packaged: false, execPath: "/n/electron", appPath: "/w/한 글" };
    expect(programOf({ ...own, noSandbox: false })).toEqual({
      program: "/n/electron",
      args: ["/w/한 글"],
    });
    expect(programOf({ ...own, noSandbox: true })).toEqual({
      program: "/usr/bin/env",
      args: ["LEMONADE_OS_SANDBOX=off", "/n/electron", "--no-sandbox", "/w/한 글"],
    });
  });
});

describe("a window beside a newer LEMON", () => {
  const own = { program: "/old/lemonade-app", args: [], version: "1.2.0" };
  const written = (more: object) =>
    JSON.stringify({ v: 1, program: "/new/lemonade-app", args: [], version: "1.3.0", ...more });
  const gives = (text: string, isThere = true) => givesWay(text, own, () => isThere);

  it("leaves the calls to it as long as its program is there", () => {
    expect(gives(written({}))).toBe(true);
    expect(gives(written({}), false)).toBe(false);
  });

  it("takes them when it is as new, or when the older one was put in the same place", () => {
    expect(gives(written({ version: "1.2.0" }))).toBe(false);
    expect(gives(written({ version: "1.1.9" }))).toBe(false);
    expect(gives(written({ program: own.program }))).toBe(false);
  });

  it("takes them when nobody can read who has them", () => {
    for (const text of ["", "{", "null", "[]", "{}", written({ version: 3 })])
      expect(gives(text)).toBe(false);
  });
});
