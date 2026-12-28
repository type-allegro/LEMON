// Goes the way of a line of `functions.ts` with the keyboard alone, and looks after every key where the
// focus is (docs/desktop.md section 15.4). It takes a page of Playwright and the `view` and knows
// nothing else of the harness, so the coordinator goes the same ways in the real program, whose view
// has no `calls` and no `acts`.
import type { Locator, Page } from "playwright";
import type { View } from "../harness.ts";
import type { End, stepsIn, Thing } from "./line.ts";

type Step = ReturnType<typeof stepsIn>[number];

/** The view of the real window tells neither what the page asked nor what it did. */
export type Walked = Pick<View, "page"> & Partial<Pick<View, "calls" | "acts" | "log">>;

export interface Wrong {
  /** After which key, and on what. */
  at: string;
  what:
    /** The focus is on nothing. */
    | "lost"
    /** On something that is behind a dialog, folded, or not drawn. */
    | "away"
    | "outOfView"
    | "covered"
    /** Nothing is drawn for the focus. */
    | "noRing"
    /** Drawn around the whole list or map although an entry is marked. */
    | "wholeRing"
    /** Something came from a pointer. */
    | "pointer";
  detail: string;
}

/** Where the focus is after a key. */
interface Look {
  /** The same number for the same element. */
  id: number;
  name: string;
  /** In a dialog or a menu, which gives the focus back when it closes. */
  inLayer: boolean;
  /** The next screen is still on its way: there is nothing the focus could be on. */
  isEmpty?: boolean;
  wrong: { what: Wrong["what"]; detail: string } | null;
}

const WAIT = 3_000;
/** A layer that closes gives the focus back a moment later. More is a focus that is lost. */
const MOMENT = 400;

/** What has this role and name. */
export function find(page: Page | Locator, thing: Thing): Locator {
  const { role, name, in: around, ...state } = thing;
  const place = around ? find(page, around) : page;
  return place.getByRole(role, { name, exact: typeof name === "string", ...state });
}

/** Counts what a pointer does, from now on. A click that Enter makes has no button behind it. */
export async function watchPointer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const counter = Object.assign(window, { pointerEvents: [] as string[] });
    for (const type of ["pointerdown", "mousedown", "pointermove", "mousemove", "wheel", "click"])
      window.addEventListener(
        type,
        (event) => {
          if (type !== "click" || (event as MouseEvent).detail > 0)
            counter.pointerEvents.push(type);
        },
        { capture: true, passive: true },
      );
  });
}

/** Hears what the browser copies, from now on. The page may put its own text in. */
const watchCopies = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const kept = Object.assign(window, { copies: [] as string[] });
    window.addEventListener("copy", ({ clipboardData }) =>
      kept.copies.push(clipboardData?.getData("text/plain") ?? ""),
    );
  });

const pointerEvents = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { pointerEvents?: string[] }).pointerEvents ?? []);

/** Two frames: React has drawn what the key did. */
export const drawn = (page: Page): Promise<unknown> =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );

