// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isOff } from "../testing";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { DispatchDialog } from "./Dispatch";
import { Sessions } from "./Sessions";
import { tuning } from "./state";
import {
  attempt,
  bodyFor,
  bridgeError,
  hostError,
  impact,
  labId,
  packet,
  proposal,
  runView,
  setup,
  type ScriptedHost,
} from "./testing";

vi.mock("../extensions", async () => ({ extensions: [(await import("./index")).runs] }));

const defaults = { ...tuning };
beforeEach(() => Object.assign(tuning, defaults));
afterEach(() => cleanup());

/** A packet whose digest names the role and the provider it was built for. */
const digest = (role: string, provider: string, tag = "") =>
  (role[0]! + provider[0]! + tag).repeat(64).slice(0, 64);
function scriptPackets(host: ScriptedHost) {
  host.on("context.preview", (p) =>
    packet({
      role: p.role,
      provider: p.provider,
      sha256: digest(p.role, p.provider, p.excluded.length ? "x" : ""),
      body: bodyFor(`${p.role}:${p.provider}`),
      bytes: 100 + p.budget,
    }),
  );
}
const dispatchCommand = (commands: { id: string; run(): unknown }[]) =>
  commands.find((c) => c.id === "runs.start")!;

async function opened() {
  const made = await setup({ ui: <DispatchDialog /> });
  scriptPackets(made.host);
  made.app.getState().setPreview(impact);
  act(() => void dispatchCommand(made.commands).run());
  const dialog = await screen.findByRole("dialog", { name: "Dispatch Run" });
  await screen.findByRole("region", { name: "Implementation packet" });
  await screen.findByRole("region", { name: "Regression packet" });
  return { ...made, dialog };
}
const start = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Start" }) as HTMLButtonElement;

describe("packet body of a destination", () => {
  it("has a role and its name, and no Tab stop in the dialog lacks a role", async () => {
    const { dialog } = await opened();
    for (const heading of ["Implementation", "Regression"]) {
      const body = within(dialog).getByRole("group", { name: heading + " packet body" });
      expect(body.tagName).toBe("PRE");
      expect(body.getAttribute("tabindex")).toBe("0");
    }
    const bare = Array.from(dialog.querySelectorAll("[tabindex='0']")).filter(
      (el) =>
        !el.matches("button, a[href], input, select, textarea, summary") &&
        !el.getAttribute("role"),
    );
    expect(bare.map((el) => el.outerHTML.slice(0, 80))).toEqual([]);
  });
});

describe("Dispatch Run command", () => {
  it("is disabled without a shared preview and says why", async () => {
    const { commands, app } = await setup();
    const command = commands.find((c) => c.id === "runs.start")!;
    expect(command.title).toBe("Dispatch Run");
    expect(command.enabled()).toBe(false);
    expect(command.reason).toBe("Preview a proposal first.");
    app.getState().setPreview(impact);
    expect(command.enabled()).toBe(true);
    app.getState().setAway("desk is not connected.");
    expect(command.enabled()).toBe(false);
    expect(command.reason).toBe("desk is not connected.");
  });
});

