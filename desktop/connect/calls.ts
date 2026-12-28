// What Connect reads of the called conversations (docs/desktop.md section 5.3): the settings folder
// a hook named, and that a hook of LEMON ran.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Tool } from "../../shared/journal.ts";
import { patiently } from "../files.ts";
import { isObject } from "./text.ts";

export interface Call {
  /** The settings folder the hook saw, null for the default one. */
  config: string | null;
  /** Milliseconds. */
  called: number;
  /** Whether a hook wrote it. The agent can also run the command itself, which proves no hook. */
  byHook: boolean;
}

export async function readCalls(root: string, tool: Tool): Promise<Call[]> {
  const folder = join(root, "calls", tool);
  const names = await readdir(folder).catch((): string[] => []);
  const calls = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name): Promise<Call | null> => {
        try {
          const text = await patiently(() => readFile(join(folder, name), "utf8"));
          const call: unknown = JSON.parse(text);
          if (!isObject(call) || typeof call.called !== "number") return null;
          const config = typeof call.config === "string" && call.config ? call.config : null;
          return { config, called: call.called, byHook: call.by === "hook" };
        } catch {
          return null;
        }
      }),
  );
  return calls.filter((call) => call !== null);
}
