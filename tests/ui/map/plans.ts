// Plans for the tests of the Lite map: the sample of the drafts (docs/design/app/screens/lite.js) at
// its moments, the large plan of `far`, and made-up plans of every form.
import type { Feature, Plan, PlanStep, StepSize } from "../../../shared/plan.ts";
import type { Turn } from "../../../ui/lite/map/free.ts";
import type { View } from "../../../ui/lite/map/shape.ts";

const BY = { kind: "claim", conversation: "claude/1", at: 0 } as const;

export function step(id: string, feature: string, order: number, more: Partial<PlanStep> = {}) {
  const made: PlanStep = {
    id,
    feature,
    name: id,
    size: 2,
    after: [],
    state: "todo",
    now: null,
    share: null,
    tasks: [],
    owners: [],
    started: null,
    ended: null,
    order,
    by: BY,
    reason: null,
    part: 0,
    ...more,
  };
  if (made.state === "done") made.part = 1;
  return made;
}

/** The percentage by the rule of section 8.4. */
const percent = (steps: readonly PlanStep[]): number => {
  const counted = steps.filter((s) => s.state !== "dropped");
  const total = counted.reduce((sum, s) => sum + s.size, 0);
  return total
    ? Math.round((100 * counted.reduce((sum, s) => sum + s.size * s.part, 0)) / total)
    : 0;
};

export function plan(
  title: string,
  features: { id: string; name?: string; after?: string[] }[],
  steps: PlanStep[],
): Plan {
  const counted = steps.filter((s) => s.state !== "dropped");
  const done = counted.length > 0 && counted.every((s) => s.state === "done");
  return {
    id: "plan",
    workspace: "workspace",
    number: 1,
    title,
    state: done ? "done" : "active",
    from: "reported",
    features: features.map(({ id, name = id, after = [] }, order): Feature => ({
      id,
      name,
      after,
      order,
      percent: percent(steps.filter((s) => s.feature === id)),
    })),
    steps,
    percent: { value: percent(steps), done: 0, total: 0, estimate: !done, was: null },
    created: 0,
    updated: 0,
    seq: 1,
  };
}

/** The drafts are 1440 x 900; the title bar and its edge take 39. */
export const DRAFT_SIZE = { width: 1440, height: 861 };

export const view = (more: Partial<View> = {}): View => ({
  ...DRAFT_SIZE,
  panel: false,
  waiting: [],
  asking: null,
  opened: null,
  came: [],
  went: [],
  ...more,
});

const NAMES: Record<string, [string, StepSize, string[]]> = {
  a1: ["Work out what is left", 3, []],
  a2: ["Warn over the limit", 2, ["a1"]],
  a3: ["Command to set a limit", 3, ["a2", "ax"]],
  a4: ["Test the limits", 2, ["a3"]],
  d1: ["Shorten the examples", 2, []],
  d2: ["Describe the limits", 1, ["d1", "a3"]],
  b1: ["Read the dates", 2, []],
  b2: ["Read the dates", 2, []],
  b3: ["Pick one of the two", 1, ["b1", "b2"]],
  b4: ["Merge and test", 2, ["b3"]],
  c1: ["Find the slow part", 2, []],
  c2: ["Read months once", 3, ["c1"]],
  c3: ["Time five years", 2, ["c2"]],
  c4: ["Store monthly sums", 3, ["c3"]],
  ax: ["Months in local time", 2, ["a1"]],
  cx: ["Print the table at once", 3, ["c3"]],
  cy: ["Time it again", 2, ["cx"]],
};
const FIRST = Object.keys(NAMES).filter((id) => !id.endsWith("x") && id !== "cy");
const WHY: Record<string, string> = {
  ax: "month end was wrong",
  cx: "printing is slow now",
  c4: "reading is fast now",
};
/** The part that is done of a step in progress, or 1. */
type Moment = { ids: string[]; at: Record<string, number>; went?: string };
const MOMENTS: Record<number, Moment> = {
  830: { ids: FIRST, at: {} },
  850: { ids: FIRST, at: { a1: 0.15, b1: 0.7, b2: 0.5, c1: 0.4 } },
  867: { ids: FIRST, at: { a1: 1, a2: 0.6, b1: 1, b2: 0.9, c1: 1, c2: 1, c3: 0.15, d1: 0.35 } },
  871: {
    ids: [...FIRST, "ax"],
    at: { a1: 1, a2: 1, ax: 0.3, b1: 1, b2: 1, b3: 0.3, c1: 1, c2: 1, c3: 0.6, d1: 0.65 },
  },
  873: {
    ids: [...FIRST, "ax"],
    at: { a1: 1, a2: 1, ax: 0.6, b1: 1, b2: 1, b3: 1, b4: 0.3, c1: 1, c2: 1, c3: 0.75, d1: 0.8 },
  },
  878: {
    ids: [...FIRST, "ax", "cx", "cy"],
    went: "c4",
    at: {
      ...{ a1: 1, a2: 1, ax: 1, a3: 0.65, b1: 1, b2: 1, b3: 1, b4: 1, c1: 1, c2: 1, c3: 1 },
      ...{ cx: 0.2, d1: 1 },
    },
  },
  904: {
    ids: [...FIRST, "ax", "cx", "cy"],
    went: "c4",
    at: Object.fromEntries(Object.keys(NAMES).map((id) => [id, 1])),
  },
};

