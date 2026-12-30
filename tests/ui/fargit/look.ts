// How the parts for the folder of a paired computer look where they stand (docs/canvas-timeline.md section
// 15.4): every place in every state a person meets there. The test of the looks measures them
// (look.test.mjs) and the script draws them (mounted.mjs).
import type { Computer } from "../../../shared/bridge.ts";
import type { Look } from "../git/look.ts";
import { AFTER, ahead, refusing, says, settled, type Options } from "../git/places.ts";
import { pieceOf, REFUSED } from "../git/states.ts";
import type { Harness, View } from "../harness.ts";
import type { FarSample } from "../sample.ts";
import {
  approveThere,
  gitThere,
  listThere,
  openChangesWith,
  openChecksWith,
  PAUSE,
  REFUSED_HOOK,
  unpushed,
} from "./places.ts";
import { answerThere, folder, goesAway, having, LONG, NAS, THERE } from "./there.ts";

interface Mounted {
  /** What is measured: the card, the bar, the tab or the part of the settings around the parts. */
  within: string;
  open: (harness: Harness, look: Look) => Promise<View>;
}
type Act = (view: View) => Promise<unknown>;

/** The parts that name a computer. */
export const FAR = ".git:has(> .git-where, > .git-label > .where)";
const SIDE = ".tl-detail-side";
const PUSH = `${FAR}[data-git="push"]`;
const LIST = `${FAR}[data-git="branches"]`;
const press = (view: View, selector: string) => view.page.locator(selector).first().click();
const shown = (view: View, selector: string) => view.page.locator(selector).first().waitFor();
const away =
  (computer: Computer, before?: Act): Act =>
  async (view) => {
    await before?.(view);
    await settled(view);
    await goesAway(view, computer);
    await shown(view, `${FAR}[data-away]`);
  };

const PLACES: Record<string, Mounted> = {};

// ---- after an approval --------------------------------------------------------------------------

const commit: Act = async (view) => {
  await answerThere(view, NAS, gitThere(unpushed(1)));
  await press(view, `${FAR} .git-end`);
  await shown(view, `${FAR} .git-made`);
};
const refuse: Act = async (view) => {
  await press(view, `${FAR} .git-end`);
  await shown(view, `${FAR} .git-refused`);
};
const approvals: Record<string, { computer?: Computer; there?: FarSample["answers"]; act?: Act }> =
  {
    files: {},
    long: { computer: LONG },
    committed: { act: commit },
    refused: { there: { "git.commit": REFUSED_HOOK }, act: refuse },
    away: { act: away(NAS) },
    "away-long": { computer: LONG, act: away(LONG) },
  };
for (const name of ["canvas", "timeline"] as const)
  for (const [state, { act, ...options }] of Object.entries(approvals))
    PLACES[`${name}-${state}`] = {
      within: AFTER[name],
      async open(harness, look) {
        const { view, tell } = await approveThere(harness, name, { ...options, ...look });
        await tell();
        await shown(view, FAR);
        await act?.(view);
        return view;
      },
    };

// ---- the changes --------------------------------------------------------------------------------

const both = (state: string): FarSample["answers"] => ({
  ...listThere(state),
  "git.status": gitThere(unpushed(2))["git.status"]!,
});
const openRow: Act = async (view) => {
  await press(view, `${LIST} .git-row > button`);
  await shown(view, `${LIST} .git-preview .git-rows`);
};
const ask: Act = async (view) => {
  await press(view, `${PUSH} .git-long`);
  await shown(view, `${PUSH} .git-ask`);
};
const clash: Act = async (view) => {
  await press(view, `${PUSH} .kit-btn`);
  await shown(view, `${PUSH} .git-clash`);
  // The pointer is over a name now that has a tip.
  await view.page.mouse.move(0, 0);
};
/** Git cannot merge what the remote has with the branch there. */
const CLASH: FarSample["answers"] = {
  ...gitThere(unpushed(2, 3)),
  "git.pull": refusing(REFUSED.conflicts),
  "branch.preview": { result: pieceOf("pull-conflict", "en").place.previews["origin/main"]![0] },
};

