// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Blueprint, Change, Written } from "../../contract";
import { AppProvider } from "../context";
import { fixtureStates, hostError, isOff } from "../testing";
import { Changes } from "./Changes";
import { change, id, lab, opened, serve } from "./testing";

afterEach(cleanup);

const node = lab.blueprint.nodes[0]!;
const second = lab.blueprint.nodes[1]!;

/** Oldest first, as the host stored them. */
const stored: Change[] = [
  change({
    id: "c1",
    summary: "Renamed a node",
    via: "direct",
    at: 1_700_000_000_000,
    revision: 1,
    touched: [node.id],
  }),
  change({
    id: "c2",
    summary: "Asked in words",
    via: "instruction",
    at: 1_700_000_100_000,
    revision: 2,
    touched: [node.id, "D01"],
  }),
  change({
    id: "c3",
    summary: "Confirmed a value",
    via: "confirm",
    at: 1_700_000_200_000,
    revision: 3,
    touched: ["A07"],
  }),
  change({
    id: "c4",
    summary: "Reverted something",
    via: "revert",
    at: 1_700_000_300_000,
    revision: 4,
    touched: [],
  }),
  change({
    id: "c5",
    summary: "Ran the checks",
    via: "run",
    at: 1_700_000_400_000,
    revision: 5,
    touched: [],
  }),
];

async function mount(log: Change[] = stored) {
  const made = await opened();
  const held = serve(made.host);
  const entries = [...log];
  made.host.on("project.history", () => ({ changes: entries.toReversed() }));
  render(
    <AppProvider store={made.store} commands={made.commands}>
      <Changes />
    </AppProvider>,
  );
  const list = await screen.findByRole("list", { name: "Changes, newest first" });
  return { ...made, held, entries, list };
}
const rows = () =>
  Array.from(screen.getByRole("list", { name: "Changes, newest first" }).children) as HTMLElement[];
const summaries = () => rows().map((r) => r.getAttribute("aria-label"));
const row = (summary: string) => rows().find((r) => r.getAttribute("aria-label") === summary)!;

