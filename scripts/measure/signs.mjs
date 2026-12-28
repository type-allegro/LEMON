// What on the page says that something arrived. Each sign runs in the page: it is called when the
// waiting begins, so it knows what was there before, and gives the test that says when it changed.
import { lite } from "../../ui/l10n/lite.ts";

/** Longer than anything may take. What did not come by then never came. */
const NEVER_MS = 10_000;

/** Begins to wait for a sign, under a name. */
export const watchFor = (page, name, sign, ...args) =>
  page.evaluate(
    "(name, args) => measure.watch(name, (" + sign + ")(...args), { timeout: " + NEVER_MS + " })",
    ...[name, args],
  );

/** When it came, in the time of this computer. Infinity when it never did. */
export async function cameAt(page, name) {
  const at = await page.evaluate(
    (name) =>
      measure.found[name].then(
        ({ at }) => at,
        () => null,
      ),
    name,
  );
  return at ?? Infinity;
}

const [reads, edits, checks, runs] = ["read", "edit", "check", "run"].map(
  (does) => lite["lite.does." + does][0],
);
/** The words of Lite for what an agent does now. */
export const DOES = { reads, edits, checks, runs };

/** Lite says these words of the task on which the agent works. */
export const says = (words) => {
  const has = () =>
    [...document.querySelectorAll(".lite-now")].some((one) => one.innerText === words);
  const before = has();
  return () => !before && has();
};
/** Lite has a task of this name. */
export const hasTask = (name) => () =>
  [...document.querySelectorAll(".lite-block .lite-name")].some((one) => one.textContent === name);
/** Lite says that the task of this name is over. */
export const isOver = (name) => () =>
  [...document.querySelectorAll(".lite-block.lite-done .lite-name")].some(
    (one) => one.textContent === name,
  );
/** Lite shows the step of the plan as `doing` or `done`. */
export const stepIs = (step, look) => () =>
  !!document.querySelector('.lite-block[data-block="' + step + '"].lite-' + look);

/** The timeline has an event that was not there. */
export const hasEvent = () => {
  const newest = () => {
    let last = { id: 0, count: 0 };
    for (const { dataset } of document.querySelectorAll(".timeline-tick"))
      if (Number(dataset.event) > last.id)
        last = { id: Number(dataset.event), count: Number(dataset.count) };
    return last;
  };
  const before = newest();
  return () => {
    const { id, count } = newest();
    return id > before.id || (id === before.id && count > before.count);
  };
};
/** The clip of the command that ran has an end. */
export const hasEnd = () => {
  const open = () =>
    [...document.querySelectorAll(".timeline-clip")].filter(
      ({ style }) => style.getPropertyValue("--timeline-to") === "",
    ).length;
  const before = open();
  return () => open() < before;
};
/** The tree marks the file as new or changed. */
export const inTree = (path) => () =>
  !!document.querySelector('.tree-row[data-file="' + path + '"] .tree-letter');
/** The map marks the file as new or changed. */
export const onMap = (path) => () =>
  !!document.querySelector('.map-world [data-path="' + path + '"] .map-letter[data-status]');
