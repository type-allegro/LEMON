// What holds for the tree of every window (docs/desktop.md sections 11.2, 15.3 and 15.4). Each rule
// gives what breaks it, in words; `trees-*.test.mjs` goes them over every whole window.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Texts } from "../../../shared/texts.ts";
import { ROOT } from "../build.ts";
import type { Language } from "../sample.ts";
import { FUNCTIONS } from "./functions.ts";
import { isThing, thingsOf } from "./line.ts";
import { above, all, isControl, placeOf, type Entry, type Top } from "./tree.ts";

type Rule = (top: Top, language: Language) => string[];

const at = (entry: Entry): string => {
  const place = placeOf(entry).at(-1);
  return `${entry.role} "${entry.name.slice(0, 80)}"${place ? ` in ${place.slice(0, 60)}` : ""}`;
};
const takesFocus = (entry: Entry) => isControl(entry) || entry.drawn?.takesFocus === true;

// ---- the list of functions ------------------------------------------------------------------------

const THINGS = FUNCTIONS.flatMap(thingsOf);
/** Everything with a function belongs to a line of `functions.ts`, whose names are English. */
const listed: Rule = (top) =>
  all(top)
    .filter((entry) => takesFocus(entry) && !THINGS.some((thing) => isThing(entry, thing)))
    .map((entry) => `${at(entry)}: ${placeOf(entry).join(", ")}`);
export const LISTED = { "everything with a function has a line in functions.ts": listed };

// ---- names ------------------------------------------------------------------------------------------

const NAMED: ReadonlySet<string> = new Set([
  ...[
    "dialog",
    "alertdialog",
    "menu",
    "tablist",
    "toolbar",
    "radiogroup",
    "region",
    "tree",
    "grid",
  ],
  ...["listbox", "img", "progressbar", "article", "banner", "complementary", "tabpanel"],
]);
/** A table may have the name of the group that holds nothing else. */
const isNamed = ({ role, name, parent }: Entry) =>
  name !== "" || (role === "table" && !!parent?.name);
/** What can be used, what holds others and what is a picture says what it is. */
const named: Rule = (top) =>
  all(top)
    .filter((entry) => NAMED.has(entry.role) || entry.role === "table" || takesFocus(entry))
    .filter((entry) => !isNamed(entry))
    .map((entry) => `${at(entry)} <${entry.drawn?.tag} class="${entry.drawn?.look}">`);

const HANGUL = /[\u3131-\uD79D]/;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const textsOf = (text: unknown): string[] =>
  typeof text === "string" ? [text] : Object.values(text as Record<string, string>);
/** The texts of the window as their files have them: `t` gives only one language at a time. */
const FOLDER = join(ROOT, "ui", "l10n");
const files = readdirSync(FOLDER).filter(
  (name) => name.endsWith(".ts") && !/^(index|react|.*\.test)\.ts$/.test(name),
);
const catalogs = await Promise.all(
  files.map(async (name): Promise<Texts[]> =>
    Object.values((await import(pathToFileURL(join(FOLDER, name)).href)) as Record<string, Texts>),
  ),
);
/** The English texts whose Korean is another one, as patterns: a place in braces holds anything. */
const ENGLISH = catalogs
  .flat()
  .flatMap((texts) => Object.values(texts))
  .flatMap(([english, korean]) =>
    textsOf(english)
      .filter((text) => !textsOf(korean).includes(text))
      .filter((text) => text.replace(/\{[^}]*\}/g, "").replace(/[^a-z]/gi, "").length > 2)
      .map(
        (text) =>
          new RegExp(
            `^${text
              .split(/\{[^}]*\}/)
              .map(escaped)
              .join(".+")}$`,
          ),
      ),
  );