describe("Changes panel", () => {
  it("lists the host's history newest first with origin, local time, revision and touched IDs", async () => {
    const made = await mount();
    // The first request has no `before`, and asks for one more than the list shows.
    expect(made.host.of("project.history")).toStrictEqual([{ project: id, limit: 201 }]);
    expect(summaries()).toEqual(stored.toReversed().map((c) => c.summary));

    const words = ["Run", "Revert", "Confirmation", "Instruction", "Direct edit"];
    rows().forEach((r, i) => {
      const source = stored.toReversed()[i]!;
      expect(within(r).getByText(words[i]!, { selector: ".review-via" })).toBeTruthy();
      expect(within(r).getByText(`Rev ${source.revision}`)).toBeTruthy();
      const time = r.querySelector("time")!;
      expect(time.getAttribute("datetime")).toBe(new Date(source.at).toISOString());
      // One fixed form of local time, not the system locale's.
      expect(time.textContent).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(new Date(time.textContent!.replace(" ", "T")).getTime()).toBe(
        Math.floor(source.at / 1000) * 1000,
      );
    });
    // A touched ID that is a node reveals it. Any other ID is plain text.
    const touched = within(row("Asked in words")).getByRole("list", { name: "Touched IDs" });
    expect(within(touched).getByRole("button", { name: node.id })).toBeTruthy();
    expect(within(touched).getByText("D01").tagName).toBe("SPAN");
    expect(within(touched).queryByRole("button", { name: "D01" })).toBeNull();
  });

  it("orders by revision even if the host sent the oldest first", async () => {
    const made = await opened();
    made.host.on("project.history", () => ({ changes: structuredClone(stored) }));
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Changes />
      </AppProvider>,
    );
    await screen.findByRole("list", { name: "Changes, newest first" });
    expect(summaries()).toEqual(stored.toReversed().map((c) => c.summary));
  });

  it("reveals a touched node on the canvas", async () => {
    const made = await mount();
    const reveal: string[] = [];
    made.store.getState().setCanvas({
      fit() {},
      zoomBy() {},
      center: () => ({ x: 0, y: 0 }),
      reveal: (target) => void reveal.push(target),
    });
    fireEvent.click(within(row("Renamed a node")).getByRole("button", { name: node.id }));
    expect(reveal).toEqual([node.id]);
    expect(made.store.getState().selection).toEqual([node.id]);
  });

  it("shows a message and no rows when there is no history", async () => {
    const made = await opened();
    made.host.on("project.history", () => ({ changes: [] }));
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Changes />
      </AppProvider>,
    );
    expect(await screen.findByText("This project has no changes yet.")).toBeTruthy();
  });

  it("shows the host's message when the history cannot be read", async () => {
    const made = await opened();
    made.host.on("project.history", () => {
      throw hostError("internal", "The history is unavailable.");
    });
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Changes />
      </AppProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toBe("The history is unavailable.");
  });

  it("reloads when the open project's revision changes", async () => {
    const made = await mount();
    expect(made.host.of("project.history")).toHaveLength(1);
    made.entries.push(
      change({ id: "c6", summary: "Moved a node", revision: 6, touched: [node.id] }),
    );
    await made.store.getState().edit({ op: "move", positions: [{ id: node.id, x: 3, y: 4 }] });
    await waitFor(() => expect(made.host.of("project.history")).toHaveLength(2));
    await waitFor(() => expect(summaries()[0]).toBe("Moved a node"));
  });

  it("reverts one change through the store and shows the new revision the host recorded", async () => {
    const made = await mount();
    made.host.on("project.revert", (p): Written => {
      const state = made.held.state;
      const blueprint = { ...state.blueprint, revision: p.base + 1 };
      made.held.state = { ...state, blueprint };
      const recorded = change({
        id: p.change,
        summary: "Reverted: Renamed a node",
        via: "revert",
        revision: 6,
        touched: [node.id],
      });
      made.entries.push(recorded);
      return { ...structuredClone(made.held.state), change: recorded };
    });
    fireEvent.click(within(row("Renamed a node")).getByRole("button", { name: /^Revert/ }));
    await waitFor(() => expect(made.host.of("project.revert")).toHaveLength(1));
    expect(made.host.of("project.revert")[0]).toMatchObject({
      project: id,
      base: lab.blueprint.revision,
      target: "c1",
    });
    await waitFor(() => expect(summaries()[0]).toBe("Reverted: Renamed a node"));
    expect(made.store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision + 1);
    expect(
      within(row("Reverted: Renamed a node")).getByText("Revert", { selector: ".review-via" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // Undo can take it back, because it went through the store.
    expect(made.store.getState().undoable).toHaveLength(1);
  });

  it("shows the host's reason on the refused row and changes nothing else", async () => {
    const made = await mount();
    made.host.failNext(
      "project.revert",
      hostError("conflict", "A later change depends on this one."),
    );
    const before = summaries();
    fireEvent.click(within(row("Renamed a node")).getByRole("button", { name: /^Revert/ }));
    const alert = await within(row("Renamed a node")).findByRole("alert");
    expect(alert.textContent).toBe("A later change depends on this one.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(summaries()).toEqual(before);
    expect(made.store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision);
    expect(made.host.of("project.history")).toHaveLength(1);
    expect(made.store.getState().undoable).toEqual([]);
    // Every other row still offers Revert.
    for (const r of rows())
      expect(isOff(within(r).getByRole("button", { name: /^Revert/ }))).toBe(false);
  });

  it("expands a change, loads project.change and lists what differs", async () => {
    const made = await mount();
    const before = structuredClone(lab.blueprint) as Blueprint;
    const after = structuredClone(before);
    after.nodes[0]!.title = "New title";
    after.nodes[0]!.x += 10;
    after.records = after.records.filter((r) => r.id !== "D02");
    after.items.push({ id: "item-9", source: "s", bucket: "b", key: "k", variant: "v" });
    after.revision += 1;
    made.host.on("project.change", (p) => ({
      change: stored.find((c) => c.id === p.id)!,
      before,
      after,
    }));
    const toggle = within(row("Renamed a node")).getByRole("button", { name: /Show what changed/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(made.host.of("project.change")).toEqual([]);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await within(row("Renamed a node")).findByRole("region", { name: "Nodes" });
    expect(made.host.of("project.change")).toEqual([{ project: id, id: "c1" }]);

    const r = within(row("Renamed a node"));
    const nodes = r.getByRole("region", { name: "Nodes" });
    expect(within(nodes).getByText("Changed")).toBeTruthy();
    expect(within(nodes).getByText("New title", { selector: ".review-new" }).textContent).toContain(
      "New title",
    );
    expect(within(nodes).getByText(node.title, { selector: ".review-old" })).toBeTruthy();
    expect(within(r.getByRole("region", { name: "Records" })).getByText("Removed")).toBeTruthy();
    expect(within(r.getByRole("region", { name: "Items" })).getByText("Added")).toBeTruthy();
    // The move is presentation, so it is only mentioned, never listed as a change.
    expect(r.getByText(/Position or folding also changed on 1 node/)).toBeTruthy();
    expect(r.queryByText("Layout only")).toBeNull();

    // Collapsing hides it. Expanding again does not ask the host again.
    fireEvent.click(toggle);
    expect(r.queryByRole("region", { name: "Nodes" })).toBeNull();
    fireEvent.click(toggle);
    expect(r.getByRole("region", { name: "Nodes" })).toBeTruthy();
    expect(made.host.of("project.change")).toHaveLength(1);
  });

  it("says Layout only when a move or a fold is all that differs", async () => {
    const made = await mount();
    const before = structuredClone(lab.blueprint) as Blueprint;
    const after = structuredClone(before);
    after.nodes[0]!.x += 5;
    after.nodes[1]!.folded = !after.nodes[1]!.folded;
    after.revision += 1;
    made.host.on("project.change", (p) => ({
      change: stored.find((c) => c.id === p.id)!,
      before,
      after,
    }));
    fireEvent.click(
      within(row("Asked in words")).getByRole("button", { name: /Show what changed/ }),
    );
    const detail = within(row("Asked in words"));
    await detail.findByText("Layout only");
    expect(detail.getByText(/changed on 2 nodes/)).toBeTruthy();
    expect(detail.queryByRole("region")).toBeNull();
    void second;
  });

  it("shows the host's message when a change cannot be loaded, and retries on the next expand", async () => {
    const made = await mount();
    made.host.failNext("project.change", hostError("not_found", "Unknown change."));
    const toggle = within(row("Ran the checks")).getByRole("button", { name: /Show what changed/ });
    fireEvent.click(toggle);
    expect((await within(row("Ran the checks")).findByRole("alert")).textContent).toBe(
      "Unknown change.",
    );
    const before = structuredClone(lab.blueprint) as Blueprint;
    made.host.on("project.change", (p) => ({
      change: stored.find((c) => c.id === p.id)!,
      before,
      after: before,
    }));
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await within(row("Ran the checks")).findByText("Nothing differs between before and after.");
  });

  it("asks to open a project first when none is open", async () => {
    const made = await opened();
    made.store.getState().closeProject();
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Changes />
      </AppProvider>,
    );
    expect(screen.getByText("Open a project to see its history.")).toBeTruthy();
    expect(made.host.of("project.history")).toEqual([]);
  });
});

/** A project with `count` changes, c1 oldest, one revision each. The host reads it like project.history. */
function ledger(count: number): Change[] {
  return Array.from({ length: count }, (_, i) =>
    change({
      id: `c${i + 1}`,
      summary: `Change ${i + 1}`,
      revision: i + 1,
      at: 1_700_000_000_000 + i,
    }),
  );
}

async function mountPaged(log: Change[]) {
  const made = await opened();
  serve(made.host);
  const refused = hostError("invalid", "Unknown change.");
  made.host.on("project.history", (p) => {
    const at = p.before === undefined ? log.length : log.findIndex((c) => c.id === p.before);
    if (at < 0) throw refused;
    return { changes: log.slice(Math.max(0, at - p.limit), at).toReversed() };
  });
  // The fake host returns the page through promises. Flush those and the resulting React commit
  // instead of polling the populated DOM for the list.
  await act(async () => {
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Changes />
      </AppProvider>,
    );
  });
  expect(screen.getByRole("list", { name: "Changes, newest first" })).toBeTruthy();
  return { ...made, log };
}
const changeRows = () => Array.from(document.querySelectorAll<HTMLElement>(".review-change"));
const older = () => screen.queryByRole("button", { name: "Show older changes" });
// Interact with the footer button directly. Assertions below still check its presence or absence
// across the panel, but each click avoids computing accessibility for hundreds of row buttons.
function showOlder() {
  const footer = document.querySelector<HTMLElement>(".review-older")!;
  fireEvent.click(within(footer).getByRole("button", { name: "Show older changes" }));
}
const asked = (made: { host: { of(m: "project.history"): Record<string, unknown>[] } }) =>
  made.host.of("project.history");

describe("Changes panel: older changes", () => {
  it("has no row for older changes with 200 changes or fewer", async () => {
    for (const count of [1, 200]) {
      const made = await mountPaged(ledger(count));
      expect(changeRows()).toHaveLength(count);
      expect(older()).toBeNull();
      expect(screen.queryByText(/Older changes exist/)).toBeNull();
      expect(asked(made)).toHaveLength(1);
      cleanup();
    }
  });

  it("has the row with more than 200, and shows the newest 200 first", async () => {
    const made = await mountPaged(ledger(201));
    expect(changeRows()).toHaveLength(200);
    expect(changeRows()[0]!.dataset.change).toBe("c201");
    expect(changeRows().at(-1)!.dataset.change).toBe("c2");
    expect(screen.getByText(/Older changes exist/)).toBeTruthy();
    const button = older();
    expect(button).not.toBeNull();
    expect(isOff(button!)).toBe(false);
    expect(asked(made)).toStrictEqual([{ project: id, limit: 201 }]);
    // It is the last row of the list.
    const list = screen.getByRole("list", { name: "Changes, newest first" });
    expect(list.lastElementChild!.className).toBe("review-older");
  });

  it("asks with before of the oldest change shown, adds the page below and moves the focus", async () => {
    const made = await mountPaged(ledger(450));
    const first = changeRows();
    expect(first).toHaveLength(200);
    expect(first.at(-1)!.dataset.change).toBe("c251");
    await act(async () => {
      showOlder();
    });
    expect(changeRows()).toHaveLength(400);
    expect(asked(made)[1]).toStrictEqual({ project: id, limit: 201, before: "c251" });
    // The rows that were there stay the same elements, in the same place: nothing is redrawn.
    expect(
      changeRows()
        .slice(0, 200)
        .every((r, i) => r === first[i]),
    ).toBe(true);
    expect(changeRows()[200]!.dataset.change).toBe("c250");
    expect(changeRows().at(-1)!.dataset.change).toBe("c51");
    expect(document.activeElement).toBe(changeRows()[200]);
    // Fifty are left, so the row stays. Its button works again.
    const button = older();
    expect(button).not.toBeNull();
    expect(isOff(button!)).toBe(false);
  });

  it("removes the row when the first change of the project is shown", async () => {
    const made = await mountPaged(ledger(450));
    await act(async () => {
      showOlder();
    });
    expect(changeRows()).toHaveLength(400);
    await act(async () => {
      showOlder();
    });
    expect(changeRows()).toHaveLength(450);
    expect(asked(made)[2]).toStrictEqual({ project: id, limit: 201, before: "c51" });
    expect(changeRows().at(-1)!.dataset.change).toBe("c1");
    expect(older()).toBeNull();
    expect(screen.queryByText(/Older changes exist/)).toBeNull();
    expect(document.activeElement).toBe(changeRows()[400]);
    expect(changeRows()[400]!.dataset.change).toBe("c50");
  });

  it("turns the button off and says why while the page loads", async () => {
    const made = await mountPaged(ledger(205));
    const release = made.host.hold("project.history");
    showOlder();
    const button = await screen.findByRole("button", { name: "Show older changes" });
    await waitFor(() => expect(isOff(button)).toBe(true));
    expect(button.getAttribute("aria-description")).toBe("Loading older changes.");
    expect((await screen.findByRole("status")).textContent).toBe("Loading older changes…");
    // A second click while it loads asks nothing.
    fireEvent.click(button);
    expect(asked(made)).toHaveLength(2);
    release();
    await waitFor(() => expect(changeRows()).toHaveLength(205));
    expect(older()).toBeNull();
    expect(asked(made)).toHaveLength(2);
  });

  it("shows the host's message when it refuses, and the button works again", async () => {
    const made = await mountPaged(ledger(205));
    made.host.failNext("project.history", hostError("invalid", "Unknown change."));
    // The failure is queued for the next call, which is the one that asks for older changes.
    showOlder();
    expect((await screen.findByRole("alert")).textContent).toBe("Unknown change.");
    expect(changeRows()).toHaveLength(200);
    expect(isOff(older()!)).toBe(false);
    showOlder();
    await waitFor(() => expect(changeRows()).toHaveLength(205));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(older()).toBeNull();
  });

  it("keeps the older rows when a new change is made, and puts it at the top", async () => {
    const made = await mountPaged(ledger(450));
    await act(async () => {
      showOlder();
    });
    expect(changeRows()).toHaveLength(400);
    // The host answers the next newest page with the change it just made.
    made.log.push(change({ id: "c451", summary: "Change 451", revision: 451 }));
    await made.store.getState().edit({ op: "move", positions: [{ id: node.id, x: 3, y: 4 }] });
    await waitFor(() => expect(changeRows()).toHaveLength(401));
    expect(changeRows()[0]!.dataset.change).toBe("c451");
    expect(changeRows()[1]!.dataset.change).toBe("c450");
    expect(changeRows().at(-1)!.dataset.change).toBe("c51");
    const ids = changeRows().map((r) => r.dataset.change);
    expect(new Set(ids).size).toBe(ids.length);
    expect(older()).not.toBeNull();
    // The next page continues below the oldest one, with no gap and no repeat.
    showOlder();
    await waitFor(() => expect(changeRows()).toHaveLength(451));
    expect(changeRows().at(-1)!.dataset.change).toBe("c1");
    expect(older()).toBeNull();
  });

  it("keeps every older row when the last page is shown and a change is made", async () => {
    const made = await mountPaged(ledger(205));
    showOlder();
    await waitFor(() => expect(changeRows()).toHaveLength(205));
    made.log.push(change({ id: "c206", summary: "Change 206", revision: 206 }));
    await made.store.getState().edit({ op: "move", positions: [{ id: node.id, x: 3, y: 4 }] });
    await waitFor(() => expect(changeRows()).toHaveLength(206));
    expect(changeRows()[0]!.dataset.change).toBe("c206");
    expect(changeRows().at(-1)!.dataset.change).toBe("c1");
    expect(older()).toBeNull();
  });

  it("reverts and shows what changed on an older row as on a new one", async () => {
    const made = await mountPaged(ledger(250));
    showOlder();
    await waitFor(() => expect(changeRows()).toHaveLength(250));
    const before = structuredClone(lab.blueprint) as Blueprint;
    made.host.on("project.change", (p) => ({
      change: made.log.find((c) => c.id === p.id)!,
      before,
      after: before,
    }));
    const old = changeRows().find((r) => r.dataset.change === "c3")!;
    fireEvent.click(within(old).getByRole("button", { name: /Show what changed/ }));
    await within(old).findByText("Nothing differs between before and after.");
    expect(made.host.of("project.change")).toEqual([{ project: id, id: "c3" }]);
    made.host.failNext(
      "project.revert",
      hostError("conflict", "A later change depends on this one."),
    );
    fireEvent.click(within(old).getByRole("button", { name: /^Revert/ }));
    expect((await within(old).findByRole("alert")).textContent).toBe(
      "A later change depends on this one.",
    );
    expect(made.host.of("project.revert")[0]).toMatchObject({ project: id, target: "c3" });
  });

  it("starts again at the newest 200 for another project", async () => {
    const made = await mountPaged(ledger(450));
    await act(async () => {
      showOlder();
    });
    expect(changeRows()).toHaveLength(400);
    const other = fixtureStates.inventory;
    made.host.on("project.open", () => structuredClone(other));
    made.host.on("project.history", (p) => ({
      changes: ledger(300)
        .slice(p.before === undefined ? 50 : 0)
        .toReversed()
        .slice(0, p.limit),
    }));
    await made.store.getState().openProject(other.blueprint.id);
    await waitFor(() => expect(changeRows().at(-1)?.dataset.change).toBe("c101"));
    expect(changeRows()).toHaveLength(200);
    expect(older()).not.toBeNull();
    expect(asked(made).at(-1)).toStrictEqual({ project: other.blueprint.id, limit: 201 });
  });
});
