// The step of an edit (docs/extension.md sections 6.8, 6.9 and 13): the plan step the agent was on
// when it made the edit, and, as a suffix, what kind of thing the agent's interpretation says that
// edit was. One function, so the CodeLens ("step 3: check the limit on add") and a row of Changes
// ("Step 3: check the limit on add, then Fixed") name the same step.
import type { PlanItem, Provenance, Step, StepKind } from "./session";

/** The step an edit belongs to. */
export interface EditStep {
  /** 1-based: the item's place in the plan, or the step's place among the episode's current steps. */
  number: number;
  text: string;
  /** The kind of the earliest work step (`isWork`) that lists the edit; null when none. */
  kind: StepKind | null;
}

/** An `EditStep` with who says so: the provenance of the plan its item is of, or of the step. */
export interface SaidEditStep extends EditStep {
  provenance: Provenance;
}

/** The edit a step is asked for: its episode, its event ID and its time. */
export interface EditRef {
  episode: number | null;
  event: number | null;
  at: number | null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** An item's text as plan items are compared (the host's `plan::key`): lower case, one space between words. */
const key = (text: string) => oneLine(text).toLowerCase();

/** Time order of steps: by time, then by ID. */
const byTime = (a: Step, b: Step) => a.at - b.at || a.id - b.id;

/** The plan in force at an edit, and what the agent said of it before and after the edit. */
interface Plan {
  items: PlanItem[];
  provenance: Provenance;
  /** The agent keeps the plan up to date: by then it had finished an item, or updated one. */
  kept: boolean;
  /** The status of each item by its text (`key`) after the agent's next report of it, if one came. */
  next: Map<string, PlanItem["status"]> | undefined;
}

/**
 * Applies the items of a later step to a plan, as status updates. An update names its item by its
 * text; one of a todo list that names no item of the plan is added to it, one of `report_step` is
 * not. Returns whether the step said anything of the plan.
 */
function update(plan: PlanItem[], step: Step): boolean {
  let said = false;
  for (const item of step.items) {
    const found = plan.find((i) => key(i.text) === key(item.text));
    if (found) found.status = item.status;
    else if (item.source !== "report_step") plan.push({ ...item });
    else continue;
    said = true;
  }
  return said;
}

/**
 * The plan in force at the edit's time `at`, the way the host computes the session's plan (section
 * 9.1) from the steps up to that time: the newest plan step with items at or before `at`, also one
 * a newer plan replaced later, with the items of each later step up to `at` applied as status
 * updates in time order. `undefined` when no plan step came at or before `at`, and when the agent
 * was not on the plan any more: in the edit's `episode` it neither stated the plan nor updated an
 * item of it, or it took a `done` step since it last did.
 */
function planAt(steps: readonly Step[], episode: number, at: number): Plan | undefined {
  const listed = steps.filter((s) => s.items.length > 0).sort(byTime);
  const ordered = listed.filter((s) => s.at <= at);
  let base = -1;
  ordered.forEach((s, i) => {
    if (s.kind === "plan") base = i;
  });
  const stated = ordered[base];
  if (!stated) return undefined;
  const items = stated.items.map((i) => ({ ...i }));
  let touched = stated.episode === episode ? stated : undefined;
  let kept = items.some((i) => i.status === "completed" || i.status === "blocked");
  for (const step of ordered.slice(base + 1)) {
    if (!update(items, step)) continue;
    kept = true;
    if (step.episode === episode) touched = step;
  }
  if (!touched) return undefined;
  const last = touched;
  const over = (s: Step) =>
    s.episode === episode && s.kind === "done" && s.at <= at && byTime(s, last) >= 0;
  if (steps.some(over)) return undefined;
  let next: Plan["next"];
  for (const step of listed.filter((s) => s.at > at)) {
    const then = (step.kind === "plan" ? step.items : items).map((i) => ({ ...i }));
    if (step.kind !== "plan" && !update(then, step)) continue;
    next = new Map(then.map((i) => [key(i.text), i.status]));
    break;
  }
  return { items, provenance: stated.provenance, kept, next };
}

