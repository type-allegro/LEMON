// Why the host does not start (docs/desktop.md section 14.1). It runs without streams, so that it
// outlives the window, and what it says as it ends reaches nobody: its program is asked by itself.
import type { Coded } from "../../shared/journal.ts";
import { outputOf } from "../background.ts";
import type { HostCommand } from "./client.ts";

const ANSWER_MS = 10_000;

/** The sentence in what `lemonade-host why` printed, null when there is none. */
export function sentenceIn(output: string): Coded | null {
  try {
    const { code, args, text } = JSON.parse(output) as Partial<Coded>;
    if (typeof code !== "string" || typeof text !== "string") return null;
    return typeof args === "object" && args !== null ? { code, args, text } : null;
  } catch {
    return null;
  }
}

/** Asks the program of `spec` (built with the arguments `why --root <root>`). Never rejects. */
export async function askWhy({ command, args, env }: HostCommand): Promise<Coded | null> {
  try {
    return sentenceIn(await outputOf(command, args, { env, timeout: ANSWER_MS }));
  } catch {
    // It could not be asked, or did not answer in time.
    return null;
  }
}
