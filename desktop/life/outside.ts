// What the window looks for on this computer. With `LEMON_EXTERNAL_PROVIDERS=off`, as in the tests of
// the host (docs/extension.md section 7.9), it finds only the programs in `LEMON_AGENT_BIN_DIR` and
// looks at no process and into no shell of the person.
import type { Env } from "../agents/names.ts";

export interface Outside {
  env: Env;
  /** Left out: where they are on this system. */
  proc?: null;
  usual?: readonly string[];
}

export function outside(env: Env): Outside {
  if (env.LEMON_EXTERNAL_PROVIDERS !== "off") return { env };
  const { SHELL: _shell, TERMINAL: _terminal, ...rest } = env;
  const own = Object.keys(rest).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  return { env: { ...rest, [own]: env.LEMON_AGENT_BIN_DIR ?? "" }, proc: null, usual: [] };
}
