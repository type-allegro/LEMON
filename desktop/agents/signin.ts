// Opens an agent's own sign-in in a terminal window (docs/desktop.md section 4.7). LEMON takes no
// part in it and stores no key.
import { basename } from "node:path";
import type { Tool } from "../../shared/journal.ts";
import { startHidden } from "../background.ts";
import type { Platform } from "../host/paths.ts";
import type { Env } from "./names.ts";
import { envWith } from "./run.ts";

export const SIGN_IN_ARGS: Readonly<Record<Tool, readonly string[]>> = {
  "claude-code": ["auth", "login"],
  codex: ["login"],
  cursor: ["login"],
};

/** Where each agent says how to install it. */
export const INSTALL_PAGES: Readonly<Record<Tool, string>> = {
  "claude-code": "https://code.claude.com/docs/en/setup",
  codex: "https://developers.openai.com/codex/cli",
  cursor: "https://cursor.com/docs/cli/installation",
};

/** A program to start, with everything it needs. */
export interface Launch {
  program: string;
  args: string[];
  env: Env;
  /** Windows takes the arguments as one line that is quoted already. */
  verbatim?: boolean;
}

/**
 * The terminal programs of Linux, in the order they are looked for: the choice of the person or the
 * desktop, then those that come with a desktop, then those people install. Each with the words
 * that stand before a command.
 */
export const TERMINALS: readonly { name: string; before: readonly string[] }[] = [
  { name: "xdg-terminal-exec", before: [] },
  { name: "ptyxis", before: ["--new-window", "--"] },
  { name: "gnome-terminal", before: ["--"] },
  { name: "kgx", before: ["--"] },
  { name: "konsole", before: ["-e"] },
  { name: "xfce4-terminal", before: ["-x"] },
  { name: "mate-terminal", before: ["-x"] },
  { name: "tilix", before: ["-e"] },
  { name: "kitty", before: [] },
  { name: "alacritty", before: ["-e"] },
  { name: "wezterm", before: ["start", "--"] },
  { name: "foot", before: [] },
  { name: "x-terminal-emulator", before: ["-e"] },
  { name: "xterm", before: ["-e"] },
];

/** The words for a terminal the person named in `$TERMINAL`; most take `-e`. */
export const beforeOf = (terminal: string): readonly string[] =>
  TERMINALS.find(({ name }) => name === basename(terminal))?.before ?? ["-e"];

export interface SignIn {
  /** The absolute path of the agent's program. */
  program: string;
  args: readonly string[];
  env: Env;
  /** What the command needs beside the terminal's own environment: PATH and the settings folder. */
  extra: Readonly<Record<string, string>>;
  /** Asks for a key before the window closes, so that what went wrong can be read. */
  closing: string;
}

/** The window closes when the sign-in worked and waits for Enter when it did not. */
const HOLD = '"$@" && exit; printf "\\n%s\\n" "$0"; read -r _';

export function linuxSignIn(
  terminal: string,
  before: readonly string[],
  { program, args, env, extra, closing }: SignIn,
): Launch {
  // Some terminals hand the command to a server that has its own environment.
  const set = Object.entries(extra).map(([name, value]) => `${name}=${value}`);
  const command = ["/usr/bin/env", ...set, "/bin/sh", "-c", HOLD, closing, program, ...args];
  return { program: terminal, args: [...before, ...command], env };
}

const quoted = (word: string) => `'${word.replace(/'/g, "'\\''")}'`;

/** Terminal runs the line in the person's own shell and keeps the window. */
export function macSignIn({ program, args, env, extra }: SignIn): Launch {
  const set = Object.entries(extra).map(([name, value]) => quoted(`${name}=${value}`));
  const line = ["/usr/bin/env", ...set, quoted(program), ...args].join(" ");
  const script = `"${line.replace(/[\\"]/g, "\\$&")}"`;
  return {
    program: "/usr/bin/osascript",
    args: [
      "-e",
      `tell application "Terminal" to do script ${script}`,
      "-e",
      'tell application "Terminal" to activate',
    ],
    env,
  };
}

/** Carries the path to the second `cmd.exe`: no character of it has a meaning there. */
const PROGRAM = "LEMONADE_PROGRAM";

/**
 * `start` opens the window, with `options` such as `/b` in front of the command. The first
 * `cmd.exe` does not know `!`, so only the second one puts the path in. `call` makes the end of a
 * `.cmd` file count, and `pause` asks in the language of Windows.
 */
export function windowsSignIn(
  { program, args, env, extra }: SignIn,
  cmd = "cmd.exe",
  options = "",
): Launch {
  const call = /\.(cmd|bat)$/i.test(program) ? "call " : "";
  const line = `${call}"!${PROGRAM}!" ${args.join(" ")} || pause`;
  return {
    program: cmd,
    args: ["/d", "/s", "/c", `"start "LEMON" ${options}cmd.exe /v:on /d /s /c "${line}""`],
    env: envWith(env, { ...extra, [PROGRAM]: program }, "win32"),
    verbatim: true,
  };
}

/** Starts a program that goes on without the app. Resolves to whether it started. */
export function launch({ program, args, env, verbatim }: Launch, platform: Platform) {
  return new Promise<boolean>((resolve) => {
    // Of the first `cmd.exe` only: the window that `start` opens is seen.
    const child = startHidden(program, args, {
      env,
      stdio: "ignore",
      detached: platform !== "win32",
      windowsVerbatimArguments: verbatim ?? false,
    });
    child.on("error", () => resolve(false));
    child.on("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
