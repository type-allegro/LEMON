// The made-up host after an approval in part (docs/inside.md section 5, docs/extension.md 14.5): the Run
// whose result was applied, the Run of what was left out in each of its states, and the request to apply
// that. And a folder that stands where the result writes a file. Synthetic data only.
import assert from "node:assert/strict";
import type { AppRequest, ApplyDetail } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Canned } from "../bridge.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import type { Language, Sample } from "../sample.ts";
import { storyOf } from "../story/host.ts";
import { APPROVE, PREVIEW, SCREENS, STILL, type Screen } from "./open.ts";

type Page = View["page"];

/** The result of the scene, and the Run of what an approval left out of it. */
export const WHOLE = "run-all";
export const REST = "run-rest";
export const RECHECK = "coderun.recheck";
export const RESUME = "coderun.resume";
export const REJECT = "coderun.reject";
export const RUNS = "coderun.list";

const MINUTE = 60_000;

/** What the host has done with the rest so far. */
export type Stage =
  "asked" | "checking" | "unfit" | "failed" | "interrupted" | "blocked" | "applied" | "discarded";

const STAGES: Record<Stage, (run: CodeRun, at: number) => Partial<CodeRun>> = {
  asked: () => ({ state: "verified", stage: "approve" }),
  blocked: () => ({ state: "verified", stage: "approve", stale: true }),
  checking: () => ({ state: "verifying", stage: "verify", verification: null }),
  unfit: ({ agents, merge }) => ({
    ...{ state: "blocked", stage: "recheck", block: "partialFailure", verification: null },
    merge: { ...merge, state: "pending", files: 0, changes: [] },
    agents: agents.map((agent, i) => ({
      ...agent,
      ...(i === 0 && {
        state: "failed" as const,
        failure: {
          ...{ code: "run.attempt.pickFailed", args: { letter: agent.letter } },
          text: `The result of copy ${agent.letter} does not apply on the new base.`,
        },
      }),
    })),
  }),
  failed: ({ verification }) => ({
    ...{ state: "blocked", stage: "verify", block: "verifyFailed" },
    verification: { ...verification!, passed: false, exitCode: 1, testsFailed: 1 },
  }),
  interrupted: () => ({
    ...{ state: "interrupted", stage: "verify", interrupted: true, verification: null },
  }),
  applied: ({ rest }, at) => ({
    ...{ state: "approved", stage: "apply" },
    applied: { files: rest!.files, at, change: "apply-rest", episode: 2 },
  }),
  discarded: (_, at) => ({ state: "rejected", stage: "approve", updatedAt: at }),
};

/** The Run of what was left out of `whole`, as it is at a stage. */
export function restOfRun(whole: CodeRun, stage: Stage, at: number): CodeRun {
  const { files: applied, rest: waits = [], at: since } = whole.applied!;
  const changes = whole.merge.changes.filter(({ path }) => waits.includes(path));
  const rest: CodeRun = {
    ...{ ...whole, id: REST, number: whole.number + 1, createdAt: since },
    ...{ applied: null, successor: null, updatedAt: at },
    // No conversation is in it: only its checks run.
    agents: whole.agents.map((agent) => ({ ...agent, session: null })),
    merge: { ...whole.merge, files: waits.length, changes },
    rest: { of: whole.id, applied, files: waits },
  };
  return { ...rest, ...STAGES[stage](rest, at) };
}

export interface AfterPart {
  scene: string;
  stage: Stage;
  /** The clock of the page. */
  now: number;
  /** How many files of the result were left out: its last ones. */
  left?: number;
  /** The names of files get this folder before them. */
  deep?: string;
}

/** The Runs as the host tells them, the newest first. */
export function runsAfter({ scene, stage, now, left = 3, deep = "" }: AfterPart): CodeRun[] {
  const { host } = storyOf(scene, "en");
  const told = host.answer(RUNS, { workspace: "w-expense-cli" }) as {
    result: { runs: CodeRun[] };
  };
  const all = told.result.runs;
  const whole = all.find(({ id }) => id === WHOLE)!;
  const agents = all.flatMap((run) => run.agents);
  const files = whole.merge.changes.map((file) => ({ ...file, path: deep + file.path }));
  const paths = files.map(({ path }) => path);
  const [taken, waits] = [paths.slice(0, -left), paths.slice(-left)];
  const applied: CodeRun = {
    ...{ ...whole, agents, state: "approved", stage: "apply", successor: REST },
    merge: { ...whole.merge, changes: files },
    applied: { files: taken, rest: waits, at: now - 4 * MINUTE, change: "apply-part", episode: 1 },
  };
  return [
    restOfRun(applied, stage, now - MINUTE),
    applied,
    ...all.filter(({ id }) => id !== WHOLE),
  ];
}

