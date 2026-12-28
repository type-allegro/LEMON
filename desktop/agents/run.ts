// Runs a command of an agent or the login shell and waits for its answer, but never longer than its
// limit (docs/desktop.md sections 4.2 and 4.7). No window opens for it on Windows.
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { win32 } from "node:path";
import { startHidden } from "../background.ts";
import type { Platform } from "../host/paths.ts";
import type { Env } from "./names.ts";

export interface Question {
  program: string;
  /** Fixed words of this program, never something a person or an agent wrote. */
  args: readonly string[];
  env: Env;
  platform: Platform;
  /** Milliseconds. */
  limit: number;
  /** The host program, which ends a program with all it started on Windows. It can be missing. */
  host?: string | undefined;
  /** Answers as soon as the output has it, also when the program goes on. */
  until?: (out: string) => boolean;
}

export interface Answer {
  /** Null when the answer came by `until`. */
  code: number | null;
  /** Both outputs, the last `KEPT` characters of them. */
  out: string;
}

const KEPT = 64 * 1024;

/** After its end a program can leave something running that holds its output open. */
const DRAIN = 200;

/** The value of a variable; Windows does not tell `Path` from `PATH`. */
export function valueIn(env: Env, name: string, platform: Platform): string | undefined {
  if (platform !== "win32" || env[name] !== undefined) return env[name];
  return env[Object.keys(env).find((key) => key.toUpperCase() === name.toUpperCase()) ?? name];
}

/** `env` with other values; one that is undefined is taken away. */
export function envWith(env: Env, changes: Env, platform: Platform): Env {
  const same = (a: string, b: string) =>
    platform === "win32" ? a.toUpperCase() === b.toUpperCase() : a === b;
  const names = Object.keys(changes);
  const kept = Object.entries(env).filter(([key]) => !names.some((name) => same(name, key)));
  const set = Object.entries(changes).filter(([, value]) => value !== undefined);
  return Object.fromEntries([...kept, ...set]);
}

const system32 = (env: Env, name: string) =>
  win32.join(valueIn(env, "SystemRoot", "win32") ?? "C:\\Windows", "System32", name);

/** The variable that carries the path of a script to `cmd.exe`: no character of it has a meaning. */
const SCRIPT = "LEMONADE_SCRIPT";

/** How to start the program. Windows runs a `.cmd` file only through `cmd.exe`. */
export function startOf({ program, args, env, platform }: Question): {
  program: string;
  args: string[];
  options: SpawnOptions;
} {
  const options: SpawnOptions = {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    // A group of its own, so that everything the program started can be stopped with it.
    detached: platform !== "win32",
  };
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(program))
    return { program, args: [...args], options };
  return {
    program: system32(env, "cmd.exe"),
    args: ["/d", "/s", "/c", `""%${SCRIPT}%" ${args.join(" ")}"`],
    options: {
      ...options,
      env: envWith(env, { [SCRIPT]: program }, platform),
      windowsVerbatimArguments: true,
    },
  };
}

/**
 * Stops a program and what it started. Windows knows what belongs to a program by numbers it gives out
 * again, so the host program goes by the times too. Without it only the program itself is ended.
 */
function stop(child: ChildProcess, { platform, host }: Question): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (platform === "win32") {
    const words = ["end", "--process", String(pid)];
    try {
      const ender = startHidden(host ?? "", words, { stdio: "ignore" });
      ender.on("error", () => child.kill());
      ender.on("exit", (code) => {
        if (code !== 0) child.kill();
      });
    } catch {
      child.kill();
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/** The answer of a program, or null when it cannot start or does not answer in time. */
export function ask(question: Question): Promise<Answer | null> {
  return new Promise((resolve) => {
    let out = "";
    let child: ChildProcess;
    try {
      const { program, args, options } = startOf(question);
      child = startHidden(program, args, options);
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => {
      stop(child, question);
      finish(null);
    }, question.limit);
    const finish = (answer: Answer | null) => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      resolve(answer);
    };
    for (const stream of [child.stdout, child.stderr])
      stream?.setEncoding("utf8").on("data", (text: string) => {
        out = (out + text).slice(-KEPT);
        if (question.until?.(out)) resolve({ code: null, out });
      });
    child.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      const late = setTimeout(() => finish({ code, out }), DRAIN);
      child.on("close", () => {
        clearTimeout(late);
        finish({ code, out });
      });
    });
  });
}
