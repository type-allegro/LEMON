// Goes once around a whole window with Tab (docs/desktop.md section 15.4): in the order in which it is
// read, to everything it can come to and back to the beginning, and nothing holds it but an open dialog.
// Only in a field in which a file is edited Tab writes an indent. Such a field has to say so, Shift Tab
// goes on from it around the whole window, Tab goes around from the one after it, and Escape leaves it.
import type { Page } from "playwright";

type Stops = Window & { stops: HTMLElement[] };

/** Runs in the page: gives every stop a number in the order of the page, which is that of the tree. */
function number(): { count: number; isHeld: boolean } {
  const top = [...document.querySelectorAll("[role=dialog], [role=alertdialog], [role=menu]")].at(
    -1,
  );
  /** Radios of one group are one stop. So is what the arrows go through: only one has the number 0. */
  const isStop = (one: HTMLElement) => {
    if (one.tabIndex < 0 || one.matches(":disabled, [data-radix-focus-guard]")) return false;
    if (one.closest("[inert], [aria-hidden=true]")) return false;
    if (!one.checkVisibility({ visibilityProperty: true })) return false;
    if (!(one instanceof HTMLInputElement) || one.type !== "radio" || one.checked) return true;
    const group = [
      ...document.querySelectorAll<HTMLInputElement>(
        `input[type=radio][name="${CSS.escape(one.name)}"]`,
      ),
    ];
    return !group.some((other) => other.checked) && group.find((other) => !other.disabled) === one;
  };
  const stops = [...document.querySelectorAll<HTMLElement>("*")].filter(
    (one) => one instanceof HTMLElement && isStop(one) && (!top || top.contains(one)),
  );
  Object.assign(window, { stops });
  return { count: stops.length, isHeld: top !== undefined };
}

interface Place {
  /** Which stop has the focus. -1: the page itself, -2: something else. */
  at: number;
  name: string;
  isAway: boolean;
  /** What stands in a field of lines. */
  text: string | null;
  /** How such a field says that it is used. */
  told: string | null;
}

/** Runs in the page: where the focus is. */
function where(): Place {
  const one = document.activeElement;
  if (!one || one === document.body)
    return { at: -1, name: "", isAway: false, text: null, told: null };
  const isField = one instanceof HTMLTextAreaElement;
  const at = (window as unknown as Stops).stops.indexOf(one as HTMLElement);
  return {
    at: at === -1 ? -2 : at,
    name: `${one.tagName.toLowerCase()} ${one.ariaLabel ?? one.textContent.trim().slice(0, 40)}`,
    isAway: one.closest("[inert], [aria-hidden=true]") !== null,
    text: isField ? one.value : null,
    told: isField ? one.getAttribute("aria-description") : null,
  };
}

const namesOf = (page: Page, numbers: readonly number[]): Promise<string[]> =>
  page.evaluate(
    (all) =>
      all.map((i) => {
        const one = (window as unknown as Stops).stops[i];
        return one
          ? `${one.tagName.toLowerCase()} ${one.ariaLabel ?? one.textContent.trim().slice(0, 40)}`
          : `${i}`;
      }),
    numbers,
  );

type Key = "Tab" | "Shift+Tab";

interface Round {
  /** What is wrong on the way, in words. */
  wrong: string[];
  /** The field that takes the key for itself. The way ends there. */
  held: Place | null;
  /** To how many stops the key came. */
  seen: number;
}

async function goAround(page: Page, key: Key): Promise<Round> {
  const { count, isHeld } = await page.evaluate(number);
  const passed: Place[] = [];
  let held: Place | null = null;
  let last = await page.evaluate(where);
  for (let i = 0; i < count + 3 && !held; i += 1) {
    await page.keyboard.press(key);
    const now = await page.evaluate(where);
    if (last.text !== null && now.at === last.at && now.text !== last.text) held = now;
    else passed.push(now);
    last = now;
  }
  const isMenu = (await page.getByRole("menu").count()) > 0;
  // A menu has the arrow keys. Tab does not leave it, and Escape does.
  const isWrong = isMenu
    ? ({ isAway }: Place) => isAway
    : ({ isAway, at }: Place) => isAway || at === -2;
  const wrong = passed
    .filter(isWrong)
    .map(({ name }) => `has the focus although it is put away: ${name}`);
  // The browser itself has the focus once between the last and the first.
  const stops = passed.map(({ at }) => at).filter((at) => at >= 0);
  const seen = new Set(stops).size;
  if (isMenu) return { wrong, held, seen };
  if (isHeld && passed.filter(({ at }) => at === -1).length > 1)
    wrong.push("a dialog does not keep Tab");
  // Where it begins is where the browser was last. From there it goes once around.
  const begin = stops[0] ?? 0;
  const step = key === "Tab" ? 1 : count - 1;
  const wanted = Array.from(
    { length: Math.min(count, stops.length) },
    (_, i) => (begin + i * step) % count,
  );
  const [is, should] = [
    await namesOf(page, stops.slice(0, wanted.length)),
    await namesOf(page, wanted),
  ];
  const at = is.findIndex((name, i) => name !== should[i]);
  if (at >= 0) wrong.push(`${key} comes to ${is[at]} and not to ${should[at]}`);
  if (!held && seen !== count) wrong.push(`${key} comes to ${seen} of ${count}`);
  return { wrong, held, seen };
}

/** Every other stop lets Tab go on: from the one after the field it comes around to the field again. */
async function aroundToField(page: Page, field: Place): Promise<string[]> {
  const { count } = await page.evaluate(number);
  const backTo = async (isThere: (one: Place) => boolean) => {
    for (let i = 0; i < count + 3 && !isThere(await page.evaluate(where)); i += 1)
      await page.keyboard.press("Shift+Tab");
  };
  await backTo(({ name }) => name === field.name);
  const { at } = await page.evaluate(where);
  await backTo((one) => one.at === (at + 1) % count);
  const { wrong, held, seen } = await goAround(page, "Tab");
  if (held && seen !== count - 1) wrong.push(`Tab comes to ${seen} of ${count} before the field`);
  return wrong;
}

/** Escape takes the focus out of the field it is in. A question that stands over it is answered first. */
async function leave(page: Page, field: Place): Promise<string[]> {
  const isIn = async () => (await page.evaluate(where)).name === field.name;
  if (!(await isIn())) return [`Tab does not come back to ${field.name}`];
  const layers = () => page.getByRole("dialog").or(page.getByRole("group")).count();
  const before = await layers();
  await page.keyboard.press("Escape");
  if ((await isIn()) && (await layers()) < before) await page.keyboard.press("Escape");
  await page.evaluate(number);
  const { at } = await page.evaluate(where);
  if (await isIn()) return [`Escape does not leave ${field.name}`];
  return at < 0 ? [`Escape in ${field.name} leaves the focus nowhere`] : [];
}

/** What is wrong on the way around, in words. */
export async function aroundWithTab(page: Page): Promise<string[]> {
  const { wrong, held } = await goAround(page, "Tab");
  if (!held) return wrong;
  if (!held.told) wrong.push(`Tab writes in ${held.name}, which does not say so`);
  const back = await goAround(page, "Shift+Tab");
  if (back.held) wrong.push(`Shift+Tab writes in ${held.name}`);
  wrong.push(...back.wrong, ...(await aroundToField(page, held)));
  return [...wrong, ...(await leave(page, held))];
}
