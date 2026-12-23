import type { Connection } from "@xyflow/react";
import {
  freshId,
  resolverFor,
  type Assertion,
  type Blueprint,
  type Edge,
  type Entry,
  type Feature,
  type Item,
  type Kind,
  type Origin,
  type PortType,
  type TestCase,
} from "../../contract";
import { connectionIssue, indexBlueprint, ports } from "../../canvas/model";
import { composing } from "../keys";

/** Words from docs/ui.md. The kind says what a value is, the source says who stands behind it. */
export const kindLabels: Record<Kind, string> = {
  decision: "Decision",
  guard: "Guard",
  assumption: "Assumption",
};
export const kindOrder: readonly Kind[] = ["decision", "guard", "assumption"];

export const sourceLabels: Record<Origin, string> = {
  direct: "User",
  instruction: "User instruction",
  agent: "Assumption",
  confirmed: "Confirmed",
};

export const assertionLabels: Record<Assertion, string> = {
  groups: "Groups",
  originals: "Originals",
  collisions: "Collisions",
  preview: "Preview",
  value: "Value",
};
export const assertionOrder: readonly Assertion[] = [
  "groups",
  "originals",
  "collisions",
  "preview",
  "value",
];

/** The reason a write control is unavailable, as the attributes to spread on it. */
export function gate(...reasons: (string | null | undefined | false)[]) {
  const reason = reasons.find((r): r is string => typeof r === "string" && r !== "");
  return reason ? { disabled: true, title: reason } : { disabled: false, title: undefined };
}

/** True for an Enter or Escape that an input method editor is still using. */
export function imeBusy(e: { nativeEvent: { isComposing?: boolean }; keyCode?: number }) {
  return composing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode });
}

export interface FieldRow {
  field: string;
  current: Entry;
  /** Earlier values of the same field, newest first. */
  earlier: Entry[];
}

/** Every field the node has records for, in the order of first appearance. */
export function fieldRows(b: Blueprint, node: string): FieldRow[] {
  const byField = new Map<string, Entry[]>();
  for (const record of b.records)
    if (record.node === node)
      byField.set(record.field, [...(byField.get(record.field) ?? []), record]);
  return [...byField].map(([field, list]) => ({
    field,
    current: list[list.length - 1]!,
    earlier: list.slice(0, -1).toReversed(),
  }));
}

export interface Cable {
  edge: Edge;
  other: Feature | undefined;
  otherPort: string;
}
export interface PortRow {
  name: string;
  type: PortType;
  direction: "in" | "out";
  cables: Cable[];
}

/** The node's ports from the canvas rules, each with the cables on it. */
export function portRows(b: Blueprint, node: Feature): PortRow[] {
  const byId = new Map(b.nodes.map((n) => [n.id, n]));
  const rows: PortRow[] = [];
  for (const [name, type] of Object.entries(ports[node.kind].input))
    rows.push({
      name,
      type,
      direction: "in",
      cables: b.edges
        .filter((e) => e.to === node.id && e.inlet === name)
        .map((edge) => ({ edge, other: byId.get(edge.from), otherPort: edge.out })),
    });
  for (const [name, type] of Object.entries(ports[node.kind].output))
    rows.push({
      name,
      type,
      direction: "out",
      cables: b.edges
        .filter((e) => e.from === node.id && e.out === name)
        .map((edge) => ({ edge, other: byId.get(edge.to), otherPort: edge.inlet })),
    });
  return rows;
}

export interface Candidate {
  /** Stable key for a list: the other node and its port. */
  key: string;
  other: Feature;
  port: string;
  type: PortType;
}

/** Ports of other nodes that this port could be connected to now: right type, free, no cycle. */
export function candidates(b: Blueprint, node: Feature, row: PortRow): Candidate[] {
  const index = indexBlueprint(b);
  const found: Candidate[] = [];
  for (const other of b.nodes) {
    if (other.id === node.id) continue;
    const side = ports[other.kind][row.direction === "out" ? "input" : "output"];
    for (const [port, type] of Object.entries(side)) {
      const connection: Connection =
        row.direction === "out"
          ? { source: node.id, sourceHandle: row.name, target: other.id, targetHandle: port }
          : { source: other.id, sourceHandle: port, target: node.id, targetHandle: row.name };
      if (connectionIssue(index, connection) === null)
        found.push({ key: other.id + "\u0000" + port, other, port, type });
    }
  }
  return found;
}

/** The edge that joins a port to a chosen candidate. The ID is new. */
export function edgeFor(node: Feature, row: PortRow, pick: Candidate): Edge {
  return row.direction === "out"
    ? { id: freshId("edge"), from: node.id, out: row.name, to: pick.other.id, inlet: pick.port }
    : { id: freshId("edge"), from: pick.other.id, out: pick.port, to: node.id, inlet: row.name };
}

export function itemsOf(b: Blueprint, source: string): Item[] {
  return b.items.filter((i) => i.source === source);
}

/** Items that reach the node: those of the sources wired to a resolver, or to its neighbours. */
export function connectedItems(b: Blueprint, node: string): Item[] {
  const target = b.nodes.find((n) => n.id === node);
  if (!target) return [];
  const resolvers =
    target.kind === "resolver"
      ? [target.id]
      : b.edges
          .flatMap((e) => (e.from === node ? [e.to] : e.to === node ? [e.from] : []))
          .filter((id) => b.nodes.find((n) => n.id === id)?.kind === "resolver");
  const sources = new Set(b.edges.filter((e) => resolvers.includes(e.to)).map((e) => e.from));
  return b.items.filter((i) => sources.has(i.source));
}

/** Nodes a case may belong to: resolvers, or any node when the case compares a field value. */
export function caseNodes(b: Blueprint, assertion: Assertion): Feature[] {
  return assertion === "value" ? b.nodes : b.nodes.filter((n) => n.kind === "resolver");
}

export interface CaseDraft {
  title: string;
  node: string;
  assertion: Assertion;
  field: string;
  inputs: string[];
  expected: string;
}

export function draftOf(b: Blueprint, existing?: TestCase): CaseDraft {
  if (existing)
    return {
      title: existing.title,
      node: existing.node,
      assertion: existing.assertion,
      field: existing.field,
      inputs: existing.inputs,
      expected: existing.expected,
    };
  const first = resolverFor(b, "");
  return {
    title: "",
    node: first?.id ?? "",
    assertion: "groups",
    field: "",
    inputs: [],
    expected: "",
  };
}

/** The case a draft stands for. Inputs that are not connected to its node are dropped. */
export function caseFrom(b: Blueprint, draft: CaseDraft, id: string | null): TestCase {
  const reachable = new Set(connectedItems(b, draft.node).map((i) => i.id));
  return {
    id: id ?? freshId("case"),
    node: draft.node,
    title: draft.title.trim(),
    inputs: b.items
      .filter((i) => reachable.has(i.id) && draft.inputs.includes(i.id))
      .map((i) => i.id),
    assertion: draft.assertion,
    field: draft.assertion === "value" ? draft.field.trim() : "",
    expected: draft.expected,
  };
}
