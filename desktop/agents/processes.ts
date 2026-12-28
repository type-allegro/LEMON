// The settings folders of the agents that run now (docs/desktop.md section 4.2). Only Linux lets a
// program read the variables of another one of the same person, in `/proc/<pid>/environ`.
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { VARIABLES, type Variable } from "./names.ts";

export interface Running {
  /** Whether a Claude Code runs: it writes `.claude.json` at any time (4.3). */
  claude: boolean;
  folders: { variable: Variable; value: string }[];
}

const AGENTS = ["claude", "codex"];

/** The two values in the block of an environment. Nothing else of it becomes a text. */
export function valuesIn(block: Buffer): Running["folders"] {
  const found: Running["folders"] = [];
  for (let at = 0; at < block.length;) {
    const end = block.indexOf(0, at);
    const stop = end < 0 ? block.length : end;
    for (const variable of VARIABLES) {
      const name = Buffer.from(variable + "=");
      if (
        stop - at > name.length &&
        block.compare(name, 0, name.length, at, at + name.length) === 0
      )
        found.push({ variable, value: block.toString("utf8", at + name.length, stop) });
    }
    at = stop + 1;
  }
  return found;
}

/** The agent a process is: by its name, or by the script its interpreter runs. */
async function agentOf(folder: string): Promise<string | null> {
  const name = (await readFile(join(folder, "comm"), "utf8")).trim();
  if (AGENTS.includes(name)) return name;
  // Node names its main thread, and this is the name of the process then.
  if (!/^(?:node|bun|.*MainThread)$/.test(name)) return null;
  // Only the program and its script: what follows can be what the person wrote.
  const words = (await readFile(join(folder, "cmdline"), "utf8")).split("\0", 2);
  const script = words.map((word) => basename(word).replace(/\.[cm]?js$/, ""));
  return AGENTS.find((agent) => script.includes(agent)) ?? null;
}

/** The running `claude` and `codex` of the user `uid`, from the folder `proc`. */
export async function runningAgents(proc: string, uid: number): Promise<Running> {
  const running: Running = { claude: false, folders: [] };
  const names = await readdir(proc).catch((): string[] => []);
  await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        const folder = join(proc, name);
        try {
          if ((await stat(folder)).uid !== uid) return;
          const agent = await agentOf(folder);
          if (agent === null) return;
          if (agent === "claude") running.claude = true;
          const block = await readFile(join(folder, "environ"));
          running.folders.push(...valuesIn(block));
          block.fill(0);
        } catch {
          // It ended while it was looked at, or the system does not show it.
        }
      }),
  );
  return running;
}