/** Runs in the page: where the focus is, and what is wrong with it. */
function look(): Look {
  const numbers = ((window as unknown as { seen?: WeakMap<Element, number> }).seen ??=
    new WeakMap());
  const counter = window as unknown as { last?: number };
  const idOf = (one: Element) => {
    const known = numbers.get(one);
    if (known !== undefined) return known;
    counter.last = (counter.last ?? 0) + 1;
    numbers.set(one, counter.last);
    return counter.last;
  };
  const focused = document.activeElement;
  if (
    !(focused instanceof HTMLElement || focused instanceof SVGElement) ||
    focused === document.body
  ) {
    const parts = [...document.querySelectorAll("main [data-region]")];
    const isEmpty = !parts.some((one) => one.checkVisibility());
    return { id: 0, name: "body", inLayer: false, isEmpty, wrong: { what: "lost", detail: "" } };
  }

  const marked = document.getElementById(focused.getAttribute("aria-activedescendant") ?? "");
  const entry = marked ?? focused;
  const nameOf = (one: Element) => {
    const said = one.getAttribute("aria-label") ?? one.textContent.trim().replace(/\s+/g, " ");
    return `${one.getAttribute("role") ?? one.tagName.toLowerCase()} "${said.slice(0, 50)}"`;
  };
  const inLayer = focused.closest("[role=dialog], [role=alertdialog], [role=menu]") !== null;
  const seen = (what: Wrong["what"], detail = "") => ({
    id: idOf(entry),
    name: nameOf(entry),
    inLayer,
    wrong: { what, detail },
  });

  const dialogs = [...document.querySelectorAll("[role=dialog], [role=alertdialog]")];
  const top = dialogs.at(-1);
  const layer = "[role=menu], [role=listbox], [data-radix-popper-content-wrapper]";
  if (focused.closest("[inert], [aria-hidden=true]"))
    return seen("away", "taken out of the window");
  if (top && !top.contains(focused) && !focused.closest(layer))
    return seen("away", "behind a dialog");
  if (!entry.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
    // A box or a dot that is drawn by the label around it.
    if (!entry.closest("label")?.checkVisibility()) return seen("away", "not drawn");
  }

  // What is seen of it: cut by the window and by everything around it that scrolls or cuts.
  // A box or a dot is drawn by its label. An entry of the map of the code is a line that is only read,
  // and a frame on the map shows where the keys are.
  const label = entry instanceof HTMLInputElement ? entry.closest("label") : null;
  const isRead = marked !== null && marked.getBoundingClientRect().width <= 1;
  const frame = isRead ? focused.querySelector(".map-cursor") : null;
  const drawnBy = frame || (label && label.getBoundingClientRect().width > 0 && label) || entry;
  const box = drawnBy.getBoundingClientRect();
  const shown = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  const room = { width: innerWidth, height: innerHeight };
  /** Something around it is scrolled to its end. */
  let isEnd = false;
  const cut = (edge: { left: number; top: number; right: number; bottom: number }) => {
    shown.left = Math.max(shown.left, edge.left);
    shown.top = Math.max(shown.top, edge.top);
    shown.right = Math.min(shown.right, edge.right);
    shown.bottom = Math.min(shown.bottom, edge.bottom);
    room.width = Math.min(room.width, edge.right - edge.left);
    room.height = Math.min(room.height, edge.bottom - edge.top);
  };
  cut({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
  for (let at = drawnBy.parentElement; at; at = at.parentElement) {
    const { overflowX, overflowY, position } = getComputedStyle(at);
    if (overflowX !== "visible" || overflowY !== "visible") cut(at.getBoundingClientRect());
    if (at.scrollTop > 0 && at.scrollTop + at.clientHeight > at.scrollHeight - 2) isEnd = true;
    if (position === "fixed") break;
  }
  const width = shown.right - shown.left;
  const height = shown.bottom - shown.top;
  const isShort = (is: number, whole: number, most: number, part = 0.9) =>
    is < part * Math.min(whole, most) - 1;
  // What is longer than its room shares it at the end with what follows, and no key can change that.
  const least = isEnd && box.height > room.height ? 0.5 : 0.9;
  if (isShort(width, box.width, room.width) || isShort(height, box.height, room.height, least)) {
    const part = `${Math.round(width)} × ${Math.round(height)}`;
    return seen("outOfView", `${part} of ${Math.round(box.width)} × ${Math.round(box.height)}`);
  }

  const over = [
    [0.5, 0.5],
    [0.2, 0.5],
    [0.8, 0.5],
  ].flatMap(([x = 0, y = 0]) => {
    const at = document.elementFromPoint(shown.left + width * x, shown.top + height * y);
    const isIt =
      !at ||
      drawnBy.contains(at) ||
      at.contains(drawnBy) ||
      at.closest("label") === drawnBy ||
      (isRead && focused.contains(at));
    return isIt ? [] : [at];
  });
  if (over.length >= 2 && over[0]) return seen("covered", `by ${nameOf(over[0])}`);

  // The ring: how it and what is around it are painted now, and how they are when no rule of the
  // styles knows `:focus-visible`. Nothing is drawn in between, and the focus stays where it is.
  const isDialog = focused.matches("[role=dialog], [role=alertdialog]");
  if (isDialog) return { id: idOf(entry), name: nameOf(entry), inLayer: true, wrong: null };
  if (frame) {
    if (!frame.checkVisibility()) return seen("noRing", "no frame around the marked entry");
    // The map draws the ring of its own over what is on it.
    const isWhole = getComputedStyle(focused, "::after").content !== "none";
    return isWhole
      ? seen("wholeRing", nameOf(focused))
      : { id: idOf(entry), name: nameOf(entry), inLayer, wrong: null };
  }
  const known = window as unknown as { rings?: { sheets: number; rules: CSSStyleRule[] } };
  if (known.rings?.sheets !== document.styleSheets.length) {
    const rules: CSSStyleRule[] = [];
    const gather = (list: CSSRuleList) => {
      for (const rule of list) {
        if (rule instanceof CSSStyleRule && rule.selectorText.includes(":focus-visible"))
          rules.push(rule);
        if ("cssRules" in rule) gather(rule.cssRules as CSSRuleList);
      }
    };
    for (const sheet of document.styleSheets) gather(sheet.cssRules);
    known.rings = { sheets: document.styleSheets.length, rules };
  }
  const paintOf = (one: Element) =>
    [null, "::before", "::after"]
      .map((part) => {
        const style = getComputedStyle(one, part);
        if (part && style.content === "none") return "";
        const { outlineStyle, outlineWidth, outlineColor, boxShadow, borderColor } = style;
        const outline = outlineStyle === "none" ? "" : `${outlineWidth} ${outlineColor}`;
        return [outline, boxShadow, borderColor, style.opacity, style.backgroundColor].join("|");
      })
      .join("#");
  const around: Element[] = [];
  for (let at: Element | null = focused; at && around.length < 6; at = at.parentElement)
    around.push(at);
  const inside = [...(marked ? [marked] : []), ...entry.querySelectorAll("*")].slice(0, 40);
  const now = { around: around.map(paintOf), inside: inside.map(paintOf) };
  const rules = known.rings.rules.map((rule) => ({ rule, was: rule.selectorText }));
  for (const { rule, was } of rules)
    rule.selectorText = was.replaceAll(":focus-visible", ":not(*)");
  const without = { around: around.map(paintOf), inside: inside.map(paintOf) };
  for (const { rule, was } of rules) rule.selectorText = was;
  const isAround = now.around.some((paint, i) => paint !== without.around[i]);
  const isInside = now.inside.some((paint, i) => paint !== without.inside[i]);
  if (!isAround && !isInside)
    return seen("noRing", focused.matches(":focus-visible") ? "" : "the focus is not shown");
  // A text field keeps the ring while its list has a marked row: it is what the person types in.
  if (marked && isAround && !focused.matches("[role=combobox]"))
    return seen("wholeRing", nameOf(focused));
  return { id: idOf(entry), name: nameOf(entry), inLayer, wrong: null };
}

export interface Walk {
  wrong: Wrong[];
  /** Everything the focus was on, in order. */
  seen: string[];
}

export interface Walker extends Walk {
  go: (steps: readonly Step[]) => Promise<void>;
  /** Presses a key and looks where the focus is then. */
  press: (key: string) => Promise<Look>;
  isOn: (thing: Thing) => Promise<boolean>;
  /** What is not there at the end, in words. */
  missing: (ends: readonly End[]) => Promise<string[]>;
}

/** Whether `is` has at least what `wanted` says. */
function has(is: unknown, wanted: unknown): boolean {
  if (typeof wanted !== "object" || wanted === null) return is === wanted;
  if (typeof is !== "object" || is === null) return false;
  if (Array.isArray(wanted) && (!Array.isArray(is) || is.length !== wanted.length)) return false;
  return Object.entries(wanted).every(([key, value]) =>
    has((is as Record<string, unknown>)[key], value),
  );
}

async function until(isSo: () => Promise<boolean>, ms = WAIT): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await isSo()) return true;
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

const said = (thing: Thing): string => {
  const { role, name, in: around, ...state } = thing;
  const words = Object.entries(state).map(([key, value]) => ` ${key}=${value}`);
  return `${role} ${name}${words.join("")}${around ? ` in ${said(around)}` : ""}`;
};

const isTabKey = (key: string) => /^(Shift\+)?Tab$/.test(key);
/** Parts of the window: the focus is on them when it is inside. */
const PARTS: ReadonlySet<string> = new Set(["region", "complementary", "banner", "dialog", "main"]);

/** `ends`: what is compared at the end with how it was when it was first seen. */
export async function walker(view: Walked, ends: readonly End[] = []): Promise<Walker> {
  const { page } = view;
  const wrong: Wrong[] = [];
  const seen: string[] = [];
  const first = new Map<End, string>();
  let last = await page.evaluate(look);
  /** In a window that has just opened nothing has the focus, and a layer gives back just that. */
  let hadFocus = last.wrong?.what !== "lost" && !last.inLayer;
  await watchPointer(page);
  await watchCopies(page);

  const valueOf = async (end: Extract<End, { changed: Thing }>): Promise<string | null> => {
    const found = find(page, end.changed).first();
    if ((await found.count()) === 0) return null;
    return found.evaluate((one, what) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      if (what === "place") return `${Math.round(x)}, ${Math.round(y)}`;
      if (what === "width") return String(Math.round(width));
      if (what === "height") return String(Math.round(height));
      if (what === "scroll") {
        const all = [one, ...one.querySelectorAll("*")];
        for (let at = one.parentElement; at; at = at.parentElement) all.push(at);
        return String(all.reduce((sum, each) => sum + Math.round(each.scrollTop), 0));
      }
      if (what === "value")
        return `${one.getAttribute("aria-valuenow")} ${(one as HTMLInputElement).value ?? ""}`;
      return one.getAttribute("aria-label") ?? one.textContent;
    }, end.what);
  };
  const placeOf = (selector: string) =>
    page.evaluate((selector) => {
      const one = document.querySelector(selector);
      return one && getComputedStyle(one).transform;
    }, selector);
  const remember = async () => {
    for (const end of ends) {
      if (first.has(end) || !("changed" in end || "moved" in end)) continue;
      const value = "changed" in end ? await valueOf(end) : await placeOf(end.moved);
      if (value !== null) first.set(end, value);
    }
  };

  const isOn = async (thing: Thing) =>
    find(page, thing).evaluateAll((all, isPart) => {
      const focused = document.activeElement;
      const marked = focused?.getAttribute("aria-activedescendant");
      const entry = marked ? document.getElementById(marked) : null;
      return all.some(
        (one) => one === focused || one === entry || (isPart && one.contains(focused)),
      );
    }, PARTS.has(thing.role));

  const press = async (key: string): Promise<Look> => {
    await page.keyboard.press(key);
    await drawn(page);
    let now = await page.evaluate(look);
    // After the last control the browser itself has the focus once, and the next Tab begins again.
    const isBrowser = isTabKey(key) && last.wrong?.what !== "lost";
    // Whoever moves the picture itself may move the marked block out of it.
    const isMoved = () => now.wrong?.what === "outOfView" && key.startsWith("Shift+Arrow");
    const isFine = () =>
      !now.wrong || isMoved() || (now.wrong.what === "lost" && (isBrowser || !hadFocus));
    // A screen that is opened for the first time is read then.
    if (now.isEmpty && hadFocus)
      await until(async () => !(now = await page.evaluate(look)).isEmpty, WAIT);
    if (!isFine() || last.inLayer)
      await until(async () => (now = await page.evaluate(look)).wrong === null, MOMENT);
    seen.push(now.name);
    if (now.id !== 0 && !now.inLayer) hadFocus = true;
    if (now.wrong && !isFine())
      wrong.push({ at: `${key} → ${now.name}`, what: now.wrong.what, detail: now.wrong.detail });
    last = now;
    return now;
  };

  const goTo = async ({ to, by }: { to: Thing; by: string }) => {
    const passed = new Set<number>();
    let stood = 0;
    for (let i = 0; i < 400; i += 1) {
      if (await isOn(to)) return;
      const { id, name } = await press(by);
      if (id !== 0 && passed.has(id)) stood += 1;
      passed.add(id);
      // The arrows stand at the end of a list, and Tab went round the whole window.
      if (stood > (isTabKey(by) || by === "F6" ? passed.size : 3))
        throw new Error(
          `${by} does not come to ${said(to)}. It is on ${name} after ${seen.join(", ")}`,
        );
    }
    throw new Error(`${by} does not come to ${said(to)}`);
  };

  const go = async (steps: readonly Step[]) => {
    for (const step of steps) {
      await remember();
      if (typeof step === "string") await press(step);
      else if ("to" in step) await goTo(step);
      else if ("times" in step) for (let i = 0; i < step.times; i += 1) await press(step.key);
      else if ("type" in step) {
        await page.keyboard.type(step.type);
        await drawn(page);
      } else await find(page, step.see).first().waitFor({ timeout: WAIT });
    }
    await remember();
    const events = await pointerEvents(page);
    if (events.length > 0) wrong.push({ at: "the end", what: "pointer", detail: events.join() });
  };

  /** The names of all that was asked, to see what was asked instead. */
  const others = async () => {
    const log = (await view.log?.()) ?? [];
    const names = log.map((one) => (one.kind === "call" ? one.method : one.action.do));
    return `. All: ${[...new Set(names)].join(", ")}`;
  };

  const missing = async (all: readonly End[]) => {
    const gone: string[] = [];
    for (const end of all) {
      if ("call" in end) {
        const { calls } = view;
        if (!calls) continue;
        const isThere = async () => (await calls(end.call)).some((one) => has(one, end.with ?? {}));
        if (!(await until(isThere)))
          gone.push(
            `${end.call}: asked ${JSON.stringify(await calls(end.call)).slice(0, 300)}${await others()}`,
          );
      } else if ("act" in end) {
        const { acts } = view;
        if (!acts) continue;
        const isThere = async () => (await acts(end.act)).some((one) => has(one, end.with ?? {}));
        if (!(await until(isThere)))
          gone.push(`${end.act}: did ${JSON.stringify(await acts(end.act)).slice(0, 300)}`);
      } else if ("copied" in end) {
        const copies = () =>
          page.evaluate(() => (window as unknown as { copies: string[] }).copies);
        if (!(await until(async () => (await copies()).some((one) => end.copied.test(one)))))
          gone.push(`copied ${JSON.stringify(await copies())}`);
      } else if ("see" in end) {
        const found = find(page, end.see).first();
        if (!(await until(() => found.isVisible()))) gone.push(`not there: ${said(end.see)}`);
      } else if ("gone" in end) {
        const found = find(page, end.gone).first();
        if (!(await until(async () => !(await found.isVisible()))))
          gone.push(`still there: ${said(end.gone)}`);
      } else if ("on" in end) {
        if (!(await until(() => isOn(end.on), 1_000)))
          gone.push(`the focus is on ${(await page.evaluate(look)).name}, not on ${said(end.on)}`);
      } else if ("text" in end) {
        const place = end.in ? find(page, end.in).first() : page.locator("body");
        const isThere = async () =>
          (await place.innerText().catch(() => "")).split("\n").some((line) => end.text.test(line));
        if (!(await until(isThere))) gone.push(`no text ${end.text}`);
      } else if ("tip" in end) {
        const tip = page.locator(".ui-tooltip");
        const isThere = async () =>
          (await tip.count()) > 0 && end.tip.test((await tip.first().innerText()).trim());
        if (!(await until(isThere))) gone.push(`no tooltip ${end.tip}`);
      } else if ("moved" in end) {
        if (!(await until(async () => (await placeOf(end.moved)) !== first.get(end))))
          gone.push(`${end.moved} was not moved`);
      } else {
        const isOther = async () => {
          const value = await valueOf(end);
          return value !== null && first.has(end) && value !== first.get(end);
        };
        if (!(await until(isOther)))
          gone.push(`${end.what} of ${said(end.changed)} is still ${first.get(end) ?? "unseen"}`);
      }
    }
    return gone;
  };

  return { wrong, seen, go, press, isOn, missing };
}
