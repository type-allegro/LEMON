// What the tests of the cards share: a view with them, and the ways to look at it.
import assert from "node:assert/strict";
import type { AppState } from "../../../shared/app.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { PREVIEW } from "../asks/table.ts";
import { openCards } from "./page.ts";

const TAKEN = { result: {} };
export const ALL = {
  ...PREVIEW,
  "approval.decide": TAKEN,
  "question.answer": TAKEN,
  "coderun.approve": TAKEN,
  "coderun.recheck": TAKEN,
  "coderun.resolve": TAKEN,
};
/** The second press of a double click counts for nothing: a person who means it is slower. */
export const PAUSE = 750;
/** The cards stand still for longer than the 0.42 s in which nothing counts. */
export const STILL = 480;

type Page = View["page"];

/** Opens the cards, waits until they can be answered, and looks for problems at the end. */
export async function withCards(
  harness: Harness,
  { still = true, ...options }: OpenOptions & { hash?: string; still?: boolean },
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> {
  const view = await openCards(harness, { answers: ALL, ...options });
  try {
    if (still) await view.page.waitForTimeout(STILL);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/** The request a test is about, when it is not the first. */
const chosen = new WeakMap<Page, string>();
/** Its card. Several requests have one each. */
export const card = (page: Page) => {
  const request = chosen.get(page);
  return request === undefined
    ? page.locator(".cd-card").first()
    : page.locator(`.cd-card[data-request="${request}"]`);
};
/** The request of this id is opened, as a press on its step does. The test goes on with its card. */
export const openCard = async ({ page }: View, request: string): Promise<void> => {
  await page.evaluate((id) => {
    const { useView } = window as unknown as {
      useView: { getState(): { openRequest(request: string): void } };
    };
    useView.getState().openRequest(id);
  }, request);
  chosen.set(page, request);
  await card(page).waitFor();
};
export const button = (page: Page, name: string | RegExp) =>
  card(page).getByRole("button", { name, exact: true });
export const isFocused = (page: Page, selector: string) =>
  page.waitForFunction((which) => document.activeElement?.matches(which), selector);

type Requests = NonNullable<AppState["requests"]>;
/** Changes the requests as the host does, with the news of it, and waits until they are there. */
export const change = async (view: View, make: (all: Requests) => Requests): Promise<void> => {
  const requests = make(
    await view.page.evaluate(
      () =>
        (window as unknown as { harness: { sample: { state: AppState } } }).harness.sample.state
          .requests ?? [],
    ),
  );
  await view.put({ requests });
  await view.page.waitForTimeout(50);
};
/** The request of this id was answered where the agent runs. */
export const ended =
  (id: string, text = "Allowed in Claude Code") =>
  (all: Requests): Requests =>
    all.map((one) =>
      one.id === id
        ? {
            ...one,
            state: "ended",
            can: [],
            ended: {
              at: one.at,
              how: "allowed",
              by: "terminal",
              text: { code: "x", args: {}, text },
            },
          }
        : one,
    );

/** The one call of a method, without the change it goes under, which every call has. */
export async function sent(view: View, method: string, change = "change"): Promise<object> {
  const calls = (await view.calls(method)) as Record<string, unknown>[];
  assert.equal(calls.length, 1, `${method} was sent ${calls.length} times`);
  const { [change]: id, ...params } = calls[0] ?? {};
  assert.match(String(id), /^[0-9a-f-]{36}$/);
  return params;
}

/** The screens the cards stand on: the panel, the wide panel and the column. */
export const PLACES = {
  "the canvas": { mode: "lite", hash: "" },
  "the wide canvas": { mode: "lite", hash: "#wide" },
  "the timeline": { mode: "pro", hash: "" },
} as const;
