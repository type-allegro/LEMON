// What a line of `functions.ts` is made of (docs/desktop.md section 15.4): things on the screen by
// what a screen reader calls them, the keys that lead to them, and what is there at the end. All of it
// is data, so that the same list is gone through in the real program (tests/gallery/window.mjs).
import type { ActionName } from "../../../shared/bridge.ts";
import type { Shot } from "../table.ts";
import { above, type Entry } from "./tree.ts";

export type Role =
  | "alert"
  | "article"
  | "banner"
  | "button"
  | "checkbox"
  | "combobox"
  | "complementary"
  | "dialog"
  | "grid"
  | "group"
  | "heading"
  | "list"
  | "listbox"
  | "listitem"
  | "menu"
  | "menuitem"
  | "menuitemcheckbox"
  | "navigation"
  | "option"
  | "radio"
  | "radiogroup"
  | "region"
  | "row"
  | "separator"
  | "slider"
  | "switch"
  | "tab"
  | "tablist"
  | "table"
  | "textbox"
  | "toolbar"
  | "tree"
  | "treeitem";

/** What a thing is besides its name. */
export interface State {
  checked?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  selected?: boolean;
  disabled?: boolean;
}

/** Something on the screen, by its role and its name. A text is the whole name. */
export interface Thing extends State {
  role: Role;
  name: string | RegExp;
  /** What it stands in. */
  in?: Thing;
}

export type Step =
  /** Pressed once, as Playwright writes keys. */
  | string
  /** Pressed until the focus is on this thing or, for a part of the window, in it. */
  | { to: Thing; by: string }
  | { times: number; key: string }
  /** Typed letter by letter. */
  | { type: string }
  /** Nothing is pressed until it is there. */
  | { see: Thing }
  /** The same thing stands elsewhere below 760 pixels (12.1). */
  | { wide: readonly Step[]; narrow: readonly Step[] };

export type End =
  /** The page asked the host for it, with at least this. */
  | { call: string; with?: Record<string, unknown> }
  /** The page asked the main process for it, with at least this. */
  | { act: ActionName; with?: Record<string, unknown> }
  /** The browser itself copied such a text, after Ctrl C. */
  | { copied: RegExp }
  | { see: Thing }
  | { gone: Thing }
  /** The focus is on it. */
  | { on: Thing }
  /** This text is on the screen. */
  | { text: RegExp; in?: Thing }
  /** The tooltip says it. It is no part of the tree: the row has said its whole name. */
  | { tip: RegExp }
  /** A picture was moved, found by its selector: what is drawn on it has no names of its own. */
  | { moved: string }
  /** It says or is something else than before: its value, its name, or its place on the screen. */
  | { changed: Thing; what: "value" | "name" | "place" | "width" | "height" | "scroll" };

export type Where = "lite" | "pro" | "both" | "setup" | "settings" | "notice";
export type Mode = "lite" | "pro";

export interface Line {
  /** What a person does. */
  name: string;
  /** The section of docs/desktop.md. */
  section: string;
  where: Where;
  /**
   * The state of the sample it starts from: the address of a draft. Without a mode it is in the mode
   * the line is gone in.
   */
  start: string;
  /** What the made-up host says otherwise. */
  open?: Shot["open"];
  /** What happens in the window before the person does anything, such as a host that goes away. */
  happens?: Shot["before"];
  way: readonly Step[];
  end: readonly End[];
  /**
   * Below 760 pixels, which is also the window of 1440 at 200% (11.8, 12.1): another way, or why there
   * is none.
   */
  narrow?: { way?: readonly Step[]; end?: readonly End[] } | { none: string };
  /** Other controls that do the same, and those a person passes on the way. */
  also?: readonly Thing[];
}

const thing =
  (role: Role) =>
  (name: string | RegExp, more: State & { in?: Thing } = {}): Thing => ({ role, name, ...more });

