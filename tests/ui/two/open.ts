// What the tests of two answers side by side share: a scene of the story with the view open, and what
// the host does with an answer. The view of Lite is `lite-two`, that of Pro `pro-two`.
import assert from "node:assert/strict";
import type { AppRequest } from "../../../shared/app.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { storyOf } from "../story/host.ts";

export type Page = View["page"];

/** Longer than the 0.42 s in which nothing counts. */
export const STILL = 480;
/** The second press of a double click counts for nothing: a person who means it is slower. */
export const PAUSE = 750;

/** Both views, by the name of their scene, and the button that leaves each. */
export const VIEWS = {
  "lite-two": { root: ".cv-two", leave: { en: "Map", ko: "맵으로" }, use: "Use" },
  "pro-two": {
    root: ".tl-two",
    leave: { en: "Back to workbench", ko: "워크벤치로" },
    use: "Choose",
  },
} as const;
export type Scene = keyof typeof VIEWS;
export const SCENES = Object.keys(VIEWS) as Scene[];

export const requestOf = (view: Sampled): AppRequest => {
  const found = view.state.requests.find(({ kind }) => kind === "conflict");
  assert.ok(found, "The story asks about two answers");
  return found;
};
type Sampled = { state: { requests: AppRequest[] } };

/** Opens a view, waits until it can be answered, and looks for problems at the end. */
export async function withTwo(
  harness: Harness,
  scene: Scene,
  { still = true, answers, ...options }: Omit<OpenOptions, "scene"> & { still?: boolean },
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const taken = { "coderun.resolve": { result: {} }, ...answers };
  const view = await harness.open({ scene, answers: taken, ...options });
  try {
    if (still) {
      // The versions are there, and stood still.
      await view.page.locator(`${VIEWS[scene].root} [data-example]`).first().waitFor();
      await view.page.waitForTimeout(STILL);
    }
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/** The card of a version, by the name of its agent. */
export const card = (page: Page, agent: string) =>
  page.getByRole("article", { name: agent, exact: true });
export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });

/** Words in the view: what is read out stands beside it as well. */
export const said = (page: Page, words: string | RegExp) =>
  page.locator(".cv-two, .tl-two").getByText(words);

/** The one answer the host was asked for, without the command it goes under, which every one has. */
export async function sent(view: View): Promise<object> {
  const calls = await view.calls("coderun.resolve");
  assert.equal(calls.length, 1, `coderun.resolve was sent ${calls.length} times`);
  const { command, ...params } = calls[0] ?? {};
  assert.match(String(command), /^[0-9a-f-]{36}$/);
  return params;
}

/** What the host tells of the story after an answer: the request ended, and the file has its version. */
export async function answered(
  view: View,
  scene: Scene,
  {
    taken,
    how = "answered",
    text = "Answered",
  }: { taken: string | null; how?: "answered" | "denied"; text?: string },
): Promise<void> {
  const { sample, host } = storyOf(scene, "en");
  const { result } = host.answer("app.compare", { run: RUN, path: FILE }) as {
    result: { files: { path: string; taken: string | null }[] };
  };
  await view.answer("app.compare", {
    result: { ...result, files: [{ path: FILE, taken }] },
  });
  const asked = requestOf(sample);
  await view.put({
    requests: sample.state.requests.map((one) =>
      one.id !== asked.id
        ? one
        : {
            ...one,
            state: "ended" as const,
            can: [],
            ended: {
              ...{ at: sample.now, how, by: "window" as const },
              // A code the window does not know is said in the host's words.
              text: { code: "test.ended", args: {}, text },
            },
          },
    ),
  });
}

/** What the story calls the work and its file. */
export const { run: RUN, path: FILE } = requestOf(storyOf("lite-two", "en").sample).detail as {
  run: string;
  path: string;
};
