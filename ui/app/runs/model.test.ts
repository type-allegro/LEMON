import { describe, expect, it } from "vitest";
import type { RunState, TaskRole, TaskState } from "../../runtime";
import {
  actionsFor,
  describeChange,
  formatDuration,
  hostHasRuns,
  modelOf,
  noRuns,
  noteItems,
  recordClass,
  refusedChoices,
  withChosen,
  tips,
  unavailable,
  type RunActions,
} from "./model";
import { attempt, packet, runView } from "./testing";

const idle = (state: RunState): RunActions => actionsFor(runView({ state }));
const enabledRun = (a: RunActions) =>
  (["pause", "resume", "cancel", "approve", "reject", "recheck"] as const).filter(
    (k) => a[k].enabled,
  );

describe("which run action is valid now", () => {
  // Plain runs: not held (except where the state itself means a hold), not stale, no passed result.
  const table: [RunState, boolean, string[]][] = [
    ["running", false, ["pause", "cancel"]],
    ["pausing", true, ["resume", "cancel"]],
    ["paused", true, ["resume", "cancel", "reject"]],
    ["blocked", false, ["pause", "cancel", "reject"]],
    ["interrupted", false, ["resume", "cancel", "reject"]],
    ["verified", false, ["cancel", "reject"]],
    ["applying", false, []],
    ["approved", false, []],
    ["rejected", false, []],
    ["cancelling", false, []],
    ["cancelled", false, []],
    ["superseded", false, []],
  ];
  for (const [state, hold, expected] of table)
    it(`enables exactly ${expected.join(", ") || "nothing"} for a ${state} run`, () => {
      // A pausing run has a process running, so reject and recheck are refused for that reason too.
      const view = runView({
        state,
        hold,
        attempts:
          state === "pausing" || state === "cancelling"
            ? [
                attempt({
                  id: "x",
                  role: "implementation",
                  state: state === "pausing" ? "running" : "stopping",
                }),
              ]
            : [],
      });
      expect(enabledRun(actionsFor(view))).toEqual(expected);
    });

  it("enables approve only for a verified, passed run that is not stale", () => {
    const base = { state: "verified" as const, passed: true };
    expect(actionsFor(runView(base)).approve.enabled).toBe(true);
    expect(actionsFor(runView({ ...base, stale: true })).approve.enabled).toBe(false);
    expect(actionsFor(runView({ ...base, stale: true })).approve.tip).toMatch(/Recheck/);
    expect(actionsFor(runView({ ...base, passed: false })).approve.tip).toMatch(/did not pass/);
    expect(actionsFor(runView({ state: "running", passed: true })).approve.enabled).toBe(false);
    expect(actionsFor(runView({ state: "approved", passed: true })).approve.enabled).toBe(false);
  });

  it("offers recheck only for a stale run that is settled with nothing running", () => {
    for (const state of ["paused", "blocked", "interrupted", "verified"] as const) {
      expect(actionsFor(runView({ state, stale: true })).recheck.enabled, state).toBe(true);
      expect(actionsFor(runView({ state, stale: false })).recheck.enabled, state).toBe(false);
    }
    for (const state of ["running", "pausing", "applying", "approved", "cancelling"] as const)
      expect(actionsFor(runView({ state, stale: true })).recheck.enabled, state).toBe(false);
    const running = runView({
      state: "blocked",
      stale: true,
      attempts: [attempt({ id: "y", role: "regression", state: "running" })],
    });
    expect(actionsFor(running).recheck.enabled).toBe(false);
    expect(actionsFor(running).reject.enabled).toBe(false);
    expect(actionsFor(running).reject.tip).toMatch(/still running/);
  });

  it("says what pause really does", () => {
    expect(actionsFor(runView({ state: "running" })).pause.tip).toBe(
      "Holds the next task. A running task finishes.",
    );
    expect(tips.pause).toBe("Holds the next task. A running task finishes.");
  });

  it("allows resume for a held or interrupted run only, and not while cancelling", () => {
    expect(actionsFor(runView({ state: "blocked", hold: true })).resume.enabled).toBe(true);
    expect(actionsFor(runView({ state: "blocked", hold: false })).resume.enabled).toBe(false);
    expect(actionsFor(runView({ state: "cancelling", hold: true })).resume.enabled).toBe(false);
  });

  const task = (
    roles: [TaskState, TaskState, TaskState],
    state: RunState,
    extra: Parameters<typeof runView>[0] = {},
  ) => actionsFor(runView({ state, tasks: roles, ...extra })).tasks;

  it("follows the task table for retry, assign and cancel of one task", () => {
    const t = task(["failed", "running", "pending"], "blocked");
    expect(t.implementation.retry.enabled).toBe(true);
    expect(t.implementation.assign.enabled).toBe(true);
    expect(t.implementation.cancel.enabled).toBe(false);
    expect(t.regression.retry.enabled).toBe(false);
    expect(t.regression.assign.enabled).toBe(false);
    expect(t.regression.cancel.enabled).toBe(true);
    expect(t.verification.cancel.enabled).toBe(true);
    expect(t.verification.assign.enabled).toBe(false);
    expect(t.verification.assign.tip).toMatch(/worker/);
    for (const role of ["lost", "cancelled"] as const)
      expect(
        task([role, "succeeded", "pending"], "interrupted").implementation.retry.enabled,
        role,
      ).toBe(true);
  });

  it("lets a succeeded worker be retried only after a refused join or a failed verification", () => {
    const refused = {
      id: "j",
      implementation: "a",
      regression: "b",
      accepted: false,
      problems: [],
      digest: null,
      at: 1,
    };
    const blocked = task(["succeeded", "succeeded", "pending"], "blocked", { join: refused });
    expect(blocked.implementation.retry.enabled).toBe(true);
    expect(blocked.implementation.assign.enabled).toBe(true);
    const plain = task(["succeeded", "succeeded", "pending"], "blocked", {
      join: { ...refused, accepted: true },
    });
    expect(plain.implementation.retry.enabled).toBe(false);
    expect(
      task(["succeeded", "succeeded", "succeeded"], "verified", { passed: false }).regression.retry
        .enabled,
    ).toBe(true);
    expect(
      task(["succeeded", "succeeded", "succeeded"], "verified", { passed: true }).regression.retry
        .enabled,
    ).toBe(false);
  });

  it("retries verification only after an accepted join", () => {
    const join = {
      id: "j",
      implementation: "a",
      regression: "b",
      accepted: true,
      problems: [],
      digest: "d",
      at: 1,
    };
    expect(
      task(["succeeded", "succeeded", "failed"], "blocked", { join }).verification.retry.enabled,
    ).toBe(true);
    expect(task(["succeeded", "succeeded", "failed"], "blocked").verification.retry.enabled).toBe(
      false,
    );
  });

  it("allows nothing on a final run and nothing at all while the host is away", () => {
    const roles: TaskRole[] = ["implementation", "regression", "verification"];
    for (const state of ["approved", "rejected", "cancelled", "superseded", "applying"] as const) {
      const a = actionsFor(runView({ state, tasks: ["failed", "failed", "failed"] }));
      for (const role of roles) {
        expect(a.tasks[role].retry.enabled, state).toBe(false);
        expect(a.tasks[role].assign.enabled, state).toBe(false);
        expect(a.tasks[role].cancel.enabled, state).toBe(false);
      }
    }
    const away = "H is not connected.";
    const all = actionsFor(
      runView({
        state: "verified",
        passed: true,
        stale: false,
        tasks: ["failed", "failed", "failed"],
      }),
      away,
    );
    expect(enabledRun(all)).toEqual([]);
    expect(all.approve.tip).toBe(away);
    expect(all.tasks.implementation.retry.enabled).toBe(false);
    expect(all.tasks.implementation.retry.tip).toBe(away);
    expect(idle("running").pause.enabled).toBe(true);
  });

  it("shows requested and confirmed cancel as different words", () => {
    const requested = actionsFor(
      runView({ state: "cancelling", tasks: ["stopping", "running", "pending"] }),
    );
    expect(requested.cancel.tip).toMatch(/already requested/);
  });
});

