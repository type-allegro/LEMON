import { describe, expect, it } from "vitest";
import { installing, uninstalling } from "./start.ts";

describe("the program that installs a package and starts LEMON again", () => {
  it("is a shell on Linux whose line holds no path", () => {
    const env = { HOME: "/home/a b", DISPLAY: ":0" };
    const installer = "/home/a b/.local/share/lemonade/app/update/$(x)/install.sh";
    const program = "/home/a b/.local/opt/lemonade/lemonade-app";
    expect(installing({ platform: "linux", installer, program, env, home: "/home/a b" })).toEqual({
      program: "/bin/sh",
      args: ["-c", 'sh "$1"; exec "$2" --updated', "lemonade-update", installer, program],
      env,
      cwd: "/home/a b",
    });
  });

  it("is cmd.exe on Windows with the paths in variables", () => {
    const home = "C:\\Users\\홍 & 길동!";
    const installer = `${home}\\AppData\\Local\\lemonade\\app\\update\\setup.exe`;
    const program = `${home}\\AppData\\Local\\Programs\\lemonade\\lemonade-app.exe`;
    const env = {
      Path: "C:\\x",
      SYSTEMROOT: "D:\\Win",
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: "x",
    };
    expect(installing({ platform: "win32", installer, program, env, home })).toEqual({
      program: "D:\\Win\\System32\\cmd.exe",
      args: [
        "/v:on",
        "/d",
        "/s",
        "/c",
        '"start "" /wait "!LEMONADE_SETUP!" --quiet & start "" "!LEMONADE_PROGRAM!" --updated"',
      ],
      env: {
        Path: "C:\\x",
        SYSTEMROOT: "D:\\Win",
        LEMONADE_SETUP: installer,
        LEMONADE_PROGRAM: program,
      },
      cwd: home,
      verbatim: true,
    });
  });
});

describe("the program that removes LEMON", () => {
  const env = { HOME: "/home/a" };

  it("is the uninstaller of the installed folder, with and without the records", () => {
    const linux = {
      platform: "linux",
      uninstaller: "/o p/uninstall.sh",
      env,
      home: "/home/a",
    } as const;
    const common = { program: "/bin/sh", env, cwd: "/home/a" };
    expect(uninstalling({ ...linux, records: false })).toEqual({
      ...common,
      args: ["/o p/uninstall.sh"],
    });
    expect(uninstalling({ ...linux, records: true })).toEqual({
      ...common,
      args: ["/o p/uninstall.sh", "--with-data"],
    });
    const uninstaller = "C:\\P p\\lemonade\\uninstall.exe";
    const windows = { platform: "win32", uninstaller, env, home: "C:\\Users\\a" } as const;
    const own = { program: uninstaller, env, cwd: "C:\\Users\\a" };
    expect(uninstalling({ ...windows, records: false })).toEqual({ ...own, args: ["--quiet"] });
    expect(uninstalling({ ...windows, records: true })).toEqual({
      ...own,
      args: ["--quiet", "--with-data"],
    });
  });
});
