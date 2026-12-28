import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Editors, argumentsOf, editorFolders, editorStart } from "./editors.ts";

describe("the words of an editor", () => {
  it("name the file and the line as each one takes them", () => {
    const file = "/p/a b.ts";
    expect(argumentsOf("code", file, 12)).toEqual(["--goto", "/p/a b.ts:12"]);
    expect(argumentsOf("cursor", file, 12)).toEqual(["--goto", "/p/a b.ts:12"]);
    expect(argumentsOf("zed", file, 12)).toEqual(["/p/a b.ts:12"]);
    expect(argumentsOf("subl", file, 12)).toEqual(["/p/a b.ts:12"]);
    expect(argumentsOf("idea", file, 12)).toEqual(["--line", "12", file]);
    for (const editor of ["code", "cursor", "zed", "subl", "idea"])
      expect(argumentsOf(editor, file)).toEqual([file]);
  });
});

describe("how an editor is started", () => {
  it("is without a shell where the system can", () => {
    const start = editorStart("/usr/bin/zed", ['/p/$(id) "a".ts'], { A: "1" }, "linux");
    expect(start).toMatchObject({ program: "/usr/bin/zed", args: ['/p/$(id) "a".ts'] });
    expect(start.options).toMatchObject({ detached: true, stdio: "ignore", env: { A: "1" } });
    expect(start.options.shell).toBeUndefined();
    const exe = editorStart("C:\\Zed\\zed.exe", ["C:\\p\\a&b.ts:3"], {}, "win32");
    expect(exe).toMatchObject({ program: "C:\\Zed\\zed.exe", args: ["C:\\p\\a&b.ts:3"] });
    expect(exe.options.windowsHide).toBe(false);
  });

  it("gives a .cmd file every word in a variable, so that no name is a command", () => {
    const words = ["--goto", "C:\\p\\100%PATH% & calc ^!.ts:3"];
    const start = editorStart("C:\\VS Code\\code.cmd", words, { SystemRoot: "D:\\W" }, "win32");
    expect(start.program).toBe("D:\\W\\System32\\cmd.exe");
    const line = start.args.join(" ");
    expect(line).toBe('/d /s /c ""%LEMONADE_SCRIPT%" "%LEMONADE_WORD_0%" "%LEMONADE_WORD_1%""');
    expect(start.options.env).toMatchObject({
      LEMONADE_SCRIPT: "C:\\VS Code\\code.cmd",
      LEMONADE_WORD_0: words[0],
      LEMONADE_WORD_1: words[1],
    });
    expect(start.options).toMatchObject({ windowsVerbatimArguments: true, windowsHide: true });
  });
});

describe("the places of the commands", () => {
  it("are those of each system", () => {
    const windows = editorFolders({ LocalAppData: "C:\\L" }, "C:\\h", "win32");
    expect(windows).toContain("C:\\L\\Programs\\Microsoft VS Code\\bin");
    const mac = editorFolders({}, "/Users/p", "darwin");
    expect(mac).toContain("/Applications/Cursor.app/Contents/Resources/app/bin");
    expect(editorFolders({}, "/home/p", "linux")).toContain("/snap/bin");
  });
});

describe("the editors of a computer", () => {
  const windows = process.platform === "win32";
  const platform = windows ? "win32" : "linux";
  // Where Windows finds cmd.exe.
  const system = windows ? { SystemRoot: process.env.SystemRoot } : {};
  let base = "";
  let bin = "";
  const install = (folder: string, name: string) => {
    mkdirSync(folder, { recursive: true });
    const out = join(base, `${name}.txt`);
    if (windows) {
      // As VS Code has it there: a script that starts the program with its words.
      const own = `@echo off\r\n"${process.execPath}" "%~dp0${name}.mjs" %*\r\n`;
      writeFileSync(join(folder, `${name}.cmd`), own);
      const say = 'process.argv.slice(2).map((word) => word + "\\n").join("")';
      const script = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(out)}, ${say});\n`;
      writeFileSync(join(folder, `${name}.mjs`), script);
      return out;
    }
    writeFileSync(join(folder, name), `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}'\n`);
    chmodSync(join(folder, name), 0o755);
    return out;
  };
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "lemon editors 편집기 "));
    bin = join(base, "programs");
  });
  // The command of an editor ends a moment after it wrote, and Windows keeps the folder it runs in.
  afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const editors = (more = {}) =>
    new Editors({ env: { ...system, PATH: bin }, home: base, platform, usual: [], ...more });

  it("are found on the PATH, on that of the login shell and in the usual places", async () => {
    expect(await editors().list()).toEqual([]);
    install(bin, "code");
    install(join(base, "usual"), "zed");
    const shell = join(base, "sh");
    install(join(base, "login"), "subl");
    writeFileSync(shell, `#!/bin/sh\nPATH='${join(base, "login")}'; export PATH; eval "$2"\n`);
    chmodSync(shell, 0o755);
    const env = { ...system, PATH: bin, SHELL: shell };
    const found = await editors({ env, usual: [join(base, "usual")] }).list();
    expect(found).toEqual([
      { id: "code", name: "VS Code" },
      { id: "zed", name: "Zed" },
      // Windows has no login shell.
      ...(windows ? [] : [{ id: "subl", name: "Sublime Text" }]),
    ]);
  });

  it("open a file whose name looks like a command", async () => {
    const out = install(bin, "code");
    const file = join(base, "a $(touch x) 'b' %PATH% & echo 1 & ^ !x! 한.ts");
    expect(await editors().open("code", file, 7)).toBe(true);
    await expect
      .poll(() => existsSync(out) && readFileSync(out, "utf8"))
      .toBe(`--goto\n${file}:7\n`);
    expect(existsSync(join(base, "x"))).toBe(false);
  });

  it("say when one is not there", async () => {
    expect(await editors().open("zed", "/p/a.ts")).toBe(false);
    expect(await editors().open("../code", "/p/a.ts")).toBe(false);
  });
});