/** The plan `expense-cli` of the drafts at one of its moments. */
export function sample(moment: number): Plan {
  const { ids, at, went } = MOMENTS[moment]!;
  return plan(
    "Version 0.4",
    [
      { id: "a", name: "Monthly limits" },
      { id: "d", name: "Usage guide" },
      { id: "b", name: "CSV import" },
      { id: "c", name: "Report speed" },
    ],
    ids.map((id, order) => {
      const [name, size, after] = NAMES[id]!;
      const part = at[id] ?? 0;
      const why = WHY[id];
      return step(id, id[0]!, order, {
        name,
        size,
        after: after.filter((other) => ids.includes(other)),
        state: id === went ? "dropped" : part === 1 ? "done" : part ? "doing" : "todo",
        part,
        reason: why
          ? { kind: id === went ? "dropped" : "added", text: why, at: 0, conversation: "claude/1" }
          : null,
      });
    }),
  );
}

const TASKS = [
  { name: "Check what is left", done: true },
  { name: "Show the overspend", done: false },
  { name: "Stay silent without a limit", done: false },
];

/** The Lite screens of the drafts that show the sample: the plan and what else is on the screen. */
export const SCREENS: Record<string, { address: string; plan: Plan; view: View }> = {
  run: { address: "view=run", plan: sample(867), view: view() },
  grow: { address: "view=grow", plan: sample(878), view: view({ came: ["cx"], went: ["c4"] }) },
  ask: {
    address: "view=ask",
    plan: sample(871),
    view: view({ panel: true, waiting: ["ax", "b3"], asking: "ax", came: ["ax"] }),
  },
  pick: {
    address: "view=pick",
    plan: sample(871),
    view: view({ panel: true, waiting: ["ax", "b3"], asking: "b3", came: ["ax"] }),
  },
  apply: {
    address: "view=apply",
    plan: sample(873),
    view: view({ panel: true, waiting: ["b4"], asking: "b4" }),
  },
  done: { address: "view=done", plan: sample(904), view: view() },
  plan: { address: "view=plan", plan: sample(830), view: view({ panel: true }) },
  open: {
    address: "view=open",
    plan: {
      ...sample(867),
      steps: sample(867).steps.map((s) => (s.id === "a2" ? { ...s, tasks: TASKS } : s)),
    },
    view: view({ opened: { step: "a2", height: null } }),
  },
  at830: { address: "view=at&m=830", plan: sample(830), view: view() },
  at850: { address: "view=at&m=850", plan: sample(850), view: view() },
  at867: { address: "view=at&m=867", plan: sample(867), view: view() },
  at871: {
    address: "view=at&m=871",
    plan: sample(871),
    view: view({ waiting: ["ax", "b3"], came: ["ax"] }),
  },
  at873: { address: "view=at&m=873", plan: sample(873), view: view({ waiting: ["b4"] }) },
  at878: {
    address: "view=at&m=878",
    plan: sample(878),
    view: view({ came: ["cx"], went: ["c4"] }),
  },
  at904: { address: "view=at&m=904", plan: sample(904), view: view() },
};

