// What the setup and the settings say of an agent and of the files Connect changes (docs/desktop.md
// chapter 4).
import type { AgentFile, AgentState, ConnectResult } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AGENTS } from "../../base/product.ts";
import { t, tc, type Key } from "../../l10n/index.ts";

/** An agent that does not answer may well be signed in, so only a clear no counts (4.7). */
export const canConnect = ({ version, signedIn }: AgentState): boolean =>
  version !== null && signedIn !== "no";

const CONNECTED = {
  no: "agents.notConnected",
  part: "agents.part",
  yes: "agents.connected",
} as const satisfies Record<AgentState["connected"], Key>;

export function stateOf({ version, signedIn, connected }: AgentState): string {
  if (version === null) return t("agents.missing");
  const state = t(signedIn === "no" ? "agents.signedOut" : CONNECTED[connected]);
  return [version, state].filter(Boolean).join(", ");
}

export type AgentButton = "install" | "signIn" | "connect" | "disconnect";

/** What can be done, the most useful first. */
export function buttonsOf(agent: AgentState): AgentButton[] {
  const first: AgentButton[] =
    agent.version === null
      ? ["install"]
      : agent.signedIn === "no"
        ? ["signIn"]
        : agent.connected === "yes"
          ? []
          : ["connect"];
  return agent.connected === "no" ? first : [...first, "disconnect"];
}

/** How the skill is called in each agent. */
const COMMAND: Record<Tool, string> = {
  "claude-code": "/lemon",
  codex: "$lemon",
  cursor: "/lemon",
};

/** What is added to a file. The hooks and the tools say more than the permission beside them. */
export function addsOf(agent: Tool, { adds, path }: Pick<AgentFile, "adds" | "path">): string {
  if (adds.includes("hooks"))
    return t(agent === "claude-code" ? "agents.adds.call" : "agents.adds.work");
  if (adds.includes("server")) return t("agents.adds.server");
  if (adds.includes("skill")) return t("agents.adds.skill", { command: COMMAND[agent] });
  if (adds.includes("rule"))
    return t(/[\\/]info[\\/]exclude$/.test(path) ? "agents.adds.exclude" : "agents.adds.rule");
  return t("agents.adds.permission");
}

export const filesOf = ({ folders }: AgentState): AgentFile[] =>
  folders.flatMap(({ files }) => files);

/** With what repairs it, where something does (docs/inside.md section 10). */
export type FileProblem = Omit<ConnectResult["failed"][number], "agent">;

/**
 * The reason in the language of the window, also when that changed since the press, with the line
 * where the reader stopped when it is known.
 */
export function problemText(
  problem: Pick<FileProblem, "reason" | "code" | "args" | "line">,
): string {
  const { reason, code, args, line } = problem;
  const said = code !== undefined && args ? tc({ code, args, text: reason }) : reason;
  return line === undefined ? said : `${said} ${t("repair.line", { line: String(line) })}`;
}

const REPAIR = {
  again: "parts.again",
  writable: "repair.writable",
  open: "repair.open",
} as const satisfies Record<Repair, Key>;
export type Repair = NonNullable<FileProblem["repair"]>;
/** The text of its button, and its name for a screen reader: every file has the same ones. */
export function repairText(repair: Repair, path: string): { text: string; label: string } {
  const text = t(REPAIR[repair]);
  return { text, label: `${text}: ${path}` };
}

/** Why files could not be read or written: what the last try met, then what is known of the others. */
export function problemsOf(agent: AgentState, failed: ConnectResult["failed"]): FileProblem[] {
  const met = failed
    .filter((one) => one.agent === agent.agent)
    .map(({ agent: _own, ...problem }) => problem);
  const known = filesOf(agent).flatMap(({ path, problem }) =>
    problem === null || met.some((one) => one.path === path) ? [] : [{ path, reason: problem }],
  );
  return [...met, ...known];
}

/** Settings folders found after Connect (4.2). The rule in a project is not one: a call writes it. */
export const newFolders = ({ connected, folders }: AgentState): string[] =>
  connected === "no"
    ? []
    : folders
        .filter(
          ({ files }) =>
            files.length > 0 &&
            files.every(({ state, adds }) => state === "absent" && !adds.includes("rule")),
        )
        .map(({ path }) => path);

const BUTTON = {
  install: "agents.install",
  signIn: "agents.signIn",
  connect: "agents.connect",
  disconnect: "agents.disconnect",
} as const satisfies Record<AgentButton, Key>;

/** The text of a button, and its name for a screen reader: every agent has the same ones. */
export function buttonText(button: AgentButton, agent: Tool): { text: string; label: string } {
  const text = t(BUTTON[button]);
  return { text, label: `${text}: ${AGENTS[agent].name}` };
}
