// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ApproveResult, RunView } from "../../runtime";
import { formatTime } from "./model";
import { Sessions } from "./Sessions";
import { tuning } from "./state";
import {
  attempt,
  hostError,
  hostKey,
  labId,
  lostReply,
  proposal,
  runView,
  setup,
  withRuns,
  type World,
} from "./testing";
import { fixtureStates, isOff } from "../testing";

vi.mock("../extensions", async () => ({ extensions: [(await import("./index")).runs] }));

const lab = fixtureStates["frame-lab"];
const nodeTitle = lab.blueprint.nodes.find((n) => n.id === proposal.node)!.title;
const defaults = { ...tuning };

beforeEach(() => Object.assign(tuning, defaults));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const world = (...runs: RunView[]): World => ({ runs, events: {} });

async function selected(views: RunView[], which = 0) {
  const made = await setup({ world: world(...views), ui: <Sessions /> });
  const list = await screen.findByRole("list", { name: "Runs" });
  await waitFor(() =>
    expect(within(list).getAllByRole("button")[which]!.textContent).not.toContain("Loading"),
  );
  fireEvent.click(within(list).getAllByRole("button")[which]!);
  const detail = await screen.findByRole("article", { name: "Selected run" });
  return { ...made, detail };
}
const button = (scope: HTMLElement, name: string) =>
  within(scope).getByRole("button", { name }) as HTMLButtonElement;

