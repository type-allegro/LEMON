// What the canvas of Lite and the timeline of Pro draw of a project at a moment
// (docs/canvas-timeline.md sections 3 to 6). Both read it here, so both say the same. It holds what the
// host said and what follows from it. What nobody can say is null, and nothing stands in its place.
// Times are milliseconds like the host's.
import type { AppEvent, AppRequest, Call, CallId } from "../../shared/app.ts";
import type { Coded, Tool } from "../../shared/journal.ts";
import type { Feature, Percent, Plan, Reason, Source, StepSize } from "../../shared/plan.ts";
import type { Place } from "../state/far.ts";

/** The six ways a step is drawn (section 3). `waiting` is the only one that is yellow. */
export type StepLook = "todo" | "doing" | "waiting" | "stopped" | "done" | "dropped";

export interface SceneTask {
  name: string;
  /** Null at an earlier moment for a step that was not finished: how far it was is not kept. */
  done: boolean | null;
}

/** A step of the plan. The dropped ones are here too and count for nothing. */
export interface SceneStep {
  /** `PlanStep.id`, and so are the members without a comment. */
  id: string;
  feature: string;
  name: string;
  size: StepSize;
  after: readonly string[];
  look: StepLook;
  /**
   * Since when it has its look: to do since it came into the plan or an undo set it back, being done
   * since it began, waiting since its request, stopped since the last who worked on it left, done and
   * dropped since then. Null where nobody saw it.
   */
  since: number | null;
  /**
   * When an undo of the person set it back (`PlanStep.undone`, docs/inside.md section 6), as long as it
   * is to do again. Null for every other look and for a step that nobody set back.
   */
  undone: number | null;
  /**
   * Since when the conversation that works on it is at a usage limit (`Limit.at`, docs/inside.md section
   * 10). It is still being done, and nobody works on it until then. Null for every other look, while
   * another conversation works on it, and at an earlier moment.
   */
  limit: number | null;
  /** How far it is as the host says it, 0 to 1. Null at an earlier moment for an unfinished one. */
  part: number | null;
  tasks: readonly SceneTask[];
  /** The agent's own line on what it builds now. Null at an earlier moment. */
  now: string | null;
  /** The conversations that worked on it (`PlanStep.owners`), and their agents, each once. */
  calls: readonly CallId[];
  agents: readonly Tool[];
  /**
   * The paired computer of the conversation that waits at it, or else of the last one that worked on it
   * (section 15.2). Only a step that was begun has one, and none when that is this computer.
   */
  place?: Place;
  started: number | null;
  ended: number | null;
  /** What the agent expects it to take. Null when it did not say. */
  minutes: number | null;
  /** The oldest request that holds it, and the number of that request. */
  request: string | null;
  number: number | null;
  /** It was added or came out of a split (`PlanStep.reason`). `isNew` for `NEW_MS`, until it is done. */
  came: { at: number; why: string; isNew: boolean } | null;
  /** It was dropped (`PlanStep.reason`). */
  went: { at: number; why: string } | null;
  /** Who said so. A passed check changes no source. */
  by: Source;
}

export interface SceneFeature extends Pick<Feature, "id" | "name" | "after"> {
  /** As the host says it. At an earlier moment only 0 and 100 are known. */
  percent: number | null;
  /** How many of its steps have each look. */
  looks: Readonly<Record<StepLook, number>>;
  /** Its steps in the order of the plan, the dropped ones too. */
  steps: readonly string[];
  /** The conversations that worked on its steps, in the order of the steps. */
  calls: readonly CallId[];
}

export interface ScenePercent {
  /** `Percent.value`; at an earlier moment from `plan.changes`, null before the oldest it still has. */
  value: number | null;
  /** `Percent.estimate`: a step that counts is open. */
  estimate: boolean;
  /** How many steps count, and how many of them are done. */
  steps: number;
  done: number;
  /** `Percent.was`: the value before it fell, as long as the host says it. */
  was: Percent["was"];
  /** How many steps were set back by the undo that made it fall, and since. 0 for another fall. */
  undone: number;
}