/** What the host answers for the Run of the rest, which the story does not have: its files and their lines. */
export function answersAfter(after: AfterPart): Record<string, Canned> {
  const { scene, deep = "" } = after;
  const { host } = storyOf(scene, "en");
  const runs = runsAfter(after);
  const [rest, applied] = runs as [CodeRun, CodeRun];
  const answers: Record<string, Canned> = {
    [RUNS]: { result: { runs } },
    [`${PREVIEW} ${JSON.stringify({ run: REST })}`]: {
      result: { files: rest.merge.changes, digest: "d-rest" },
    },
  };
  for (const { id, merge } of [rest, applied])
    for (const { path } of merge.changes) {
      const asked = (run: string, path: string) => ({
        ...{ workspace: "w-expense-cli", scope: { run }, path },
      });
      const file = host.answer("changes.file", asked(WHOLE, path.slice(deep.length)));
      if (file && "result" in file)
        answers[`changes.file ${JSON.stringify(asked(id, path))}`] = {
          result: { ...(file.result as object), path },
        };
    }
  return answers;
}

/** How the host says that the request of a rest is over. */
const OVER: Partial<Record<Stage, Omit<NonNullable<AppRequest["ended"]>, "at">>> = {
  applied: {
    ...{ how: "allowed", by: "window" },
    text: { code: "ask.ended.applied", args: {}, text: "Applied" },
  },
  discarded: {
    ...{ how: "denied", by: "window" },
    text: { code: "ask.ended.discarded", args: {}, text: "Not applied" },
  },
  checking: {
    ...{ how: "allowed", by: "window" },
    text: { code: "ask.ended.rechecked", args: {}, text: "Checking again" },
  },
};
const ENDED = { by: "window", text: { code: "ask.ended.applied", args: {}, text: "Applied" } };

/**
 * The requests as the host tells them: that of the whole result is over, and that of the rest is there
 * once it passed. Its title is the host's own, which calls every result the same.
 */
export function requestsAfter(all: readonly AppRequest[], after: AfterPart): AppRequest[] {
  const { stage, now } = after;
  const whole = all.find(({ id }) => id === WHOLE)!;
  const [rest, applied] = runsAfter(after) as [CodeRun, CodeRun];
  const kept = all.filter(({ id }) => id !== WHOLE && id !== REST);
  const past: AppRequest = {
    ...{ ...whole, state: "ended", can: [] },
    ended: { ...ENDED, at: applied.applied!.at, how: "allowed" } as AppRequest["ended"],
  };
  // One that was open a moment ago is told as over for some seconds, and one of before no more.
  const open = all.find(({ id, state }) => id === REST && state === "open");
  const over = OVER[stage];
  if (open && over)
    return [...kept, past, { ...open, state: "ended", can: [], ended: { ...over, at: now } }];
  if (stage !== "asked" && stage !== "blocked") return [...kept, past];
  const detail: ApplyDetail = {
    ...(whole.detail as ApplyDetail),
    ...{ run: REST, shared: [], changed: stage === "blocked", rest: rest.rest! },
    files: rest.merge.changes.map(({ path, added, removed }) => ({
      ...{ path, added, removed, reason: null },
    })),
    blocked:
      stage === "blocked"
        ? {
            ...{ code: "ask.blocked.changed", args: {} },
            text: "The project folder changed after the copy was made. Check again.",
          }
        : null,
  };
  const asked: AppRequest = {
    ...{ ...whole, id: REST, at: now - MINUTE, detail, state: "open", ended: null },
    can: stage === "blocked" ? ["later"] : ["allow", "later"],
  };
  return [...kept, past, asked];
}

/** The host goes on: the rest is in another state now, and the window hears of it. */
export async function goesOn(view: View, after: Omit<AfterPart, "now">): Promise<void> {
  const now = await view.page.evaluate(() => Date.now());
  const all = await view.page.evaluate(() => window.harness.sample.state.requests);
  for (const [asked, said] of Object.entries(answersAfter({ ...after, now })))
    await view.answer(asked, said);
  await view.put({ requests: requestsAfter(all, { ...after, now }) });
  await view.page.waitForTimeout(100);
}

