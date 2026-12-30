// What the tests of applying share: both views at the scene of the reference, the parts of them, and
// what the made-up host tells once the result is in the folder.
import assert from "node:assert/strict";
import type { AppRequest, ApplyDetail } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { storyOf } from "../story/host.ts";

type Page = View["page"];
type Canned = NonNullable<OpenOptions["answers"]>[string];

export const APPROVE = "coderun.approve";
export const PREVIEW = "coderun.preview";
const TAKEN = { result: {} };

/** The canvas and the timeline, with the class of the view, a feature of it, its files and its lines. */
export const SCREENS = {
  canvas: {
    ...{ scene: "lite-apply", view: ".cv-apply", features: ".cv-apply-features > section" },
    ...{ request: ".cv-apply .cd-card", wires: ".cv-apply-wires > path", language: "en" as const },
  },
  timeline: {
    ...{ scene: "pro-apply", view: ".tl-apply", features: ".tl-apply-name" },
    ...{ request: ".tl-apply .cd-card", language: "en" as const },
    // The last one is the line of main.
    wires: ".tl-apply-wires > path:not(.tl-apply-line)",
  },
} as const;
export type Screen = (typeof SCREENS)[keyof typeof SCREENS];

/** Longer than the 0.42 s in which nothing counts. */
export const STILL = 480;
/** The second press of a double click counts for nothing. */
export const PAUSE = 750;

export async function withApply(
  harness: Harness,
  screen: Screen,
  { still = true, answers, ...options }: OpenOptions & { still?: boolean },
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const view = await harness.open({
    ...{ scene: screen.scene, language: screen.language },
    answers: { [APPROVE]: TAKEN, "coderun.recheck": TAKEN, ...answers },
    ...options,
  });
  try {
    await view.page.locator(screen.view).waitFor();
    if (still) await view.page.waitForTimeout(STILL);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

export const request = (page: Page, screen: Screen) => page.locator(screen.request);
/** The button that applies: the first one of the answers. */
export const answer = (page: Page, screen: Screen) =>
  request(page, screen).locator(".ui-button-answer");
export const button = (page: Page, screen: Screen, name: string | RegExp) =>
  request(page, screen).getByRole("button", { name });

/** Waits until the button that applies is on, or off. */
export const until = (page: Page, screen: Screen, isOn: boolean) =>
  page.waitForFunction(
    ([selector, on]) => {
      const one = document.querySelector<HTMLButtonElement>(`${selector} .ui-button-answer`);
      return one && (one.disabled || one.getAttribute("aria-disabled") === "true") !== on;
    },
    [screen.request, isOn] as const,
  );

/** The preview of a part, as the host tells it: its files, and a digest of its own. */
export async function previewsOf(view: View): Promise<(paths: string[] | null) => Canned> {
  const { files } = await detailOf(view.page);
  return (paths) => ({
    result: {
      files: files
        .filter(({ path }) => paths === null || paths.includes(path))
        .map((file) => ({ ...file, status: "modified" })),
      digest: paths === null ? "d-all" : `d-${paths.length}`,
    },
  });
}

/** What the request on screen says of the result. */
export const detailOf = (page: Page): Promise<ApplyDetail> =>
  page.evaluate(
    () =>
      window.harness.sample.state.requests.find(({ detail }) => detail.kind === "apply")!
        .detail as ApplyDetail,
  );

/** The request says something else than the story. */
export const having = (more: Partial<ApplyDetail>) => ({
  change: ({ state }: { state: { requests: AppRequest[] } }) => {
    for (const { detail } of state.requests)
      if (detail.kind === "apply") Object.assign(detail, more);
  },
});

/** The host applied it: the request has ended, and the Run says when and which files. */
export async function applied(view: View, files: string[], at: number): Promise<void> {
  const { state } = await view.page.evaluate(() => window.harness.sample);
  const { calls, requests, runs, seq } = state;
  const own = requests.find(({ detail }) => detail.kind === "apply")!;
  const { run } = own.detail as ApplyDetail;
  const { host } = storyOf("lite-apply", "en");
  const told = host.answer("coderun.list", { workspace: own.project }) as { result: unknown };
  const all = told.result as { runs: CodeRun[] };
  await view.answer("coderun.list", {
    result: {
      runs: all.runs.map((one) =>
        one.id === run
          ? { ...one, state: "approved", applied: { files, at, change: "apply-9", episode: 1 } }
          : one,
      ),
    },
  });
  const ended = { at, how: "allowed", by: "window", text: { code: "", args: {}, text: "Applied" } };
  await view.put({
    ...{ calls, runs: runs + 1, seq: seq + 1 },
    requests: requests.map((one) =>
      one.id === own.id ? ({ ...one, state: "ended", ended } as AppRequest) : one,
    ),
  });
}