/** A conversation of the project (`Call`). */
export interface SceneCall extends Pick<Call, "id" | "agent" | "title" | "state" | "ended"> {
  /** The step it is on: the one it waits at, else the one it began last. Null when it is on none. */
  step: string | null;
  /** The kind of its last event. Null where only the waits were asked for. */
  does: AppEvent["kind"] | null;
  /** Since when it is at a usage limit that ended its turn. Null at an earlier moment. */
  limit: number | null;
  /** The paired computer it is on (section 15.2). One of this computer has none. */
  place?: Place;
}

/** Something the person is asked, the oldest first. */
export interface SceneRequest {
  /** `AppRequest.id`; at an earlier moment the ID of its event. */
  id: string;
  /** 1, 2, 3 by age among those of the project: on the card, on the step and on the clip. */
  number: number;
  at: number;
  /** The whole minutes it waits. */
  minutes: number;
  title: Coded;
  call: CallId | null;
  agent: Tool | null;
  step: string | null;
  /** Its agent does not go on without the answer (docs/desktop.md 7.4), so its step waits. */
  holds: boolean;
  /** The steps to do that cannot begin before the answer: those after its step, near ones first. */
  blocks: readonly string[];
  /** What the card shows and answers. Null at an earlier moment. */
  request: AppRequest | null;
}

/** Why a step is expected when it is: it goes on, it took its time already, it waits, it is to do. */
export type Expectation = "doing" | "over" | "waiting" | "todo" | "stopped";

/** When a step that is not done is expected to begin and to end (section 4). Always an estimate. */
export interface Expected {
  why: Expectation;
  /** When it began or is expected to begin or to go on. Null when nobody can say. */
  begin: number | null;
  end: number | null;
  /** The conversation that is expected to do it. Null when none is there. */
  call: CallId | null;
  /** The step whose end it begins at: one it comes after, or the one before it of its conversation. */
  behind: string | null;
}

/**
 * Why the plan has no end: a step stands still and nobody works on it, nobody said how long a step
 * takes and none is done to tell it from, or no step counts.
 */
export type NoEnd = "stopped" | "unknown" | "empty";

/** The end of the plan (section 4). It is told to the minute. */
export interface Forecast {
  /** Null when there is none, and `none` says why. */
  at: number | null;
  /** `step`: the one it is about. */
  none: { why: NoEnd; step: string | null } | null;
  /** False once every step is done: then it is the time the last one ended. */
  estimate: boolean;
  /** The step that ends last. */
  last: string | null;
  /** The steps that count and are not done, by their IDs. */
  steps: Readonly<Record<string, Expected>>;
}

export interface End extends Forecast {
  /** By the ID of each request that holds something: the end if it were answered now. */
  answered: Readonly<Record<string, number | null>>;
}

export interface ChangedStep {
  /** The step. */
  id: string;
  kind: Reason["kind"];
  name: string;
  why: string;
  /** When it was expected right before the change. Null for one that was not there. */
  was: Expected | null;
}

/** The last change of the plan that had a reason: a report of progress is none. */
export interface PlanChanged {
  at: number;
  /** Added, or parts of a split. */
  added: readonly ChangedStep[];
  dropped: readonly ChangedStep[];
  /** Resized, or moved behind other steps. */
  altered: readonly ChangedStep[];
  /** From `plan.changes`, null while that is not known. */
  percent: { before: number; after: number } | null;
  /** The end of the plan right before and right after. */
  end: { before: number | null; after: number | null };
}

export interface Scene {
  /** The moment it shows. */
  at: number;
  /** An earlier moment (section 6): nothing can be answered in it. */
  past: boolean;
  project: string;
  /** Null for a project without a plan. Then there are no features, no steps and no end. */
  plan: Pick<Plan, "id" | "title" | "number" | "state" | "from" | "created"> | null;
  percent: ScenePercent | null;
  /** In the order of the plan, and so are the steps. */
  features: readonly SceneFeature[];
  steps: readonly SceneStep[];
  calls: readonly SceneCall[];
  requests: readonly SceneRequest[];
  changed: PlanChanged | null;
  end: End | null;
}
