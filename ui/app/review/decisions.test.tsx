// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { active, type Entry } from "../../contract";
import { AppProvider } from "../context";
import { openAssumptions } from "../store";
import { hostError, isOff } from "../testing";
import { Decisions } from "./Decisions";
import { review } from "./index";
import { getReview } from "./state";
import { id, lab, opened, serve } from "./testing";

afterEach(cleanup);

async function mount() {
  const made = await opened();
  const held = serve(made.host);
  render(
    <AppProvider store={made.store} commands={made.commands}>
      <Decisions />
    </AppProvider>,
  );
  return { ...made, held };
}
const title = (node: string) => lab.blueprint.nodes.find((n) => n.id === node)!.title;
const row = (record: string) => {
  const found = screen
    .getAllByRole("listitem")
    .find((li) => li.getAttribute("aria-label")?.startsWith(record + " "));
  if (!found) throw new Error("No row for " + record);
  return found;
};
const rows = () =>
  screen.getAllByRole("listitem").map((li) => li.getAttribute("aria-label")!.split(" ")[0]!);
const click = (name: string | RegExp, within_: HTMLElement | Document = document) =>
  fireEvent.click(within(within_ as HTMLElement).getByRole("button", { name }));

const kindWord = { decision: "Decision", guard: "Guard", assumption: "Assumption" } as const;
const sourceWord = {
  direct: "User",
  instruction: "User instruction",
  agent: "Assumption",
  confirmed: "Confirmed",
} as const;