const changes: Record<string, { there: () => FarSample[]; act?: Act; options?: Options }> = {
  nothing: { there: () => [having(NAS, gitThere())] },
  push: { there: () => [having(NAS, gitThere(unpushed(2)))], options: { answers: says(ahead(1)) } },
  asked: { there: () => [having(NAS, gitThere(unpushed(2)))], act: ask },
  behind: { there: () => [having(NAS, gitThere(unpushed(2, 3)))] },
  denied: {
    there: () => [having(NAS, { ...gitThere(unpushed(2)), "git.push": refusing(REFUSED.denied) })],
    async act(view) {
      await ask(view);
      await view.page.waitForTimeout(PAUSE);
      await press(view, `${PUSH} .git-ask .kit-btn`);
      await shown(view, `${PUSH} .git-refused`);
    },
  },
  conflict: { there: () => [having(NAS, CLASH)], act: clash },
  branches: { there: () => [having(NAS, both("branches-many"))] },
  preview: { there: () => [having(NAS, both("preview"))], act: openRow },
  "preview-conflict": { there: () => [having(NAS, both("preview-conflict"))], act: openRow },
  two: { there: () => [having(NAS, both("branches")), having(LONG, both("branches"))] },
  folders: {
    there: () => {
      const projects = [folder(THERE, { above: "work" }), folder("p-old", { above: "old" })];
      return [having(NAS, gitThere(unpushed(2)), { projects })];
    },
  },
  away: { there: () => [having(NAS, both("preview"))], act: away(NAS, openRow) },
  "away-long": {
    there: () => [having(LONG, both("branches-many"))],
    act: away(LONG),
  },
  day: {
    there: () => [having(NAS, both("branches"))],
    options: { answers: { "app.changes": { result: { sets: [], files: [] } }, ...says(ahead(2)) } },
  },
};
for (const [state, { there, act, options }] of Object.entries(changes))
  PLACES[`changes-${state}`] = {
    within: state === "day" ? ".tl-nothing" : SIDE,
    async open(harness, look) {
      const view = await openChangesWith(harness, there(), { ...options, ...look });
      if (state !== "nothing") await shown(view, FAR);
      await act?.(view);
      return view;
    },
  };

// ---- the settings -------------------------------------------------------------------------------

const CHECKS = ".settings-page section:has(.git-checks)";
const saved = { set: "npm run lint && npm test", found: null };
const has = (one: Computer): FarSample =>
  having(
    one,
    { "app.checks": refusing(REFUSED.command) },
    { projects: [folder(THERE, { checks: saved })] },
  );
const type: Act = async (view) => {
  await view.page.locator(`${FAR} input`).first().fill("npm run lint; npm test");
  await view.page.keyboard.press("Enter");
  await shown(view, `${FAR} [role=alert]`);
};
const settings: Record<string, { there: () => FarSample[]; act?: Act }> = {
  connected: { there: () => [has(NAS), has(LONG)] },
  refused: { there: () => [has(NAS)], act: type },
  away: { there: () => [has(NAS), has(LONG)], act: away(LONG) },
};
for (const mode of ["lite", "pro"] as const)
  for (const [state, { there, act }] of Object.entries(settings))
    PLACES[`checks-${mode}-${state}`] = {
      within: CHECKS,
      async open(harness, look) {
        const view = await openChecksWith(harness, mode, there(), look);
        await act?.(view);
        return view;
      },
    };

export const NAMES = Object.keys(PLACES);
export const withinOf = (place: string): string => PLACES[place]!.within;
export async function openPlace(harness: Harness, place: string, look: Look): Promise<View> {
  const view = await PLACES[place]!.open(harness, look);
  await settled(view);
  return view;
}
