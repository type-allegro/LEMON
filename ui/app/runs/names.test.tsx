// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { RunView } from "../../runtime";
import { controllerFor } from "../hosts/controller";
import { remote, view } from "../hosts/support";
import { fixtureStates, isOff } from "../testing";
import { Activity } from "./Activity";
import { DispatchDialog } from "./Dispatch";
import { Memory } from "./Memory";
import { Sessions } from "./Sessions";
import { tuning } from "./state";
import {
  attempt,
  bodyFor,
  event,
  hostKey,
  impact,
  labId,
  lostReply,
  packet,
  runView,
  setup,
  stateEvent,
  type ScriptedHost,
  type World,
} from "./testing";

vi.mock("../extensions", async () => ({ extensions: [(await import("./index")).runs] }));

const lab = fixtureStates["frame-lab"];
const defaults = { ...tuning };
beforeEach(() => Object.assign(tuning, defaults));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const laptop = remote({ label: "Laptop", fingerprint: "1A2B-3C4D-5E6F-7A8B" });
/** The host answers hosts.list with one paired host, and the window is connected to it. */
const asLaptop = (host: ScriptedHost) =>
  host.on("hosts.list", () => ({ hosts: [view(), laptop], current: laptop.ref }));
let release: (() => void) | undefined;
afterEach(() => release?.());
const hex64 = /[0-9a-f]{64}/;

async function named(runs: RunView[], events: World["events"] = {}) {
  const made = await setup({ world: { runs, events }, ui: <Sessions />, script: asLaptop });
  await act(async () => {
    release = controllerFor(made.app).retain();
    await controllerFor(made.app).refresh();
  });
  const list = await screen.findByRole("list", { name: "Runs" });
  await waitFor(() => expect(list.textContent).not.toContain("Loading"));
  return { ...made, list };
}

describe("the name of a host", () => {
  it("is its label in the Runs list and in every Host line, never its identity", async () => {
    const { list } = await named([runView()]);
    expect(list.textContent).toContain("Laptop");
    fireEvent.click(within(list).getAllByRole("button")[0]!);
    const detail = await screen.findByRole("article", { name: "Selected run" });
    const host = within(detail).getByText("Host", { selector: "dt" }).nextElementSibling!;
    expect(host.textContent).toBe("Laptop");
    expect(host.getAttribute("title")).toBe("Laptop");
    expect(document.body.textContent).not.toContain(hostKey);
    for (const el of document.querySelectorAll("[title], [aria-label]"))
      expect((el.getAttribute("title") ?? "") + (el.getAttribute("aria-label") ?? "")).not.toMatch(
        hex64,
      );
  });

  it("is This computer when the host list says so, and still no identity", async () => {
    const made = await setup({
      world: { runs: [runView()], events: {} },
      ui: <Sessions />,
      script: (host) => host.on("hosts.list", () => ({ hosts: [view()], current: "local" })),
    });
    await act(async () => {
      release = controllerFor(made.app).retain();
      await controllerFor(made.app).refresh();
    });
    const list = await screen.findByRole("list", { name: "Runs" });
    expect(list.textContent).toContain("This computer");
    expect(document.body.textContent).not.toContain(hostKey);
  });

  it("is the label and the fingerprint where the destination is confirmed and in the packet", async () => {
    const made = await setup({
      ui: <DispatchDialog />,
      script: (host) => {
        asLaptop(host);
        host.on("context.preview", (p) => packet({ role: p.role, provider: p.provider }));
      },
    });
    await act(async () => {
      release = controllerFor(made.app).retain();
      await controllerFor(made.app).refresh();
    });
    made.app.getState().setPreview(impact);
    act(() => void made.commands.find((c) => c.id === "runs.start")!.run());
    const dialog = await screen.findByRole("dialog", { name: "Dispatch Run" });
    const region = await within(dialog).findByRole("region", { name: "Implementation packet" });
    expect(within(region).getByText("Destination").nextElementSibling!.textContent).toBe(
      "Laptop (1A2B-3C4D-5E6F-7A8B) · Local stand-in · no model set",
    );
    expect(within(region).getByText("Destination").nextElementSibling!.getAttribute("title")).toBe(
      "Laptop (1A2B-3C4D-5E6F-7A8B) · Local stand-in · no model set",
    );
    expect(dialog.textContent).not.toContain(hostKey);
    // The digest of the packet is not an identity and stays whole.
    expect(within(region).getByLabelText("Packet SHA-256").textContent).toMatch(hex64);
  });
});

