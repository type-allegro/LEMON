// The window as a screen reader is given it (docs/desktop.md sections 11.2 and 15.4): the tree of
// Chromium, each entry with its place on the screen. It takes a page of Playwright and knows nothing
// of the harness, so it reads the window of the real program too.
import type { Page } from "playwright";

/** What the page knows of an element that the tree does not say. */
export interface Drawn {
  tag: string;
  /** The first of its classes, to find it in the code. */
  look: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Tab or the arrows bring the focus to it. */
  takesFocus: boolean;
  /** Tab comes to it now: it is drawn, and in no part that is put away. */
  isReached: boolean;
  /** Behind a dialog, in a folded panel, or taken out of the tree by hand. */
  away: "inert" | "behind" | null;
  /** In a list of which only a part is drawn. */
  inPart: boolean;
  /** Its `aria-` attributes, without that word: the protocol leaves some out or garbles them. */
  aria: Record<string, string>;
  /** What its tooltip says: also why a button is off. */
  tip: string;
}

export interface Entry {
  role: string;
  name: string;
  description: string;
  value: string;
  /** Its properties as Chromium names them: `checked`, `expanded`, `level`, `posinset`. */
  states: Record<string, string | number | boolean>;
  drawn: Drawn | null;
  parent: Entry | null;
  children: Entry[];
}

/** What can be used: each belongs to a line of `functions.ts`. */
/** The page itself. */
export interface Top extends Entry {
  /** What Tab comes to although the tree does not have it. */
  unread: string[];
}

export const CONTROLS: ReadonlySet<string> = new Set([
  ...["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch"],
  ...["slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio"],
  ...["option", "treeitem", "splitter", "separator", "row"],
]);

/** The name Chromium has for a role, and the one it has in a page. */
const ROLES: Readonly<Record<string, string>> = {
  ...{ RootWebArea: "page", StaticText: "text", image: "img", splitter: "separator" },
  ...{ ComboBoxMenuButton: "combobox", sectionheader: "header", sectionfooter: "footer" },
};
/** They only hold others. What is in them stands in their place. */
const HOLDERS: ReadonlySet<string> = new Set(["generic", "none", "InlineTextBox", "LineBreak"]);
/** Only what is said. The rest is the same for every entry of a kind. */
const SAID: ReadonlySet<string> = new Set([
  ...["checked", "pressed", "expanded", "selected", "disabled", "busy", "invalid", "level"],
  ...["posinset", "setsize", "valuemin", "valuemax", "valuetext", "live", "modal", "hasPopup"],
  ...["focusable", "focused", "roledescription"],
]);

/** What is read from the page itself, of an entry that has an element. */
const OWN = ["valuetext", "current", "keyshortcuts", "posinset", "setsize", "rowindex", "rowcount"];

/** Runs in the page: numbers every element and says where it is. */
function numberAll(): Drawn[] {
  const dialogs = [...document.querySelectorAll("[role=dialog], [role=alertdialog]")];
  const top = dialogs.at(-1);
  const isOverIt = (one: Element) =>
    top === undefined ||
    top.contains(one) ||
    one.contains(top) ||
    one.closest("[role=menu], [role=listbox], [aria-live]") !== null;
  return [...document.querySelectorAll("*")].map((one, i) => {
    one.setAttribute("data-ax", String(i));
    const { x, y, width, height } = one.getBoundingClientRect();
    const isInert = one.closest("[inert], [aria-hidden=true]") !== null;
    return {
      ...{ tag: one.tagName.toLowerCase(), look: String(one.getAttribute("class") ?? "") },
      ...{ x, y, width, height },
      takesFocus: one instanceof HTMLElement && one.tabIndex >= 0 && !one.matches(":disabled"),
      isReached:
        one instanceof HTMLElement &&
        one.tabIndex >= 0 &&
        // A layer that is open keeps the focus and marks what is behind it (Radix).
        !one.matches(":disabled, [inert] *, [data-aria-hidden] *, [data-radix-focus-guard]") &&
        one.checkVisibility({ visibilityProperty: true }),
      away: isInert ? "inert" : isOverIt(one) ? null : "behind",
      inPart: one.closest(".ui-virtual") !== null,
      aria: Object.fromEntries(
        [...one.attributes].flatMap(({ name, value }) =>
          name.startsWith("aria-") ? [[name.slice(5), value]] : [],
        ),
      ),
      tip: one.closest<HTMLElement>("[data-tip]")?.dataset.tip ?? "",
    };
  });
}

interface DomNode {
  backendNodeId: number;
  attributes?: string[];
  children?: DomNode[];
}

/** The number each element of the page got, by the ID the tree has for it. */
function numbersOf(root: DomNode): Map<number, number> {
  const numbers = new Map<number, number>();
  const walk = (node: DomNode) => {
    const at = node.attributes?.indexOf("data-ax") ?? -1;
    if (at >= 0) numbers.set(node.backendNodeId, Number(node.attributes?.[at + 1]));
    node.children?.forEach(walk);
  };
  walk(root);
  return numbers;
}

const wordOf = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