describe("what a stale answer changed", () => {
  it("lists the differences between two reads", () => {
    const before = runView({ state: "paused", hold: true, tasks: ["ready", "ready", "pending"] });
    const after = runView({
      state: "running",
      hold: false,
      tasks: ["running", "ready", "pending"],
    });
    const text = describeChange(before, after);
    expect(text).toContain("It was paused and is now running.");
    expect(text).toContain("The hold was cleared.");
    expect(text).toContain("implementation task was ready and is now running");
    expect(describeChange(before, before)).toBe("Nothing else about the run changed.");
    expect(describeChange(null, after)).toBe("The run is running.");
  });
});

describe("assignees and durations", () => {
  it("accepts a model only for claude and codex and only with the host's alphabet", () => {
    expect(modelOf("local", "")).toEqual({ ok: true, model: null });
    expect(modelOf("local", "x")).toMatchObject({ ok: false });
    expect(modelOf("claude", " ")).toEqual({ ok: true, model: null });
    expect(modelOf("codex", "m-1.2_b")).toEqual({ ok: true, model: "m-1.2_b" });
    expect(modelOf("claude", "bad model")).toMatchObject({ ok: false });
    expect(modelOf("claude", "a".repeat(65))).toMatchObject({ ok: false });
    expect(modelOf("claude", "a".repeat(64))).toMatchObject({ ok: true });
  });

  it("formats durations from the host's times", () => {
    expect(formatDuration(1000, 1450)).toBe("450 ms");
    expect(formatDuration(1000, 3500)).toBe("2.5 s");
    expect(formatDuration(0, 125_000)).toBe("2 min 05 s");
    expect(formatDuration(null, 5)).toBeNull();
    expect(formatDuration(9, 5)).toBeNull();
  });
});

