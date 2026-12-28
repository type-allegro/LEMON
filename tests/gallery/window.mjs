// Runs the program in the states of the drafts: as few starts as is safe, and between two states
// everything as at a start (docs/desktop.md chapters 10, 13 and 14).
import { join } from "node:path";
import { act, dispose, hostIs, launch, makeBox } from "../e2e/app.mjs";
import { sizeOf } from "../ui/harness.ts";
import { measure, measureControls } from "../ui/measure.ts";
import { connectAgents, needs, putAgents } from "./agents.mjs";
import { dayOf, hostOf } from "./host.mjs";
import { letGo, resize, settled, viewOf, wholePicture } from "./view.mjs";

/** Where a person's data folder is, so that the window names it as the drafts do. */
export const DATA = join("home", ".local", "share", "lemonade");
const LOCALE = { en: "C.UTF-8", ko: "ko_KR.UTF-8" };
/** The width of the narrow drafts. A window has one column below 760 (sections 11.8 and 12.1). */
const NARROW = { width: 480, height: 900 };
/** What cannot be pressed, and what is dimmed because it is over or not the subject (15.2). */
const QUIET = [
  ":disabled, .ui-choice:has(:disabled)",
  ".lite-dropped *, .lite-reason-went *",
  "[data-dim] *, [data-ghost] *, .map-line *",
].join(", ");

/**
 * What the played host is where the window has none to work with: one of another contract is newer, or
 * older and at work; an older one does not end (3.3); and where no version is told none starts (14.1).
 */
function hostThat({ state, reason, version, why } = {}) {
  if (state !== "failed") return {};
  if (version === undefined) return { why };
  if (reason === "newerHost") return { version, app: 2 };
  return why ? { version, stays: true } : { version, app: 0, stays: false };
}

