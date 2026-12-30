// The plan of a project (docs/desktop.md section 8). Field names are those of the Rust structs in
// host/src/plan/model.rs.
import type { Tool } from "./journal.ts";

export type PlanState = "proposed" | "active" | "done" | "replaced";
export type PlanStepState = "todo" | "doing" | "done" | "dropped";
export type StepSize = 1 | 2 | 3 | 4 | 5;

/** Where a value comes from. A passed check changes no source. */
export interface Source {
  kind: "claim" | "inference" | "fact" | "person";
  /** The conversation that reported it, `<agent>/<conversation>`. */
  conversation: string | null;
  at: number;
}

export interface Reason {
  kind: "added" | "split" | "dropped" | "resized" | "moved";
  text: string;
  at: number;
  conversation: string;
}

export interface PlanTask {
  name: string;
  done: boolean;
}

export interface PlanStep {
  /** The agent's own short word, one of its kind in the plan. */
  id: string;
  feature: string;
  name: string;
  size: StepSize;
  after: string[];
  state: PlanStepState;
  /** What is being built at this moment, one line. */
  now: string | null;
  /** The part that is done as the agent gave it, 0 to 1. The tasks go before it. */
  share: number | null;
  tasks: PlanTask[];
  /** The conversations that reported work on it. */
  owners: string[];
  started: number | null;
  ended: number | null;
  order: number;
  by: Source;
  reason: Reason | null;
  /** 0 to 1, how far the step is by the rule of section 8.4. */
  part: number;
  /**
   * The minutes the agent expects the step to take (docs/canvas-timeline.md section 4), null when it
   * gave none. Absent from a host that does not say.
   */
  minutes?: number | null;
  /**
   * When an undo of the person set it back to `todo` (docs/inside.md section 6): the work it was
   * done with is not in the folder any more. Null once an agent takes it up again. Absent from a host
   * that does not say.
   */
  undone?: number | null;
}

export interface Feature {
  id: string;
  name: string;
  after: string[];
  order: number;
  /** The percentage of its own steps, 0 to 100. */
  percent: number;
}

export interface Percent {
  value: number;
  /** Sum of the sizes that are done, and of all that count. */
  done: number;
  total: number;
  estimate: boolean;
  /** Why the value fell, until it passed the old one again. */
  was: { value: number; reason: string; at: number } | null;
}

export interface Plan {
  id: string;
  workspace: string;
  number: number;
  title: string;
  state: PlanState;
  /** `todo`: drawn from an agent's own to-do list (section 8.7). */
  from: "reported" | "todo";
  features: Feature[];
  steps: PlanStep[];
  percent: Percent;
  created: number;
  updated: number;
  seq: number;
}

export type PlanOp =
  | "set"
  | "start"
  | "now"
  | "task_done"
  | "done"
  | "reopen"
  | "add"
  | "split"
  | "drop"
  | "resize"
  | "rename"
  | "move"
  /** An undo of the person set the step back (docs/inside.md section 6): `conversation` is null. */
  | "undo";

export interface PlanChange {
  id: number;
  plan: string;
  at: number;
  conversation: string | null;
  op: PlanOp;
  step: string | null;
  reason: string | null;
  /** The percentage before and after. */
  before: number;
  after: number;
}

/** What `set_plan` and `plan.set` take (section 8.5). */
export interface PlanInput {
  title: string;
  features: {
    name: string;
    after?: string[];
    steps: {
      id: string;
      name: string;
      size: StepSize;
      /** More than 0 and at most 1440, kept to one decimal. */
      minutes?: number;
      after?: string[];
      state?: "todo" | "doing" | "done";
      tasks?: (string | PlanTask)[];
    }[];
  }[];
  replace?: string;
  ask?: boolean;
}

/** One change of `report_progress` and `plan.report`. */
export type PlanReport =
  | { op: "start"; step: string; now?: string }
  | { op: "now"; step: string; text: string; share?: number }
  | { op: "task_done"; step: string; task: string }
  | { op: "done"; step: string }
  | { op: "reopen"; step: string; reason?: string }
  | {
      op: "add";
      step: string;
      name: string;
      size: StepSize;
      minutes?: number;
      feature: string;
      after?: string[];
      before?: string[];
      tasks?: (string | PlanTask)[];
      reason: string;
    }
  | {
      op: "split";
      step: string;
      into: PlanInput["features"][number]["steps"];
      reason: string;
    }
  | { op: "drop"; step: string; reason: string }
  /** Without `minutes` the step keeps the ones it has. */
  | { op: "resize"; step: string; size: StepSize; minutes?: number; reason: string }
  | { op: "rename"; step: string; name: string }
  | { op: "move"; step: string; after: string[]; reason?: string };

export interface PlanMethods {
  /** The plan that is proposed or active, else the newest one. */
  "plan.show": { params: { workspace: string } | { plan: string }; result: Plan | null };
  "plan.list": { params: { workspace: string }; result: { plans: Plan[] } };
  "plan.changes": { params: { plan: string; limit?: number }; result: { changes: PlanChange[] } };
  "plan.set": {
    params: { agent: Tool; conversation: string; plan: PlanInput; change: string };
    result: Plan;
  };
  "plan.report": {
    params: { agent: Tool; conversation: string; changes: PlanReport[]; change: string };
    result: Plan;
  };
}
