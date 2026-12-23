import type { Blueprint, Edge, Edit, Feature, NodeKind } from "../../contract";
import { connectionIssue, indexBlueprint, ports } from "../../canvas/model";

/** What the parser needs besides the text: the ID for a node or cable it creates, and where a new node goes. */
export interface ParseContext {
  nodeId: string;
  edgeId: string;
  at: { x: number; y: number };
}

/** Exactly one edit and a sentence that says what it will do, or a sentence that says why not. */
export type Parsed = { ok: true; edit: Edit; words: string } | { ok: false; message: string };

/** The forms the parser accepts, as shown in the dialog. */
export const grammar: readonly string[] = [
  "set <node> <field> to <value> [because <reason>]",
  "rename <node> to <title>",
  "connect <node> to <node>",
  "disconnect <node> from <node>",
  "add <kind> <title>",
  "remove <node>",
  "fold <node>",
  "unfold <node>",
];

const kinds: readonly NodeKind[] = ["source", "resolver", "gallery", "check", "feature"];
const verbs = ["set", "rename", "connect", "disconnect", "add", "remove", "fold", "unfold"];
const fieldPattern = /^[A-Za-z0-9_-]{1,80}$/;
const reservedFields = new Set(["__proto__", "prototype", "constructor"]);

const squash = (text: string) => text.trim().replace(/\s+/g, " ");
const fold = (text: string) => squash(text).toLowerCase();
const quote = (text: string) => "\u201c" + text + "\u201d";
const refuse = (message: string): Parsed => ({ ok: false, message });
const label = (n: Feature) => `${quote(n.title)} (${n.id})`;
const listed = (items: string[], limit = 8) =>
  items.slice(0, limit).join(", ") +
  (items.length > limit ? `, and ${items.length - limit} more` : "");

/** A refusal. A higher rank means the reading got further before it failed. */
type Miss = { ok: false; message: string; rank?: number };
type Found = { ok: true; node: Feature } | Miss;

/**
 * A node is named by its exact ID, or by a title that matches exactly one node, ignoring case.
 * Anything else is refused with the candidates.
 */
export function findNode(blueprint: Blueprint, name: string): Found {
  const wanted = squash(name);
  if (!wanted) return { ok: false, message: "Name a node by its ID or its title." };
  if (!blueprint.nodes.length) return { ok: false, message: "This project has no nodes." };
  const byId = blueprint.nodes.find((n) => n.id === wanted);
  if (byId) return { ok: true, node: byId };
  const titled = blueprint.nodes.filter((n) => fold(n.title) === fold(wanted));
  if (titled.length === 1) return { ok: true, node: titled[0]! };
  if (titled.length > 1)
    return {
      ok: false,
      message: `${quote(wanted)} names ${titled.length} nodes: ${listed(titled.map(label))}. Use an ID.`,
    };
  const low = fold(wanted);
  const near = blueprint.nodes.filter((n) => {
    const title = fold(n.title);
    return (
      title.includes(low) || (title && low.includes(title)) || n.id.toLowerCase().includes(low)
    );
  });
  const hint = near.length
    ? `Did you mean ${listed(near.map(label))}?`
    : `Nodes: ${listed(blueprint.nodes.map(label))}.`;
  return { ok: false, message: `No node is named ${quote(wanted)}. ${hint}` };
}

/** Positions of a separator word that leave at least `before` words in front of it. */
function separators(words: string[], separator: string, before: number) {
  const at: number[] = [];
  words.forEach((word, i) => {
    if (i >= before && word.toLowerCase() === separator) at.push(i);
  });
  return at;
}

/**
 * Tries every place the separator word may split the text, because a title may contain it.
 * Exactly one reading must work. Several readings are refused, never chosen between.
 */
function reading<T>(
  words: string[],
  separator: string,
  before: number,
  attempt: (k: number) => { ok: true; value: T; show: string } | Miss,
  syntax: string,
): { ok: true; value: T } | Miss {
  const at = separators(words, separator, before);
  if (!at.length) return { ok: false, message: syntax };
  const tries = at.map((k) => attempt(k));
  const good = tries.filter((t) => t.ok);
  if (good.length === 1) return { ok: true, value: good[0]!.value };
  if (good.length > 1)
    return {
      ok: false,
      message: `This can be read in ${good.length} ways: ${good.map((g) => g.show).join("; ")}. Use IDs to say which one.`,
    };
  // Report the reading that got furthest, the first one when they tie.
  const rank = (t: Miss) => t.rank ?? 0;
  const misses = tries.filter((t): t is Miss => !t.ok);
  return {
    ok: false,
    message: misses.reduce((best, t) => (rank(t) > rank(best) ? t : best)).message,
  };
}