const SHOP: [string, string, string[], number][] = [
  ["join", "Sign-up", [], 1],
  ["login", "Sign-in", ["join"], 0.85],
  ["addr", "Addresses", ["login"], 0],
  ["grade", "Points", ["addr"], 0],
  ["items", "Add products", [], 1],
  ["list", "Product list", ["items"], 1],
  ["find", "Search", ["list"], 0],
  ["picks", "For you", ["find"], 0],
  ["item", "Product page", ["items"], 1],
  ["review", "Reviews", ["item"], 0],
  ["cart", "Cart", ["item"], 1],
  ["order", "Checkout", ["cart"], 1],
  ["card", "Card", ["order"], 1],
  ["refund", "Refunds", ["card"], 0.45],
  ["wallet", "Wallets", ["order"], 0],
  ["payout", "Payouts", ["wallet"], 0],
  ["ship", "Tracking", ["order"], 0.6],
  ["notice", "Notices", ["ship"], 0],
  ["desk", "Order desk", ["order"], 0],
  ["stats", "Statistics", ["desk"], 0],
];

/** The plan `shop-web` of the draft `far`: half of the links stand in the features, half in steps. */
export const shop = (): Plan =>
  plan(
    "Version 1.0",
    SHOP.map(([id, name, after], i) => ({ id, name, after: i % 2 ? after : [] })),
    SHOP.map(([id, name, after, part], order) =>
      step(id + "-1", id, order, {
        name,
        after: after.map((other) => other + "-1"),
        state: part === 1 ? "done" : part ? "doing" : "todo",
        part,
      }),
    ),
  );

/** The conversation of the draft `free`. */
export const TURNS: Turn[] = [
  { id: "Open the photo", state: "done", share: null, owners: ["claude/1"] },
  { id: "Read the text", state: "done", share: null, owners: ["claude/1"] },
  { id: "Find the amount", state: "doing", share: 0.5, owners: ["claude/1"] },
];

/** Numbers that look random and are the same every time (mulberry32). */
export function dice(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n: number): number => Math.floor(next() * n);
  return {
    chance: (p: number): boolean => next() < p,
    upTo,
    between: (least: number, most: number): number => least + upTo(most - least + 1),
    one: <T>(list: readonly T[]): T => list[upTo(list.length)]!,
  };
}
export type Dice = ReturnType<typeof dice>;

const LONG = "A name that takes all forty characters ok";
/** A step of the name of its feature stands without a heading, which has tests of its own. */
const LONG_FEATURE = "A feature that has all forty characters!";
const FORMS = ["chain", "fan", "diamonds", "web", "alone", "mixed"] as const;

/** A made-up plan: the form of each feature, links between features and states come from the dice. */
export function invented(roll: Dice, most = 400): Plan {
  const count = roll.chance(0.7) ? roll.between(1, Math.min(40, most)) : roll.between(1, most);
  const groups = roll.between(1, Math.max(1, Math.min(40, Math.ceil(count / roll.between(1, 12)))));
  const features = Array.from({ length: groups }, (_, g) => ({
    id: "f" + g,
    name: roll.chance(0.3) ? LONG_FEATURE : "Feature " + g,
    after: g > 0 && roll.chance(0.2) ? ["f" + roll.upTo(g)] : [],
  }));
  const links = roll.one([0, 0.05, 0.2]);
  const steps: PlanStep[] = [];
  const share = roll.chance(0.2) ? 1 : roll.one([0, 0.3, 0.7]);
  for (let g = 0, made = 0; g < groups; g++) {
    const size = g === groups - 1 ? count - made : Math.floor(count / groups);
    const form = roll.one(FORMS);
    const own: string[] = [];
    for (let i = 0; i < size; i++, made++) {
      const id = "s" + made;
      const after = new Set<string>();
      const back = (n: number): void => {
        const other = own[own.length - n];
        if (other) after.add(other);
      };
      if (form === "chain") back(1);
      else if (form === "fan") {
        if (own[0]) after.add(own[0]);
        if (i === size - 1) own.forEach((other) => after.add(other));
      } else if (form === "diamonds") {
        if (i % 3 === 0) [1, 2].forEach(back);
        else back(i % 3);
      } else if (form === "web")
        for (let n = roll.between(0, 3); n > 0 && own.length; n--) after.add(roll.one(own));
      else if (form === "mixed" && own.length && roll.chance(0.8)) after.add(roll.one(own));
      // Links between features, at times to three of them at once.
      if (steps.length > own.length && roll.chance(links))
        for (let n = roll.one([1, 1, 3]); n > 0; n--)
          after.add(roll.one(steps.slice(0, steps.length - own.length)).id);
      const state = roll.chance(share)
        ? "done"
        : roll.chance(0.1)
          ? "doing"
          : roll.chance(0.05)
            ? "dropped"
            : "todo";
      own.push(id);
      steps.push(
        step(id, "f" + g, made, {
          name: roll.chance(0.3) ? LONG.slice(0, 40) : "Step " + made,
          size: roll.one([1, 2, 3, 4, 5]),
          after: [...after],
          state,
          part: state === "doing" ? roll.upTo(100) / 100 : 0,
          tasks: Array.from({ length: roll.upTo(12) }, (_, t) => ({
            name: "Task " + t,
            done: false,
          })),
          reason: roll.chance(0.3)
            ? { kind: "added", text: LONG, at: 0, conversation: "claude/1" }
            : null,
        }),
      );
    }
  }
  return plan("Invented", features, steps);
}

