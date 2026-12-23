// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProjectState, Written } from "../../contract";
import { AppProvider } from "../context";
import { createAppStore, focusFor } from "../store";
import { createFakeHost, fixtureStates, hostError, isOff } from "../testing";
import { Impact } from "./Impact";
import { id, impact, lab, opened, serve, suggestion } from "./testing";

afterEach(cleanup);

async function mount() {
  const made = await opened();
  const held = serve(made.host);
  render(
    <AppProvider store={made.store} commands={made.commands}>
      <Impact />
    </AppProvider>,
  );
  return { ...made, held };
}
const writes = (host: { calls: { method: string }[] }) =>
  host.calls.filter((c) => /^project\.(edit|confirm|revert)$/.test(c.method));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const nodeTitle = (nodeId: string) => lab.blueprint.nodes.find((n) => n.id === nodeId)!.title;

async function suggest() {
  click("Suggest a correction");
  await screen.findByRole("form", { name: "Proposed correction" });
}

describe("Impact panel", () => {
  it("suggests a correction with project.propose and writes nothing", async () => {
    const made = await mount();
    await suggest();
    const focus = focusFor(lab.blueprint, []);
    expect(made.host.of("project.propose")[0]).toEqual({ project: id, focus });
    const form = screen.getByRole("form", { name: "Proposed correction" });
    // The address is read-only. The value and the reason can be corrected.
    expect(within(form).getByText(nodeTitle(suggestion.node))).toBeTruthy();
    expect(within(form).getByText(suggestion.field)).toBeTruthy();
    expect((within(form).getByLabelText("Value") as HTMLInputElement).value).toBe(suggestion.value);
    expect((within(form).getByLabelText("Reason") as HTMLTextAreaElement).value).toBe(
      suggestion.reason,
    );
    expect(writes(made.host)).toEqual([]);
    expect(made.store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision);
    expect(made.store.getState().preview).toBeNull();
  });

  it("previews with project.impact, stores the result and says nothing has changed", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    expect(made.host.of("project.impact")).toEqual([{ project: id, proposal: suggestion }]);
    expect(made.store.getState().preview?.proposal).toEqual(suggestion);
    expect(writes(made.host)).toEqual([]);
    expect(made.store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision);
  });

  it("shows before and after side by side with the blueprint's own labels", async () => {
    await mount();
    await suggest();
    click("Preview");
    const before = await screen.findByRole("region", { name: "Before" });
    const after = screen.getByRole("region", { name: "After" });
    const { labels } = lab.blueprint;
    for (const [side, evaluation] of [
      [before, impact.before],
      [after, impact.after],
    ] as const) {
      const counts = side.querySelector(".review-counts") as HTMLElement;
      const label = (text: string) =>
        within(counts).getByText(text).nextElementSibling?.textContent;
      const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
      expect(label(cap(labels.originals))).toBe(String(evaluation.originals));
      expect(label(cap(labels.groups))).toBe(String(evaluation.groups.length));
      expect(label("Collisions")).toBe(String(evaluation.collisions));
      expect(label("Checks passed")).toBe(`${evaluation.passed} of ${evaluation.checks.length}`);
      // Every check with its expected and observed value.
      for (const check of evaluation.checks) {
        const row = within(side).getByText(check.title).closest("li")!;
        expect(row.textContent).toContain(
          `Expected ${check.expected} · Observed ${check.observed}`,
        );
        expect(
          within(row as HTMLElement).getByText(check.passed ? "Passed" : "Failed"),
        ).toBeTruthy();
      }
    }
    // The failing check of the "before" side passes after, and the panel says so in words.
    expect(within(before).getAllByText("Failed").length).toBe(
      impact.before.checks.filter((c) => !c.passed).length,
    );
    expect(within(after).queryAllByText("Failed")).toHaveLength(0);
    expect(within(after).getAllByText("Changed").length).toBeGreaterThan(0);
    expect(within(before).queryAllByText("Changed")).toHaveLength(0);
    expect(within(before).getAllByText("Collision").length).toBe(
      impact.before.groups.filter((g) => g.collision).length,
    );
  });

  it("lists affected nodes that reveal on the canvas, and the preserved record IDs", async () => {
    const made = await mount();
    const canvas = {
      fit: vi.fn(),
      zoomBy: vi.fn(),
      reveal: vi.fn(),
      center: () => ({ x: 0, y: 0 }),
    };
    made.store.getState().setCanvas(canvas);
    await suggest();
    click("Preview");
    const affected = await screen.findByRole("list", { name: "Affected nodes" });
    expect(
      within(affected)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(impact.affected.map(nodeTitle));
    fireEvent.click(within(affected).getByRole("button", { name: nodeTitle(impact.affected[0]!) }));
    expect(canvas.reveal).toHaveBeenCalledWith(impact.affected[0]);
    expect(made.store.getState().selection).toEqual([impact.affected[0]]);
    const preserved = screen.getByRole("list", { name: "Preserved records" });
    expect(
      within(preserved)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(impact.preserved);
  });

  it("previews the edited proposal and confirms exactly that value", async () => {
    const made = await mount();
    await suggest();
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "bucket" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Because I said so." } });
    // The edited form has no preview yet, so there is nothing to confirm.
    expect(isOff(button("Confirm this value"))).toBe(true);
    click("Preview");
    await waitFor(() => expect(made.host.of("project.impact")).toHaveLength(1));
    const edited = { ...suggestion, value: "bucket", reason: "Because I said so." };
    expect(made.host.of("project.impact")[0]).toEqual({ project: id, proposal: edited });
    await screen.findByText("Preview. Nothing has changed.");
    expect(made.store.getState().preview?.proposal).toEqual(edited);
    click("Confirm this value");
    await screen.findByText("The host recorded your confirmed value.");
    expect(made.host.of("project.confirm")[0]!.proposal).toEqual(edited);
  });

  it("confirms through the store: held base, one write, preview cleared, undo available", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    click("Confirm this value");
    await screen.findByText("The host recorded your confirmed value.");
    const sent = made.host.of("project.confirm");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      project: id,
      base: lab.blueprint.revision,
      proposal: suggestion,
    });
    expect(made.store.getState().undoable).toEqual([sent[0]!.change]);
    expect(made.store.getState().preview).toBeNull();
    expect(made.store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision + 1);
    expect(screen.queryByText("Preview. Nothing has changed.")).toBeNull();
    // The panel does not claim that the store dropped the preview.
    expect(screen.queryByText(/meaning changed/)).toBeNull();
    expect(made.host.of("project.edit")).toEqual([]);
  });

  it("shows the host's refusal next to the button and keeps the preview", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    made.host.failNext("project.confirm", hostError("invalid", "This value is already confirmed."));
    click("Confirm this value");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This value is already confirmed.");
    expect(alert.parentElement).toBe(screen.getByRole("toolbar", { name: "Impact actions" }));
    expect(screen.queryByText("The host recorded your confirmed value.")).toBeNull();
    expect(made.store.getState().preview).not.toBeNull();
    expect(made.store.getState().project?.blueprint.revision).toBe(lab.blueprint.revision);
    // The next try can succeed and clears the message.
    click("Confirm this value");
    await screen.findByText("The host recorded your confirmed value.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the host's message when a suggestion or a preview fails", async () => {
    const made = await mount();
    made.host.failNext("project.propose", hostError("invalid", "No correction is available."));
    click("Suggest a correction");
    expect((await screen.findByRole("alert")).textContent).toBe("No correction is available.");
    expect(screen.queryByRole("form")).toBeNull();
    await suggest();
    made.host.failNext("project.impact", hostError("not_found", "Unknown node."));
    click("Preview");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Unknown node."));
    expect(made.store.getState().preview).toBeNull();
  });

  it("discard clears the preview and writes nothing", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    click("Discard");
    expect(made.store.getState().preview).toBeNull();
    expect(screen.queryByText("Preview. Nothing has changed.")).toBeNull();
    // Dropping it on purpose is not reported as the project changing.
    expect(screen.queryByText(/meaning changed/)).toBeNull();
    expect(isOff(button("Discard"))).toBe(true);
    expect(button("Discard").title).toBe("There is no preview to discard.");
    expect(writes(made.host)).toEqual([]);
  });

  it("says so when the store drops the preview because the meaning changed", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    // Another change that alters the project's fingerprint, as any confirmation or edit would.
    made.host.on("project.edit", (p): Written => {
      const state = made.held.state;
      const blueprint = { ...state.blueprint, revision: p.base + 1 };
      made.held.state = { ...state, blueprint, fingerprint: "meaning-changed" };
      return {
        ...structuredClone(made.held.state),
        change: {
          id: p.change,
          summary: "Edit",
          via: "direct",
          at: 0,
          revision: blueprint.revision,
          touched: [],
          before: state.fingerprint,
          after: "meaning-changed",
        },
      };
    });
    await made.store
      .getState()
      .edit({ op: "rename", id: lab.blueprint.nodes[0]!.id, title: "T", detail: "D" });
    expect(made.store.getState().preview).toBeNull();
    const note = await screen.findByText(
      /The project’s meaning changed, so the preview was dropped/,
    );
    expect(note.getAttribute("role")).toBe("status");
    expect(screen.queryByText("Preview. Nothing has changed.")).toBeNull();
    // The form stays, so the user can preview again.
    expect(screen.getByRole("form", { name: "Proposed correction" })).toBeTruthy();
  });

  it("keeps the preview when only the layout changes", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    await made.store.getState().edit({
      op: "move",
      positions: [{ id: lab.blueprint.nodes[0]!.id, x: 1, y: 2 }],
    });
    expect(made.store.getState().preview).not.toBeNull();
    expect(screen.getByText("Preview. Nothing has changed.")).toBeTruthy();
  });

  it("explains every disabled control in its tooltip", async () => {
    await mount();
    expect(isOff(button("Preview"))).toBe(true);
    expect(button("Preview").title).toBe("Suggest a correction first.");
    expect(isOff(button("Confirm this value"))).toBe(true);
    expect(button("Confirm this value").title).toBe("Preview the value first.");
    expect(isOff(button("Discard"))).toBe(true);
    await suggest();
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "  " } });
    expect(isOff(button("Preview"))).toBe(true);
    expect(button("Preview").title).toBe("Enter a value first.");
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: suggestion.value } });
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    // Editing after the preview makes the preview stale: confirming it would confirm another value.
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "other" } });
    expect(isOff(button("Confirm this value"))).toBe(true);
    expect(button("Confirm this value").title).toBe(
      "The form changed after the preview. Preview it again.",
    );
  });

  it("disables Suggest with a reason when the project has no resolver", async () => {
    const blank = fixtureStates.blank;
    const host = createFakeHost({ [blank.blueprint.id]: blank });
    const store = createAppStore({
      host,
      info: { platform: "test", version: "0", osSandbox: true },
      windowAction: vi.fn(),
      download: vi.fn(),
    });
    await store.getState().connect();
    await store.getState().openProject(blank.blueprint.id);
    render(
      <AppProvider store={store} commands={[]}>
        <Impact />
      </AppProvider>,
    );
    expect(isOff(button("Suggest a correction"))).toBe(true);
    expect(button("Suggest a correction").title).toBe("This project has no resolver to correct.");
    expect(host.of("project.propose")).toEqual([]);
  });

  it("asks to open a project first when none is open", () => {
    const { store, commands } = (() => {
      const host = createFakeHost();
      const s = createAppStore({
        host,
        info: { platform: "test", version: "0", osSandbox: true },
        windowAction: vi.fn(),
        download: vi.fn(),
      });
      return { store: s, commands: [] };
    })();
    render(
      <AppProvider store={store} commands={commands}>
        <Impact />
      </AppProvider>,
    );
    expect(screen.getByText("Open a project to preview a correction.")).toBeTruthy();
  });

  it("starts empty again when another project opens", async () => {
    const made = await mount();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    made.store.getState().closeProject();
    await waitFor(() =>
      expect(screen.getByText("Open a project to preview a correction.")).toBeTruthy(),
    );
    await made.store.getState().openProject(id);
    await screen.findByRole("button", { name: "Suggest a correction" });
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.queryByText(/meaning changed/)).toBeNull();
  });
});

