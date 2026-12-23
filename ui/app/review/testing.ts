/**
 * Test helpers for the review area. Product code must never import this file.
 * The fake host from ../testing has no propose, impact, history or change, so tests add them with
 * host.on. `serve` also keeps a project of its own so that a confirmation can append a record.
 */
import { vi } from "vitest";
import {
  current,
  type Blueprint,
  type Change,
  type Entry,
  type Impact,
  type ProjectState,
  type Proposal,
  type Written,
} from "../../contract";
import { createCommands } from "../commands";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureStates, hostError, type FakeHost } from "../testing";
import { review } from "./index";

export const lab = fixtureStates["frame-lab"];
export const id = lab.blueprint.id;
export const impact = (lab as unknown as { impact: Impact }).impact;
export const suggestion: Proposal = impact.proposal;

export function setup() {
  const host = createFakeHost();
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  const commands = [...createCommands(store), ...(review.commands?.(store) ?? [])];
  return { host, env, store, commands };
}

export async function opened() {
  const made = setup();
  await made.store.getState().connect();
  await made.store.getState().openProject(id);
  return made;
}

/**
 * Answers propose, impact and confirm the way a host does: propose returns the suggestion,
 * impact echoes the proposal it was given, confirm appends one confirmed record that replaces the
 * current one for that address and leaves every other record exactly as it was.
 * Returns the project the host holds, which `project.open` also serves. `state` is the project it
 * starts with, the Frame lab by default.
 */
export function serve(host: FakeHost, state: ProjectState = lab) {
  const held: { state: ProjectState } = { state: structuredClone(state) };
  let serial = 0;
  host.on("project.open", () => structuredClone(held.state));
  host.on("project.propose", () => ({ proposal: structuredClone(suggestion) }));
  host.on("project.impact", (p) => ({ ...structuredClone(impact), proposal: p.proposal }));
  host.on("project.confirm", (p): Written => {
    const { blueprint } = held.state;
    if (p.base !== blueprint.revision) throw hostError("stale", "The project changed.");
    const old = current(blueprint, p.proposal.node, p.proposal.field);
    const record: Entry = {
      id: `C${90 + ++serial}`,
      node: p.proposal.node,
      field: p.proposal.field,
      value: p.proposal.value,
      kind: "decision",
      origin: "confirmed",
      reason: p.proposal.reason,
      supersedes: old?.id ?? null,
    };
    const next: Blueprint = {
      ...structuredClone(blueprint),
      revision: blueprint.revision + 1,
      records: [...structuredClone(blueprint.records), record],
    };
    const change: Change = {
      id: p.change,
      summary: `Confirmed ${record.field}`,
      via: "confirm",
      at: 0,
      revision: next.revision,
      touched: [record.id],
      before: held.state.fingerprint,
      after: `after-${serial}`,
    };
    held.state = { ...held.state, blueprint: next, fingerprint: `after-${serial}` };
    return { ...structuredClone(held.state), change };
  });
  return held;
}

/** A change as the host reports it. */
export function change(over: Partial<Change> & { id: string }): Change {
  return {
    summary: "Changed something",
    via: "direct",
    at: 1_700_000_000_000,
    revision: 2,
    touched: [],
    before: "a",
    after: "b",
    ...over,
  };
}
