// The stand-in agents of docs/extension.md section 7.9 for the integration tests: a folder for
// LEMON_AGENT_BIN_DIR with `claude` and `codex` launchers that exec `lemonade-host stand-in-agent`
// with LEMON_STANDIN_SCRIPT. Synthetic scenarios only; no real agent CLI is ever started.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { binary, scratch } from "../../host.mjs";

const TOOLS = { claude: "claude-code", codex: "codex" };

/**
 * A folder with the stand-in launchers. `scenario(name, steps)` writes the scenario of `claude`
 * or `codex` (a list of steps or `{ login, hooks, steps }`), `log()` reads the stand-in log
 * (one entry per argv, input and output line) and `env` is what a host needs to use them.
 */
export function standInAgents() {
  const dir = realpathSync(scratch("agents"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "standin.log");
  const host = realpathSync(binary);
  for (const [name, tool] of Object.entries(TOOLS)) {
    const script = join(dir, `${name}.json`);
    writeFileSync(script, "[]");
    if (process.platform === "win32") {
      writeFileSync(
        join(bin, `${name}.cmd`),
        `@echo off\r\nset "LEMON_STANDIN_SCRIPT=${script}"\r\nset "LEMON_STANDIN_LOG=${log}"\r\n"${host}" stand-in-agent --tool ${tool} %*\r\n`,
      );
    } else {
      const launcher = join(bin, name);
      const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
      writeFileSync(
        launcher,
        `#!/bin/sh\nLEMON_STANDIN_SCRIPT=${quote(script)} LEMON_STANDIN_LOG=${quote(log)} exec ${quote(host)} stand-in-agent --tool ${tool} "$@"\n`,
      );
      chmodSync(launcher, 0o755);
    }
  }
  return {
    dir,
    bin,
    env: { LEMON_AGENT_BIN_DIR: bin, LEMON_EXTERNAL_PROVIDERS: "off" },
    scenario(name, steps) {
      if (!TOOLS[name]) throw new Error(`No stand-in named ${name}`);
      writeFileSync(join(dir, `${name}.json`), JSON.stringify(steps));
    },
    log() {
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    /** The pids of stand-ins that ran a protocol (not a login check). */
    agentPids() {
      return [
        ...new Set(
          this.log()
            .filter(
              (l) => l.kind === "argv" && l.data.some((a) => a === "-p" || a === "app-server"),
            )
            .map((l) => l.pid),
        ),
      ];
    },
  };
}