export type RestOptions = OpenOptions &
  Partial<Pick<AfterPart, "left" | "deep">> & {
    stage?: Stage;
    /** The page that is open: that of the result which was applied in part, or that of its rest. */
    on?: "whole" | "rest";
  };

/** Opens the page of applying after an approval in part. */
export async function openRest(
  harness: Harness,
  screen: Screen,
  { stage = "asked", on = "rest", left, deep, answers, change, ...options }: RestOptions,
): Promise<View> {
  const { scene } = screen;
  const { now } = storyOf(scene, "en").sample;
  const after: AfterPart = { scene, stage, now, left, deep };
  const view = await harness.open({
    ...{ scene, language: "en", ...options },
    answers: {
      ...answersAfter(after),
      ...{ [APPROVE]: { result: {} }, [RECHECK]: { result: {} } },
      ...{ [RESUME]: { result: {} }, [REJECT]: { result: {} } },
      ...answers,
    },
    change: (sample: Sample) => {
      sample.state.requests = requestsAfter(sample.state.requests, after);
      change?.(sample);
    },
  });
  if (on === "rest") await show(view, screen, REST);
  await view.page.locator(screen.view).waitFor();
  await view.page.waitForTimeout(STILL);
  return view;
}

/** Shows the page of this result, as a press on the way to it does. */
export const show = ({ page }: View, screen: Screen, request: string): Promise<void> =>
  page.evaluate(
    async ({ isCanvas, request }) => {
      const { app } = window.harness;
      if (isCanvas) {
        const { useCanvas } = await app!.canvas();
        useCanvas.getState().set({ page: { kind: "apply", request } });
      } else {
        const { useTimeline } = await app!.timeline();
        useTimeline.getState().set({ page: "apply", request });
      }
    },
    { isCanvas: screen === SCREENS.canvas, request },
  );

export async function withRest(
  harness: Harness,
  screen: Screen,
  options: RestOptions,
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const view = await openRest(harness, screen, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/** The card of the request, or what stands in its place. */
export const cardOf = (page: Page, screen: Screen) =>
  page.locator(screen === SCREENS.canvas ? ".cv-apply-right article" : ".tl-apply-bar");
/** What stands there in one line. */
export const textOf = async (locator: ReturnType<Page["locator"]>): Promise<string> =>
  (await locator.innerText()).replace(/\s+/g, " ").trim();
/** The names of the buttons in it, without their keys. */
export const buttonsOf = (locator: ReturnType<Page["locator"]>): Promise<string[]> =>
  locator.getByRole("button").evaluateAll((all) =>
    all.map((one) =>
      [...one.childNodes]
        .filter(({ nodeName }) => nodeName !== "KBD")
        .map(({ textContent }) => textContent)
        .join("")
        .trim(),
    ),
  );

// ---- a folder in the way ------------------------------------------------------------------------

/** What the host refuses when a folder stands where the result writes a file. */
export const inPlace = (...paths: string[]): Canned => ({
  error: {
    ...{ kind: "stale", code: "run.refused.folderInPlace" },
    args: { count: paths.length, paths: paths.map((path) => `${path}/`).join(", ") },
    message: "A folder stands where this task writes a file.",
  },
});
const TEXTS: Record<Language, RegExp> = {
  en: /^(A folder stands|Folders stand) where this task writes/,
  ko: /^이 작업이 파일을 쓸 자리에 폴더가 있습니다/,
};
export const refusalOf = (page: Page, language: Language) =>
  page.getByRole("alert").filter({ hasText: TEXTS[language] });

/** The host's answer to an approval of these files. */
export function approvedWith(
  after: AfterPart,
  moved: readonly (readonly [string, string])[] = [],
): { result: { run: CodeRun; files: string[]; episode: number; rest?: string[] } } {
  const run = runsAfter(after).find(({ id }) => id === WHOLE)!;
  const { files, rest } = run.applied!;
  return {
    result: {
      ...{ run, files, episode: 1, rest },
      ...(moved.length > 0 && { moved: moved.map(([from, to]) => ({ from, to })) }),
    },
  };
}
