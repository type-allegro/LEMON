// What happens in the sample's day while a person is at the window: a request comes, ends or is
// answered, a step goes on, a conversation ends (docs/desktop.md chapters 7, 11 and 14). Each changes
// what the host knows, and the page hears of it as in the real window.
import type { AppRequest, AppState, Call } from "../../../shared/app.ts";
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import type { View } from "../harness.ts";

export const INSTALL = "r-install";
export const WHICH = "run-csv:src/io/csv.mjs";

const stateOf = ({ page }: View): Promise<AppState> =>
  page.evaluate(() => window.harness.sample.state);
const plansOf = ({ page }: View): Promise<Record<string, Plan | null>> =>
  page.evaluate(() => window.harness.sample.plans);

/** The page asked for the news and has drawn it. */
async function told(view: View, change: () => Promise<void>): Promise<void> {
  const count = async () => (await view.calls("app.state")).length;
  const before = await count();
  await change();
  while ((await count()) === before) await view.page.waitForTimeout(10);
  await view.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function changeRequests(
  view: View,
  change: (all: AppRequest[]) => AppRequest[],
): Promise<void> {
  const { requests = [] } = await stateOf(view);
  await told(view, () => view.put({ requests: change(requests) }));
}

type End = NonNullable<AppRequest["ended"]>;
const over = (request: AppRequest, { how, by }: Pick<End, "how" | "by">, text: string) => ({
  ...request,
  state: "ended" as const,
  can: [],
  ended: { at: request.at, how, by, text: { code: "x", args: {}, text } },
});

/** Requests end without an answer from the window. The host names each for a few seconds. */
export const endRequests = (
  view: View,
  ids: readonly string[],
  text: string,
  end: Pick<End, "how" | "by"> = { how: "allowed", by: "terminal" },
): Promise<void> =>
  changeRequests(view, (all) =>
    all.map((one) => (ids.includes(one.id) ? over(one, end, text) : one)),
  );

/** The host names it no longer. */
export const forgetRequests = (view: View, ids: readonly string[]): Promise<void> =>
  changeRequests(view, (all) => all.filter(({ id }) => !ids.includes(id)));

/** One more request like the one to install a package, for each title. */
export const bringRequests = (view: View, titles: readonly string[]): Promise<void> =>
  changeRequests(view, (all) => {
    const like = all.find(({ id }) => id === INSTALL) ?? all[0];
    if (!like) throw new Error("The sample has no request");
    const more = titles.map((text, i) => ({
      ...like,
      id: `r-more-${text}`,
      at: like.at + 200_000 + i,
      title: { code: "x", args: {}, text },
    }));
    return [...all, ...more];
  });

/** Steps of the plan on screen are another way from now on. Null leaves a step out. */
export async function changeSteps(
  view: View,
  change: (step: PlanStep, i: number) => PlanStep | null,
  rest: Partial<Plan> = {},
): Promise<void> {
  const plans = await plansOf(view);
  const [project, plan] = Object.entries(plans).find(([, one]) => one !== null) ?? [];
  if (!project || !plan) throw new Error("The sample has no plan");
  const steps = plan.steps.map(change).filter((step) => step !== null);
  await told(view, () => view.put({}, { [project]: { ...plan, ...rest, steps } }));
}

/** A conversation is over. */
export async function endCall(view: View, id: string, how: "closed" | "gone"): Promise<void> {
  const { calls = [] } = await stateOf(view);
  // After every call: a later one would have taken its place.
  const at = Math.max(...calls.map(({ called }) => called)) + 1000;
  const ended = (call: Call): Call =>
    call.id === id
      ? {
          ...call,
          state: "ended",
          ended: { at, how },
          resume: `claude --resume ${id}`,
        }
      : call;
  await told(view, () => view.put({ calls: calls.map(ended) }));
}

export const callsOf = async (view: View): Promise<Call[]> => (await stateOf(view)).calls ?? [];