describe("what the host lists", () => {
  const ready = (methods: string[] | undefined) =>
    ({
      connection: {
        status: "ready" as const,
        info: {
          protocol: 1,
          host: "h",
          remote: false,
          os: "t",
          version: "0",
          ...(methods ? { methods } : {}),
        },
      },
      away: null,
      project: null,
    }) as unknown as Parameters<typeof unavailable>[0];

  it("disables everything when a run read is missing, and only then", () => {
    expect(hostHasRuns(ready(["hello", "run.list", "run.show", "run.events"]))).toBe(true);
    expect(hostHasRuns(ready(["hello", "run.list", "run.show"]))).toBe(false);
    expect(unavailable(ready(["hello"]))).toBe(noRuns);
    // A host that did not report its methods is not assumed to lack them.
    expect(hostHasRuns(ready(undefined))).toBe(true);
    expect(hostHasRuns(ready([]))).toBe(true);
  });

  it("reports the away sentence, and no project, in that order", () => {
    const base = ready(undefined);
    expect(unavailable({ ...base, away: "Away." }, { project: true })).toBe("Away.");
    expect(unavailable(base, { project: true })).toBe("Open a project first.");
    expect(unavailable(base)).toBeNull();
  });
});

describe("records of a packet", () => {
  // One of every kind of ID the host puts in a packet (host/src/context.rs).
  const every = [
    "goal",
    "a1",
    "a2",
    "pair",
    "proposal",
    "edge-1",
    "item-1",
    "case-1",
    "req-1",
    "obs-1",
    "note:pair",
    "note:reader-A",
  ];

  it("takes the class from the ID alone: only note:<node id> may be left out", () => {
    for (const id of every)
      expect(recordClass(id), id).toBe(id.startsWith("note:") ? "optional" : "required");
    expect(recordClass("note:")).toBe("required");
    expect(recordClass("note:a:b")).toBe("required");
    expect(recordClass("xnote:a")).toBe("required");
  });

  it("does not read the packet body for it", () => {
    // A body that calls an observation optional changes nothing.
    const p = packet({ included: ["obs-1", "note:pair"] });
    expect(noteItems([p], true).map((i) => [i.id, i.required])).toEqual([
      ["obs-1", true],
      ["note:pair", false],
    ]);
  });

  it("offers only note: IDs, whether included or left out, and lists the rest as required", () => {
    const left = packet({
      included: every.filter((id) => id !== "note:pair"),
      excluded: { "note:pair": "Left out by the user." },
    });
    expect(noteItems([left], false)).toEqual([
      { id: "note:reader-A", required: false, reason: null },
      { id: "note:pair", required: false, reason: "Left out by the user." },
    ]);
    const all = noteItems([left], true);
    expect(all.filter((i) => !i.required).map((i) => i.id)).toEqual(["note:reader-A", "note:pair"]);
    expect(all.filter((i) => i.required)).toHaveLength(every.length - 2);
  });

  it("lists included and left-out records, with the host's reason for each left out", () => {
    const left = packet({
      included: ["req-1", "note:n2"],
      excluded: { "note:n1": "Left out by the user." },
    });
    expect(noteItems([left], true)).toEqual([
      { id: "req-1", required: true, reason: null },
      { id: "note:n2", required: false, reason: null },
      { id: "note:n1", required: false, reason: "Left out by the user." },
    ]);
    expect(noteItems([left], false).map((i) => i.id)).toEqual(["note:n2", "note:n1"]);
  });

  it("keeps every chosen ID as a checked box, also when no packet mentions it", () => {
    expect(withChosen([], ["note:gone"])).toEqual([
      { id: "note:gone", required: false, reason: "Left out by your choice." },
    ]);
    const shown = [{ id: "note:pair", required: false, reason: null }];
    expect(withChosen(shown, ["note:pair"]).map((i) => i.reason !== null)).toEqual([true]);
    expect(withChosen(shown, [])).toEqual(shown);
  });

  it("knows which chosen IDs the host refuses for this project", () => {
    const nodes = [
      { id: "pair", detail: "text" },
      { id: "bare", detail: "" },
    ];
    expect(refusedChoices(["note:pair", "note:bare", "note:gone", "goal", "a1"], nodes)).toEqual([
      "note:bare",
      "note:gone",
      "goal",
      "a1",
    ]);
  });
});
