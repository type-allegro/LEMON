import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  bundledTarget,
  codexHooksFile,
  cursorHooksFile,
  hookWarning,
  hostFileName,
  installedBinary,
  isHostScript,
  relativeInside,
  resolveRoot,
  treeOf,
  checkoutOf,
  hostPath,
  rootOf,
  topOf,
} from "./paths";

describe("root resolution", () => {
  it("prefers the setting, then LEMON_ROOT", () => {
    const base = { platform: "linux" as const, home: "/home/u" };
    expect(resolveRoot({ ...base, setting: " /s ", env: { LEMON_ROOT: "/e" } })).toBe("/s");
    expect(resolveRoot({ ...base, setting: "", env: { LEMON_ROOT: "/e" } })).toBe("/e");
  });

  it("uses XDG_DATA_HOME or ~/.local/share on Linux", () => {
    const base = { platform: "linux" as const, home: "/home/u", setting: "" };
    expect(resolveRoot({ ...base, env: {} })).toBe("/home/u/.local/share/lemon-vscode");
    expect(resolveRoot({ ...base, env: { XDG_DATA_HOME: "/data" } })).toBe("/data/lemon-vscode");
    expect(resolveRoot({ ...base, env: { XDG_DATA_HOME: "relative" } })).toBe(
      "/home/u/.local/share/lemon-vscode",
    );
  });

  it("uses Application Support on macOS", () => {
    expect(resolveRoot({ platform: "darwin", home: "/Users/u", env: {}, setting: "" })).toBe(
      "/Users/u/Library/Application Support/lemon-vscode",
    );
  });

  it("uses %LOCALAPPDATA% on Windows", () => {
    expect(
      resolveRoot({
        platform: "win32",
        home: "C:\\Users\\u",
        env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
        setting: "",
      }),
    ).toBe("C:\\Users\\u\\AppData\\Local\\lemon-vscode");
    expect(resolveRoot({ platform: "win32", home: "C:\\Users\\u", env: {}, setting: "" })).toBe(
      "C:\\Users\\u\\AppData\\Local\\lemon-vscode",
    );
  });
});

