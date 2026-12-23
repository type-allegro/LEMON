// For the webview tests: the rows whose icon does not stand in the middle of the first line of its
// words (docs/extension.md section 6.10; design audit 8 P2-1). jsdom lays nothing out: the row is the
// rendered one, its layout is read from the style sheets.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { sheet, winner } from "./session/cascadeTest";

/** Every style sheet of the pages, by its path in extension/webview. */
export const sheets = readdirSync(join(process.cwd(), "extension/webview"), { recursive: true })
  .map((path) => String(path).replaceAll("\\", "/"))
  .filter((path) => path.endsWith(".css"))
  .sort();

// The rules that lay a row out, of all sheets: the cascade is read for many elements.
const css = sheet(...sheets.map((path) => `extension/webview/${path}`));
const LAYOUT =
  /(^|[;{\s])(display|flex|flex-basis|flex-direction|flex-wrap|grid-template-columns|white-space|align-items|align-self):/;
for (let i = css.cssRules.length - 1; i >= 0; i--)
  if (!LAYOUT.test(css.cssRules[i]!.cssText)) css.deleteRule(i);

/** The value of an inherited property, by the sheets. */
function inherited(element: Element, property: string, width: number): string | null {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const value = winner(css, at, property, width);
    if (value && value !== "inherit") return value;
  }
  return null;
}

const HIDDEN = ".codicon, .lm-sr, .visually-hidden, .rn-visually-hidden";
/** Boxes with a border or a fill of their own: their icon stands in the middle of the box. */
const BOX =
  "button, summary, [role='button'], [role='menuitem'], [class*='chip'], [class*='badge'], .session-agent-picker";

/**
 * The rows of `root` that put an icon or an agent's mark against the middle or the top of several
 * lines, and those that leave it in a row alone when its words go to the next one.
 */
export function iconsOffTheirLine(root: Element): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  for (const icon of root.querySelectorAll(".codicon, .ch-mark, .lm-mark")) {
    const row = icon.parentElement!;
    // Rows of one kind have one layout.
    const kind = [row.parentElement, row, icon].map((at) => `${at?.tagName}.${at?.className}`);
    if (seen.has(kind.join(" > "))) continue;
    seen.add(kind.join(" > "));
    if (row.closest(BOX)) continue;
    const beside = [...row.childNodes].find(
      (node) =>
        icon.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING &&
        node.textContent!.trim() !== "" &&
        !(node.nodeType === 1 && (node as Element).matches(HIDDEN)),
    );
    if (!beside) continue;
    const words = beside.nodeType === 1 ? (beside as Element) : row;
    const name = row.className || row.outerHTML.slice(0, 80);
    for (const width of [1200, 300]) {
      const at = (element: Element, property: string) =>
        winner(css, element, property, width) ?? "";
      const display = at(row, "display");
      if (!/flex|grid/.test(display)) continue;
      // One under the other: an empty state, whose icon stands over its words.
      if (/column/.test(at(row, "flex-direction"))) continue;
      if (/grid/.test(display) && !at(row, "grid-template-columns")) continue;
      // Words that keep to one line: its middle is the row's.
      if (inherited(words, "white-space", width) === "nowrap") continue;
      const align = at(icon, "align-self") || at(row, "align-items");
      if (align !== "baseline") found.add(`${name}: ${align} (${width})`);
      // In a row that wraps, words of no width of their own go under the icon when they are long.
      else if (
        /flex/.test(display) &&
        /^wrap/.test(at(row, "flex-wrap")) &&
        words !== row &&
        !(at(words, "flex") || at(words, "flex-basis"))
      )
        found.add(`${name}: its words may leave it alone (${width})`);
    }
  }
  return [...found].sort();
}