function describeField(field: string): string | null {
  return fieldPattern.test(field) && !reservedFields.has(field)
    ? null
    : `${quote(field)} is not a field name. A field is one word of letters, digits, - or _.`;
}

function parseSet(b: Blueprint, words: string[]): Parsed {
  const syntax = "Write: set <node> <field> to <value> [because <reason>].";
  const got = reading(
    words,
    "to",
    2,
    (k) => {
      const node = findNode(b, words.slice(0, k - 1).join(" "));
      if (!node.ok) return node;
      const field = words[k - 1]!;
      const bad = describeField(field);
      if (bad) return { ok: false, message: bad, rank: 1 };
      const rest = words.slice(k + 1).join(" ");
      if (/(^|\s)because$/i.test(rest) && rest.toLowerCase() !== "because")
        return { ok: false, message: "Give a reason after because.", rank: 2 };
      const split = /^(.*?)\s+because\s+(.*)$/i.exec(rest);
      const value = split ? split[1]! : rest;
      const reason = split ? split[2]! : "";
      if (!value) return { ok: false, message: `Say the new value of ${field} after to.`, rank: 2 };
      const edit: Edit = {
        op: "setValue",
        node: node.node.id,
        field,
        value,
        kind: "decision",
        reason,
      };
      const words_ = `Set ${field} of ${quote(node.node.title)} to ${quote(value)} as a decision${
        reason ? ", because " + quote(reason) : ", with no reason"
      }.`;
      return {
        ok: true,
        value: { edit, words: words_ },
        show: quote(node.node.title) + " " + field,
      };
    },
    syntax,
  );
  return got.ok ? { ok: true, ...got.value } : refuse(got.message);
}

function parseRename(b: Blueprint, words: string[]): Parsed {
  const got = reading(
    words,
    "to",
    1,
    (k) => {
      const node = findNode(b, words.slice(0, k).join(" "));
      if (!node.ok) return node;
      const title = words.slice(k + 1).join(" ");
      if (!title) return { ok: false, message: "Say the new title after to.", rank: 1 };
      const edit: Edit = { op: "rename", id: node.node.id, title, detail: node.node.detail };
      return {
        ok: true,
        value: { edit, words: `Rename ${quote(node.node.title)} to ${quote(title)}.` },
        show: quote(node.node.title),
      };
    },
    "Write: rename <node> to <title>.",
  );
  return got.ok ? { ok: true, ...got.value } : refuse(got.message);
}

/** The pairs of ports that could carry a cable from one node to another, and why the others cannot. */
function cablesBetween(b: Blueprint, from: Feature, to: Feature) {
  const index = indexBlueprint(b);
  const fit: { out: string; inlet: string }[] = [];
  const blocked: string[] = [];
  for (const [out, kind] of Object.entries(ports[from.kind].output))
    for (const [inlet, accepts] of Object.entries(ports[to.kind].input)) {
      if (kind !== accepts) continue;
      const issue = connectionIssue(index, {
        source: from.id,
        sourceHandle: out,
        target: to.id,
        targetHandle: inlet,
      });
      if (issue) blocked.push(issue);
      else fit.push({ out, inlet });
    }
  return { fit, blocked };
}

function parseConnect(b: Blueprint, words: string[], context: ParseContext): Parsed {
  const got = reading(
    words,
    "to",
    1,
    (k) => {
      const from = findNode(b, words.slice(0, k).join(" "));
      if (!from.ok) return from;
      const to = findNode(b, words.slice(k + 1).join(" "));
      if (!to.ok) return { ...to, rank: 1 };
      const { fit, blocked } = cablesBetween(b, from.node, to.node);
      const names = `${quote(from.node.title)} to ${quote(to.node.title)}`;
      if (fit.length > 1) {
        const options = fit.map(
          (c) => `${quote(from.node.title)} ${c.out} to ${quote(to.node.title)} ${c.inlet}`,
        );
        return {
          ok: false,
          rank: 2,
          message: `More than one cable fits from ${names}: ${options.join("; ")}. Drag the cable on the canvas to choose.`,
        };
      }
      if (!fit.length) {
        const out = Object.keys(ports[from.node.kind].output);
        const inlets = Object.keys(ports[to.node.kind].input);
        return {
          ok: false,
          rank: 2,
          message:
            blocked[0] ??
            `${quote(from.node.title)} sends ${out.length ? out.join(", ") : "nothing"} and ${quote(to.node.title)} takes ${inlets.length ? inlets.join(", ") : "nothing"}. No cable fits.`,
        };
      }
      const cable = fit[0]!;
      const edge: Edge = {
        id: context.edgeId,
        from: from.node.id,
        out: cable.out,
        to: to.node.id,
        inlet: cable.inlet,
      };
      return {
        ok: true,
        value: {
          edit: { op: "connect", edge } as Edit,
          words: `Connect ${quote(from.node.title)} (${cable.out}) to ${quote(to.node.title)} (${cable.inlet}).`,
        },
        show: names,
      };
    },
    "Write: connect <node> to <node>.",
  );
  return got.ok ? { ok: true, ...got.value } : refuse(got.message);
}