describe("runs that cannot be read", () => {
  const sentence = "Stored data failed validation and was left unchanged.";

  it("names each one with the host's sentence beside the runs that can be read", async () => {
    const good = runView({ id: "run-good", state: "verified", passed: true });
    await setup({
      world: { runs: [good], events: {}, problems: [{ run: "run-bad", message: sentence }] },
      ui: <Sessions />,
    });
    const bad = await screen.findByRole("list", { name: "Runs that cannot be read" });
    expect(
      within(bad)
        .getAllByRole("alert")
        .map((li) => li.textContent),
    ).toEqual(["Run run-bad cannot be read and nothing of it runs. " + sentence]);
    // It is no row of the list: nothing of it can be selected, approved or retried.
    const list = screen.getByRole("list", { name: "Runs" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    expect(within(list).queryByText(/run-bad/)).toBeNull();
  });

  it("does not say No runs yet when the only run is one that cannot be read", async () => {
    await setup({
      world: { runs: [], events: {}, problems: [{ run: "run-bad", message: sentence }] },
      ui: <Sessions />,
    });
    await screen.findByRole("list", { name: "Runs that cannot be read" });
    expect(screen.queryByText(/No runs yet/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Runs" })).toBeNull();
  });
});

describe("sessions list", () => {
  it("shows state, proposal with node title, assignees, base revision, created time and Stale", async () => {
    const newer = runView({
      id: "run-new",
      state: "verified",
      passed: true,
      stale: true,
      createdAt: 1_700_000_100_000,
      assignments: [
        { provider: "claude", model: "m-1" },
        { provider: "codex", model: null },
      ],
      baseRevision: 7,
    });
    await setup({
      world: world(newer, runView({ id: "run-old", state: "paused", hold: true })),
      ui: <Sessions />,
    });
    const list = await screen.findByRole("list", { name: "Runs" });
    await waitFor(() =>
      expect(within(list).getAllByRole("button")[0]!.textContent).toContain("Claude Code (m-1)"),
    );
    const [first, second] = within(list).getAllByRole("button");
    expect(first!.textContent).toContain("Verified");
    expect(first!.textContent).toContain(`${proposal.field} to ${proposal.value}`);
    expect(first!.textContent).toContain(nodeTitle);
    expect(first!.textContent).toContain("Regression: Codex.");
    expect(first!.textContent).toContain("Base revision 7");
    expect(first!.textContent).toContain(formatTime(newer.run.createdAt));
    expect(first!.textContent).toContain("This computer");
    expect(first!.textContent).not.toContain(hostKey);
    expect(first!.textContent).toContain("Stale");
    expect(second!.textContent).toContain("Paused");
    expect(second!.textContent).toContain("Local stand-in");
    expect(second!.textContent).not.toContain("Stale");
  });

  it("says plainly that there are no runs, and names a host without runs", async () => {
    await setup({ ui: <Sessions /> });
    expect(await screen.findByText(/No runs yet/)).toBeTruthy();
    cleanup();
    await setup({
      info: { ...withRuns, methods: ["hello", "run.list", "run.show"] },
      ui: <Sessions />,
    });
    expect(screen.getByText("This host has no runs.")).toBeTruthy();
  });
});

describe("one run", () => {
  it("shows tasks, attempts with process ID, times and duration, the join and the verification", async () => {
    const start = 1_700_000_000_000;
    const view = runView({
      state: "verified",
      passed: false,
      tasks: ["succeeded", "succeeded", "succeeded"],
      attempts: [
        attempt({
          id: "att-1",
          role: "implementation",
          provider: "claude",
          model: "m-1",
          pid: 5151,
          startedAt: start,
          endedAt: start + 2500,
        }),
        attempt({ id: "att-2", role: "verification", provider: null, pid: 99, packetSha256: null }),
      ],
      join: {
        id: "j-1",
        implementation: "att-1",
        regression: "att-3",
        accepted: true,
        problems: [],
        digest: "dd",
        at: start,
      },
      verification: {
        attempt: "att-2",
        join: "j-1",
        passed: false,
        observations: [],
        at: start,
        checks: [
          {
            id: "c1",
            node: proposal.node,
            title: "Cards stay apart",
            inputs: [],
            expected: "2 groups",
            observed: "1 group",
            passed: false,
          },
          {
            id: "c2",
            node: proposal.node,
            title: "Names kept",
            inputs: [],
            expected: "yes",
            observed: "yes",
            passed: true,
          },
        ],
      },
    });
    const { detail } = await selected([view]);
    const attempts = within(detail).getByRole("region", { name: "Attempts" });
    expect(attempts.textContent).toContain("Implementation #1");
    expect(attempts.textContent).toContain("5151");
    expect(attempts.textContent).toContain(formatTime(start));
    expect(attempts.textContent).toContain(formatTime(start + 2500));
    expect(attempts.textContent).toContain("2.5 s");
    expect(attempts.textContent).toContain("Claude Code (m-1)");
    const join = within(detail).getByRole("region", { name: "Join" });
    expect(join.textContent).toContain("accepted");
    const check = within(detail).getByRole("region", { name: "Verification" });
    expect(check.textContent).toContain("did not pass");
    expect(check.textContent).toContain("Expected 2 groups");
    expect(check.textContent).toContain("Observed 1 group");
    expect(check.textContent).toContain("Failed");
    expect(check.textContent).toContain("Passed");
  });

  it("shows a refused join with every problem and both sides, and the block reason", async () => {
    const side = (role: "implementation" | "regression", value: string) => ({
      role,
      state: "succeeded" as const,
      attempt: "att-" + role,
      provider: "local" as const,
      failure: null,
      result: {
        attempt: "att-" + role,
        role,
        fingerprint: "f",
        proposalDigest: "d",
        reply: { value, decisions: [], assumptions: [], guards: [], cases: [], failures: [] },
        writes: [],
        artifacts: [],
        digest: "x",
      },
    });
    const problems = [
      { kind: "valueContradiction" as const, message: "The two values differ." },
      { kind: "writeOverlap" as const, message: "Both write one file." },
    ];
    const view = runView({
      state: "blocked",
      tasks: ["succeeded", "succeeded", "pending"],
      join: {
        id: "j",
        implementation: "att-implementation",
        regression: "att-regression",
        accepted: false,
        problems,
        digest: null,
        at: 5,
      },
      block: {
        kind: "valueContradiction",
        since: 5,
        problems,
        sides: [side("implementation", "left-value"), side("regression", "right-value")],
      },
    });
    const { detail } = await selected([view]);
    const block = within(detail).getByRole("region", { name: "Block reason" });
    expect(block.textContent).toContain("The two results disagree on the value.");
    const join = within(detail).getByRole("region", { name: "Join" });
    expect(join.textContent).toContain("refused");
    const list = within(join).getByRole("list", { name: "Join problems" });
    expect(list.textContent).toContain("The two values differ.");
    expect(list.textContent).toContain("Both write one file.");
    const sides = within(join).getByRole("list", { name: "Both sides" });
    expect(sides.textContent).toContain("value left-value");
    expect(sides.textContent).toContain("value right-value");
  });

  it("shows a requested cancel and a confirmed cancel as different states", async () => {
    const asking = runView({
      state: "cancelling",
      tasks: ["stopping", "succeeded", "pending"],
      cancel: { requestedAt: 1_700_000_000_000, confirmedAt: null },
      attempts: [
        attempt({ id: "att-1", role: "implementation", state: "stopping", endedAt: null }),
      ],
    });
    const { detail } = await selected([asking]);
    expect(detail.textContent).toContain("Cancelling");
    expect(detail.textContent).toContain("Stopping (cancel requested)");
    expect(detail.textContent).toContain("Not yet. A process is still stopping.");
    cleanup();
    const done = runView({
      state: "cancelled",
      tasks: ["cancelled", "succeeded", "cancelled"],
      cancel: { requestedAt: 1_700_000_000_000, confirmedAt: 1_700_000_003_000 },
    });
    const again = await selected([done]);
    expect(again.detail.textContent).toContain(formatTime(1_700_000_003_000));
    expect(again.detail.textContent).not.toContain("Not yet");
  });

  it("says what pause does and enables only the actions the run allows", async () => {
    const { detail } = await selected([
      runView({ state: "running", tasks: ["running", "running", "pending"] }),
    ]);
    expect(isOff(button(detail, "Pause"))).toBe(false);
    expect(button(detail, "Pause").title).toBe("Holds the next task. A running task finishes.");
    for (const name of ["Resume", "Recheck", "Reject…", "Approve"]) {
      expect(isOff(button(detail, name)), name).toBe(true);
      expect(button(detail, name).title, name).not.toBe("");
    }
    expect(isOff(button(detail, "Cancel"))).toBe(false);
    const tasks = within(detail).getByRole("region", { name: "Tasks" });
    const cancels = within(tasks).getAllByRole("button", {
      name: "Cancel task",
    }) as HTMLButtonElement[];
    expect(cancels.map((b) => isOff(b))).toEqual([false, false, false]);
    expect(isOff(within(tasks).getAllByRole("button", { name: "Retry" })[0]!)).toBe(true);
  });

  it("blocks approve for a stale run, says why, and offers recheck", async () => {
    const stale = runView({
      state: "verified",
      passed: true,
      stale: true,
      tasks: ["succeeded", "succeeded", "succeeded"],
    });
    const { detail, host } = await selected([stale]);
    expect(detail.textContent).toContain("meaning changed after this run was dispatched");
    expect(isOff(button(detail, "Approve"))).toBe(true);
    expect(button(detail, "Approve").title).toMatch(/Recheck first/);
    expect(isOff(button(detail, "Recheck"))).toBe(false);
    fireEvent.click(button(detail, "Approve"));
    expect(host.sentOf("run.approve")).toHaveLength(0);
  });
});

describe("run commands", () => {
  it("approves through the host and then reloads the project", async () => {
    const verified = runView({
      state: "verified",
      passed: true,
      tasks: ["succeeded", "succeeded", "succeeded"],
    });
    const { detail, host, app } = await selected([verified]);
    expect(isOff(button(detail, "Approve"))).toBe(false);
    const before = host.sentOf("project.open").length;
    const revision = app.getState().project!.blueprint.revision;
    host.on("run.approve", () => {
      host.touch(labId);
      host.world.runs[0] = runView({
        state: "approved",
        tasks: ["succeeded", "succeeded", "succeeded"],
      });
      return {
        run: host.world.runs[0].run,
        change: {
          id: "approve-run-a",
          summary: "Apply run",
          via: "run",
          at: 1,
          revision: revision + 1,
          touched: [],
          before: "a",
          after: "b",
        },
      } satisfies ApproveResult;
    });
    fireEvent.click(button(detail, "Approve"));
    await waitFor(() => expect(host.sentOf("run.approve")).toHaveLength(1));
    await waitFor(() => expect(host.sentOf("project.open").length).toBe(before + 1));
    await waitFor(() => expect(app.getState().project!.blueprint.revision).toBe(revision + 1));
    const sent = host.sentOf("run.approve")[0]!.params;
    expect(sent).toMatchObject({ project: labId, run: "run-a" });
    expect(typeof sent.command).toBe("string");
    // The project is changed by the host's approval, never by the client's own writes.
    for (const method of ["project.edit", "project.confirm", "project.revert"])
      expect(host.sentOf(method)).toHaveLength(0);
    expect((await screen.findByText(/Approved\. The host applied change/)).textContent).toContain(
      String(revision + 1),
    );
  });

  it("repeats a command whose reply was lost only with the same ID and only when asked", async () => {
    const { detail, host } = await selected([
      runView({ state: "running", tasks: ["running", "running", "pending"] }),
    ]);
    host.failNext("run.pause", lostReply());
    host.on("run.pause", () => {
      host.world.runs[0] = runView({
        state: "paused",
        hold: true,
        tasks: ["running", "running", "pending"],
      });
      return host.world.runs[0];
    });
    fireEvent.click(button(detail, "Pause"));
    const again = await screen.findByRole("button", { name: "Ask again" });
    // Nothing is resent silently.
    await new Promise((r) => setTimeout(r, 60));
    expect(host.sentOf("run.pause")).toHaveLength(1);
    const first = host.sentOf("run.pause")[0]!.params.command;
    expect(typeof first).toBe("string");
    // While the answer is unknown no other command goes out.
    fireEvent.click(button(detail, "Cancel"));
    expect(host.sentOf("run.cancel")).toHaveLength(0);
    fireEvent.click(again);
    await waitFor(() => expect(host.sentOf("run.pause")).toHaveLength(2));
    expect(host.sentOf("run.pause")[1]!.params).toEqual(host.sentOf("run.pause")[0]!.params);
    expect(host.sentOf("run.pause")[1]!.params.command).toBe(first);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull());
    expect(await screen.findByText(/Pause accepted\. The run is paused\./)).toBeTruthy();
  });

  it("treats a missing answer as lost and keeps the same ID for asking again", async () => {
    tuning.command = 25;
    const { detail, host } = await selected([
      runView({ state: "running", tasks: ["running", "running", "pending"] }),
    ]);
    let calls = 0;
    host.on("run.pause", () => {
      calls += 1;
      return calls === 1
        ? new Promise<RunView>(() => {})
        : runView({ state: "paused", hold: true });
    });
    fireEvent.click(button(detail, "Pause"));
    fireEvent.click(await screen.findByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(host.sentOf("run.pause")).toHaveLength(2));
    expect(host.sentOf("run.pause")[1]!.params.command).toBe(
      host.sentOf("run.pause")[0]!.params.command,
    );
  });

  it("reads the run again on stale and says what changed", async () => {
    const { detail, host } = await selected([
      runView({ state: "running", tasks: ["running", "running", "pending"] }),
    ]);
    host.world.runs[0] = runView({ state: "blocked", tasks: ["failed", "running", "pending"] });
    host.failNext("run.pause", hostError("stale", "The run is not in a state that allows this."));
    fireEvent.click(button(detail, "Pause"));
    const text = await screen.findByText(/Pause was refused because the run changed/);
    expect(text.textContent).toContain("The run is not in a state that allows this.");
    expect(text.textContent).toContain("It was running and is now blocked.");
    expect(host.sentOf("run.pause")).toHaveLength(1);
    // The panel shows what the host reports now.
    await waitFor(() =>
      expect(within(screen.getByRole("article")).getAllByText("Blocked").length).toBeGreaterThan(0),
    );
  });

  it("shows the host's reason when a command is refused and keeps the run as it was", async () => {
    const { detail, host } = await selected([
      runView({ state: "running", tasks: ["running", "running", "pending"] }),
    ]);
    host.failNext("run.cancel", hostError("invalid", "The run cannot be cancelled now."));
    fireEvent.click(button(detail, "Cancel"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The run cannot be cancelled now.",
    );
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });

  it("sends a rejection only with a reason", async () => {
    const paused = runView({
      state: "paused",
      hold: true,
      tasks: ["succeeded", "succeeded", "pending"],
    });
    const { detail, host } = await selected([paused]);
    fireEvent.click(button(detail, "Reject…"));
    const form = within(detail).getByRole("textbox", { name: "Reason for rejecting" });
    const send = within(detail).getByRole("button", { name: "Reject" }) as HTMLButtonElement;
    expect(isOff(send)).toBe(true);
    expect(send.title).toBe("A reason is required.");
    fireEvent.change(form, { target: { value: "  Wrong value.  " } });
    expect(isOff(send)).toBe(false);
    host.on("run.reject", () => runView({ state: "rejected" }));
    fireEvent.click(send);
    await waitFor(() => expect(host.sentOf("run.reject")).toHaveLength(1));
    expect(host.sentOf("run.reject")[0]!.params).toMatchObject({
      run: "run-a",
      reason: "Wrong value.",
    });
  });

  it("disables every action with the away sentence and sends nothing", async () => {
    const { detail, host, app, runs } = await selected([
      runView({ state: "running", tasks: ["running", "running", "pending"] }),
    ]);
    const sentence = "desk is not connected.";
    app.getState().setAway(sentence);
    const reads = host.sentOf("run.list").length;
    await waitFor(() => expect(isOff(button(detail, "Pause"))).toBe(true));
    expect(button(detail, "Pause").title).toBe(sentence);
    expect(button(detail, "Cancel").title).toBe(sentence);
    fireEvent.click(button(detail, "Pause"));
    await runs.getState().refreshList();
    await runs.getState().pollSelected();
    expect(host.sentOf("run.pause")).toHaveLength(0);
    expect(host.sentOf("run.list")).toHaveLength(reads);
    expect(screen.getByText(new RegExp(sentence))).toBeTruthy();
  });

  it("says the host has no runs in every panel and disables the commands", async () => {
    const { commands, app } = await setup({
      info: { ...withRuns, methods: ["hello", "run.list", "run.events"] },
      ui: <Sessions />,
    });
    expect(screen.getByText("This host has no runs.")).toBeTruthy();
    for (const id of ["runs.sessions", "runs.memory", "runs.activity", "runs.start"]) {
      const command = commands.find((c) => c.id === id)!;
      expect(command.enabled(), id).toBe(false);
      expect(command.reason, id).toBe("This host has no runs.");
    }
    app.getState().setPreview(null);
  });
});
