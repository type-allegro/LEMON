// Goes once around a whole window with Tab (docs/desktop.md section 15.4): in the order in which it is
// read, to everything it can come to and back to the beginning, and nothing holds it but an open dialog.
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

/** Runs in the page: which stop has the focus. -1: the page itself, -2: something else. */
function where(): { at: number; name: string; isAway: boolean } {
  const one = document.activeElement;
  if (!one || one === document.body) return { at: -1, name: "", isAway: false };
  const at = (window as unknown as Stops).stops.indexOf(one as HTMLElement);
  return {
    at: at === -1 ? -2 : at,
    name: `${one.tagName.toLowerCase()} ${one.ariaLabel ?? one.textContent.trim().slice(0, 40)}`,
    isAway: one.closest("[inert], [aria-hidden=true]") !== null,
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

/** What is wrong on the way around, in words. */
export async function aroundWithTab(page: Page): Promise<string[]> {
  const { count, isHeld } = await page.evaluate(number);
  const passed: ReturnType<typeof where>[] = [];
  for (let i = 0; i < count + 3; i += 1) {
    await page.keyboard.press("Tab");
    passed.push(await page.evaluate(where));
  }
  const isMenu = (await page.getByRole("menu").count()) > 0;
  // A menu has the arrow keys. Tab does not leave it, and Escape does.
  const isWrong = isMenu
    ? ({ isAway }: (typeof passed)[number]) => isAway
    : ({ isAway, at }: (typeof passed)[number]) => isAway || at === -2;
  const wrong = passed
    .filter(isWrong)
    .map(({ name }) => `has the focus although it is put away: ${name}`);
  if (isMenu) return wrong;
  // The browser itself has the focus once between the last and the first.
  const stops = passed.map(({ at }) => at).filter((at) => at >= 0);
  if (isHeld && passed.filter(({ at }) => at === -1).length > 1)
    wrong.push("a dialog does not keep Tab");
  // Where it begins is where the browser was last. From there it goes once around.
  const begin = stops[0] ?? 0;
  const wanted = Array.from(
    { length: Math.min(count, stops.length) },
    (_, i) => (begin + i) % count,
  );
  const [is, should] = [
    await namesOf(page, stops.slice(0, wanted.length)),
    await namesOf(page, wanted),
  ];
  const at = is.findIndex((name, i) => name !== should[i]);
  if (at >= 0) wrong.push(`Tab comes to ${is[at]} and not to ${should[at]}`);
  if (new Set(stops).size !== count) wrong.push(`Tab comes to ${new Set(stops).size} of ${count}`);
  return wrong;
}