describe("start dialog", () => {
  it("previews both packets and sends their digests as expect with the held revision", async () => {
    const { dialog, host, app, world } = await opened();
    // Both packets are shown whole: destination, size, digest, record IDs and the exact body.
    const implementation = screen.getByRole("region", { name: "Implementation packet" });
    expect(implementation.textContent).toContain("This computer · Local stand-in · no model set");
    expect(implementation.textContent).toContain(digest("implementation", "local"));
    expect(implementation.textContent).toContain("4 of 4 records");
    expect(implementation.textContent).toContain("note:n1");
    expect(within(implementation).getByLabelText("Implementation packet body").textContent).toBe(
      bodyFor("implementation:local"),
    );
    expect(screen.getByRole("region", { name: "Regression packet" }).textContent).toContain(
      digest("regression", "local"),
    );
    const previews = host.sentOf("context.preview").map((s) => s.params);
    expect(previews.map((p) => p.role).sort()).toEqual(["implementation", "regression"]);
    for (const p of previews) {
      expect(p).toMatchObject({
        project: labId,
        focus: proposal.node,
        proposal,
        excluded: [],
        budget: 65536,
      });
      expect(p.provider).toBe("local");
    }
    // The shared preview is the proposal that is sent.
    host.on("run.start", () => {
      world.runs.unshift(runView({ id: "run-new", state: "running" }));
      return world.runs[0]!;
    });
    expect(isOff(start(dialog))).toBe(false);
    fireEvent.click(start(dialog));
    await waitFor(() => expect(host.sentOf("run.start")).toHaveLength(1));
    const sent = host.sentOf("run.start")[0]!;
    expect(sent.params).toMatchObject({
      project: labId,
      base: app.getState().project!.blueprint.revision,
      proposal,
      implementation: { provider: "local", model: null },
      regression: { provider: "local", model: null },
      excluded: [],
      budget: 65536,
      expect: {
        implementation: digest("implementation", "local"),
        regression: digest("regression", "local"),
      },
    });
    expect(typeof sent.params.command).toBe("string");
    expect(sent.options).toBeUndefined();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(app.getState().layout.rightTab).toBe("sessions");
  });

  it("previews again with the chosen assignee and model, and sends the new digests", async () => {
    const { dialog, host } = await opened();
    const impl = within(within(dialog).getByRole("group", { name: "Implementation" }));
    fireEvent.change(impl.getByLabelText("Assignee"), { target: { value: "claude" } });
    fireEvent.change(impl.getByLabelText("Model (optional)"), { target: { value: "m-1.5" } });
    await waitFor(
      () =>
        expect(
          within(dialog).getByRole("region", { name: "Implementation packet" }).textContent,
        ).toContain(digest("implementation", "claude")),
      { timeout: 3000 },
    );
    expect(
      within(dialog).getByRole("region", { name: "Implementation packet" }).textContent,
    ).toContain("This computer · Claude Code · m-1.5");
    host.on("run.start", () => runView({ id: "run-new" }));
    await waitFor(() => expect(isOff(start(dialog))).toBe(false));
    fireEvent.click(start(dialog));
    await waitFor(() => expect(host.sentOf("run.start")).toHaveLength(1));
    expect(host.sentOf("run.start")[0]!.params).toMatchObject({
      implementation: { provider: "claude", model: "m-1.5" },
      regression: { provider: "local", model: null },
      expect: {
        implementation: digest("implementation", "claude"),
        regression: digest("regression", "local"),
      },
    });
  });

  it("refuses a model the host would refuse, before anything is sent", async () => {
    const { dialog, host } = await opened();
    const impl = within(within(dialog).getByRole("group", { name: "Implementation" }));
    fireEvent.change(impl.getByLabelText("Assignee"), { target: { value: "codex" } });
    fireEvent.change(impl.getByLabelText("Model (optional)"), { target: { value: "no spaces" } });
    expect((await impl.findByRole("alert")).textContent).toMatch(/letters, digits/);
    await waitFor(() => expect(isOff(start(dialog))).toBe(true));
    expect(start(dialog).title).toMatch(/letters, digits/);
    expect(host.sentOf("run.start")).toHaveLength(0);
    // The local stand-in takes no model at all.
    fireEvent.change(impl.getByLabelText("Assignee"), { target: { value: "local" } });
    expect((impl.getByLabelText("Model (optional)") as HTMLInputElement).disabled).toBe(true);
  });

  it("shows the budget the host refuses with its own words", async () => {
    const { dialog, host } = await opened();
    host.on("context.preview", () => {
      throw hostError(
        "invalid",
        "Context needs 900 UTF-8 bytes. Increase the budget or exclude optional notes.",
      );
    });
    fireEvent.change(within(dialog).getByLabelText("Budget (bytes)"), { target: { value: "10" } });
    expect(
      (await screen.findAllByText(/Increase the budget/, {}, { timeout: 3000 })).length,
    ).toBeGreaterThan(0);
    await waitFor(() => expect(isOff(start(dialog))).toBe(true));
  });

  it("asks for the destination when the host says it changed, and sends again only after Confirm", async () => {
    const { dialog, host } = await opened();
    const destination = { host: "3F2A-9C11-77D0-1B4E", targets: ["claude/m-2", "local"] };
    const previous = { host: "AAAA-9C11-77D0-1B4E", targets: ["claude/m-1", "local"] };
    host.failNext(
      "run.start",
      bridgeError("unconfirmed", "The destination changed.", { destination, previous }),
    );
    host.on("run.start", () => runView({ id: "run-new" }));
    fireEvent.click(start(dialog));
    const confirm = await screen.findByRole("group", { name: "Confirm destination" });
    expect(confirm.textContent).toContain(
      "Send this run to This computer (3F2A-9C11-77D0-1B4E) using claude/m-2, local?",
    );
    expect(confirm.textContent).toContain("AAAA-9C11-77D0-1B4E using claude/m-1, local");
    // What changed is marked with words: the host, and the one target that is new.
    const marked = within(within(confirm).getByRole("list", { name: "Destination" })).getAllByText(
      /Changed|New/,
    );
    expect(marked.map((m) => m.textContent)).toEqual(["Changed", "New"]);
    // Nothing is sent again by itself.
    await new Promise((r) => setTimeout(r, 80));
    expect(host.sentOf("run.start")).toHaveLength(1);
    expect(host.sentOf("run.start")[0]!.options?.confirm).toBeUndefined();
    fireEvent.click(within(confirm).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(host.sentOf("run.start")).toHaveLength(2));
    const [first, second] = host.sentOf("run.start");
    expect(second!.options).toEqual({ confirm: destination });
    expect(second!.params).toEqual(first!.params);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("sends nothing when the destination is not confirmed", async () => {
    const { dialog, host, runs } = await opened();
    const destination = { host: "3F2A-9C11-77D0-1B4E", targets: ["local"] };
    host.failNext(
      "run.start",
      bridgeError("unconfirmed", "The destination changed.", { destination, previous: null }),
    );
    fireEvent.click(start(dialog));
    const confirm = await screen.findByRole("group", { name: "Confirm destination" });
    expect(confirm.textContent).toContain("No destination was confirmed for this project before.");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Confirm destination" })).toBeNull(),
    );
    expect(host.sentOf("run.start")).toHaveLength(1);
    expect(runs.getState().pending).toBeNull();
    expect(isOff(start(dialog))).toBe(false);
  });

  it("previews again when the host says stale, tells the user, and does not resend", async () => {
    const { dialog, host } = await opened();
    const before = host.sentOf("context.preview").length;
    const opens = host.sentOf("project.open").length;
    host.failNext("run.start", hostError("stale", "A packet changed since it was previewed."));
    fireEvent.click(start(dialog));
    expect((await screen.findByText(/Nothing was sent/)).textContent).toContain(
      "A packet changed since it was previewed.",
    );
    await waitFor(() => expect(host.sentOf("context.preview").length).toBe(before + 2), {
      timeout: 3000,
    });
    expect(host.sentOf("project.open").length).toBeGreaterThan(opens);
    expect(host.sentOf("run.start")).toHaveLength(1);
    // The user starts again on purpose, with a new command.
    host.on("run.start", () => runView({ id: "run-new" }));
    await waitFor(() => expect(isOff(start(dialog))).toBe(false));
    fireEvent.click(start(dialog));
    await waitFor(() => expect(host.sentOf("run.start")).toHaveLength(2));
    expect(host.sentOf("run.start")[1]!.params.command).not.toBe(
      host.sentOf("run.start")[0]!.params.command,
    );
  });

  it("keeps the command ID when the reply is lost and offers Ask again", async () => {
    const { dialog, host } = await opened();
    host.failNext(
      "run.start",
      Object.assign(new Error("The connection dropped."), { kind: "away" }),
    );
    host.on("run.start", () => runView({ id: "run-new" }));
    fireEvent.click(start(dialog));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Ask again" }));
    await waitFor(() => expect(host.sentOf("run.start")).toHaveLength(2));
    expect(host.sentOf("run.start")[1]!.params.command).toBe(
      host.sentOf("run.start")[0]!.params.command,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("lets the user leave an optional note out, and shows the host's reason for it", async () => {
    const { dialog, host } = await opened();
    host.on("context.preview", (p) =>
      packet({
        role: p.role,
        provider: p.provider,
        sha256: digest(p.role, p.provider, p.excluded.length ? "x" : ""),
        included: p.excluded.includes("note:n1")
          ? ["req-1", "case-1", "note:n2"]
          : ["req-1", "case-1", "note:n1", "note:n2"],
        excluded: p.excluded.includes("note:n1") ? { "note:n1": "Left out by the user." } : {},
      }),
    );
    fireEvent.change(within(dialog).getByLabelText("Budget (bytes)"), {
      target: { value: "70000" },
    });
    const notes = await within(dialog).findByRole(
      "list",
      { name: "Notes to leave out" },
      { timeout: 3000 },
    );
    // Required records are not offered here at all.
    expect(within(notes).queryByLabelText("Leave out req-1")).toBeNull();
    fireEvent.click(within(notes).getByLabelText("Leave out note:n1"));
    await waitFor(
      () => expect(host.sentOf("context.preview").at(-1)!.params.excluded).toEqual(["note:n1"]),
      { timeout: 3000 },
    );
    await waitFor(
      () => expect(screen.getAllByText("Left out by the user.").length).toBeGreaterThan(0),
      { timeout: 3000 },
    );
    host.on("run.start", () => runView({ id: "run-new" }));
    await waitFor(() => expect(isOff(start(dialog))).toBe(false));
    fireEvent.click(start(dialog));
    await waitFor(() => expect(host.sentOf("run.start")).toHaveLength(1));
    expect(host.sentOf("run.start")[0]!.params).toMatchObject({
      excluded: ["note:n1"],
      budget: 70000,
    });
  });
});

describe("Notes to leave out, with packets that differ by role", () => {
  const reader = "note:reader-A";
  const shared = "note:shared-B";
  /** The regression role leaves reader-A out by default. The implementation role keeps it. Both leave shared-B out. */
  function script(host: ScriptedHost) {
    host.on("context.preview", (p) => {
      const regression = p.role === "regression";
      const left = new Set<string>(p.excluded);
      const excluded: Record<string, string> = { [shared]: "Not relevant to this run." };
      if (regression) excluded[reader] = "Not relevant to regression.";
      for (const id of left) excluded[id] = "Left out by the user.";
      const ids = ["req-1", "case-1", "note:n2", reader, shared];
      return packet({
        role: p.role,
        provider: p.provider,
        sha256: digest(p.role, p.provider, [...Object.keys(excluded)].join("").length.toString(16)),
        included: ids.filter((id) => !(id in excluded)),
        excluded,
      });
    });
  }
  const box = (dialog: HTMLElement, id: string) =>
    within(dialog).getByLabelText("Leave out " + id) as HTMLInputElement;

  it("checks a box only for a note that no packet shown beside it includes", async () => {
    const { dialog, host } = await opened();
    script(host);
    // A new budget makes the dialog read both packets again with the scripted host.
    fireEvent.change(within(dialog).getByLabelText("Budget (bytes)"), {
      target: { value: "70000" },
    });
    await waitFor(() => expect(host.sentOf("context.preview").length).toBeGreaterThan(2), {
      timeout: 3000,
    });
    const notes = await within(dialog).findByRole("list", { name: "Notes to leave out" });
    await waitFor(() => expect(within(notes).queryByLabelText("Leave out " + shared)).toBeTruthy());
    // Left out of both packets by the host: checked.
    expect(box(dialog, shared).checked).toBe(true);
    // Included by the implementation packet, left out of the regression packet: not checked.
    expect(box(dialog, reader).checked).toBe(false);
    // The user checks it: both packets leave it out, and the box says so.
    fireEvent.click(box(dialog, reader));
    await waitFor(() =>
      expect(host.sentOf("context.preview").at(-1)!.params.excluded).toEqual([reader]),
    );
    await waitFor(() => expect(box(dialog, reader).checked).toBe(true));
  });
});

describe("Notes to leave out, which the host can withhold", () => {
  /** The host's rule: only note:<node id> of a node with a description may be withheld. */
  function strict(host: ScriptedHost, ids: string[]) {
    host.on("context.preview", (p) => {
      const bad = (p.excluded as string[]).find((id) => !ids.includes(id));
      if (bad)
        throw hostError(
          "invalid",
          "Cannot omit required or unknown context. Select an optional node note.",
        );
      const left = new Set<string>(p.excluded);
      return packet({
        role: p.role,
        provider: p.provider,
        sha256: digest(p.role, p.provider, [...left].join("").length.toString(16)),
        included: [
          "goal",
          "a1",
          "pair",
          "proposal",
          "obs-3",
          "edge-1",
          ...ids.filter((id) => !left.has(id)),
        ],
        excluded: Object.fromEntries([...left].map((id) => [id, "Left out by the user."])),
      });
    });
  }
  const budget = (dialog: HTMLElement) =>
    fireEvent.change(within(dialog).getByLabelText("Budget (bytes)"), {
      target: { value: "70000" },
    });
  const boxes = (dialog: HTMLElement) =>
    within(within(dialog).getByRole("list", { name: "Notes to leave out" }))
      .getAllByRole("checkbox")
      .map((c) => (c as HTMLInputElement).getAttribute("aria-label"));

  it("offers a box for note: IDs only, and nothing else of an included ID", async () => {
    const { dialog, host } = await opened();
    strict(host, ["note:pair", "note:reader-A"]);
    budget(dialog);
    const notes = await within(dialog).findByRole("list", { name: "Notes to leave out" });
    await waitFor(
      () => expect(within(notes).queryByLabelText("Leave out note:pair")).toBeTruthy(),
      {
        timeout: 3000,
      },
    );
    expect(boxes(dialog)).toEqual(["Leave out note:pair", "Leave out note:reader-A"]);
    // Nothing else is offered, so nothing the host refuses can be chosen.
    for (const id of ["goal", "a1", "pair", "proposal", "obs-3", "edge-1"])
      expect(within(dialog).queryByLabelText("Leave out " + id)).toBeNull();
  });

  it("keeps a chosen ID as a checked box while the host refuses the packets, and unchecking brings them back", async () => {
    const { dialog, host, runs } = await opened();
    strict(host, ["note:pair", "note:reader-A"]);
    // A choice that is not a note, as an older state or another client may have made it.
    act(() => runs.getState().setExcluded(["goal"]));
    await within(dialog).findAllByRole("alert", {}, { timeout: 3000 });
    expect(isOff(start(dialog))).toBe(true);
    expect(within(dialog).queryByRole("region", { name: "Implementation packet" })).toBeNull();
    // The box is there, checked, and the dialog says why next to it.
    const box = within(dialog).getByLabelText("Leave out goal") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    expect(
      within(within(dialog).getByRole("group", { name: "Notes to leave out" })).getByRole("status")
        .textContent,
    ).toBe(
      "The host refused the packets because it cannot leave out goal, so uncheck it to bring them back.",
    );
    fireEvent.click(box);
    expect(runs.getState().excluded).toEqual([]);
    await within(dialog).findByRole("region", { name: "Implementation packet" }, { timeout: 3000 });
    await within(dialog).findByRole("region", { name: "Regression packet" });
    expect(within(dialog).queryAllByRole("alert")).toHaveLength(0);
    expect(within(dialog).queryByLabelText("Leave out goal")).toBeNull();
    await waitFor(() => expect(isOff(start(dialog))).toBe(false));
  });

  it("unchecks a box at once, before the packets are read again", async () => {
    const { dialog, host, runs } = await opened();
    strict(host, ["note:pair", "note:reader-A"]);
    budget(dialog);
    const pair = async () =>
      (await within(dialog).findByLabelText(
        "Leave out note:pair",
        {},
        { timeout: 3000 },
      )) as HTMLInputElement;
    fireEvent.click(await pair());
    await waitFor(() => expect(runs.getState().excluded).toEqual(["note:pair"]));
    await waitFor(
      () => expect(screen.getAllByText("Left out by the user.").length).toBeGreaterThan(0),
      { timeout: 3000 },
    );
    expect((await pair()).checked).toBe(true);
    fireEvent.click(await pair());
    expect(runs.getState().excluded).toEqual([]);
    // The packets on screen still leave it out, but they are older than the choice.
    expect((await pair()).checked).toBe(false);
    await waitFor(() => expect(screen.queryAllByText("Left out by the user.")).toHaveLength(0), {
      timeout: 3000,
    });
    expect((await pair()).checked).toBe(false);
  });

  it("says so for a note whose node lost its description, and it can be unchecked there", async () => {
    const { dialog, host, runs } = await opened();
    // The fixture's node "gone" does not exist, as if it was removed after the choice.
    strict(host, ["note:pair"]);
    act(() => runs.getState().setExcluded(["note:pair", "note:gone"]));
    await within(dialog).findAllByRole("alert", {}, { timeout: 3000 });
    const group = within(dialog).getByRole("group", { name: "Notes to leave out" });
    expect(boxes(dialog)).toEqual(["Leave out note:pair", "Leave out note:gone"]);
    expect(within(group).getByRole("status").textContent).toContain("cannot leave out note:gone");
    for (const id of ["note:pair", "note:gone"])
      expect((within(dialog).getByLabelText("Leave out " + id) as HTMLInputElement).checked).toBe(
        true,
      );
    fireEvent.click(within(dialog).getByLabelText("Leave out note:gone"));
    expect(runs.getState().excluded).toEqual(["note:pair"]);
    await within(dialog).findByRole("region", { name: "Implementation packet" }, { timeout: 3000 });
    expect((within(dialog).getByLabelText("Leave out note:pair") as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("does not carry the choice over to another project", async () => {
    const { dialog, host, app, runs } = await opened();
    strict(host, ["note:pair"]);
    act(() => runs.getState().setExcluded(["note:pair"]));
    expect(runs.getState().excluded).toEqual(["note:pair"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(runs.getState().excluded).toEqual(["note:pair"]);
    const other = await host.call("project.create", {
      template: "blank",
      name: "Other",
      goal: "Another project.",
    });
    await app.getState().openProject(other.blueprint.id);
    expect(runs.getState().excluded).toEqual([]);
    await app.getState().openProject(labId);
    expect(runs.getState().excluded).toEqual([]);
    // The same project again after another one: nothing of the earlier choice is left.
    act(() => runs.getState().openDialog({ mode: "start" }));
    expect(runs.getState().excluded).toEqual([]);
  });
});

describe("assign, retry and recheck", () => {
  const failed = () =>
    runView({
      state: "blocked",
      tasks: ["failed", "succeeded", "pending"],
      lastSeq: 3,
      attempts: [attempt({ id: "att-9", role: "implementation", state: "failed", number: 2 })],
    });
  async function onRun(view = failed()) {
    const made = await setup({
      world: { runs: [view], events: {} },
      ui: (
        <>
          <Sessions />
          <DispatchDialog />
        </>
      ),
    });
    const list = await screen.findByRole("list", { name: "Runs" });
    await waitFor(() =>
      expect(within(list).getAllByRole("button")[0]!.textContent).not.toContain("Loading"),
    );
    fireEvent.click(within(list).getAllByRole("button")[0]!);
    const detail = await screen.findByRole("article", { name: "Selected run" });
    return { ...made, detail };
  }

  it("assigns after previewing the packet for the new provider, with its digest as expect", async () => {
    const { host, detail } = await onRun();
    host.on("run.packet", (p) => ({
      packet: packet({
        role: p.task,
        provider: p.provider ?? "local",
        sha256: digest(p.task, p.provider ?? "local"),
      }),
      attempt: null,
      frozen: false,
    }));
    host.on("run.assign", () =>
      runView({ state: "running", tasks: ["ready", "succeeded", "pending"] }),
    );
    const tasks = within(detail).getByRole("region", { name: "Tasks" });
    fireEvent.click(within(tasks).getAllByRole("button", { name: "Assign…" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Assign Task" });
    fireEvent.change(within(dialog).getByLabelText("Assignee"), { target: { value: "claude" } });
    await waitFor(
      () =>
        expect(
          within(dialog).getByRole("region", { name: "Implementation packet" }).textContent,
        ).toContain(digest("implementation", "claude")),
      { timeout: 3000 },
    );
    // The preview is the run's own packet for that provider, without an attempt.
    expect(host.sentOf("run.packet").at(-1)!.params).toEqual({
      project: labId,
      run: "run-a",
      task: "implementation",
      provider: "claude",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Assign" }));
    await waitFor(() => expect(host.sentOf("run.assign")).toHaveLength(1));
    expect(host.sentOf("run.assign")[0]!.params).toMatchObject({
      run: "run-a",
      task: "implementation",
      assignment: { provider: "claude", model: null },
      expect: digest("implementation", "claude"),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("retries with the digest of the fresh packet for the current assignee", async () => {
    const { host, detail } = await onRun();
    host.on("run.packet", (p) => ({
      packet: packet({ role: p.task, sha256: digest(p.task, "local", "r") }),
      attempt: null,
      frozen: false,
    }));
    host.on("run.retry", () => runView({ state: "running" }));
    const tasks = within(detail).getByRole("region", { name: "Tasks" });
    fireEvent.click(within(tasks).getAllByRole("button", { name: "Retry" })[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Retry Task" });
    await within(dialog).findByRole("region", { name: "Implementation packet" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(host.sentOf("run.retry")).toHaveLength(1));
    expect(host.sentOf("run.retry")[0]!.params).toMatchObject({
      run: "run-a",
      task: "implementation",
      expect: digest("implementation", "local", "r"),
    });
  });

  it("rechecks a stale run with both packets from the current project, and selects the successor", async () => {
    const stale = runView({
      state: "verified",
      passed: true,
      stale: true,
      tasks: ["succeeded", "succeeded", "succeeded"],
      assignments: [
        { provider: "claude", model: "m-1" },
        { provider: "codex", model: null },
      ],
    });
    const { host, detail, app, runs } = await onRun(stale);
    scriptPackets(host);
    host.on("run.recheck", () => {
      host.world.runs.unshift(runView({ id: "run-next", state: "running" }));
      return host.world.runs[0]!;
    });
    fireEvent.click(within(detail).getByRole("button", { name: "Recheck" }));
    const dialog = await screen.findByRole("dialog", { name: "Recheck Run" });
    await within(dialog).findByRole("region", { name: "Regression packet" });
    const previews = host.sentOf("context.preview").map((s) => s.params);
    expect(previews.find((p) => p.role === "implementation")).toMatchObject({
      provider: "claude",
      focus: proposal.node,
      proposal,
      excluded: [],
      budget: 4096,
    });
    expect(previews.find((p) => p.role === "regression")).toMatchObject({ provider: "codex" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck" }));
    await waitFor(() => expect(host.sentOf("run.recheck")).toHaveLength(1));
    expect(host.sentOf("run.recheck")[0]!.params).toMatchObject({
      run: "run-a",
      base: app.getState().project!.blueprint.revision,
      expect: {
        implementation: digest("implementation", "claude"),
        regression: digest("regression", "codex"),
      },
    });
    await waitFor(() => expect(runs.getState().selected).toBe("run-next"));
  });
});
