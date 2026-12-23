// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { AppProvider } from "../context";
import { fixtureStates } from "../testing";
import { Activity } from "./Activity";
import { Memory } from "./Memory";
import { Sessions } from "./Sessions";
import { tuning } from "./state";
import {
  attempt,
  bodyFor,
  event,
  hostError,
  impact,
  labId,
  packet,
  proposal,
  runView,
  setup,
  stateEvent,
  withRuns,
  type World,
} from "./testing";

vi.mock("../extensions", async () => ({ extensions: [(await import("./index")).runs] }));

const defaults = { ...tuning };
beforeEach(() => Object.assign(tuning, defaults));
afterEach(() => cleanup());

const lab = fixtureStates["frame-lab"];
const resolver = lab.blueprint.nodes.find((n) => n.kind === "resolver")!;

describe("memory panel", () => {
  /** A host that follows the exclusion rules: notes can go, the required record cannot. */
  function memoryHost(host: Awaited<ReturnType<typeof setup>>["host"], body = bodyFor("memory")) {
    host.on("context.preview", (p) => {
      if (p.excluded.includes("req-1"))
        throw hostError("invalid", "A required record cannot be left out of the packet.");
      const left = p.excluded.filter((id) => id.startsWith("note:"));
      return packet({
        role: p.role,
        provider: p.provider,
        body,
        sha256: `${p.role[0]}${p.provider[0]}${left.length}`.repeat(30).slice(0, 64),
        included: ["req-1", "case-1", "note:n1", "note:n2"].filter((id) => !left.includes(id)),
        excluded: Object.fromEntries(left.map((id) => [id, "Left out by the user."])),
      });
    });
  }

  it("asks for the focused resolver with the shared proposal and lists included IDs, size and digest", async () => {
    const { host, app } = await setup({ ui: <Memory />, script: memoryHost });
    app.getState().setPreview(impact);
    expect(await screen.findByTestId("records")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("records").textContent).toBe("4 of 4 records"));
    const call = host.sentOf("context.preview").at(-1)!.params;
    expect(call).toMatchObject({
      project: labId,
      focus: resolver.id,
      role: "implementation",
      provider: "local",
      proposal,
      excluded: [],
      budget: 65536,
    });
    const body = packet({ body: bodyFor("memory") });
    expect(screen.getByTestId("bytes").textContent).toBe(`${body.bytes} bytes`);
    expect(screen.getByTestId("sha").textContent).toMatch(/^[a-z0-9]{64}$/);
    expect(screen.getByLabelText("Packet body").textContent).toBe(bodyFor("memory"));
    const records = screen.getByRole("list", { name: "Records" });
    for (const id of ["req-1", "case-1", "note:n1", "note:n2"])
      expect(records.textContent).toContain(id);
  });

  it("names the packet body by its role, and no Tab stop in the panel lacks a role", async () => {
    await setup({ ui: <Memory />, script: memoryHost });
    const body = await screen.findByRole("group", { name: "Packet body" });
    expect(body.tagName).toBe("PRE");
    expect(body.getAttribute("tabindex")).toBe("0");
    expect(body.textContent).toBe(bodyFor("memory"));
    const bare = Array.from(document.querySelectorAll("[tabindex='0']")).filter(
      (el) =>
        !el.matches("button, a[href], input, select, textarea, summary") &&
        !el.getAttribute("role"),
    );
    expect(bare.map((el) => el.outerHTML.slice(0, 80))).toEqual([]);
  });

  it("asks without a proposal when none is previewed", async () => {
    const { host } = await setup({ ui: <Memory />, script: memoryHost });
    await waitFor(() => expect(host.sentOf("context.preview").length).toBeGreaterThan(0));
    expect("proposal" in host.sentOf("context.preview")[0]!.params).toBe(false);
  });

  it("follows the role tabs and the provider choice", async () => {
    const { host } = await setup({ ui: <Memory />, script: memoryHost });
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Implementation",
      "Regression",
      "Verification",
      "Coordinator",
      "Review",
    ]);
    fireEvent.click(screen.getByRole("tab", { name: "Review" }));
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "codex" } });
    await waitFor(() =>
      expect(host.sentOf("context.preview").at(-1)!.params).toMatchObject({
        role: "review",
        provider: "codex",
      }),
    );
    // Arrow keys move between the tabs, as in the panel tabs of the shell.
    fireEvent.keyDown(screen.getByRole("tab", { name: "Review" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Implementation" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("leaves an optional note out and shows the host's reason, and puts it back", async () => {
    const { host, runs } = await setup({ ui: <Memory />, script: memoryHost });
    const note = await screen.findByLabelText("Leave out note:n1");
    expect((note as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(note);
    await waitFor(() => expect(screen.getByTestId("records").textContent).toBe("3 of 4 records"));
    expect(
      host
        .sentOf("context.preview")
        .some((s) => (s.params.excluded as string[]).includes("note:n1")),
    ).toBe(true);
    expect(runs.getState().excluded).toEqual(["note:n1"]);
    expect((screen.getByLabelText("Leave out note:n1") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("list", { name: "Records" }).textContent).toContain(
      "Left out by the user.",
    );
    fireEvent.click(screen.getByLabelText("Leave out note:n1"));
    await waitFor(() => expect(screen.getByTestId("records").textContent).toBe("4 of 4 records"));
    expect(runs.getState().excluded).toEqual([]);
  });

  it("locks every ID that is not a note: ID, an observation too, whatever the body says", async () => {
    const { host, runs } = await setup({
      ui: <Memory />,
      script: (h) => {
        memoryHost(h, "opaque body");
        h.on("context.preview", (p) =>
          packet({
            role: p.role,
            provider: p.provider,
            body: "opaque body",
            included: ["goal", "req-1", "case-1", "obs-7", "note:n1", "note:n2"],
          }),
        );
      },
    });
    const box = async (id: string) =>
      (await screen.findByLabelText(`Leave out ${id}`)) as HTMLInputElement;
    for (const id of ["goal", "req-1", "case-1", "obs-7"]) {
      const locked = await box(id);
      expect(locked.disabled, id).toBe(true);
      expect(locked.closest("label")!.title).toMatch(/Required/);
    }
    for (const id of ["note:n1", "note:n2"]) expect((await box(id)).disabled, id).toBe(false);
    expect(screen.getAllByText("Required", { selector: "span" })).toHaveLength(4);
    // A locked box changes nothing.
    fireEvent.click(await box("obs-7"));
    expect(runs.getState().excluded).toEqual([]);
    expect(
      host.sentOf("context.preview").every((s) => (s.params.excluded as string[]).length === 0),
    ).toBe(true);
  });

  it("shows the frozen packet of a selected attempt and says that it is frozen", async () => {
    const { host, runs } = await setup({ ui: <Memory />, script: memoryHost });
    host.on("run.packet", (p) => ({
      packet: packet({
        role: p.task,
        body: bodyFor("frozen"),
        sha256: "f".repeat(64),
        included: ["req-1", "case-1"],
      }),
      attempt: p.attempt ?? null,
      frozen: true,
    }));
    await screen.findByTestId("records");
    act(() =>
      runs.getState().selectAttempt({ run: "run-a", id: "att-7", task: "regression", number: 2 }),
    );
    expect(
      await screen.findByText(
        /Frozen: this is the exact packet that Regression attempt 2 received\. It does not change\./,
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByLabelText("Packet body").textContent).toBe(bodyFor("frozen")),
    );
    expect(host.sentOf("run.packet").at(-1)!.params).toEqual({
      project: labId,
      run: "run-a",
      task: "regression",
      attempt: "att-7",
    });
    expect(screen.getByTestId("sha").textContent).toBe("f".repeat(64));
    expect(screen.getByTestId("records").textContent).toBe("2 of 2 records");
    // The next packet is one click away, and is not frozen.
    fireEvent.click(screen.getByRole("button", { name: "Next packet" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Packet body").textContent).toBe(bodyFor("memory")),
    );
    expect(screen.queryByText(/Frozen:/)).toBeNull();
  });

  it("opens the frozen packet from the attempt list of a run", async () => {
    const world: World = {
      runs: [
        runView({
          state: "blocked",
          tasks: ["failed", "succeeded", "pending"],
          attempts: [attempt({ id: "att-1", role: "implementation", state: "failed" })],
        }),
      ],
      events: {},
    };
    const { app, runs } = await setup({ world, ui: <Sessions /> });
    const list = await screen.findByRole("list", { name: "Runs" });
    await waitFor(() =>
      expect(within(list).getAllByRole("button")[0]!.textContent).not.toContain("Loading"),
    );
    fireEvent.click(within(list).getAllByRole("button")[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Show packet" }));
    expect(runs.getState().attempt).toMatchObject({
      run: "run-a",
      id: "att-1",
      task: "implementation",
      number: 1,
    });
    expect(app.getState().layout.bottomTab).toBe("memory");
  });

  it("says why there is nothing to show while the host is away", async () => {
    const { app, host } = await setup({ ui: <Memory />, script: memoryHost });
    await screen.findByTestId("records");
    const sent = host.sentOf("context.preview").length;
    act(() => app.getState().setAway("desk is not connected."));
    expect(await screen.findByText("desk is not connected.")).toBeTruthy();
    expect(host.sentOf("context.preview")).toHaveLength(sent);
  });
});

describe("activity panel", () => {
  const events = (n: number, from = 1) =>
    Array.from({ length: n }, (_, i) => stateEvent(from + i, "running", "paused"));

  it("lists the selected run's events in order, one concise line each, with process IDs and times", async () => {
    const world: World = {
      runs: [runView({ lastSeq: 3 })],
      events: {
        "run-a": [
          event(1, { kind: "run.state", from: "running", to: "blocked", block: "taskFailed" }),
          event(2, {
            kind: "attempt.started",
            attempt: "att-1",
            task: "implementation",
            pid: 9001,
            startedAt: 1_700_000_002_000,
          }),
          event(3, {
            kind: "attempt.ended",
            attempt: "att-1",
            task: "implementation",
            state: "failed",
            startedAt: 1_700_000_002_000,
            endedAt: 1_700_000_004_000,
            pid: 9001,
            exitCode: 3,
            failure: { kind: "exitStatus", message: "The worker exited with 3." },
          }),
        ],
      },
    };
    const { runs } = await setup({ world, ui: <Activity /> });
    expect(await screen.findByText("Select a run in Sessions to follow its events.")).toBeTruthy();
    await act(() => runs.getState().select("run-a"));
    const list = await screen.findByRole("list", { name: "Run events" });
    const lines = within(list).getAllByRole("listitem");
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => l.querySelector(".runs-seq")!.textContent)).toEqual(["1", "2", "3"]);
    expect(lines[0]!.textContent).toContain("run.state");
    expect(lines[1]!.textContent).toContain("process 9001");
    expect(lines[2]!.textContent).toMatch(
      /process 9001, started \d\d:\d\d:\d\d, ended \d\d:\d\d:\d\d, exit code 3/,
    );
    expect(lines[2]!.querySelector("time")!.getAttribute("title")).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/,
    );
    expect(screen.queryByText("While you were away")).toBeNull();
  });

  it("labels the events above the seen mark that existed when the panel opened, and reports what it showed", async () => {
    const info = { ...withRuns, methods: [...withRuns.methods, "hosts.seen", "hosts.list"] };
    const world: World = { runs: [runView({ lastSeq: 6 })], events: { "run-a": events(6) } };
    const { host, runs } = await setup({ world, info, ui: <Activity /> });
    host.on("hosts.list", () => ({ hosts: [], current: "local" }));
    let stored = 3;
    host.on("hosts.seen", (p) => {
      const previous = stored;
      if (p.seq !== undefined) stored = Math.max(stored, p.seq);
      return { seq: stored, previous: p.seq === undefined ? null : previous };
    });
    await act(() => runs.getState().select("run-a"));
    await waitFor(() => expect(screen.getAllByText("While you were away")).toHaveLength(3));
    const lines = within(screen.getByRole("list", { name: "Run events" })).getAllByRole("listitem");
    expect(lines.map((l) => l.textContent!.includes("While you were away"))).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
    // The read has no seq. The report carries the highest seq shown, after the read.
    await waitFor(() =>
      expect(host.sentOf("hosts.seen").at(-1)!.params).toEqual({
        host: "local",
        run: "run-a",
        seq: 6,
      }),
    );
    expect(host.sentOf("hosts.seen")[0]!.params).toEqual({ host: "local", run: "run-a" });
    // An event that arrives while the panel is open was not missed.
    host.world.events["run-a"] = events(7);
    await act(() => runs.getState().fetchEvents("run-a"));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Run events" })).getAllByRole("listitem"),
      ).toHaveLength(7),
    );
    expect(screen.getAllByText("While you were away")).toHaveLength(3);
    await waitFor(() => expect(stored).toBe(7));
  });

  it("remembers what was seen in memory when the host does not list hosts.seen", async () => {
    const world: World = { runs: [runView({ lastSeq: 4 })], events: { "run-a": events(4) } };
    const { host, runs, app } = await setup({ world, ui: <Activity /> });
    await act(() => runs.getState().select("run-a"));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: "Run events" })).getAllByRole("listitem"),
      ).toHaveLength(4),
    );
    // Nothing had been seen before, so nothing is labelled. The four lines are now seen.
    expect(screen.queryByText("While you were away")).toBeNull();
    await waitFor(() => expect(Object.values(runs.getState().seen)).toEqual([4]));
    expect(host.sentOf("hosts.seen")).toHaveLength(0);
    // The panel is closed. Two events arrive. It is opened again.
    cleanup();
    host.world.events["run-a"] = events(6);
    await runs.getState().fetchEvents("run-a");
    render(
      createElement(AppProvider, { store: app, commands: [], children: createElement(Activity) }),
    );
    await waitFor(() => expect(screen.getAllByText("While you were away")).toHaveLength(2));
    const lines = within(screen.getByRole("list", { name: "Run events" })).getAllByRole("listitem");
    expect(lines.map((l) => l.textContent!.includes("While you were away"))).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("fetches again from the last applied event on a gap and says so after three in a row", async () => {
    const world: World = { runs: [runView({ lastSeq: 4 })], events: { "run-a": [] } };
    const { host, runs } = await setup({ world, ui: <Activity /> });
    const all = events(4);
    host.on("run.events", (p) => {
      // The first answer skips event 3. The next one starts again after 2 and is whole.
      if (p.after === 0 && host.sentOf("run.events").length === 1)
        return { events: [all[0]!, all[1]!, all[3]!], last: 4, more: false };
      const rest = all.filter((e) => e.seq > p.after);
      return { events: rest, last: 4, more: false };
    });
    await act(() => runs.getState().select("run-a"));
    const afters = host.sentOf("run.events").map((s) => s.params.after);
    expect(afters).toEqual([0, 2]);
    expect(runs.getState().logs["run-a"]!.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(runs.getState().logs["run-a"]!.gaps).toBe(0);
    expect(screen.queryByText(/is incomplete/)).toBeNull();
  });

  it("shows the history as incomplete after three gaps in a row and stops asking", async () => {
    const world: World = { runs: [runView({ lastSeq: 9 })], events: {} };
    const { host, runs } = await setup({ world, ui: <Activity /> });
    host.on("run.events", (p) => ({
      events: [stateEvent(p.after + 2, "running", "paused")],
      last: 9,
      more: false,
    }));
    await act(() => runs.getState().select("run-a"));
    expect(host.sentOf("run.events")).toHaveLength(3);
    expect(runs.getState().logs["run-a"]!.gaps).toBe(3);
    expect(await screen.findByText("Run history on This computer is incomplete.")).toBeTruthy();
  });

  it("drops duplicate and late events from the host", async () => {
    const world: World = { runs: [runView({ lastSeq: 3 })], events: {} };
    const { host, runs } = await setup({ world, ui: <Activity /> });
    const e = events(3);
    host.on("run.events", (p) => ({
      events: p.after === 0 ? [e[0]!, e[0]!, e[1]!, e[0]!, e[2]!] : [],
      last: 3,
      more: false,
    }));
    await act(() => runs.getState().select("run-a"));
    expect(runs.getState().logs["run-a"]!.events.map((x) => x.seq)).toEqual([1, 2, 3]);
    expect(
      within(screen.getByRole("list", { name: "Run events" })).getAllByRole("listitem"),
    ).toHaveLength(3);
  });

  it("says the host has no runs, and shows nothing it did not report", async () => {
    await setup({
      info: { ...withRuns, methods: ["hello", "run.show", "run.events"] },
      ui: <Activity />,
    });
    expect(screen.getByText("This host has no runs.")).toBeTruthy();
  });
});
