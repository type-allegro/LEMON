// What an agent's own commands say: its version and whether the person is signed in
// (docs/desktop.md section 4.7). No credential file is opened, and of an answer only this is kept.
import type { AgentState } from "../../shared/bridge.ts";
import type { Tool } from "../../shared/journal.ts";
import { isObject } from "../connect/text.ts";
import type { Answer } from "./run.ts";

export type SignedIn = AgentState["signedIn"];

export const VERSION_ARGS: readonly string[] = ["--version"];

export const STATUS_ARGS: Readonly<Record<Tool, readonly string[]>> = {
  "claude-code": ["auth", "status"],
  codex: ["login", "status"],
  cursor: ["status"],
};

/** The version in an answer, empty when there is none to find. */
export function versionIn(answer: Answer | null): string {
  if (answer?.code !== 0) return "";
  return /\d+\.\d+[\w.+-]*/.exec(answer.out)?.[0] ?? "";
}

/** The colours and movements a command writes for a terminal. */
const CONTROL = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/** `loggedIn` of the JSON that Claude Code prints. */
function claudeSays(out: string): boolean | null {
  const from = out.indexOf("{");
  try {
    const value: unknown = JSON.parse(out.slice(from, out.lastIndexOf("}") + 1));
    return isObject(value) && typeof value.loggedIn === "boolean" ? value.loggedIn : null;
  } catch {
    return null;
  }
}

/**
 * Whether the person is signed in. Anything but a clear answer is `unknown`: a wrong `no` would
 * send the person to sign in again.
 */
export function signedInBy(tool: Tool, answer: Answer | null): SignedIn {
  if (!answer) return "unknown";
  const out = answer.out.replace(CONTROL, "");
  const json = tool === "claude-code" ? claudeSays(out) : null;
  if (json !== null) return json ? "yes" : "no";
  if (/\bnot logged in\b/i.test(out)) return "no";
  return answer.code === 0 && /\blogged in\b/i.test(out) ? "yes" : "unknown";
}

/** One answer for several settings folders: the person can use the agent when one is signed in. */
export const together = (all: readonly SignedIn[]): SignedIn =>
  all.includes("yes") ? "yes" : all.includes("unknown") || all.length === 0 ? "unknown" : "no";
