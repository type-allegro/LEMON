// The actions of the page (docs/desktop.md section 10.2), checked before anything uses them. Pure.
import type { Action, ActionName } from "../../shared/bridge.ts";
import { TOOLS } from "../agents/names.ts";
import { isChange, isFields } from "../settings/settings.ts";

type Check = (value: unknown) => boolean;

const isText = (most: number, least = 1): Check => {
  return (value) => typeof value === "string" && value.length >= least && value.length <= most;
};
const isAgent: Check = (value) => TOOLS.some((tool) => tool === value);
const areAgents: Check = (value) =>
  Array.isArray(value) && value.length > 0 && value.length <= TOOLS.length && value.every(isAgent);
/** Without a NUL: no system has it in the name of a file. */
const isPath: Check = (value) => isText(4_096)(value) && !(value as string).includes("\0");
const isLine: Check = (value) => Number.isInteger(value) && (value as number) >= 1;
/** A time of a clock, in ms. */
const isMoment: Check = (value) => Number.isSafeInteger(value) && (value as number) > 0;
const isFiles: Check = (value) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10_000;
/** A paired computer (docs/remote.md section 2). */
const isComputer: Check = (value) => typeof value === "string" && /^h-[0-9a-f]{16}$/.test(value);
/** As it is typed from another screen: the host reads it. */
const isTyped = (most: number): Check => {
  return (value) => isText(most)(value) && /^[\x20-\x7e]+$/.test(value as string);
};

/** The SHA-256 of a file. */
const isHash: Check = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
/** A settings file of an agent. Which one it may be is known where the files are found. */
const agentFile = { agent: isAgent, path: isPath };

/** The parameters of each action; one with `?` behind its name may be left out. */
const ACTIONS: Readonly<Record<ActionName, Readonly<Record<string, Check>>>> = {
  minimize: {},
  maximize: {},
  close: { "stop?": (value) => typeof value === "boolean" },
  unsaved: { files: isFiles },
  stay: {},
  start: {},
  olderHost: {},
  endHost: {},
  settings: { change: isChange },
  agents: {},
  connect: { agents: areAgents },
  disconnect: { agents: areAgents },
  writable: agentFile,
  agentFile,
  // One that is too long for a file is refused with a sentence.
  agentFileSave: { ...agentFile, text: isText(16 * 1024 * 1024, 0), was: isHash },
  signIn: { agent: isAgent },
  install: { agent: isAgent },
  editors: {},
  edit: { project: isText(200), path: isPath, "tree?": isPath, "line?": isLine },
  copy: { text: isText(16 * 1024 * 1024, 0) },
  folder: {},
  data: {},
  about: {},
  update: { what: (value) => value === "look" || value === "apply" || value === "page" },
  removal: {},
  remove: { records: (value) => typeof value === "boolean" },
  pairOffer: { "replace?": isComputer },
  pairCancel: {},
  pairJoin: { address: isTyped(64), code: isTyped(32), "replace?": isComputer },
  pairRemove: { ref: isComputer },
  remind: { call: isText(300), at: (value) => value === null || isMoment(value) },
};

/** The action with its known parameters, or null when it is none. */
export function actionOf(sent: unknown): Action | null {
  if (!isFields(sent) || typeof sent.do !== "string" || !Object.hasOwn(ACTIONS, sent.do))
    return null;
  const action: Record<string, unknown> = { do: sent.do };
  for (const [name, fits] of Object.entries(ACTIONS[sent.do as ActionName])) {
    const key = name.replace("?", "");
    const value = sent[key];
    if (value === undefined && key !== name) continue;
    if (!fits(value)) return null;
    action[key] = value;
  }
  return action as unknown as Action;
}