describe("binary names", () => {
  it("names the target folders", () => {
    expect(bundledTarget("linux", "x64")).toBe("linux-x64");
    expect(bundledTarget("win32", "x64")).toBe("win32-x64");
    expect(bundledTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(bundledTarget("darwin", "x64")).toBe("darwin-x64");
    expect(bundledTarget("linux", "arm64")).toBeNull();
  });

  it("places the installed binary under <root>/bin", () => {
    // Native separators of the machine that runs the extension.
    expect(installedBinary("/r", "linux")).toBe(join("/r", "bin", "lemon-host"));
    expect(installedBinary("/r", "win32")).toBe(join("/r", "bin", "lemon-host.exe"));
    expect(hostFileName("darwin")).toBe("lemon-host");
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

  it("computes the tree of a folder from the workspace root", () => {
    expect(treeOf("/repo", "/repo", "linux")).toBe("");
    expect(treeOf("/repo", "/repo/.wt/a", "linux")).toBe(".wt/a");
    expect(treeOf("/repo", "/other/wt", "linux")).toBe("../other/wt");
    expect(treeOf("C:\\repo", "C:\\repo\\wt", "win32")).toBe("wt");
  });
});

describe("the checkout of an opened folder (docs/extension.md section 12.5)", () => {
  const disk = { real: (path: string) => path, holdsGit: () => false };
  const window = (folder: string, root: string, tree?: string, on = disk) => ({
    folder: { path: folder },
    workspace: { root },
    checkout: checkoutOf(tree === undefined ? { root } : { root, tree }, folder, "linux", on),
  });

  it("takes the tree from the host: a folder inside a checkout is no worktree", () => {
    expect(window("/r", "/r", "").checkout).toEqual({ top: "/r", tree: "", inside: "" });
    expect(window("/r/app", "/r", "").checkout).toEqual({ top: "/r", tree: "", inside: "app" });
    expect(window("/r/.wt/a", "/r", ".wt/a").checkout).toEqual({
      top: "/r/.wt/a",
      tree: ".wt/a",
      inside: "",
    });
    expect(window("/wt/app/web", "/r", "../wt").checkout).toEqual({
      top: "/wt",
      tree: "../wt",
      inside: "app/web",
    });
    expect(checkoutOf({ root: "C:\\r", tree: "" }, "C:\\r\\app\\web", "win32", disk)).toEqual({
      top: "C:\\r",
      tree: "",
      inside: "app/web",
    });
  });

  it("names a file as the host does, in the opened folder and beside it", () => {
    const app = window("/r/app", "/r", "");
    expect(hostPath(app, "/r/app/src/a.ts", "linux")).toBe("app/src/a.ts");
    expect(hostPath(app, "/r/lib/b.ts", "linux")).toBe("lib/b.ts");
    expect(hostPath(app, "/elsewhere/c.ts", "linux")).toBeNull();
    expect([topOf(app), rootOf(app)]).toEqual(["/r", "/r"]);
    const wt = window("/wt/app", "/r", "../wt");
    expect(hostPath(wt, "/wt/app/a.ts", "linux")).toBe("app/a.ts");
    expect([topOf(wt), rootOf(wt)]).toEqual(["/wt", "/r"]);
    // A window on the checkout itself is as it was, and so is one the host has not answered for.
    const whole = window("/r", "/r", "");
    expect(hostPath(whole, "/r/src/a.ts", "linux")).toBe("src/a.ts");
    const early = { folder: { path: "/r/app" }, workspace: null, checkout: null };
    expect(hostPath(early, "/r/app/a.ts", "linux")).toBe("a.ts");
    expect([topOf(early), rootOf(early)]).toEqual(["/r/app", "/r/app"]);
  });

  it("keeps the spelling of a repository opened through a link", () => {
    const links = (from: string, to: string) => ({
      ...disk,
      real: (path: string) => path.replace(from, to),
    });
    const whole = window("/link", "/real/r", "", links("/link", "/real/r"));
    expect(whole.checkout).toEqual({ top: "/link", tree: "", inside: "" });
    const inside = window("/link/app", "/real/r", "", links("/link", "/real/r"));
    expect(inside.checkout).toEqual({ top: "/link", tree: "", inside: "app" });
    // The link names the folder itself: its files are still found, the rest by their real path.
    const direct = window("/app", "/real/r", "", links("/app", "/real/r/app"));
    expect(direct.checkout).toEqual({ top: "/real/r", tree: "", inside: "app" });
    expect(hostPath(direct, "/app/a.ts", "linux")).toBe("app/a.ts");
  });

  it("reads a host that names no tree as before, but for a folder without a .git of its own", () => {
    const git = { ...disk, holdsGit: () => true };
    expect(window("/wt", "/r", undefined, git).checkout.tree).toBe("../wt");
    expect(window("/r", "/r", undefined, git).checkout).toEqual({
      top: "/r",
      tree: "",
      inside: "",
    });
    expect(window("/r/app", "/r").checkout).toEqual({ top: "/r", tree: "", inside: "app" });
  });
});

describe("host path", () => {
  it("tells a script from a native binary", () => {
    expect(isHostScript("/x/fake-host.mjs")).toBe(true);
    expect(isHostScript("/x/host.JS")).toBe(true);
    expect(isHostScript("/x/target/debug/lemon-host")).toBe(false);
    expect(isHostScript("C:\\x\\lemon-host.exe")).toBe(false);
  });

  it("warns at Connect only for a script", () => {
    expect(hookWarning("")).toBeNull();
    expect(hookWarning("/x/target/debug/lemon-host")).toBeNull();
    expect(hookWarning(" /x/fake-host.mjs ")).toMatch(/native lemon-host binary/);
    expect(hookWarning("/x/fake-host.mjs")).toContain("/x/fake-host.mjs");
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