/** The Frame lab, but its resolver has no `partition` record: only the default applies. */
const bare: ProjectState = {
  ...structuredClone(lab),
  blueprint: {
    ...structuredClone(lab.blueprint),
    records: lab.blueprint.records.filter((r) => r.field !== "partition"),
  },
};

describe("Impact panel: a field that has no record", () => {
  async function mountBare() {
    const host = createFakeHost({ [id]: structuredClone(bare) });
    const store = createAppStore({
      host,
      info: { platform: "test", version: "0", osSandbox: true },
      windowAction: vi.fn(),
      download: vi.fn(),
    });
    await store.getState().connect();
    await store.getState().openProject(id);
    const held = serve(host, bare);
    render(
      <AppProvider store={store} commands={[]}>
        <Impact />
      </AppProvider>,
    );
    return { host, store, held };
  }
  const currentValue = () => {
    const term = screen.getByText("Current value");
    return term.nextElementSibling as HTMLElement;
  };

  it("says the current value is the default key, marked as a default and not as a record", async () => {
    await mountBare();
    expect(bare.blueprint.records.some((r) => r.field === "partition")).toBe(false);
    await suggest();
    const now = currentValue();
    expect(within(now).getByText("key")).toBeTruthy();
    const mark = within(now).getByText("Default");
    expect(mark.title).toMatch(/no record/);
    expect(now.textContent).toBe("keyDefault");
    for (const word of ["Decision", "Assumption", "Guard", "Confirmed"])
      expect(within(now).queryByText(word)).toBeNull();
    // The proposal names another value, so the form and the current value differ.
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("bucket+key");
  });

  it("names the record's kind when the field has one", async () => {
    const made = await opened();
    serve(made.host);
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Impact />
      </AppProvider>,
    );
    await suggest();
    expect(currentValue().textContent).toBe("keyAssumption");
  });

  it("Preview sends the proposal unchanged and shows the host's refusal, writing nothing", async () => {
    const { host, store } = await mountBare();
    host.on("project.impact", () => {
      throw hostError("invalid", "Proposal field does not exist.");
    });
    await suggest();
    click("Preview");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Proposal field does not exist.");
    expect(host.of("project.impact")).toEqual([{ project: id, proposal: suggestion }]);
    expect(store.getState().preview).toBeNull();
    expect(isOff(button("Confirm this value"))).toBe(true);
    expect(screen.queryByText("The host recorded your confirmed value.")).toBeNull();
    expect(writes(host)).toEqual([]);
    expect(store.getState().project?.blueprint.revision).toBe(bare.blueprint.revision);
  });

  it("Confirm shows the host's refusal and stores nothing", async () => {
    const { host, store } = await mountBare();
    await suggest();
    click("Preview");
    await screen.findByText("Preview. Nothing has changed.");
    host.on("project.confirm", () => {
      throw hostError("invalid", "Proposal field does not exist.");
    });
    click("Confirm this value");
    expect((await screen.findByRole("alert")).textContent).toBe("Proposal field does not exist.");
    expect(host.of("project.confirm")[0]!.proposal).toEqual(suggestion);
    expect(screen.queryByText("The host recorded your confirmed value.")).toBeNull();
    expect(store.getState().project?.blueprint.records).toEqual(bare.blueprint.records);
    expect(store.getState().undoable).toEqual([]);
  });

  it("Preview shows before and after, and Confirm appends exactly one record", async () => {
    const { host, store, held } = await mountBare();
    await suggest();
    click("Preview");
    const before = await screen.findByRole("region", { name: "Before" });
    const after = screen.getByRole("region", { name: "After" });
    expect(host.of("project.impact")).toEqual([{ project: id, proposal: suggestion }]);
    expect(within(before).getAllByText("Failed").length).toBeGreaterThan(0);
    expect(within(after).queryAllByText("Failed")).toHaveLength(0);
    expect(writes(host)).toEqual([]);

    click("Confirm this value");
    await screen.findByText("The host recorded your confirmed value.");
    expect(host.of("project.confirm")).toHaveLength(1);
    expect(host.of("project.confirm")[0]!.proposal).toEqual(suggestion);
    const records = store.getState().project!.blueprint.records;
    expect(records).toHaveLength(bare.blueprint.records.length + 1);
    expect(records.at(-1)).toMatchObject({
      node: suggestion.node,
      field: "partition",
      value: "bucket+key",
      kind: "decision",
      origin: "confirmed",
      supersedes: null,
    });
    expect(held.state.blueprint.records).toEqual(records);
    expect(store.getState().project?.blueprint.revision).toBe(bare.blueprint.revision + 1);
  });
});
