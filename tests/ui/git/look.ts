// How the parts of git look where they stand: every place, in every state a person meets there, in both
// languages and both themes, at the width of a large window and of the smallest one. The test of the
// looks measures them (look.test.mjs) and the script draws them (mounted.mjs).
import type { Harness, Size, Theme, View } from "../harness.ts";
import type { Language } from "../sample.ts";
import {
  ahead,
  AFTER,
  approve,
  FOLDER,
  lookAt,
  MADE,
  NO_REMOTE,
  openChanges,
  openChecks,
  openTask,
  PAUSE,
  READY,
  refusing,
  says,
  SCREENS,
  settled,
  type Named,
  type Options,
} from "./places.ts";
import { time } from "../story/engine.ts";
import { act as actInList, LIST, openBranches } from "./branch-places.ts";
import { pieceOf, REFUSED } from "./states.ts";

export interface Look {
  language: Language;
  theme: Theme;
  size: Size;
}
interface Mounted {
  /** What is measured: the card, the bar, the tab or the window around the parts. */
  within: string;
  open: (harness: Harness, look: Look) => Promise<View>;
}

type Act = (view: View, place: string) => Promise<unknown>;
/** The answers of the host, and what a person presses then. */
interface State extends Options {
  act?: Act;
}

const press = (view: View, selector: string) => view.page.locator(selector).first().click();
const commit: Act = async (view, place) => {
  await press(view, `${place} .git-end`);
  await view.page.locator(`${place} .git-made, ${place} .git-refused`).first().waitFor();
};
const ask: Act = async (view, place) => {
  await press(view, `${place} .git-long`);
  await view.page.locator(`${place} .git-ask`).waitFor();
};
const push: Act = async (view, place) => {
  await ask(view, place);
  await view.page.waitForTimeout(PAUSE);
  await press(view, `${place} .git-ask .kit-btn`);
  await view.page.locator(`${place} :is(.git-said, .git-refused)`).first().waitFor();
};
const after =
  (...acts: Act[]): Act =>
  async (view, place) => {
    for (const act of acts) await act(view, place);
  };

/** The remote has commits that are not here. */
const BEHIND = { target: { ...ahead(2).target!, behind: 3 } };
const conflict = pieceOf("pull-conflict", "en").place;
const clash: Act = async (view, place) => {
  await press(view, `${place} .git-push .kit-btn`);
  await view.page.locator(`${place} .git-clash li`).nth(2).waitFor();
  // The pointer is over a name now that has a tip.
  await view.page.mouse.move(0, 0);
};
/** The commits come in, and the push goes out once the answer of git is another one. */
const pull: Act = async (view, place) => {
  await press(view, `${place} .git-push .kit-btn`);
  await view.page.locator(`${place} .git-said`).first().waitFor();
  await view.answer("git.status", says(ahead(0))["git.status"]!);
  await view.page.locator(`${place} .git-said`).nth(1).waitFor();
};

const STATES: Record<string, State> = {
  nothing: { answers: says({}) },
  unpushed: { answers: says(ahead(2)) },
  files: {},
  unfolded: { act: (view, place) => press(view, `${place} .git-count`) },
  committed: { act: commit },
  asked: { act: after(commit, ask) },
  pushed: { act: after(commit, push) },
  "commit-refused": { answers: { "git.commit": refusing(REFUSED.hook) }, act: commit },
  "push-refused": {
    answers: { "git.push": refusing(REFUSED.denied) },
    act: after(commit, push),
  },
  behind: { answers: says(BEHIND) },
  "behind-nobody": { answers: says({ ...BEHIND, name: null, email: null }) },
  pulled: {
    answers: {
      ...says(BEHIND),
      "git.pull": {
        result: {
          ...{ branch: "origin/main", into: "main", how: "merge", commit: "m", commits: 3 },
          ...{ files: [], moreFiles: 0 },
        },
      },
      "git.push": { result: { remote: "origin", branch: "main", commits: 3 } },
    },
    act: pull,
  },
  conflict: {
    answers: {
      ...says(BEHIND),
      "git.pull": refusing(REFUSED.conflicts),
      "branch.preview": { result: conflict.previews["origin/main"]![0] },
    },
    act: clash,
  },
  choose: { answers: says(pieceOf("choose", "en").place.status) },
  nowhere: {
    answers: says({ ...NO_REMOTE, files: [{ path: "README.md", status: "modified" }] }),
  },
};

