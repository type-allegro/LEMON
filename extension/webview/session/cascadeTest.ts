// The cascade of a stylesheet for one element at one window width, for the webview tests: jsdom
// matches selectors but lays nothing out and does not apply media queries, so a test that asks
// "which rule wins here" reads the file's rules itself. Each rule that matches the element (at top
// level, or inside a `max-width` / `min-width` media block that holds at the width) is ranked by
// importance, specificity (the most specific of its selectors that match) and order, as CSS does.
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Specificity = [number, number, number];

/** The selectors of a list at its top level: commas inside `:is()`, `:not()`, `[…]` are kept. */
export function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out.filter(Boolean);
}

function larger(a: Specificity, b: Specificity): Specificity {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]! ? a : b;
  return a;
}

/**
 * The specificity of one selector (Selectors level 4): `:is()`, `:not()` and `:has()` count as their
 * most specific argument, `:where()` as nothing, `::before` as a type.
 */
export function specificity(selector: string): Specificity {
  const total: Specificity = [0, 0, 0];
  let i = 0;
  const add = (part: Specificity) => {
    total[0] += part[0];
    total[1] += part[1];
    total[2] += part[2];
  };
  while (i < selector.length) {
    const c = selector[i]!;
    if (c === "#") {
      total[0]++;
      i++;
      while (i < selector.length && /[\w-]/.test(selector[i]!)) i++;
    } else if (c === ".") {
      total[1]++;
      i++;
      while (i < selector.length && /[\w-]/.test(selector[i]!)) i++;
    } else if (c === "[") {
      total[1]++;
      while (i < selector.length && selector[i] !== "]") i++;
      i++;
    } else if (c === ":") {
      const element = selector[i + 1] === ":";
      i += element ? 2 : 1;
      const nameStart = i;
      while (i < selector.length && /[\w-]/.test(selector[i]!)) i++;
      const name = selector.slice(nameStart, i);
      let argument: string | null = null;
      if (selector[i] === "(") {
        let depth = 1;
        const argStart = i + 1;
        i++;
        while (i < selector.length && depth > 0) {
          if (selector[i] === "(") depth++;
          else if (selector[i] === ")") depth--;
          i++;
        }
        argument = selector.slice(argStart, i - 1);
      }
      if (element) total[2]++;
      else if (name === "where") continue;
      else if ((name === "is" || name === "not" || name === "has") && argument !== null)
        add(splitSelectors(argument).map(specificity).reduce(larger, [0, 0, 0]));
      else total[1]++;
    } else if (/[a-zA-Z]/.test(c)) {
      total[2]++;
      while (i < selector.length && /[\w-]/.test(selector[i]!)) i++;
    } else i++;
  }
  return total;
}

/** Whether a media query of the stylesheets holds at `width`: only width queries are read. */
function holds(media: string, width: number): boolean {
  const parts = media.split(/\band\b/).map((part) => part.trim());
  return parts.every((part) => {
    const max = /^\(max-width:\s*(\d+(?:\.\d+)?)px\)$/.exec(part);
    if (max) return width <= Number(max[1]);
    const min = /^\(min-width:\s*(\d+(?:\.\d+)?)px\)$/.exec(part);
    if (min) return width >= Number(min[1]);
    return false;
  });
}

/** The stylesheets of the session window, in the order the bundle loads them. */
export function sheet(...paths: string[]): CSSStyleSheet {
  const style = document.createElement("style");
  style.textContent = paths
    .map((path) => readFileSync(join(process.cwd(), path), "utf8"))
    .join("\n");
  document.head.append(style);
  const result = style.sheet!;
  style.remove();
  return result;
}

/** The declarations that apply to `element` for `property` at `width`, the winner last. */
export function cascade(
  styles: CSSStyleSheet,
  element: Element,
  property: string,
  width: number,
): { value: string; selector: string; specificity: Specificity }[] {
  const found: {
    value: string;
    selector: string;
    specificity: Specificity;
    important: boolean;
    order: number;
  }[] = [];
  let order = 0;
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      order++;
      if (rule instanceof CSSMediaRule) {
        if (holds(rule.media.mediaText, width)) visit(rule.cssRules);
        continue;
      }
      if (!(rule instanceof CSSStyleRule)) continue;
      const value = rule.style.getPropertyValue(property);
      if (!value) continue;
      const matching = splitSelectors(rule.selectorText).filter((selector) => {
        try {
          return element.matches(selector);
        } catch {
          return false;
        }
      });
      if (matching.length === 0) continue;
      const best = matching
        .map((selector) => ({ selector, specificity: specificity(selector) }))
        .reduce((a, b) => (larger(a.specificity, b.specificity) === b.specificity ? b : a));
      found.push({
        value: value.trim(),
        ...best,
        important: rule.style.getPropertyPriority(property) === "important",
        order,
      });
    }
  };
  visit(styles.cssRules);
  found.sort((a, b) => {
    if (a.important !== b.important) return a.important ? 1 : -1;
    for (let i = 0; i < 3; i++)
      if (a.specificity[i] !== b.specificity[i]) return a.specificity[i]! - b.specificity[i]!;
    return a.order - b.order;
  });
  return found.map(({ value, selector, specificity: s }) => ({ value, selector, specificity: s }));
}

/** The value of `property` that wins for `element` at `width`, or null when no rule sets it. */
export function winner(
  styles: CSSStyleSheet,
  element: Element,
  property: string,
  width: number,
): string | null {
  const all = cascade(styles, element, property, width);
  return all.length ? all[all.length - 1]!.value : null;
}