describe("names and roles of the runs", () => {
  it("names a row of the Runs list by state, proposal, assignees, revision and time", async () => {
    const { list } = await named([
      runView({
        id: "run-new",
        state: "verified",
        passed: true,
        stale: true,
        baseRevision: 7,
        createdAt: 1_700_000_100_000,
        assignments: [
          { provider: "claude", model: "m-1" },
          { provider: "codex", model: null },
        ],
      }),
    ]);
    const row = within(list).getAllByRole("button")[0]!;
    const name = row.getAttribute("aria-label")!;
    expect(name).toMatch(/^Verified, stale\. /);
    expect(name).toContain("partition to bucket+key");
    expect(name).toContain("Implementation: Claude Code (m-1). Regression: Codex");
    expect(name).toContain("Base revision 7");
    expect(name).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(name).not.toContain("Laptop");
    expect(screen.getByRole("button", { name })).toBe(row);
  });

  it("gives the state word and the Stale tag a role and a name", async () => {
    const { list } = await named([runView({ state: "blocked", stale: true, hold: true })]);
    expect(within(list).getByRole("status", { name: "Run state: Blocked, held" })).toBeTruthy();
    expect(within(list).getByRole("status", { name: "Stale run" }).textContent).toBe("Stale");
  });

  it("names a task row and an attempt row", async () => {
    const view = runView({
      state: "verified",
      tasks: ["succeeded", "failed", "succeeded"],
      assignments: [
        { provider: "local", model: null },
        { provider: "claude", model: "m-2" },
      ],
      attempts: [
        attempt({ id: "a1", role: "implementation", number: 1, state: "succeeded" }),
        attempt({
          id: "a2",
          role: "regression",
          number: 2,
          state: "failed",
          provider: "claude",
          model: "m-2",
        }),
      ],
    });
    const { list } = await named([view]);
    fireEvent.click(within(list).getAllByRole("button")[0]!);
    const detail = await screen.findByRole("article", { name: "Selected run" });
    expect(
      within(detail).getByRole("listitem", { name: "Implementation, Local stand-in, succeeded" }),
    ).toBeTruthy();
    expect(
      within(detail).getByRole("listitem", { name: "Regression, Claude Code (m-2), failed" }),
    ).toBeTruthy();
    expect(
      within(detail).getByRole("listitem", {
        name: "Implementation attempt 1, Local stand-in, succeeded",
      }),
    ).toBeTruthy();
    expect(
      within(detail).getByRole("listitem", {
        name: "Regression attempt 2, Claude Code (m-2), failed",
      }),
    ).toBeTruthy();
  });

  it("names an event row of the Activity panel", async () => {
    const made = await setup({
      world: {
        runs: [runView({ lastSeq: 1 })],
        events: { "run-a": [stateEvent(1, "running", "verified")] },
      },
      ui: <Activity />,
    });
    await act(() => made.runs.getState().select("run-a"));
    const rows = await screen.findByRole("list", { name: "Run events" });
    const row = within(rows).getAllByRole("listitem")[0]!;
    expect(row.getAttribute("aria-label")).toMatch(
      /^Event 1, \d\d:\d\d:\d\d, State Running to Verified\.$/,
    );
    expect(event(1, { kind: "run.hold", hold: true }).seq).toBe(1);
  });

  it("names the size and the SHA-256 of a packet in Memory", async () => {
    const body = bodyFor("memory");
    await setup({
      ui: <Memory />,
      script: (host) =>
        host.on("context.preview", (p) =>
          packet({ role: p.role, provider: p.provider, body, bytes: 4321, sha256: "c".repeat(64) }),
        ),
    });
    expect((await screen.findByLabelText("Packet size")).textContent).toBe("4321 bytes");
    expect(screen.getByLabelText("Packet SHA-256").textContent).toBe("c".repeat(64));
    expect(screen.getByRole("status", { name: "Packet size" })).toBeTruthy();
  });
});