const FIVE: Named[] = [
  { name: "expense-cli", checks: { set: null, found: "npm test" } },
  { name: "shop-web", above: "work", checks: { set: "npm run lint && npm test", found: null } },
  { name: "shop-web", above: "old" },
  { name: "notes-api" },
  { name: "bench" },
];

/** What stands right of the code of a set: its undo and its commit. */
const SIDE = ".tl-detail-side";
const PLACES: Record<string, Mounted> = {};
for (const [state, { act, ...options }] of Object.entries(STATES)) {
  for (const name of ["canvas", "timeline"] as const)
    PLACES[`${name}-${state}`] = {
      within: AFTER[name],
      async open(harness, look) {
        const { view } = await approve(harness, SCREENS[name], { ...options, ...look });
        await act?.(view, AFTER[name]);
        return view;
      },
    };
  PLACES[`changes-${state}`] = {
    within: SIDE,
    async open(harness, look) {
      const view = await openChanges(harness, { ...options, ...look });
      await act?.(view, ".tl-git");
      return view;
    },
  };
}
/** The states of the list and of a preview that a person meets in the changes. */
for (const state of [
  ...["branches-none", "branches-many", "branches-more", "preview-off", "branches-no-remote"],
  ...["branches-fetching", "branches-fetched-nothing", "branches-fetch-refused"],
  ...["preview", "preview-merge", "preview-long", "preview-nobody", "preview-changed"],
  ...["preview-busy", "preview-agent", "preview-applied", "preview-merged", "preview-refused"],
  "preview-conflict",
])
  PLACES[`list-${state}`] = {
    within: LIST,
    async open(harness, look) {
      const view = await openBranches(harness, state, look);
      await actInList(view, state);
      return view;
    },
  };
for (const name of ["canvas", "timeline"] as const)
  PLACES[`${name}-part`] = {
    within: AFTER[name],
    open: async (harness, look) =>
      (await approve(harness, SCREENS[name], { files: (all) => all.slice(0, 2), ...look })).view,
  };
PLACES["changes-earlier"] = {
  within: SIDE,
  async open(harness, look) {
    const view = await openChanges(harness, look);
    await lookAt(view, time(36));
    return view;
  },
};
PLACES["changes-none"] = {
  within: ".tl-nothing",
  open: (harness, look) =>
    openChanges(harness, {
      ...look,
      answers: { "app.changes": { result: { sets: [], files: [] } }, ...says(ahead(2)) },
    }),
};
for (const mode of ["lite", "pro"] as const) {
  const make: Act = (view) => press(view, ".start-task .git-buttons .kit-btn");
  const task: Record<string, State> = {
    "": {},
    "-nobody": { answers: { "git.look": { result: { ...FOLDER, name: null, email: null } } } },
    "-refused": { answers: { "git.init": refusing(REFUSED.initFailed) }, act: make },
    "-made": {
      answers: { "git.init": MADE },
      async act(view, place) {
        await view.answer(READY, { result: { ready: true } });
        await make(view, place);
        await view.page.locator(".start-task .git-said").waitFor();
      },
    },
  };
  for (const [state, { act, ...options }] of Object.entries(task))
    PLACES[`task-${mode}${state}`] = {
      within: ".start-task",
      async open(harness, look) {
        const view = await openTask(harness, mode, { ...options, ...look });
        await view.page.keyboard.type("Sort the list by date");
        await act?.(view, ".start-task");
        return view;
      },
    };
  PLACES[`settings-${mode}`] = {
    within: ".app-settings",
    open: (harness, look) => openChecks(harness, mode, FIVE, look),
  };
  PLACES[`settings-${mode}-refused`] = {
    within: ".app-settings",
    async open(harness, look) {
      const answers = { "app.checks": refusing(REFUSED.command) };
      const view = await openChecks(harness, mode, FIVE.slice(0, 1), { answers, ...look });
      const field = view.page.locator(".git-checks input");
      await field.fill("npm test");
      await field.press("Enter");
      await view.page.locator(".git-checks [role=alert]").waitFor();
      return view;
    },
  };
}

/** Opens a place in a state, and waits until it stands. */
export async function openPlace(harness: Harness, name: string, look: Look): Promise<View> {
  const place = PLACES[name];
  if (!place) throw new Error(`No place ${name}`);
  const view = await place.open(harness, look);
  await view.page.waitForTimeout(100);
  await settled(view);
  return view;
}
export const NAMES = Object.keys(PLACES);
export const withinOf = (name: string): string => PLACES[name]!.within;
