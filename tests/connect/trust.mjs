// What Codex writes into its `config.toml` when the person chose "Trust all" (docs/desktop.md 4.5).
import { readFileSync } from "node:fs";
import { trustHash } from "../../desktop/connect/codex.ts";

/** One table for each hook of a `hooks.json` that has nothing but the hooks of LEMON. */
export function trustTables(hooks) {
  const doc = JSON.parse(readFileSync(hooks, "utf8")).hooks;
  return Object.entries(doc).map(([event, [group]]) => {
    const [handler] = group.hooks;
    const place = `${event.replace(/(?!^)[A-Z]/g, "_$&").toLowerCase()}:0:0`;
    const line = handler.commandWindows ?? handler.command;
    const hash = trustHash(event, group.matcher, handler, line);
    return `[hooks.state.${JSON.stringify(`${hooks}:${place}`)}]\ntrusted_hash = "${hash}"\n`;
  });
}