/** A view for it: any window, with or without the panel, with steps that wait, came, went, opened. */
export function inventedView(roll: Dice, { steps }: Plan): View {
  const some = (p: number, from: readonly PlanStep[]): string[] =>
    from.filter(() => roll.chance(p)).map((s) => s.id);
  const waiting = some(
    0.3,
    steps.filter((s) => s.state === "doing"),
  );
  return view({
    width: roll.between(760, 2560),
    height: roll.between(560, 1400),
    panel: roll.chance(0.4),
    waiting,
    asking: waiting[0] ?? null,
    came: roll.chance(0.5) ? some(0.1, steps) : [],
    went: roll.chance(0.5)
      ? some(
          0.7,
          steps.filter((s) => s.state === "dropped"),
        )
      : [],
    opened: roll.chance(0.3) ? { step: roll.one(steps).id, height: null } : null,
  });
}

/** Whether a step comes after another one, directly or not. */
function follows(steps: ReadonlyMap<string, PlanStep>, id: string, other: string): boolean {
  const open = [id];
  const seen = new Set(open);
  for (const at of open)
    for (const p of steps.get(at)?.after ?? []) {
      if (p === other) return true;
      if (!seen.has(p)) {
        seen.add(p);
        open.push(p);
      }
    }
  return false;
}

/** A plan after one change as agents report them (8.3), what it did, and the marks of the view. */
export function changed(
  roll: Dice,
  before: Plan,
): { plan: Plan; op: string; came: string[]; went: string[] } {
  const steps = new Map(before.steps.map((s) => [s.id, { ...s }]));
  const living = [...steps.values()].filter((s) => s.state !== "dropped");
  const op = roll.one(["state", "state", "name", "add", "between", "split", "drop", "move"]);
  const came: string[] = [];
  const went: string[] = [];
  const one = living.length ? roll.one(living) : null;
  const features = before.features.map(({ id, name, after }) => ({ id, name, after }));
  let order = Math.max(-1, ...before.steps.map((s) => s.order)) + 1;
  const add = (feature: string, after: string[], kind: "added" | "split"): string => {
    const id = "n" + order;
    const reason = { kind, text: LONG, at: 0, conversation: "claude/1" };
    steps.set(id, step(id, feature, order++, { after, reason }));
    came.push(id);
    return id;
  };
  const instead = (id: string, others: string[]): void => {
    for (const s of steps.values())
      if (s.after.includes(id)) s.after = [...s.after.filter((p) => p !== id), ...others];
  };
  if (!one) add(features[0]!.id, [], "added");
  else if (op === "state") {
    one.state = roll.one((["todo", "doing", "done"] as const).filter((s) => s !== one.state));
    one.part = one.state === "done" ? 1 : one.state === "doing" ? roll.upTo(100) / 100 : 0;
  } else if (op === "name") {
    one.name = LONG;
    one.now = LONG;
  } else if (op === "add") add(one.feature, roll.chance(0.7) ? [one.id] : [], "added");
  else if (op === "between") {
    const id = add(one.feature, [], "added");
    instead(one.id, [id]);
    steps.get(id)!.after = [one.id];
  } else if (op === "split") {
    const first = add(one.feature, one.after, "split");
    const second = add(one.feature, roll.chance(0.5) ? [first] : one.after, "split");
    instead(one.id, [first, second]);
    one.state = "dropped";
    went.push(one.id);
  } else if (op === "drop") {
    // What came before it then comes before those that waited for it.
    instead(one.id, one.after);
    one.state = "dropped";
    one.reason = { kind: "dropped", text: LONG, at: 0, conversation: "claude/1" };
    went.push(one.id);
  } else {
    const other = roll.one(living);
    if (other !== one && !follows(steps, other.id, one.id)) one.after = [other.id];
  }
  for (const s of steps.values()) s.after = [...new Set(s.after)];
  return { plan: plan(before.title, features, [...steps.values()]), op, came, went };
}
