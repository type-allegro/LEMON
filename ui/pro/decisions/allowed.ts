// What each agent may do without asking (docs/desktop.md sections 7.9 and 12.9), read from the rules
// of the project. LEMON does not know the agents' own settings, nor the mode a conversation is in,
// so only a rule allows something here. Everything else asks.
import type { ApprovalRule } from "../../../shared/session.ts";
import { wordsOf } from "../../settings/rules/words.ts";

/** The agents whose requests LEMON answers. Cursor asks by its own rules (section 7.7). */
export const RULED = ["claude-code", "codex"] as const;
export type Ruled = (typeof RULED)[number];

/** `commands`: any other command. `files`: edits of some files only. `notes`: LEMON's own command. */
type Thing =
  | { kind: "read" | "edit" | "notes" | "commands" | "internet" }
  | { kind: "command" | "files" | "tool"; text: string };

export type PermissionRow = Thing & {
  id: string;
  allowed: Record<Ruled, boolean>;
  /** The rules that allow it, the oldest first. */
  rules: ApprovalRule[];
};

/** The names the agents give one kind of tool (host/src/approval/rules.rs, `family`). */
const FAMILIES = {
  edit: /^(?:write|edit|multiedit|notebookedit|filechange|apply_?patch)$/i,
  command: /^(?:bash|command|execcommand|commandexecution)$/i,
  web: /^web(?:fetch|search)$/i,
};
const isOf = (family: keyof typeof FAMILIES, { toolName }: ApprovalRule) =>
  FAMILIES[family].test(toolName);

const EVERY_FILE = "**";
/** The folder a pattern covers whole: `src/` of `src/**`. */
const folderOf = (glob: string) => /^([^*?]*\/)\*\*$/.exec(glob)?.[1];

function coversFiles(wide: string, narrow: string): boolean {
  const folder = folderOf(wide);
  return wide === narrow || (folder !== undefined && (folderOf(narrow) ?? "").startsWith(folder));
}
const beginsWith = (words: readonly string[], first: readonly string[]) =>
  first.every((word, i) => words[i] === word);

type Covers = (rule: ApprovalRule) => boolean;
interface Asked {
  thing: Thing;
  id: string;
  covers: Covers;
}

const fixed = (kind: "read" | "edit" | "commands" | "internet", covers: Covers): Asked => ({
  ...{ thing: { kind }, id: kind, covers },
});
const isAny = ({ match }: ApprovalRule) => "any" in match;
const EDIT = fixed("edit", (rule) => {
  const everywhere = "pathGlob" in rule.match && rule.match.pathGlob === EVERY_FILE;
  return isOf("edit", rule) && (isAny(rule) || everywhere);
});
const COMMANDS = fixed("commands", (rule) => isOf("command", rule) && isAny(rule));
const FIXED = {
  read: fixed("read", ({ match }) => "readOnly" in match),
  edit: EDIT,
  commands: COMMANDS,
  internet: fixed("internet", (rule) => isOf("web", rule) && isAny(rule)),
};

/** The row of a rule that none of the fixed ones says whole; null for one that does. */
function askedOf(rule: ApprovalRule): Asked | null {
  const { match, toolName } = rule;
  if (Object.values(FIXED).some(({ covers }) => covers(rule))) return null;
  if ("commandPrefix" in match) {
    const words = match.commandPrefix;
    return {
      thing: { kind: "command", text: words.join(" ") },
      id: `command ${JSON.stringify(words)}`,
      covers: (other) =>
        COMMANDS.covers(other) ||
        (isOf("command", other) &&
          "commandPrefix" in other.match &&
          beginsWith(words, other.match.commandPrefix)),
    };
  }
  if ("lemonNotes" in match)
    return {
      ...{ thing: { kind: "notes" }, id: "notes" },
      covers: (other) => "lemonNotes" in other.match || COMMANDS.covers(other),
    };
  if ("pathGlob" in match && isOf("edit", rule)) {
    const glob = match.pathGlob;
    return {
      thing: { kind: "files", text: folderOf(glob) ?? glob },
      id: `files ${glob}`,
      covers: (other) =>
        EDIT.covers(other) ||
        (isOf("edit", other) &&
          "pathGlob" in other.match &&
          coversFiles(other.match.pathGlob, glob)),
    };
  }
  const id = `tool ${toolName} ${JSON.stringify(match)}`;
  return {
    ...{ thing: { kind: "tool", text: wordsOf(rule).what }, id },
    covers: (other) =>
      other.toolName === toolName &&
      (isAny(other) || JSON.stringify(other.match) === JSON.stringify(match)),
  };
}

const PLACES: readonly Thing["kind"][] = [
  ...(["read", "edit", "files", "command", "notes", "commands", "internet", "tool"] as const),
];

/** The rows in the order of the approved screen; those of one kind in the order of their rules. */
export function permissionsOf(rules: readonly ApprovalRule[]): PermissionRow[] {
  // A rule of one conversation allows nothing to the others.
  const lasting = rules.filter(({ session }) => session === null);
  const asked = new Map(Object.values(FIXED).map((one) => [one.id, one]));
  for (const rule of lasting) {
    const own = askedOf(rule);
    if (own && !asked.has(own.id)) asked.set(own.id, own);
  }
  return [...asked.values()]
    .sort((a, b) => PLACES.indexOf(a.thing.kind) - PLACES.indexOf(b.thing.kind))
    .map(({ thing, id, covers }) => {
      const answers = lasting.filter(covers);
      const may = (agent: Ruled) =>
        answers.some((rule) => rule.agent === agent || rule.agent === "*");
      return {
        ...thing,
        ...{
          id,
          rules: answers,
          allowed: { "claude-code": may("claude-code"), codex: may("codex") },
        },
      };
    });
}
