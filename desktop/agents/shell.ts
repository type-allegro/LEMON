// What the person's login shell sets (docs/desktop.md section 4.2). A window that was started from
// a menu does not have it. The shell is asked for named variables only, and nothing else it prints
// is read.
import { randomBytes } from "node:crypto";
import type { Platform } from "../host/paths.ts";
import type { Env } from "./names.ts";
import { ask } from "./run.ts";

/** Milliseconds; a shell can wait for something for ever. */
const LIMIT = 2000;

/**
 * The line for `$SHELL -lic`. `sh` prints the values, because every shell takes a command with
 * single quotes and not every one prints a variable the same way.
 */
export function shellLine(names: readonly string[], mark: string): string {
  const values = names.map((name) => `"$${name}"`).join(" ");
  return `/bin/sh -c 'printf "%s" "${mark}"; printf "%s${mark}" ${values}'`;
}

/** The values between the marks, or null while one is missing. An empty value counts as not set. */
export function readMarked<Name extends string>(
  out: string,
  names: readonly Name[],
  mark: string,
): Partial<Record<Name, string>> | null {
  const parts = out.split(mark);
  if (parts.length < names.length + 2) return null;
  const found: Partial<Record<Name, string>> = {};
  names.forEach((name, i) => {
    const value = parts[i + 1];
    if (value) found[name] = value;
  });
  return found;
}

/** The values of `names` in the login shell. Without one, or when it does not answer, there are none. */
export async function fromLoginShell<Name extends string>(
  names: readonly Name[],
  env: Env,
  platform: Platform,
  limit = LIMIT,
): Promise<Partial<Record<Name, string>>> {
  const shell = env.SHELL;
  if (platform === "win32" || !shell?.startsWith("/")) return {};
  const mark = randomBytes(16).toString("hex");
  const answer = await ask({
    program: shell,
    args: ["-lic", shellLine(names, mark)],
    env,
    platform,
    limit,
    until: (out) => readMarked(out, names, mark) !== null,
  });
  return (answer && readMarked(answer.out, names, mark)) ?? {};
}