function parseDisconnect(b: Blueprint, words: string[]): Parsed {
  const got = reading(
    words,
    "from",
    1,
    (k) => {
      const first = findNode(b, words.slice(0, k).join(" "));
      if (!first.ok) return first;
      const second = findNode(b, words.slice(k + 1).join(" "));
      if (!second.ok) return { ...second, rank: 1 };
      const a = first.node;
      const c = second.node;
      const cables = b.edges.filter(
        (e) => (e.from === a.id && e.to === c.id) || (e.from === c.id && e.to === a.id),
      );
      const title = (id: string) => b.nodes.find((n) => n.id === id)?.title ?? id;
      const show = (e: Edge) =>
        `${e.id}: ${quote(title(e.from))} ${e.out} to ${quote(title(e.to))} ${e.inlet}`;
      if (!cables.length)
        return {
          ok: false,
          rank: 2,
          message: `No cable joins ${quote(a.title)} and ${quote(c.title)}.`,
        };
      if (cables.length > 1)
        return {
          ok: false,
          rank: 2,
          message: `More than one cable joins ${quote(a.title)} and ${quote(c.title)}: ${cables.map(show).join("; ")}. Click the cable on the canvas to remove one.`,
        };
      const cable = cables[0]!;
      return {
        ok: true,
        value: {
          edit: { op: "disconnect", id: cable.id } as Edit,
          words: `Disconnect the cable from ${quote(title(cable.from))} (${cable.out}) to ${quote(title(cable.to))} (${cable.inlet}).`,
        },
        show: quote(a.title) + " from " + quote(c.title),
      };
    },
    "Write: disconnect <node> from <node>.",
  );
  return got.ok ? { ok: true, ...got.value } : refuse(got.message);
}

function parseAdd(words: string[], context: ParseContext): Parsed {
  const kind = kinds.find((k) => k === words[0]?.toLowerCase());
  if (!kind)
    return refuse(
      words.length
        ? `${quote(words[0]!)} is not a node kind. Use ${kinds.join(", ")}.`
        : "Write: add <kind> <title>. Kinds: " + kinds.join(", ") + ".",
    );
  const title = words.slice(1).join(" ");
  if (!title) return refuse(`Say the title of the new ${kind} node: add ${kind} <title>.`);
  const node: Feature = {
    id: context.nodeId,
    title,
    detail: "",
    kind,
    folded: false,
    x: Math.round(context.at.x),
    y: Math.round(context.at.y),
  };
  return {
    ok: true,
    edit: { op: "addNode", node },
    words: `Add a ${kind} node titled ${quote(title)}.`,
  };
}

function parseNodeVerb(b: Blueprint, verb: string, words: string[]): Parsed {
  const found = findNode(b, words.join(" "));
  if (!found.ok) return refuse(found.message);
  const { node } = found;
  if (verb === "remove")
    return {
      ok: true,
      edit: { op: "removeNode", id: node.id },
      words: `Remove ${quote(node.title)} with its cables, records and checks.`,
    };
  const folded = verb === "fold";
  return {
    ok: true,
    edit: { op: "fold", ids: [node.id], folded },
    words: `${folded ? "Fold" : "Unfold"} ${quote(node.title)}.`,
  };
}

/**
 * Turns one instruction into exactly one edit. No model, no guessing: a name that is unknown or
 * ambiguous, a form that is not listed in `grammar`, or text left over is refused with a sentence.
 */
export function parseInstruction(
  text: string,
  blueprint: Blueprint,
  context: ParseContext,
): Parsed {
  const words = squash(text).split(" ").filter(Boolean);
  if (!words.length) return refuse("Type an instruction. For example: " + grammar[1]);
  const verb = words[0]!.toLowerCase();
  const rest = words.slice(1);
  if (!verbs.includes(verb))
    return refuse(`${quote(words[0]!)} is not an instruction. Start with ${verbs.join(", ")}.`);
  if (!rest.length) return refuse("Write: " + grammar[verbs.indexOf(verb)]);
  switch (verb) {
    case "set":
      return parseSet(blueprint, rest);
    case "rename":
      return parseRename(blueprint, rest);
    case "connect":
      return parseConnect(blueprint, rest, context);
    case "disconnect":
      return parseDisconnect(blueprint, rest);
    case "add":
      return parseAdd(rest, context);
    default:
      return parseNodeVerb(blueprint, verb, rest);
  }
}