describe("an action of a run that is off", () => {
  it("stays a stop of the keyboard, describes why and does nothing", async () => {
    const { list, host } = await named([runView({ state: "verified", passed: true, stale: true })]);
    fireEvent.click(within(list).getAllByRole("button")[0]!);
    const detail = await screen.findByRole("article", { name: "Selected run" });
    const approve = within(detail).getByRole("button", { name: "Approve" });
    expect(isOff(approve)).toBe(true);
    expect(approve.hasAttribute("disabled")).toBe(false);
    expect(approve.getAttribute("aria-description")).toBe(
      "The project's meaning changed after dispatch. Recheck first.",
    );
    approve.focus();
    expect(document.activeElement).toBe(approve);
    fireEvent.click(approve);
    fireEvent.keyDown(approve, { key: "Enter" });
    expect(host.sentOf("run.approve")).toHaveLength(0);
    // An action that is on has no reason, only what it does.
    const recheck = within(detail).getByRole("button", { name: "Recheck" });
    expect(recheck.getAttribute("aria-description")).toBeNull();
  });
});

describe("what the window says stays true", () => {
  const start = (made: Awaited<ReturnType<typeof setup>>) =>
    made.runs
      .getState()
      .dispatch(
        "run.start",
        { base: 1, proposal: impact.proposal },
        { title: "Dispatch Run", run: null },
      );

  it("a notice about the state of a run follows the run", async () => {
    const made = await setup({
      world: { runs: [], events: {} },
      ui: <Sessions />,
    });
    made.host.on("run.start", () => {
      const started = runView({ id: "run-new", state: "running" });
      made.world.runs = [started];
      return started;
    });
    await act(async () => void (await start(made)));
    const notice = await screen.findByText("Dispatch Run accepted. The run is running.");
    expect(notice.getAttribute("role")).toBe("status");
    made.world.runs = [runView({ id: "run-new", state: "blocked" })];
    await act(() => made.runs.getState().show("run-new"));
    expect(screen.queryByText("Dispatch Run accepted. The run is running.")).toBeNull();
    expect(await screen.findByText("Dispatch Run accepted. The run is blocked.")).toBeTruthy();
    // The same run, read again in the same state, leaves the sentence as it is.
    await act(() => made.runs.getState().show("run-new"));
    expect(made.runs.getState().outcome?.text).toBe("Dispatch Run accepted. The run is blocked.");
  });

  it("the notice about a lost reply goes when the command is discarded", async () => {
    const made = await setup({ world: { runs: [runView({ state: "running" })], events: {} } });
    made.host.on("run.pause", () => {
      throw lostReply();
    });
    await act(async () => void (await made.runs.getState().pause("run-a")));
    const lost = "The reply to Pause did not arrive. Open Sessions to ask again.";
    expect(made.app.getState().notices.map((n) => n.text)).toContain(lost);
    await act(() => made.runs.getState().discardPending());
    expect(made.app.getState().notices.map((n) => n.text)).not.toContain(lost);
  });

  it("the notice that a host is away goes when it is back", async () => {
    const made = await setup({});
    const away = "Laptop is not connected. Changes are disabled.";
    act(() => made.app.getState().setAway(away));
    act(() => made.app.getState().notify("warn", away));
    expect(made.app.getState().notices.map((n) => n.text)).toContain(away);
    act(() => made.app.getState().setAway(null));
    expect(made.app.getState().notices).toEqual([]);
    expect(lab.blueprint.id).toBe(labId);
  });
});
