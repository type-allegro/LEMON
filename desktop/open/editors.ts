// The editors of this computer (docs/desktop.md section 10.6): found by their commands, and opened at a
// file and a line the way each one takes them. No shell runs, and no setting of an editor changes.
import { spawn, type SpawnOptions } from "node:child_process";
import { posix, win32 } from "node:path";
import type { Editor } from "../../shared/bridge.ts";
import type { Env } from "../agents/names.ts";
import { findProgram, pathFolders } from "../agents/programs.ts";
import { envWith, startOf, valueIn } from "../agents/run.ts";
import { fromLoginShell } from "../agents/shell.ts";
import { hasConsole } from "../background.ts";
import type { Platform } from "../host/paths.ts";

interface Known extends Editor {
  args(file: string, line: number | undefined): string[];
}

const behind = (file: string, line: number | undefined) =>
  line === undefined ? file : `${file}:${line}`;
const goto: Known["args"] = (file, line) =>
  line === undefined ? [file] : ["--goto", behind(file, line)];

/** By their commands. */
const EDITORS: readonly Known[] = [
  { id: "code", name: "VS Code", args: goto },
  { id: "cursor", name: "Cursor", args: goto },
  { id: "zed", name: "Zed", args: (file, line) => [behind(file, line)] },
  { id: "subl", name: "Sublime Text", args: (file, line) => [behind(file, line)] },
  {
    id: "idea",
    name: "IntelliJ IDEA",
    args: (file, line) => (line === undefined ? [file] : ["--line", String(line), file]),
  },
];
export const EDITOR_IDS: readonly string[] = EDITORS.map(({ id }) => id);

/** The words after the command of `editor`. */
export const argumentsOf = (editor: string, file: string, line?: number): string[] =>
  EDITORS.find(({ id }) => id === editor)?.args(file, line) ?? [file];

/** Where installers put the commands, also when no PATH names it. */
export function editorFolders(env: Env, home: string, platform: Platform): string[] {
  if (platform === "win32") {
    const { join } = win32;
    const local = valueIn(env, "LOCALAPPDATA", platform) ?? join(home, "AppData", "Local");
    const programs = valueIn(env, "ProgramFiles", platform) ?? "C:\\Program Files";
    return [
      join(local, "Programs", "Microsoft VS Code", "bin"),
      join(programs, "Microsoft VS Code", "bin"),
      join(local, "Programs", "cursor", "resources", "app", "bin"),
      join(programs, "cursor", "resources", "app", "bin"),
      join(local, "Programs", "Zed", "bin"),
      join(programs, "Sublime Text"),
      join(local, "JetBrains", "Toolbox", "scripts"),
    ];
  }
  const { join } = posix;
  if (platform === "darwin")
    return [
      "/opt/homebrew/bin",
      "/usr/local/bin",
      join(home, "Library", "Application Support", "JetBrains", "Toolbox", "scripts"),
      ...["/Applications", join(home, "Applications")].flatMap((folder) => [
        join(folder, "Visual Studio Code.app/Contents/Resources/app/bin"),
        join(folder, "Cursor.app/Contents/Resources/app/bin"),
        join(folder, "Sublime Text.app/Contents/SharedSupport/bin"),
        join(folder, "IntelliJ IDEA.app/Contents/MacOS"),
      ]),
    ];
  return [
    join(home, ".local", "bin"),
    join(home, ".local", "share", "JetBrains", "Toolbox", "scripts"),
    "/usr/local/bin",
    "/usr/bin",
    "/snap/bin",
    "/usr/share/code/bin",
    "/opt/sublime_text",
  ];
}

/**
 * How to start `program`. Windows runs a `.cmd` file through `cmd.exe`: every word reaches it in a
 * variable of its own, so no character of a file's name has a meaning there.
 */
export function editorStart(
  program: string,
  args: readonly string[],
  env: Env,
  platform: Platform,
): { program: string; args: string[]; options: SpawnOptions } {
  const script = platform === "win32" && /\.(cmd|bat)$/i.test(program);
  const names = args.map((_word, i) => `LEMONADE_WORD_${i}`);
  const words = Object.fromEntries(names.map((name, i) => [name, args[i]]));
  const start = startOf({
    program,
    args: script ? names.map((name) => `"%${name}%"`) : args,
    env: script ? envWith(env, words, platform) : env,
    platform,
    limit: 0,
  });
  // A window that was asked to hide would stay hidden: only the black one of cmd.exe is, and that of
  // a command like Sublime Text's, which starts the editor and ends.
  const windowsHide = script || (platform === "win32" && hasConsole(program));
  return { ...start, options: { ...start.options, stdio: "ignore", windowsHide } };
}

export interface EditorsOptions {
  env: Env;
  home: string;
  platform: Platform;
  /** Where installers put the commands, when it is not `editorFolders`. */
  usual?: readonly string[] | undefined;
}

/** For how long the PATH of the login shell is taken for the same. */
const FRESH_MS = 60_000;

export class Editors {
  private readonly options: EditorsOptions;
  private path: { at: number; value: Promise<string> } | null = null;

  constructor(options: EditorsOptions) {
    this.options = options;
  }

  /** Those that are on this computer. */
  async list(): Promise<Editor[]> {
    const found = await Promise.all(EDITORS.map(({ id }) => this.find(id)));
    return EDITORS.filter((_editor, i) => found[i] !== null).map(({ id, name }) => ({ id, name }));
  }

  /** Opens a file. False when the editor is not there or did not start. */
  async open(editor: string, file: string, line?: number): Promise<boolean> {
    const program = await this.find(editor);
    if (program === null) return false;
    const { env, home, platform } = this.options;
    const words = argumentsOf(editor, file, line);
    const full = envWith(env, { PATH: await this.folders() }, platform);
    const start = editorStart(program, words, full, platform);
    return new Promise((resolve) => {
      const child = spawn(start.program, start.args, { ...start.options, cwd: home });
      child.on("error", () => resolve(false));
      child.on("spawn", () => {
        child.unref();
        resolve(true);
      });
    });
  }

  /** The PATH of the window with that of the login shell behind it. */
  private folders(): Promise<string> {
    const now = Date.now();
    if (!this.path || now - this.path.at > FRESH_MS) this.path = { at: now, value: this.read() };
    return this.path.value;
  }

  private async read(): Promise<string> {
    const { env, platform } = this.options;
    const own = valueIn(env, "PATH", platform) ?? "";
    const { PATH } = await fromLoginShell(["PATH"], env, platform);
    return PATH && PATH !== own ? `${own}:${PATH}` : own;
  }

  private async find(editor: string): Promise<string | null> {
    if (!EDITOR_IDS.includes(editor)) return null;
    const { env, home, platform, usual = editorFolders(env, home, platform) } = this.options;
    const folders = [...pathFolders(await this.folders(), platform), ...usual];
    return findProgram(editor, folders, platform);
  }
}
