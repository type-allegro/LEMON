import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  codexHooksFile,
  cursorHooksFile,
  hostFileName,
  installedBinary,
  isHostScript,
  relativeInside,
  resolveRoot,
} from "./paths.ts";

describe("root resolution", () => {
  it("takes LEMONADE_ROOT first, and refuses a relative one", () => {
    const base = { platform: "linux" as const, home: "/home/u" };
    expect(resolveRoot({ ...base, env: { LEMONADE_ROOT: " /e/x " } })).toBe("/e/x");
    expect(resolveRoot({ ...base, env: { LEMONADE_ROOT: "" } })).toBe(
      "/home/u/.local/share/lemonade",
    );
    expect(() => resolveRoot({ ...base, env: { LEMONADE_ROOT: "e" } })).toThrow(
      "LEMONADE_ROOT must be an absolute folder path.",
    );
  });

  it("never reads the variable of the published extension", () => {
    const base = { platform: "linux" as const, home: "/home/u" };
    expect(resolveRoot({ ...base, env: { LEMON_ROOT: "/extension" } })).toBe(
      "/home/u/.local/share/lemonade",
    );
  });

  it("uses XDG_DATA_HOME or ~/.local/share on Linux", () => {
    const base = { platform: "linux" as const, home: "/home/u" };
    expect(resolveRoot({ ...base, env: {} })).toBe("/home/u/.local/share/lemonade");
    expect(resolveRoot({ ...base, env: { XDG_DATA_HOME: "/data" } })).toBe("/data/lemonade");
    expect(resolveRoot({ ...base, env: { XDG_DATA_HOME: "relative" } })).toBe(
      "/home/u/.local/share/lemonade",
    );
  });

  it("uses Application Support on macOS", () => {
    expect(resolveRoot({ platform: "darwin", home: "/Users/u", env: {} })).toBe(
      "/Users/u/Library/Application Support/lemonade",
    );
  });

  it("uses %LOCALAPPDATA% on Windows", () => {
    expect(
      resolveRoot({
        platform: "win32",
        home: "C:\\Users\\u",
        env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
      }),
    ).toBe("C:\\Users\\u\\AppData\\Local\\lemonade");
    expect(resolveRoot({ platform: "win32", home: "C:\\Users\\u", env: {} })).toBe(
      "C:\\Users\\u\\AppData\\Local\\lemonade",
    );
  });
});

describe("binary names", () => {
  it("places the installed binary under <root>/bin", () => {
    // Native separators of the machine that runs the app.
    expect(installedBinary("/r", "linux")).toBe(join("/r", "bin", "lemonade-host"));
    expect(installedBinary("/r", "win32")).toBe(join("/r", "bin", "lemonade-host.exe"));
    expect(hostFileName("darwin")).toBe("lemonade-host");
  });
});

describe("relative paths", () => {
  it("returns forward slashes and null outside the base", () => {
    expect(relativeInside("/w", "/w/src/a.ts", "linux")).toBe("src/a.ts");
    expect(relativeInside("/w", "/w", "linux")).toBe("");
    expect(relativeInside("/w", "/x/a.ts", "linux")).toBeNull();
    expect(relativeInside("/w", "/w2/a.ts", "linux")).toBeNull();
    expect(relativeInside("C:\\w", "C:\\w\\src\\a.ts", "win32")).toBe("src/a.ts");
    expect(relativeInside("C:\\w", "D:\\a.ts", "win32")).toBeNull();
  });
});

describe("host path", () => {
  it("tells a script from a native binary", () => {
    expect(isHostScript("/x/fake-host.mjs")).toBe(true);
    expect(isHostScript("/x/host.JS")).toBe(true);
    expect(isHostScript("/x/target/debug/lemonade-host")).toBe(false);
    expect(isHostScript("C:\\x\\lemonade-host.exe")).toBe(false);
  });
});

describe("the user files of Codex and Cursor", () => {
  it("puts the Codex file in CODEX_HOME, else in <home>/.codex", () => {
    expect(codexHooksFile({ CODEX_HOME: "/tmp/codex" }, "/home/u", "linux")).toBe(
      "/tmp/codex/hooks.json",
    );
    expect(codexHooksFile({ CODEX_HOME: " /tmp/codex " }, "/home/u", "linux")).toBe(
      "/tmp/codex/hooks.json",
    );
    expect(codexHooksFile({}, "/home/u", "linux")).toBe("/home/u/.codex/hooks.json");
    expect(codexHooksFile({ CODEX_HOME: "" }, "/home/u", "linux")).toBe(
      "/home/u/.codex/hooks.json",
    );
    expect(codexHooksFile({}, "C:\\Users\\u", "win32")).toBe("C:\\Users\\u\\.codex\\hooks.json");
  });

  it("puts the Cursor file in <home>/.cursor", () => {
    expect(cursorHooksFile("/home/u", "linux")).toBe("/home/u/.cursor/hooks.json");
    expect(cursorHooksFile("C:\\Users\\u", "win32")).toBe("C:\\Users\\u\\.cursor\\hooks.json");
  });

  it("reads this process by default, so that a test can point it at temporary folders", () => {
    const saved = {
      home: process.env.HOME,
      profile: process.env.USERPROFILE,
      codex: process.env.CODEX_HOME,
    };
    try {
      const codex = join(tmpdir(), "lemon-test-codex");
      const profile = join(tmpdir(), "lemon-test-home");
      process.env.CODEX_HOME = codex;
      process.env.HOME = profile;
      process.env.USERPROFILE = profile;
      expect(codexHooksFile()).toBe(join(codex, "hooks.json"));
      expect(cursorHooksFile()).toBe(join(profile, ".cursor", "hooks.json"));
      delete process.env.CODEX_HOME;
      expect(codexHooksFile()).toBe(join(profile, ".codex", "hooks.json"));
    } finally {
      if (saved.home === undefined) delete process.env.HOME;
      else process.env.HOME = saved.home;
      if (saved.profile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = saved.profile;
      if (saved.codex === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = saved.codex;
    }
  });
});
