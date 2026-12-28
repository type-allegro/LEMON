// Programs that play an agent: a script under this Node, started as the agents are, by a file
// without an ending or, on Windows, by a `.cmd` file as npm writes it.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const windows = process.platform === "win32";

/** Writes the program `name` into `folder`. `script` is an ES module. Returns the program's path. */
export function standIn(folder: string, name: string, script: string): string {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.mjs`), script);
  const program = join(folder, windows ? `${name}.cmd` : name);
  writeFileSync(
    program,
    windows
      ? `@echo off\r\n"${process.execPath}" "%~dp0${name}.mjs" %*\r\n`
      : // Without another program: the PATH of a test holds nothing but stand-ins.
        `#!/bin/sh\nexec "${process.execPath}" "\${0%/*}/${name}.mjs" "$@"\n`,
  );
  if (!windows) chmodSync(program, 0o755);
  return program;
}

/** What a stand-in answers to its arguments, joined with a space. */
export interface Said {
  out?: string;
  err?: string;
  code?: number;
  /** Milliseconds before the answer. */
  wait?: number;
}

/**
 * An agent that gives fixed answers and writes a line for each run into `<name>.log` beside it:
 * its arguments and the settings folder it was started with.
 */
export const agentScript = (name: string, answers: Record<string, Said>): string => `
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const args = process.argv.slice(2).join(" ");
const folder = process.env[${JSON.stringify(name === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR")}];
const log = fileURLToPath(new URL(${JSON.stringify(`${name}.log`)}, import.meta.url));
appendFileSync(log, JSON.stringify([args, folder ?? null]) + "\\n");
const { out = "", err = "", code = 0, wait = 0 } = ${JSON.stringify(answers)}[args] ?? { code: 9 };
setTimeout(() => {
  process.stdout.write(out);
  process.stderr.write(err);
  process.exitCode = code;
}, wait);
`;