export const article = thing("article");
export const banner = thing("banner");
export const button = thing("button");
export const checkbox = thing("checkbox");
export const combobox = thing("combobox");
export const dialog = thing("dialog");
export const group = thing("group");
export const heading = thing("heading");
export const list = thing("list");
export const listbox = thing("listbox");
export const menu = thing("menu");
export const menuitem = thing("menuitem");
export const option = thing("option");
export const radio = thing("radio");
export const region = thing("region");
export const row = thing("row");
export const separator = thing("separator");
export const slider = thing("slider");
export const tab = thing("tab");
export const table = thing("table");
export const textbox = thing("textbox");
export const toolbar = thing("toolbar");
export const tree = thing("tree");
export const treeitem = thing("treeitem");
export const choice = thing("menuitemcheckbox");
export const toggle = thing("switch");
export const item = thing("listitem");
export const side = thing("complementary");

/** Tab until it has the focus. */
export const tabTo = (to: Thing): Step => ({ to, by: "Tab" });
/** Shift Tab until it has the focus: the way out of a field in which Tab writes. */
export const backTo = (to: Thing): Step => ({ to, by: "Shift+Tab" });
/** F6 until the focus is in this part of the window. */
export const into = (to: Thing): Step => ({ to, by: "F6" });
export const down = (to: Thing): Step => ({ to, by: "ArrowDown" });
export const right = (to: Thing): Step => ({ to, by: "ArrowRight" });
export const press = (to: Thing): Step[] => [tabTo(to), "Enter"];

/** Whether an entry of the tree is this thing. One that opens something has to do so. */
export function isThing(entry: Entry, { role, name, expanded, in: around }: Thing): boolean {
  if (entry.role !== role) return false;
  if (typeof name === "string" ? entry.name !== name : !name.test(entry.name)) return false;
  if (expanded !== undefined && entry.states.expanded === undefined) return false;
  return !around || above(entry).some((one) => isThing(one, around));
}

/** The modes a line is gone in. */
export function modesOf({ where, start }: Line): Mode[] {
  if (where === "lite" || where === "pro") return [where];
  const [mode] = start.split(":");
  if (where === "setup") return [start.includes(":pro") ? "pro" : "lite"];
  return mode === "lite" || mode === "pro" ? [mode] : ["lite", "pro"];
}

export const addressIn = ({ start, where }: Line, mode: Mode): string =>
  where === "setup" || /^(lite|pro):/.test(start) ? start : `${mode}:${start}`;

/** The steps of a way in one width. */
export const stepsIn = (
  way: readonly Step[],
  isNarrow: boolean,
): Exclude<Step, { wide: unknown }>[] =>
  way.flatMap((step) =>
    typeof step !== "string" && "wide" in step
      ? stepsIn(isNarrow ? step.narrow : step.wide, isNarrow)
      : [step],
  );

/** What a line does in one width, null where it does not exist. */
export function lineIn(line: Line, isNarrow: boolean): Pick<Line, "way" | "end"> | null {
  const { way, end, narrow } = line;
  if (!isNarrow || !narrow) return { way, end };
  return "none" in narrow ? null : { way: narrow.way ?? way, end: narrow.end ?? end };
}

/** Any of them, on the way to one that has a name. It says nothing of what a line is about. */
const isAny = ({ name }: Thing) => name instanceof RegExp && name.source === ".";

/** Every thing a line names: what it leads to, what it passes on purpose, and what it says it covers. */
export function thingsOf(line: Line): Thing[] {
  const ways = [false, true].flatMap((isNarrow) =>
    stepsIn(lineIn(line, isNarrow)?.way ?? [], isNarrow),
  );
  const steps = ways.flatMap((step) =>
    typeof step === "string" ? [] : "to" in step ? [step.to] : "see" in step ? [step.see] : [],
  );
  const ends = line.end.flatMap((end) =>
    "see" in end ? [end.see] : "on" in end ? [end.on] : "changed" in end ? [end.changed] : [],
  );
  return [...[...steps, ...ends].filter((one) => !isAny(one)), ...(line.also ?? [])];
}
