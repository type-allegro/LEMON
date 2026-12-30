// The places of the app that have a part for the folder of a paired computer (docs/canvas-timeline.md
// section 15.4): after an approval, in the changes of the timeline and in the general settings.
import type { AppRequest, ApplyDetail, Branches, GitStatus } from "../../../shared/app.ts";
import type { Computer } from "../../../shared/bridge.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import { answer, APPROVE, PREVIEW, STILL, until } from "../apply/open.ts";
import type { Canned } from "../bridge.ts";
import { answersOf } from "../git/branch-places.ts";
import {
  COMMIT,
  openChanges,
  PAUSE,
  refusing,
  SCREENS,
  settled,
  type Options,
} from "../git/places.ts";
import { REFUSED } from "../git/states.ts";
import type { Harness, View } from "../harness.ts";
import type { FarSample } from "../sample.ts";
import { openSettings, SETTINGS } from "../setup/table.ts";
import { branchesOf, statusOf } from "../story/git.ts";
import { storyOf } from "../story/host.ts";
import { having, keyAt, HERE, NAS, paired, putThere, THERE } from "./there.ts";

export { AFTER, COMMIT, holdsFocus, PAUSE, settled } from "../git/places.ts";
/** A hook there stops the commit. */
export const REFUSED_HOOK = refusing(REFUSED.hook);

/** What git answers in a folder there: all is committed and pushed, and no branch has anything new. */
export const gitThere = (
  status: Partial<GitStatus> = {},
  branches: Partial<Branches> = {},
): Record<string, Canned> => ({
  "git.status": { result: statusOf(status) },
  "git.branches": { result: branchesOf(branches) },
});
/** So many commits of the folder are not pushed, and the remote has so many that it lacks. */
export const unpushed = (ahead: number, behind = 0): Partial<GitStatus> => ({
  target: { ...statusOf().target!, ahead, behind },
});
/** The answers there of a state of the list (../git/states.ts). */
export const listThere = (state: string): Record<string, Canned> =>
  Object.fromEntries(
    Object.entries(answersOf(state)).map(([asked, said]) => [
      asked.replace(JSON.stringify(HERE), JSON.stringify(THERE)),
      said,
    ]),
  );

// ---- after an approval --------------------------------------------------------------------------

export interface Approved {
  view: View;
  files: string[];
  /** The Run as its own host names it. */
  run: string;
  /** The host there applied it, and tells its news: the files, and that the request has ended. */
  tell: () => Promise<void>;
  /** The request is over for so long that the host there does not tell of it any more. */
  forget: () => Promise<void>;
}

/**
 * Approves a result that was made in the folder of a paired computer. `others` are more computers, and
 * `answers` what git says there otherwise.
 */
export async function approveThere(
  harness: Harness,
  name: keyof typeof SCREENS,
  {
    computer = NAS,
    there = {},
    folders,
    ...options
  }: Options & {
    computer?: Computer;
    there?: Record<string, Canned>;
    folders?: FarSample["state"]["projects"];
  } = {},
): Promise<Approved> {
  const screen = SCREENS[name];
  let own!: AppRequest;
  let runs: CodeRun[] = [];
  const view = await harness.open({
    ...{ scene: screen.scene, ...options },
    ...paired(({ state }) => {
      own = state.requests.find(({ detail }) => detail.kind === "apply")!;
      state.requests = state.requests.filter((one) => one !== own);
      const { host } = storyOf(screen.scene, "en");
      const told = host.answer("coderun.list", { workspace: HERE }) as { result: unknown };
      runs = (told.result as { runs: CodeRun[] }).runs.map((one) => ({ ...one, workspace: THERE }));
      const { run, files } = own.detail as ApplyDetail;
      const differing = files.map(({ path }) => ({ path, status: "modified" as const }));
      const lines = files.map(({ path }) => {
        const asked = { scope: { run }, path };
        const said = host.answer("changes.file", { workspace: HERE, ...asked }) as Canned;
        return [`changes.file ${JSON.stringify({ workspace: THERE, ...asked })}`, said] as const;
      });
      const answers = {
        ...Object.fromEntries(lines),
        ...gitThere({ files: differing }),
        "git.commit": { result: { commit: COMMIT, files: differing } },
        "coderun.list": { result: { runs: runs.filter(({ id }) => id === run) } },
        [PREVIEW]: host.answer(PREVIEW, { run }) as Canned,
        [APPROVE]: { result: { run: runs.find(({ id }) => id === run) } },
        ...there,
      };
      const requests = [{ ...own, project: THERE, call: null }];
      return [having(computer, answers, { requests, ...(folders && { projects: folders }) })];
    }, options.change),
  });
  const { page } = view;
  const { run, files } = own.detail as ApplyDetail;
  const paths = files.map(({ path }) => path);
  await page.evaluate(
    async ({ name, request }) => {
      const { canvas, timeline } = window.harness.app!;
      if (name === "canvas")
        (await canvas()).useCanvas.getState().set({ page: { kind: "apply", request } });
      else (await timeline()).useTimeline.getState().set({ page: "apply", request });
    },
    { name, request: keyAt(computer, own.id) },
  );
  await page.locator(screen.view).waitFor();
  await until(page, screen, true);
  await page.waitForTimeout(STILL);
  const at = await page.evaluate(() => Date.now());
  await answer(page, screen).press("Enter");
  const tell = async () => {
    const applied = { files: paths, at, change: "apply-9", episode: 1 };
    const done = runs.filter(({ id }) => id === run);
    const text = { code: "", args: {}, text: "Applied" };
    const ended = { at, how: "allowed", by: "window", text };
    await putThere(view, computer, {
      runs: 2,
      requests: [{ ...own, project: THERE, call: null, state: "ended", ended } as AppRequest],
      answers: {
        "coderun.list": {
          result: { runs: done.map((one) => ({ ...one, state: "approved", applied })) },
        },
      },
    });
    await answer(page, screen).waitFor({ state: "detached" });
    await settled(view);
    // The next press is no second one of a double click.
    await page.waitForTimeout(PAUSE);
  };
  const forget = async () => {
    await putThere(view, computer, { requests: [] });
    await settled(view);
  };
  return { view, files: paths, run, tell, forget };
}

// ---- the changes --------------------------------------------------------------------------------

/** The changes of the timeline with these paired computers. */
export const openChangesWith = (
  harness: Harness,
  there: FarSample[],
  options: Options = {},
): Promise<View> => openChanges(harness, { ...options, ...paired(() => there, options.change) });

// ---- the settings -------------------------------------------------------------------------------

/** The general settings with these paired computers, scrolled to their end: two projects are here. */
export async function openChecksWith(
  harness: Harness,
  mode: "lite" | "pro",
  there: FarSample[],
  options: Options = {},
): Promise<View> {
  const view = await harness.open({
    ...{ scene: `${mode}-now`, ...options },
    answers: { ...SETTINGS.answers, ...options.answers },
    ...paired(
      () => there,
      ({ state }) => {
        const [first] = state.projects;
        const checks = { set: null, found: "npm test" };
        const own = { ...first!, id: HERE, name: "expense-cli", above: null, checks };
        const bench = { ...own, id: "w-bench", name: "bench", repo: null };
        state.projects = [own, { ...bench, checks: { set: null, found: null } }];
      },
    ),
  });
  await openSettings(view, "general");
  await view.page.locator(".settings-page").evaluate((page) => page.scrollTo(0, page.scrollHeight));
  await settled(view);
  return view;
}