/** The names a person reads the same in both languages. */
const LANGUAGES = /^(한국어|English)$/;
/** Everything is said in the language of the window. */
const spoken: Rule = (top, language) =>
  all(top).flatMap((entry) => {
    const words = [entry.name, entry.description, String(entry.states.valuetext ?? "")];
    const isWrong = (text: string) =>
      text !== "" &&
      !LANGUAGES.test(text) &&
      (language === "en" ? HANGUL.test(text) : ENGLISH.some((one) => one.test(text)));
    return words.filter(isWrong).map((text) => `${entry.role} "${text.slice(0, 80)}"`);
  });

/**
 * Two that do something else are told apart by their name or by the group they are in. The entries of
 * a tree are by their level and by the folder that was read before them. The steps of a plan have the
 * names the agent gave them, and two with one name look the same on the map as well.
 */
const isStep = ({ role, states, parent }: Entry) =>
  role === "treeitem" || (states.expanded !== undefined && parent?.states.level === 2);
const apart: Rule = (top) => {
  const seen = new Set<string>();
  return all(top)
    .filter((entry) => isControl(entry) && !isStep(entry))
    .flatMap((entry) => {
      const who = [entry.role, entry.name, ...placeOf(entry)].join(" | ");
      if (seen.has(who)) return [at(entry)];
      seen.add(who);
      return [];
    });
};

// ---- what is seen is said -----------------------------------------------------------------------------

const isRow = ({ role }: Entry) => ["option", "treeitem", "row", "listitem"].includes(role);

/** One that is off says why (15.3), also to a person who sees no tooltip, or the row it is in does. */
const reasoned: Rule = (top) =>
  all(top)
    .filter((entry) => isControl(entry) && entry.states.disabled === true && !entry.description)
    .filter((entry) => !above(entry).some(isRow))
    .map((entry) => `${at(entry)}${entry.drawn?.tip ? `, seen: ${entry.drawn.tip}` : ""}`);

/** A slider and an edge say a value a person understands, not a number of the program. */
const valued: Rule = (top) =>
  all(top)
    .filter(({ role }) => role === "slider" || role === "separator")
    .filter((entry) => entry.role === "slider" || takesFocus(entry))
    .filter(({ states }) => !states.valuetext)
    .map((entry) => `${at(entry)} says ${entry.value}`);

/** A row of a list of which a part is drawn knows its place and how many there are. */
const counted: Rule = (top) =>
  all(top)
    .filter((entry) => isRow(entry) && entry.drawn?.inPart)
    // Rows inside a row, such as the texts of a message, are drawn with it.
    .filter((entry) => !above(entry).some((one) => isRow(one) && one.drawn?.inPart))
    .filter(({ states, parent }) => {
      const holder = [parent, parent?.parent].some((one) => one?.states.rowcount !== undefined);
      return !(states.posinset && states.setsize) && !(states.rowindex && holder);
    })
    .map(at);

const levelled: Rule = (top) =>
  all(top)
    .filter(({ role, states }) => role === "treeitem" && !states.level)
    .map(at);

/** The chosen tab has its panel, by the same name. */
const panelled: Rule = (top) => {
  const entries = all(top);
  const panels = new Set(entries.filter(({ role }) => role === "tabpanel").map(({ name }) => name));
  return entries
    .filter(({ role, states }) => role === "tab" && states.selected === true)
    .filter(({ name }) => !panels.has(name))
    .map(at);
};

const KEY =
  /^((Control|Alt|Shift|Meta)\+)*([^\s+]|Arrow(Up|Down|Left|Right)|Home|End|Enter|Escape|Space|Plus|Minus|F\d+)$/;
/** Keys are written as a screen reader reads them (WAI-ARIA, `aria-keyshortcuts`). */
const keyed: Rule = (top) =>
  all(top)
    .filter(({ states }) => typeof states.keyshortcuts === "string")
    .filter(
      ({ states }) =>
        !String(states.keyshortcuts)
          .split(" ")
          .every((one) => KEY.test(one) && /^[\x20-\x7e]*$/.test(one)),
    )
    .map((entry) => `${at(entry)} says ${entry.states.keyshortcuts}`);