describe("Decisions panel", () => {
  it("shows every record with ID, node, field, value, kind, source and reason", async () => {
    await mount();
    expect(rows()).toEqual(lab.blueprint.records.map((r) => r.id));
    for (const record of lab.blueprint.records) {
      const li = within(row(record.id));
      const mono = li.getByText(record.id);
      expect(mono.className).toContain("mono");
      expect(li.getByRole("button", { name: title(record.node) })).toBeTruthy();
      expect(li.getByText(record.field)).toBeTruthy();
      expect(li.getByText(record.value).className).toContain("mono");
      expect(li.getByText(kindWord[record.kind], { selector: ".review-kind" })).toBeTruthy();
      expect(li.getByText(sourceWord[record.origin], { selector: ".source" })).toBeTruthy();
      expect(li.getByText(record.reason)).toBeTruthy();
    }
    // Spot checks against the sample's own meaning: a guard is not an assumption, a direct value is the user's.
    expect(within(row("G03")).getByText("Guard", { selector: ".review-kind" })).toBeTruthy();
    expect(within(row("D01")).getByText("User", { selector: ".source" })).toBeTruthy();
    expect(within(row("A04")).getByText("Assumption", { selector: ".source" })).toBeTruthy();
  });

  it("offers Confirm and Propose another value only on open assumptions", async () => {
    await mount();
    const open = openAssumptions(lab.blueprint).map((r) => r.id);
    expect(open.length).toBeGreaterThan(1);
    for (const record of lab.blueprint.records) {
      const li = within(row(record.id));
      const offered = li.queryAllByRole("button", { name: /^Confirm |^Propose another value/ });
      expect(offered.length, record.id).toBe(open.includes(record.id) ? 2 : 0);
    }
  });

  it("counts open assumptions on the tab", async () => {
    const made = await opened();
    const tab = review.panels!.find((p) => p.id === "decisions")!;
    expect(tab.region).toBe("right");
    expect(tab.count?.(made.store.getState())).toBe(openAssumptions(lab.blueprint).length);
    made.store.getState().closeProject();
    expect(tab.count?.(made.store.getState())).toBeNull();
  });

  it("filters by kind and by the selected node", async () => {
    const made = await mount();
    const ofKind = (kind: Entry["kind"]) =>
      lab.blueprint.records.filter((r) => r.kind === kind).map((r) => r.id);
    const filter = screen.getByRole("group", { name: "Filter records" });
    click("Assumptions", filter);
    expect(rows()).toEqual(ofKind("assumption"));
    expect(screen.getByRole("button", { name: "Assumptions" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    click("Guards", filter);
    expect(rows()).toEqual(ofKind("guard"));
    click("Decisions", filter);
    expect(rows()).toEqual(ofKind("decision"));
    click("All", filter);
    expect(rows()).toHaveLength(lab.blueprint.records.length);

    // "Selected node only" needs a selection and says why until there is one.
    const only = screen.getByRole("button", { name: "Selected node only" }) as HTMLButtonElement;
    expect(isOff(only)).toBe(true);
    expect(only.title).toBe("Select a node first.");
    const node = lab.blueprint.records.find((r) => r.kind === "assumption")!.node;
    made.store.getState().select([node]);
    await waitFor(() => expect(isOff(only)).toBe(false));
    fireEvent.click(only);
    const here = lab.blueprint.records.filter((r) => r.node === node);
    expect(rows()).toEqual(here.map((r) => r.id));
    expect(only.getAttribute("aria-pressed")).toBe("true");
    // It combines with the kind filter.
    click("Assumptions", filter);
    expect(rows()).toEqual(here.filter((r) => r.kind === "assumption").map((r) => r.id));
    // Clearing the selection turns the node filter off again.
    made.store.getState().select([]);
    await waitFor(() => expect(isOff(only)).toBe(true));
    expect(only.getAttribute("aria-pressed")).toBe("false");
    expect(rows()).toEqual(ofKind("assumption"));
  });

  it("asks once inline, then confirms with the record's node, field, value and reason", async () => {
    const made = await mount();
    const record = lab.blueprint.records.find((r) => r.id === "A07")!;
    click("Confirm A07", row("A07"));
    // Asking writes nothing.
    expect(within(row("A07")).getByText(/as your decision\?/).textContent).toBe(
      `Confirm ${record.value} as your decision?`,
    );
    expect(made.host.of("project.confirm")).toEqual([]);
    click("Cancel", row("A07"));
    expect(within(row("A07")).queryByText(/as your decision\?/)).toBeNull();
    expect(made.host.of("project.confirm")).toEqual([]);

    click("Confirm A07", row("A07"));
    click("Confirm", within(row("A07")).getByRole("group", { name: "Confirm A07" }));
    await waitFor(() => expect(made.host.of("project.confirm")).toHaveLength(1));
    expect(made.host.of("project.confirm")[0]).toMatchObject({
      project: id,
      base: lab.blueprint.revision,
      proposal: {
        node: record.node,
        field: record.field,
        value: record.value,
        reason: record.reason,
      },
    });
    expect(made.host.of("project.edit")).toEqual([]);
    expect(made.store.getState().undoable).toHaveLength(1);
  });

  it("leaves every other row's source as the host returned it after one confirmation", async () => {
    const made = await mount();
    click("Confirm A07", row("A07"));
    click("Confirm", within(row("A07")).getByRole("group", { name: "Confirm A07" }));
    await waitFor(() => expect(made.store.getState().project?.blueprint.revision).toBe(2));

    // On the state the host returned: one new confirmed record, and every old record exactly as it was.
    const returned = made.store.getState().project!.blueprint.records;
    expect(returned).toHaveLength(lab.blueprint.records.length + 1);
    const added = returned.filter((r) => !lab.blueprint.records.some((o) => o.id === r.id));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ origin: "confirmed", supersedes: "A07", field: "preview" });
    for (const before of lab.blueprint.records)
      expect(
        returned.find((r) => r.id === before.id),
        before.id,
      ).toEqual(before);
    expect(made.held.state.blueprint.records.map((r) => [r.id, r.origin])).toEqual(
      returned.map((r) => [r.id, r.origin]),
    );

    // And on screen: the other assumptions still say Assumption, the confirmed one says Confirmed.
    for (const other of ["A04", "A09"])
      expect(within(row(other)).getByText("Assumption", { selector: ".source" })).toBeTruthy();
    for (const other of ["D01", "D02", "G03"])
      expect(within(row(other)).getByText("User", { selector: ".source" })).toBeTruthy();
    expect(within(row(added[0]!.id)).getByText("Confirmed", { selector: ".source" })).toBeTruthy();
    expect(within(row(added[0]!.id)).getByText(/Replaces/).textContent).toContain("A07");
    // It is no longer an open assumption.
    expect(openAssumptions(made.store.getState().project!.blueprint).map((r) => r.id)).toEqual([
      "A04",
      "A09",
    ]);
  });

  it("lists active records first and replaced ones in a collapsed History group", async () => {
    const made = await mount();
    click("Confirm A07", row("A07"));
    click("Confirm", within(row("A07")).getByRole("group", { name: "Confirm A07" }));
    await waitFor(() => expect(made.store.getState().project?.blueprint.revision).toBe(2));
    const blueprint = made.store.getState().project!.blueprint;
    expect(rows()).toEqual(active(blueprint.records).map((r) => r.id));
    expect(rows()).not.toContain("A07");

    const fold = screen.getByRole("button", { name: /History/ });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list", { name: "Replaced records" })).toBeNull();
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const replaced = screen.getByRole("list", { name: "Replaced records" });
    const old = within(replaced).getByRole("listitem");
    expect(old.getAttribute("aria-label")).toMatch(/^A07 /);
    const newer = blueprint.records.find((r) => r.supersedes === "A07")!;
    expect(within(old).getByText(/Replaced by/).textContent).toBe(`Replaced by ${newer.id}`);
    // A replaced assumption can no longer be confirmed.
    expect(within(old).queryAllByRole("button", { name: /^Confirm |^Propose/ })).toEqual([]);
    expect(within(old).getByText("Assumption", { selector: ".source" })).toBeTruthy();
  });

  it("opens the Impact panel with the address prefilled and calls nothing", async () => {
    const made = await mount();
    fireEvent.click(
      within(row("A09")).getByRole("button", { name: "Propose another value for A09" }),
    );
    const record = lab.blueprint.records.find((r) => r.id === "A09")!;
    expect(made.store.getState().layout.bottomTab).toBe("impact");
    expect(made.store.getState().layout.bottom).toBe(true);
    expect(getReview(made.store).getState().draft).toEqual({
      node: record.node,
      field: record.field,
      value: "",
      reason: "",
    });
    expect(
      made.host.calls.filter((c) => /^project\.(propose|impact|edit|confirm)$/.test(c.method)),
    ).toEqual([]);
  });

  it("shows the host's refusal on that row only", async () => {
    const made = await mount();
    made.host.failNext("project.confirm", hostError("invalid", "This value cannot be confirmed."));
    click("Confirm A04", row("A04"));
    click("Confirm", within(row("A04")).getByRole("group", { name: "Confirm A04" }));
    const alert = await within(row("A04")).findByRole("alert");
    expect(alert.textContent).toBe("This value cannot be confirmed.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(made.store.getState().project?.blueprint.records).toEqual(lab.blueprint.records);
    // The row is back to offering Confirm, and a second try can succeed.
    click("Confirm A04", row("A04"));
    click("Confirm", within(row("A04")).getByRole("group", { name: "Confirm A04" }));
    await waitFor(() => expect(made.store.getState().project?.blueprint.revision).toBe(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks to open a project first when none is open", async () => {
    const made = await opened();
    made.store.getState().closeProject();
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Decisions />
      </AppProvider>,
    );
    expect(screen.getByText("Open a project to see its records.")).toBeTruthy();
  });
});