/**
 * The item of a plan that an edit was for. In a plan the agent keeps up to date it is the one in
 * progress, as the agent says (`said`), or with none in progress LEMON's guess, the next one that
 * waits. An item that the statement of the plan itself set in progress is no such word: many an
 * agent states its plan once and never comes back to it, and the item stands so for the rest of the
 * session. In a plan that was only stated by then, the agent's next report of it tells: the one item
 * it finishes, else the one in progress when it finishes none. With several finished at once, and
 * without such a report, nobody can say. A plan of one item is about that item all along.
 */
function itemOf(plan: Plan): { index: number; item: PlanItem; said: boolean } | undefined {
  const { items, kept, next } = plan;
  const working = items.find((i) => i.status === "in_progress");
  let item = working;
  if (kept) {
    item ??= items.find((i) => i.status === "pending");
  } else if (items.length > 1) {
    const finished = items.filter((i) => next?.get(key(i.text)) === "completed");
    if (finished.length > 1) return undefined;
    item = finished[0] ?? (working && next?.has(key(working.text)) ? working : undefined);
  }
  return item && { index: items.indexOf(item), item, said: item === working };
}

/**
 * A check, the closing line and the `Not verified` inference say how the edit was checked, as the
 * badge beside it does: never its step. Hosts before G8-FACTPOL-1 listed the edit in the last. That
 * the agent looked through files is what it did before the edit.
 */
const isWork = (step: Step) =>
  step.kind !== "verify" &&
  step.kind !== "done" &&
  step.source !== "rule:unverified" &&
  step.source !== "rule:investigating";

/**
 * The step of `edit` among `steps`, the steps of the edit's session.
 *
 * With a plan, the step is the plan item the agent was on at the edit's time, numbered by its place
 * in the plan in force then (`planAt` over the session's steps: a plan stated in one episode stays the
 * session's plan until a newer one replaces it, section 9.1), as far as the agent's reports before and
 * after the edit tell which one that was (`itemOf`). A plan speaks only for edits of an episode in
 * which the agent stated or updated it before them, and not after the agent's `done` step: one that is
 * sent once names nothing in the next instruction. The kind is that of the earliest work step of the
 * edit's episode that lists the edit as evidence, other than a `progress` step: that the agent got on
 * with the item is what the item says.
 *
 * Without a plan that names an item, it is the newest work step of the edit's episode that lists the
 * edit and is at or before its time, else the earliest one after it, numbered among the episode's
 * current steps in the order they were taken (a step another step replaced is not current and is not
 * counted), and it has no kind of its own. A `verify` or `done` step, the `Not verified` inference
 * (`rule:unverified`) or one that only looked (`rule:investigating`) is never the answer. With
 * nothing to name, `undefined`. `textOf` writes a step's words in the person's language (a step may
 * carry a coded text).
 */
export function editStep(
  steps: readonly Step[],
  edit: EditRef,
  textOf: (step: Step) => string,
): EditStep | undefined {
  const found = saidEditStep(steps, edit, textOf);
  return found && { number: found.number, text: found.text, kind: found.kind };
}

/** `editStep` with its provenance, for the Why card (section 6.9). */
export function saidEditStep(
  steps: readonly Step[],
  edit: EditRef,
  textOf: (step: Step) => string,
): SaidEditStep | undefined {
  if (edit.episode === null || edit.event === null) return undefined;
  const event = edit.event;
  const mine = steps.filter((s) => s.episode === edit.episode);
  const replaced = new Set(mine.flatMap((s) => (s.supersedes === null ? [] : [s.supersedes])));
  const current = mine.filter((s) => !replaced.has(s.id)).sort(byTime);
  const listing = current.filter((s) => isWork(s) && s.events.includes(event));
  const at = edit.at;
  if (at !== null) {
    const plan = planAt(steps, edit.episode, at);
    const found = plan ? itemOf(plan) : undefined;
    const text = found ? oneLine(found.item.text) : "";
    if (plan && found && text) {
      const kind = listing.find((s) => s.kind !== "progress")?.kind ?? null;
      const provenance = found.said ? plan.provenance : "inference";
      return { number: found.index + 1, text, kind, provenance };
    }
  }
  // No plan to say: the work step the agent had taken when it made the edit, else the next one.
  const before = at === null ? [] : listing.filter((s) => s.at <= at);
  const step = before.at(-1) ?? listing[0];
  if (!step) return undefined;
  const text = oneLine(textOf(step));
  if (!text) return undefined;
  return { number: current.indexOf(step) + 1, text, kind: null, provenance: step.provenance };
}
