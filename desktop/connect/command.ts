// The command lines Connect writes and how it knows them again (docs/desktop.md sections 2.3 and
// 4.1): ours is a command whose program is `lemonade-host` and whose first argument is `hook`.
import { dirname, resolve } from "node:path";
import { hostFileName, installedBinary, toForward, type Platform } from "../host/paths.ts";
import { isObject } from "./text.ts";

export type Json = Record<string, unknown>;

/** The host program as settings files name it, and what it needs to find its data folder. */
export interface Host {
  /** The absolute path with `/` separators, which every agent and system takes. */
  program: string;
  /** Nothing when the data folder is the one above `bin` (2.2), else `--root <root>`. */
  root: string[];
  platform: Platform;
}

/** The host of the data folder `root`; `program` names one that is not in `<root>/bin`. */
export function hostOf(root: string, platform: Platform, program?: string): Host {
  const forward = toForward(root).replace(/\/+$/, "");
  if (program === undefined)
    return { program: `${forward}/bin/${hostFileName(platform)}`, root: [], platform };
  const above = resolve(dirname(dirname(program))) === resolve(root);
  const inside = above && resolve(program) === resolve(installedBinary(root, platform));
  return { program: toForward(program), root: inside ? [] : ["--root", forward], platform };
}

export const mcpArgs = (host: Host): string[] => ["mcp", ...host.root];
export const hookArgs = (host: Host, agent: string): string[] => ["hook", agent, ...host.root];

/** Inside double quotes `sh` expands `$` and backticks and takes `\` and `"` as escapes. */
const quoteSh = (text: string) => `"${text.replace(/[\\"$`]/g, "\\$&")}"`;
/** PowerShell escapes inside double quotes with a backtick. */
const quotePowerShell = (text: string) => `"${text.replace(/[`"$]/g, "`$&")}"`;

export type Shell = "sh" | "powershell";

/** A hook for an agent that takes one line: `"<program>" hook <agent>`, for PowerShell with `& `. */
export function hookLine(host: Host, agent: string, shell: Shell): string {
  const quote = shell === "sh" ? quoteSh : quotePowerShell;
  const [name, folder] = host.root;
  const data = name && folder ? ` ${name} ${quote(folder)}` : "";
  return `${shell === "sh" ? "" : "& "}${quote(host.program)} hook ${agent}${data}`;
}

/** Whether `program` names `lemonade-host`, in any path form. */
export function isHostProgram(program: unknown): boolean {
  if (typeof program !== "string") return false;
  const name = program.split(/[\\/]/).pop() ?? "";
  return name === "lemonade-host" || name === "lemonade-host.exe";
}

/**
 * The first two words of a command line as `sh`, PowerShell and `cmd` read them: quotes of both
 * kinds go, also in the middle of a word, and so does PowerShell's `&` in front. A backslash is a
 * separator of a Windows path unless something stands behind it that it can escape.
 */
function firstWords(line: string): string[] {
  const words: string[] = [];
  let at = /^\s*(?:&\s*)?/.exec(line)?.[0].length ?? 0;
  while (words.length < 2 && at < line.length) {
    let word = "";
    let quote = "";
    for (; at < line.length; at++) {
      const c = line[at] as string;
      const next = line[at + 1] ?? "";
      if (quote === "'") {
        if (c === "'") quote = "";
        else word += c;
      } else if ((c === "\\" && /[\\"$`]/.test(next)) || (c === "`" && next !== "")) {
        word += next;
        at++;
      } else if (quote === '"') {
        if (c === '"') quote = "";
        else word += c;
      } else if (c === "\\" && /[\s'&()]/.test(next)) {
        word += next;
        at++;
      } else if (c === "'" || c === '"') quote = c;
      else if (/[\s;|&<>]/.test(c)) break;
      else word += c;
    }
    words.push(word);
    if (!/\s/.test(line[at] ?? "")) break;
    while (/\s/.test(line[at] ?? "")) at++;
  }
  return words;
}

/** Whether a command line runs `lemonade-host hook`, in every quoting an agent accepts. */
export function isHookLine(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const [program, argument] = firstWords(command);
  return isHostProgram(program) && argument === "hook";
}

/**
 * Whether a handler of an agent's hooks is ours: in exec form by `command` and `args`, else by its
 * line. Codex has a second line for Windows, which counts when there is no other.
 */
export function isOurHook(handler: unknown): boolean {
  if (!isObject(handler)) return false;
  if (Array.isArray(handler.args) && handler.args.length > 0)
    return isHostProgram(handler.command) && handler.args[0] === "hook";
  return isHookLine(handler.command ?? handler.commandWindows);
}

/** Whether the entry of an MCP server is ours: the program with `mcp` as its first argument. */
export const isOurServer = (value: unknown): boolean =>
  isObject(value) &&
  isHostProgram(value.command) &&
  Array.isArray(value.args) &&
  value.args[0] === "mcp";
