/**
 * Reads of the exact packets: what a dispatch would deliver (`context.preview`, `run.packet`
 * without an attempt) and what an attempt received (`run.packet` with its ID). All are reads.
 */
import type { Packet, Proposal, Provider, Role } from "../../contract";
import type { PacketResult } from "../../runtime";
import type { AppStore } from "../store";
import { unavailable } from "./model";
import type { WorkerRole } from "./state";

function ready(app: AppStore): string {
  const state = app.getState();
  const why = unavailable(state, { project: true });
  if (why || !state.project)
    throw Object.assign(new Error(why ?? "Open a project first."), { kind: "away" as const });
  return state.project.blueprint.id;
}

/** The packet that a dispatch of this role and provider would deliver now. */
export function previewPacket(
  app: AppStore,
  input: {
    focus: string;
    role: Role;
    provider: Provider;
    proposal?: Proposal;
    excluded: string[];
    budget: number;
  },
): Promise<Packet> {
  const project = ready(app);
  const { proposal, ...rest } = input;
  return app.getState().env.host.call("context.preview", {
    project,
    ...rest,
    ...(proposal ? { proposal } : {}),
  });
}

/** The packet a new attempt of `task` would get now, from the run's own base. */
export function newPacket(
  app: AppStore,
  run: string,
  task: WorkerRole,
  provider?: Provider,
): Promise<PacketResult> {
  const project = ready(app);
  return app.getState().env.host.call("run.packet", {
    project,
    run,
    task,
    ...(provider ? { provider } : {}),
  });
}

/** The stored packet of one attempt. It never changes. */
export function frozenPacket(
  app: AppStore,
  run: string,
  task: WorkerRole,
  attempt: string,
): Promise<PacketResult> {
  const project = ready(app);
  return app.getState().env.host.call("run.packet", { project, run, task, attempt });
}