/** A key of a menu is its shortcut and no part of what it is called. */
const plain: Rule = (top) =>
  all(top)
    .filter(({ role }) => role.startsWith("menuitem"))
    .filter(({ name }) => / (Enter|Ctrl \S+|Alt \S+)$/.test(name))
    .map(at);

/** An added line is no deletion. */
const lined: Rule = (top, language) =>
  all(top)
    .filter(({ role }) => role === "deletion")
    .filter((entry) => {
      const words = all(entry).map(({ name }) => name);
      return !words.includes(language === "en" ? "Removed" : "삭제");
    })
    .map(
      (entry) =>
        `${at(entry)}: ${all(entry)
          .map(({ name }) => name)
          .join(" ")
          .trim()}`,
    );

// ---- the parts and their order --------------------------------------------------------------------------

const PARTS: ReadonlySet<string> = new Set([
  ...["region", "banner", "complementary", "dialog", "alertdialog", "menu", "listbox"],
]);
/** One main part, and everything that can be used stands in a part with a name. */
const parted: Rule = (top) => {
  const entries = all(top);
  const mains = entries.filter(({ role }) => role === "main").length;
  const isAlone = entries.some(({ role }) => /dialog|menu/.test(role));
  return [
    ...(mains === 1 || isAlone ? [] : [`${mains} main parts`]),
    ...entries
      // An edge stands between two parts and says which one it sizes.
      .filter((entry) => takesFocus(entry) && entry.role !== "separator")
      .filter((entry) => !above(entry).some(({ role, name }) => PARTS.has(role) && name !== ""))
      .map(at),
  ];
};

const headed: Rule = (top) =>
  all(top)
    .filter(({ role, name }) => role === "heading" && name === "")
    .map(at);

/**
 * What is read later does not stand above or left of what was read before. Three things stand
 * elsewhere on purpose: the line above the title of a card and the note above a block are read after
 * what they are about, and the head of the timeline is drawn over all of its rows.
 */
const isAbout = (entry: Entry, before: Entry | undefined) =>
  (entry.parent?.role === "header" && /^(time|img)$/.test(entry.role)) ||
  (entry.role === "paragraph" && before?.role === "button") ||
  (entry.role === "slider" && before?.role === "grid");
const ordered: Rule = (top) =>
  all(top).flatMap(({ children }) =>
    children.flatMap((entry, i) => {
      if (isAbout(entry, children[i - 1])) return [];
      const [a, b] = [children[i - 1]?.drawn, entry.drawn];
      const isSeen = (one: typeof a) => one && one.width > 2 && one.height > 2;
      if (!a || !b || !isSeen(a) || !isSeen(b)) return [];
      const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const along = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      const isAbove = across > 2 && b.y + b.height <= a.y + 2;
      const isLeft = along > Math.min(a.height, b.height) / 2 && b.x + b.width <= a.x + 2;
      return isAbove || isLeft ? [`${at(entry)} after ${at(children[i - 1]!)}`] : [];
    }),
  );

/** Nothing behind a dialog or in a folded panel is read. */
const covered: Rule = (top) =>
  all(top)
    .filter(({ drawn, role }) => drawn?.away && role !== "page" && role !== "text")
    .map((entry) => `${at(entry)} is ${entry.drawn?.away}`);

export const RULES = {
  "everything the keys come to is read": ({ unread }) => unread,
  "every control, part and picture has a name": named,
  "every word is in the language of the window": spoken,
  "two controls are told apart by their name or their group": apart,
  "a control that is off says why": reasoned,
  "a slider and an edge say a value a person understands": valued,
  "a row of a long list knows its place and how many there are": counted,
  "an entry of a tree has its level": levelled,
  "a tab has its panel": panelled,
  "keys are written as a screen reader reads them": keyed,
  "the key of an entry of a menu is no part of its name": plain,
  "an added or unchanged line is no deletion": lined,
  "everything that can be used stands in a part with a name": parted,
  "a heading has words": headed,
  "the order of the tree is the order on the screen": ordered,
  "nothing behind a dialog or in a folded panel is read": covered,
} as const satisfies Record<string, Rule>;