/** Makes the page ready for pictures, and gathers what goes wrong in it. */
export async function prepare(page) {
  const problems = [];
  page.setDefaultTimeout(10_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  return problems;
}

/** What a program is started with. States that need the same share one. */
export function startOf(shot, language) {
  const { sample } = dayOf(shot, language, "light");
  return JSON.stringify([
    language,
    sample.settings.setup,
    needs(sample.agents),
    hostThat(shot.open?.host),
  ]);
}

/** Starts the program for `shot` with the day it shows. */
export async function start(shot, { language, version }) {
  const day = dayOf(shot, language, "light");
  const { sample } = day;
  const box = makeBox({ dataName: DATA, settings: { setup: sample.settings.setup } });
  const host = hostOf(box.root, version);
  const other = hostThat(shot.open?.host);
  host.tell(shot.address ?? shot.draft, language, day, other);
  try {
    const fits = Object.keys(other).length === 0;
    const words = { LANGUAGE: language, LANG: LOCALE[language], LC_ALL: LOCALE[language] };
    const running = await launch(box, {
      ready: fits,
      env: { ...words, ...putAgents(box, sample.agents) },
    });
    const { page } = running;
    const problems = await prepare(page);
    if (!fits) await hostIs(page, "failed");
    await connectAgents(page, box, sample.agents);
    const close = async () => {
      await running.close();
      await dispose(box);
    };
    return { ...running, host, language, problems, close };
  } catch (error) {
    await dispose(box);
    throw error;
  }
}

/** Brings the window that runs to the state of `shot`. Resolves what was done, and the view. */
export async function bring(running, shot, theme) {
  const { page, host, language, problems } = running;
  problems.length = 0;
  const day = dayOf(shot, language, theme);
  await letGo(page);
  host.tell(shot.address ?? shot.draft, language, day, hostThat(shot.open?.host));
  await change(page, { ...day.sample.settings, zoom: 1 });
  await resize(running, shot.size ?? sizeOf(shot.draft));
  await page.evaluate(() => localStorage.clear());
  await page.clock.setFixedTime(day.sample.now);
  await page.reload();
  await hostIs(page, shot.open?.host?.state ?? "ready");
  await page.locator(".app-screen > *").first().waitFor({ state: "attached" });
  // The lines of the table read the day of their page here. The product does not know it.
  await page.evaluate((sample) => void (window.harness = { sample }), {
    now: day.sample.now,
    state: day.sample.state,
    agents: day.sample.agents,
  });
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  const view = viewOf(running, host, { language });
  await shot.before?.(view);
  await settled(page);
  return view;
}

const change = async (page, settings) => {
  const reply = await act(page, { do: "settings", change: settings });
  if (!reply.ok) throw new Error(reply.error.message);
};

/** Runs in the page: marks what a person can use now. Behind a menu or a dialog nothing can be. */
function markTop() {
  for (const one of document.querySelectorAll("[data-measured]")) delete one.dataset.measured;
  const over = "[role=menu], [role=listbox], [role=dialog], [role=alertdialog]";
  const open = [...document.querySelectorAll(over)].filter(
    (one) => one.checkVisibility({ visibilityProperty: true }) && !one.closest("[inert]"),
  );
  // A list of the page itself is no layer: what lies over the page is a child of the body.
  const top = open.findLast((one) => {
    const { position } = getComputedStyle(one.closest("body > *"));
    return position === "fixed" || position === "absolute" || one.closest("dialog");
  });
  (top ?? document.body).dataset.measured = "";
}

/** What cannot be read or told apart in the window as it stands (section 15.3). */
export async function measured(page, lab, { picture } = {}) {
  await page.evaluate(markTop);
  return measure(page, { within: "[data-measured]", lab, picture, quiet: QUIET });
}

/**
 * What cannot be reached with the keyboard or has no name there (section 15.4), and what is wrong only
 * after the focus went through the page and its lists moved.
 */
async function measuredControls(page, lab) {
  await page.evaluate(markTop);
  const found = await measureControls(page, { within: "[data-measured]", lab });
  // A hint covers on purpose what it lies over.
  if (await page.getByRole("tooltip").first().isVisible()) await page.keyboard.press("Escape");
  return [...found, ...(await measured(page, lab))];
}

/** What stands behind a tab in a window of one column (section 12.1). */
const BEHIND = { "pro-menu": "#pro-tab-map" };
/** The branch is not in the title bar of a narrow window (section 12.1), and so its menu neither. */
const WIDE_ONLY = ["pro-branch"];

/**
 * The state that is shown in a narrow window, and with an interface of 200%. A menu closes when its
 * window changes and is opened again, everything else stays as it was.
 */
async function otherSizes(running, shot, view, { language, themes, looks, lab }, take) {
  const { page, problems } = running;
  const own = shot.size ?? sizeOf(shot.draft);
  const menu = page.getByRole("menu").first();
  const hasMenu = await menu.isVisible();
  const shown = async (size, theme, picture) => {
    if (hasMenu && !(await menu.isVisible())) {
      if (BEHIND[shot.name]) await page.locator(BEHIND[shot.name]).click();
      await shot.before(view);
    }
    const png = await settled(page, undefined, picture);
    const found = await measured(page, lab, { picture });
    take({ language, theme, size, png, found, problems: problems.splice(0) });
  };
  if (own.width <= NARROW.width || WIDE_ONLY.includes(shot.name)) return;
  await resize(running, NARROW);
  for (const theme of themes) {
    await change(page, looks(theme));
    await shown("narrow", theme);
  }
  const [theme] = themes;
  await change(page, { ...looks(theme), zoom: 2 });
  await resize(running, own, 2);
  await shown("large", theme, () => wholePicture(page));
  await change(page, { zoom: 1 });
  await resize(running, own);
}

/**
 * The states of the drafts, `shots` of tests/ui/table.ts. `take` gets each picture as it is made,
 * `failed` what could not be reached; the next state has a program of its own then. `lab`: the browser
 * that counts pixels, `sizes`: whether every state is also shown narrow and large.
 */
export async function takePlayed(
  { shots, languages, themes, version, lab, sizes = true, controls = false },
  take,
  failed,
) {
  for (const language of languages) {
    for (const group of Map.groupBy(shots, (shot) => startOf(shot, language)).values()) {
      let running = null;
      const end = async () => {
        await running?.close();
        running = null;
      };
      for (const shot of group) {
        const { name } = shot;
        try {
          running ??= await start(shot, { language, version });
          const looks = (theme) => dayOf(shot, language, theme).sample.settings;
          // The controls have the state for themselves: their measure moves the focus and what scrolls.
          let ofControls = [];
          if (controls) {
            const { page } = running;
            const view = await bring(running, shot, themes[0]);
            await change(page, looks(themes[0]));
            await settled(page);
            ofControls = await measuredControls(page, lab);
            if (view.isSpent) await end();
            running ??= await start(shot, { language, version });
          }
          const { page, problems } = running;
          const view = await bring(running, shot, themes[0]);
          for (const theme of themes) {
            await change(page, looks(theme));
            const png = await settled(page);
            const found = [...(await measured(page, lab)), ...ofControls.splice(0)];
            const { steps } = view;
            take({ name, language, theme, png, steps, found, problems: problems.splice(0) });
          }
          if (sizes)
            await otherSizes(running, shot, view, { language, themes, looks, lab }, (picture) =>
              take({ name, ...picture }),
            );
          if (view.isSpent) await end();
        } catch (error) {
          const png = await running?.page.screenshot().catch(() => null);
          failed({ name, language, message: error.message, png });
          await end();
        }
      }
      await end();
    }
  }
}