/** The tree of the page. The entry at the top is the page itself. */
export async function readTree(page: Page): Promise<Top> {
  const session = await page.context().newCDPSession(page);
  try {
    const drawn = await page.evaluate(numberAll);
    await session.send("Accessibility.enable");
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    const { root } = await session.send("DOM.getDocument", { depth: -1 });
    const numbers = numbersOf(root);
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    type Node = (typeof nodes)[number];

    const entriesOf = (node: Node, parent: Entry | null): Entry[] => {
      const kind = String(node.role?.value ?? "none");
      const below = (of: Entry | null) =>
        (node.childIds ?? []).flatMap((id) => {
          const child = byId.get(id);
          return child ? entriesOf(child, of) : [];
        });
      if (node.ignored || (HOLDERS.has(kind) && wordOf(node.name?.value) === "")) {
        return below(parent);
      }
      if (kind === "InlineTextBox" || kind === "LineBreak") return [];
      const number = numbers.get(node.backendDOMNodeId ?? -1);
      const at = number === undefined ? null : (drawn[number] ?? null);
      const entry: Entry = {
        role: ROLES[kind] ?? kind,
        name: wordOf(node.name?.value),
        description: wordOf(node.description?.value),
        value: String(node.value?.value ?? "").trim(),
        states: {
          ...Object.fromEntries(
            (node.properties ?? []).flatMap(({ name, value }) =>
              SAID.has(name) && value.value !== undefined ? [[name, value.value]] : [],
            ),
          ),
          ...Object.fromEntries(
            OWN.flatMap((name) => (at?.aria[name] === undefined ? [] : [[name, at.aria[name]]])),
          ),
        },
        drawn: at,
        parent,
        children: [],
      };
      entry.children = below(entry);
      return [entry];
    };
    const first = nodes.find((node) => node.parentId === undefined) ?? nodes[0];
    const [top] = first ? entriesOf(first, null) : [];
    if (!top) throw new Error("The page has no tree");
    const read = new Set(all(top).map((entry) => entry.drawn));
    const unread = drawn
      .filter((one) => one.isReached && !read.has(one))
      .map(({ tag, look, tip }) => `${tag}.${look} ${tip}`.trim());
    return { ...top, unread };
  } finally {
    await page.evaluate(() => {
      for (const one of document.querySelectorAll("[data-ax]")) one.removeAttribute("data-ax");
    });
    await session.detach();
  }
}

/** Every entry, in the order in which it is read. */
export function all(top: Entry): Entry[] {
  return [top, ...top.children.flatMap(all)];
}

export function above(entry: Entry): Entry[] {
  return entry.parent ? [...above(entry.parent), entry.parent] : [];
}

const NAMED: ReadonlySet<string> = new Set([
  ...["region", "group", "article", "dialog", "alertdialog", "menu", "navigation", "banner"],
  ...["listitem", "row", "tabpanel", "tablist", "radiogroup", "toolbar", "list", "listbox", "tree"],
  ...["table", "grid", "form", "treeitem", "complementary", "contentinfo", "main"],
]);

/** What a person hears on the way to it: the names of what holds it, from the outside in. */
export const placeOf = (entry: Entry): string[] =>
  above(entry)
    .filter(({ role, name }) => NAMED.has(role) && name !== "")
    .map(({ role, name }) => `${role} "${name}"`);

/** A row of a table is one to use only when it takes the focus. */
export const isControl = ({ role, states, drawn }: Entry): boolean =>
  CONTROLS.has(role) &&
  (!["row", "separator"].includes(role) || states.focusable === true || drawn?.takesFocus === true);

export const controlsOf = (top: Entry): Entry[] => all(top).filter(isControl);

/** The states as they are read, without those that say nothing. */
function statesOf({ role, states, value }: Entry): string[] {
  const words: string[] = [];
  for (const [name, state] of Object.entries(states)) {
    if (["focusable", "posinset", "setsize", "rowindex", "valuemin", "valuemax"].includes(name))
      continue;
    if (state === false && !["expanded", "pressed", "selected", "checked"].includes(name)) continue;
    if (state === "" || state === "false") {
      if (!["pressed", "checked"].includes(name)) continue;
    }
    if (name === "live" && state === "off") continue;
    words.push(state === true || state === "true" ? name : `${name}=${state}`);
  }
  const { posinset, setsize, rowindex } = states;
  if (rowindex !== undefined) words.push(`row ${rowindex}`);
  if (posinset !== undefined) words.push(`${posinset} of ${setsize}`);
  if (value !== "" && role !== "text") words.push(`value=${value}`);
  return words;
}

/** The tree as a person reads it, one entry in a line. */
export function written(top: Entry): string {
  const lines: string[] = [];
  const write = (entry: Entry, depth: number) => {
    const { role, name, description, children, parent } = entry;
    // A text that is the name of what holds it was said there.
    if (role === "text" && parent && parent.name.includes(name)) return;
    const said = [role, name && `"${name}"`, ...statesOf(entry).map((word) => `[${word}]`)];
    if (description !== "" && description !== name) said.push(`(${description})`);
    lines.push("  ".repeat(depth) + said.filter(Boolean).join(" "));
    for (const child of children) write(child, depth + 1);
  };
  write(top, 0);
  return `${lines.join("\n")}\n`;
}
