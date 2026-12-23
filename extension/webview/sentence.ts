// For the webview tests: a sentence keeps its values (a time, a count with its word) in pieces of
// their own (words.tsx, `keep`), so Testing Library's `getByText`, which reads the text nodes of one
// element, does not find it whole.
import { winner, type sheet } from "./session/cascadeTest";
import { KEPT } from "./words";

/**
 * A matcher for `getByText`: the innermost element whose whole text is `text`, with the spaces read
 * as `getByText` reads them.
 */
export function sentence(text: string | RegExp) {
  const says = (element: Element) => {
    const whole = (element.textContent ?? "").replace(/\s+/g, " ").trim();
    return typeof text === "string" ? whole === text : text.test(whole);
  };
  return (_: string, element: Element | null): boolean =>
    element !== null && says(element) && ![...element.children].some(says);
}

/** No sentence of ours: a menu's choice, words for a screen reader alone, the output of a command. */
const APART = "option, pre, .visually-hidden, .rn-visually-hidden, .lm-sr, .rk-sr";

/**
 * The values of a page that do not stand in their sentence as written, each with that sentence:
 * those that may still break between two rows, because they are in no piece of their own (`keep`)
 * and the style sheets `styles` let the text wrap; and those whose sentence is not an element of its
 * own in a row of parts, where the gap of the row opens on both sides of the value.
 */
export function looseValues(root: Element, styles: ReturnType<typeof sheet>): string[] {
  const loose: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent ?? "";
    const parent = walker.currentNode.parentElement!;
    const values = [...text.matchAll(KEPT)].map(([value]) => value);
    if (values.length === 0 || parent.closest(APART)) continue;
    let space: string | null = null;
    for (let at: Element | null = parent; at && space === null; at = at.parentElement)
      space = winner(styles, at, "white-space", 220);
    if (!/^(?:nowrap|pre)$/.test(space ?? "")) loose.push(`${values.join(", ")} in: ${text}`);
  }
  for (const piece of root.querySelectorAll(".lm-keep")) {
    const row = piece.parentElement!;
    const words = [...row.childNodes].some(
      (node) => node.nodeType === 3 && node.textContent?.trim(),
    );
    const apart = [220, 1600].some((width) =>
      /flex|grid/.test(winner(styles, row, "display", width) ?? ""),
    );
    if (words && apart) loose.push(`${piece.textContent} apart in: ${row.textContent}`);
  }
  return loose;
}
