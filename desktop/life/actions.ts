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

/** The parameters of each action; one with `?` behind its name may be left out. */
const ACTIONS: Readonly<Record<ActionName, Readonly<Record<string, Check>>>> = {
  minimize: {},
  maximize: {},
  close: { "stop?": (value) => typeof value === "boolean" },
  start: {},
  settings: { change: isChange },
  agents: {},
  connect: { agents: areAgents },
  disconnect: { agents: areAgents },
  signIn: { agent: isAgent },
  install: { agent: isAgent },
  editors: {},
  edit: { project: isText(200), path: isPath, "tree?": isPath, "line?": isLine },
  copy: { text: isText(16 * 1024 * 1024, 0) },
  folder: {},
  data: {},
  about: {},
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
