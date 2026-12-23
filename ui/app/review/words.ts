import { formatTime } from "../store";
import type { Blueprint, Entry, Kind, Origin, Proposal } from "../../contract";
import { active } from "../../contract";

/** The word for a record's kind (docs/ui.md, Decisions). */
export const kindWord: Record<Kind, string> = {
  decision: "Decision",
  guard: "Guard",
  assumption: "Assumption",
};

/** The word for where a record's value came from. */
export const sourceWord: Record<Origin, string> = {
  direct: "User",
  instruction: "User instruction",
  agent: "Assumption",
  confirmed: "Confirmed",
};

/** The word for how a change was made. An unknown value is shown as the host sent it. */
export function viaWord(via: string): string {
  switch (via) {
    case "direct":
      return "Direct edit";
    case "instruction":
      return "Instruction";
    case "confirm":
      return "Confirmation";
    case "revert":
      return "Revert";
    case "run":
      return "Run";
    default:
      return via;
  }
}

/** The blueprint's own label with a capital first letter, for a row title. */
export const sentence = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

/** The same instant in the user's local time zone, or null when the host sent no valid time. */
export function localTime(at: number): { text: string; iso: string } | null {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  return { text: formatTime(at), iso: date.toISOString() };
}

/** What a resolver matches by while its `partition` has no record (docs/protocol.md, `project.impact`). */
export const defaultPartition = "key";

/**
 * The value a proposal would replace: the active record of its field, or, for the `partition` of a
 * resolver that has no record, the default (which is no record and so neither a decision nor an
 * assumption), or nothing when the field has neither.
 */
export function currentValue(
  blueprint: Blueprint,
  proposal: Pick<Proposal, "node" | "field">,
): { kind: "record"; record: Entry } | { kind: "default"; value: string } | { kind: "none" } {
  const record = active(blueprint.records).find(
    (r) => r.node === proposal.node && r.field === proposal.field,
  );
  if (record) return { kind: "record", record };
  const node = blueprint.nodes.find((n) => n.id === proposal.node);
  if (node?.kind === "resolver" && proposal.field === "partition")
    return { kind: "default", value: defaultPartition };
  return { kind: "none" };
}
