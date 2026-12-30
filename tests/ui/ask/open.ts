// What the tests of the view of a request share: a scene of the story with the view open, and what the
// host does with an answer. `pro-ask` asks to install a package; `pro-danger` asks for a command that
// cannot be undone, and there the view is opened by the test.
import assert from "node:assert/strict";
import type { AppRequest } from "../../../shared/app.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import type { Sample } from "../sample.ts";
import { storyOf } from "../story/host.ts";

export type Page = View["page"];

/** Longer than the 0.42 s in which nothing counts. */
export const STILL = 480;
/** The second press of a double click counts for nothing: a person who means it is slower. */
export const PAUSE = 750;

export const ROOT = ".tl-ask";
export const DEP = "r-dep";
export const DANGER = "r-danger";

type Timeline = typeof import("../../../ui/timeline/state.ts");
type Chosen = Partial<ReturnType<Timeline["useTimeline"]["getState"]>>;

/** Changes what is chosen in the timeline, as a press elsewhere does. */
export const choose = (page: Page, chosen: Chosen): Promise<void> =>
  page.evaluate(async (chosen) => {
    const { harness } = window as unknown as {
      harness: { app: { timeline(): Promise<Timeline> } };
    };
    const { useTimeline } = await harness.app.timeline();
    useTimeline.getState().set(chosen);
  }, chosen);

/** Opens the view, waits until it can be answered, and looks for problems at the end. */
export async function withAsk(
  harness: Harness,
  { answers, scene = "pro-ask", ...options }: OpenOptions,
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const taken = { "approval.decide": { result: {} }, ...answers };
  const view = await harness.open({ scene, answers: taken, ...options });
  try {
    if (scene === "pro-danger") await choose(view.page, { page: "ask", request: DANGER });
    await view.page.locator(`${ROOT} [data-request]`).waitFor();
    await view.page.waitForTimeout(STILL);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

export const root = (page: Page) => page.locator(ROOT);
export const button = (page: Page, name: string | RegExp) =>
  root(page).getByRole("button", { name, exact: true });
/** The two rows, by their names. */
export const row = (page: Page, name: "If you allow" | "If you deny") =>
  root(page).getByRole("region", { name, exact: true });
export const field = (page: Page) =>
  root(page).getByRole("textbox", { name: "Reason for denying", exact: true });
export const isGone = (page: Page) => root(page).waitFor({ state: "detached" });
export const isThere = async (page: Page) => (await root(page).count()) === 1;

/** The one answer the host was asked for, without the change it goes under, which every one has. */
export async function sent(view: View): Promise<object> {
  const calls = await view.calls("approval.decide");
  assert.equal(calls.length, 1, `approval.decide was sent ${calls.length} times`);
  const { change, ...params } = calls[0] ?? {};
  assert.match(String(change), /^[0-9a-f-]{36}$/);
  return params;
}

/** Changes a request of the sample before the page starts. */
export const changed =
  (id: string, change: (request: AppRequest) => void) =>
  ({ state }: Sample): void => {
    const request = state.requests?.find((one) => one.id === id);
    assert.ok(request, `The story has ${id}`);
    change(request);
  };

/** The host tells that the request ended, whoever answered it. */
export async function ended(view: View, id = DEP): Promise<void> {
  const { sample } = storyOf("pro-ask", "en");
  await view.put({
    requests: (sample.state.requests ?? []).map((one) =>
      one.id !== id
        ? one
        : {
            ...one,
            state: "ended" as const,
            can: [],
            ended: {
              ...{ at: sample.now, how: "allowed" as const, by: "terminal" as const },
              text: { code: "test.ended", args: {}, text: "Allowed in Claude Code" },
            },
          },
    ),
  });
}
