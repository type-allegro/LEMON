// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  Blueprint,
  CanvasController,
  CanvasProps,
  Edit,
  Evaluation,
  ProjectState,
} from "../../contract";
import { connectionIssue, indexBlueprint } from "../../canvas/model";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { Shell } from "../Shell";
import { Dialogs } from "../Dialogs";
import { Inspector } from "../panels/Inspector";
import { Tests } from "../panels/Tests";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureStates, hostError, type FakeHost } from "../testing";

vi.mock("../../canvas", () => ({
  BlueprintCanvas: forwardRef<CanvasController, CanvasProps>(function Mock(_props, ref) {
    useImperativeHandle(ref, () => ({
      fit() {},
      zoomBy() {},
      reveal() {},
      center: () => ({ x: 10, y: 20 }),
    }));
    return <div data-testid="canvas" />;
  }),
}));

const lab = fixtureStates["frame-lab"];
const blank = fixtureStates.blank;

// ---- A host that applies every edit and re-evaluates, standing in for the real one -----------

/** Stands in for policy::evaluate. The text proves the panel shows what the host returned. */
function evaluate(b: Blueprint): Evaluation {
  return {
    originals: b.items.length,
    groups: [],
    collisions: 0,
    checks: b.cases.map((c) => ({
      id: c.id,
      node: c.node,
      title: c.title,
      inputs: c.inputs,
      expected: c.expected,
      observed: "host rev " + b.revision,
      passed: false,
    })),
    passed: 0,
    code: "",
    testCode: "",
  };
}

function applyEdit(b: Blueprint, edit: Edit, serial: () => number): Blueprint {
  const out = structuredClone(b);
  const refuse = (message: string): never => {
    throw hostError("invalid", message);
  };
  const node = (id: string) =>
    out.nodes.find((n) => n.id === id) ?? refuse("Unknown node " + id + ".");
  switch (edit.op) {
    case "project":
      Object.assign(out, { name: edit.name, goal: edit.goal });
      break;
    case "addNode":
      if (out.nodes.some((n) => n.id === edit.node.id)) refuse("That node ID is taken.");
      out.nodes.push(edit.node);
      break;
    case "rename":
      if (!edit.title.trim()) refuse("A node needs a title.");
      Object.assign(node(edit.id), { title: edit.title, detail: edit.detail });
      break;
    case "removeNode":
      node(edit.id);
      out.nodes = out.nodes.filter((n) => n.id !== edit.id);
      out.edges = out.edges.filter((e) => e.from !== edit.id && e.to !== edit.id);
      out.items = out.items.filter((i) => i.source !== edit.id);
      out.cases = out.cases.filter((c) => c.node !== edit.id);
      break;
    case "move":
      for (const p of edit.positions) Object.assign(node(p.id), { x: p.x, y: p.y });
      break;
    case "fold":
      for (const id of edit.ids) node(id).folded = edit.folded;
      break;
    case "connect": {
      node(edit.edge.from);
      node(edit.edge.to);
      if (out.edges.some((e) => e.id === edit.edge.id)) refuse("That cable ID is taken.");
      const issue = connectionIssue(indexBlueprint(out), {
        source: edit.edge.from,
        sourceHandle: edit.edge.out,
        target: edit.edge.to,
        targetHandle: edit.edge.inlet,
      });
      if (issue) refuse(issue);
      out.edges.push(edit.edge);
      break;
    }
    case "disconnect":
      if (!out.edges.some((e) => e.id === edit.id)) refuse("Unknown cable.");
      out.edges = out.edges.filter((e) => e.id !== edit.id);
      break;
    case "setValue": {
      node(edit.node);
      if (!edit.field) refuse("A field needs a name.");
      const before = out.records.findLast((r) => r.node === edit.node && r.field === edit.field);
      out.records.push({
        id: "record-" + serial(),
        node: edit.node,
        field: edit.field,
        value: edit.value,
        kind: edit.kind,
        // The host decides the origin: an assumption is a hypothesis, the rest is the user's.
        origin: edit.kind === "assumption" ? "agent" : "direct",
        reason: edit.reason,
        supersedes: before?.id ?? null,
      });
      break;
    }
    case "putCase": {
      node(edit.case.node);
      for (const id of edit.case.inputs)
        if (!out.items.some((i) => i.id === id)) refuse("Unknown item " + id + ".");
      const at = out.cases.findIndex((c) => c.id === edit.case.id);
      if (at >= 0) out.cases[at] = edit.case;
      else out.cases.push(edit.case);
      break;
    }
    case "removeCase":
      if (!out.cases.some((c) => c.id === edit.id)) refuse("Unknown case.");
      out.cases = out.cases.filter((c) => c.id !== edit.id);
      break;
    case "putItem": {
      if (node(edit.item.source).kind !== "source") refuse("Only a source holds items.");
      const at = out.items.findIndex((i) => i.id === edit.item.id);
      if (at >= 0) out.items[at] = edit.item;
      else out.items.push(edit.item);
      break;
    }
    case "removeItem":
      if (!out.items.some((i) => i.id === edit.id)) refuse("Unknown item.");
      out.items = out.items.filter((i) => i.id !== edit.id);
      out.cases.forEach((c) => (c.inputs = c.inputs.filter((id) => id !== edit.id)));
      break;
  }
  return out;
}

/** Replaces project.open and project.edit of the fake host with one that really applies edits. */
function attach(host: FakeHost, seed: ProjectState) {
  let state: ProjectState = structuredClone(seed);
  let count = 0;
  host.on("project.open", () => structuredClone(state));
  host.on("project.edit", (p) => {
    const current = state.blueprint;
    if (p.base !== current.revision) throw hostError("stale", "The project changed.");
    const next = applyEdit(current, p.edit, () => ++count);
    next.revision = current.revision + 1;
    state = {
      blueprint: next,
      evaluation: evaluate(next),
      fingerprint: "fingerprint-" + next.revision,
    };
    return {
      ...structuredClone(state),
      change: {
        id: p.change,
        summary: p.edit.op,
        via: p.instruction ? "instruction" : "direct",
        at: 0,
        revision: next.revision,
        touched: [],
        before: "",
        after: "",
      },
    };
  });
  return {
    get blueprint() {
      return state.blueprint;
    },
  };
}

// ---- A check that an edit is a well-formed Edit value ----------------------------------------

type Shape = Record<string, "string" | "number" | "boolean" | "strings" | "positions" | object>;
function shaped(value: unknown, shape: Shape): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(shape);
  if (Object.keys(record).sort().join() !== keys.sort().join()) return false;
  return keys.every((key) => {
    const want = shape[key]!;
    const got = record[key];
    if (want === "strings") return Array.isArray(got) && got.every((v) => typeof v === "string");
    if (want === "positions")
      return (
        Array.isArray(got) &&
        got.every((p) => shaped(p, { id: "string", x: "number", y: "number" }))
      );
    if (typeof want === "object") return shaped(got, want as Shape);
    return typeof got === want;
  });
}
const kinds = ["decision", "guard", "assumption"];
const nodeKinds = ["source", "resolver", "gallery", "check", "feature"];
const assertions = ["groups", "originals", "collisions", "preview", "value"];
function isEdit(edit: unknown): edit is Edit {
  if (typeof edit !== "object" || edit === null) return false;
  const e = edit as Record<string, unknown>;
  const { op, ...rest } = e;
  switch (op) {
    case "project":
      return shaped(rest, { name: "string", goal: "string" });
    case "addNode":
      return (
        shaped(rest, {
          node: {
            id: "string",
            x: "number",
            y: "number",
            title: "string",
            detail: "string",
            kind: "string",
            folded: "boolean",
          },
        }) && nodeKinds.includes((rest.node as { kind: string }).kind)
      );
    case "rename":
      return shaped(rest, { id: "string", title: "string", detail: "string" });
    case "removeNode":
    case "disconnect":
    case "removeCase":
    case "removeItem":
      return shaped(rest, { id: "string" });
    case "move":
      return shaped(rest, { positions: "positions" });
    case "fold":
      return shaped(rest, { ids: "strings", folded: "boolean" });
    case "connect":
      return shaped(rest, {
        edge: { id: "string", from: "string", out: "string", to: "string", inlet: "string" },
      });
    case "setValue":
      return (
        shaped(rest, {
          node: "string",
          field: "string",
          value: "string",
          kind: "string",
          reason: "string",
        }) && kinds.includes(rest.kind as string)
      );
    case "putCase":
      return (
        shaped(rest, {
          case: {
            id: "string",
            node: "string",
            title: "string",
            inputs: "strings",
            assertion: "string",
            field: "string",
            expected: "string",
          },
        }) && assertions.includes((rest.case as { assertion: string }).assertion)
      );
    case "putItem":
      return shaped(rest, {
        item: {
          id: "string",
          source: "string",
          bucket: "string",
          key: "string",
          variant: "string",
        },
      });
    default:
      return false;
  }
}

// ---- Mounting --------------------------------------------------------------------------------

async function mount(seed: ProjectState = lab, open = true, body = <Shell />) {
  const host = createFakeHost({ [seed.blueprint.id]: seed });
  const remote = attach(host, seed);
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  const { container } = render(
    <AppProvider store={store} commands={createCommands(store)}>
      {body}
    </AppProvider>,
  );
  await act(async () => {
    await store.getState().connect();
    if (open) await store.getState().openProject(seed.blueprint.id);
  });
  return { host, remote, store, container };
}
type Mounted = Awaited<ReturnType<typeof mount>>;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const sent = (host: FakeHost) => host.of("project.edit").map((p) => p.edit as Edit);
const inspector = () => screen.getByRole("tabpanel", { name: /inspector/i });
const testsPanel = () => screen.getByRole("tabpanel", { name: /tests/i });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 25))));
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const kindOf = (b: Blueprint, kind: string) => b.nodes.find((n) => n.kind === kind)!;
const pick = (store: Mounted["store"], ...ids: string[]) => act(() => store.getState().select(ids));
function choose(select: HTMLElement, text: string) {
  const option = within(select).getByRole("option", { name: text }) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: option.value } });
}
const optionNames = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((o) => o.textContent);

// ---- Tests -----------------------------------------------------------------------------------

describe("the edit helpers used by these tests", () => {
  it("accepts well-formed edits and rejects malformed ones", () => {
    expect(isEdit({ op: "removeItem", id: "x" })).toBe(true);
    expect(isEdit({ op: "fold", ids: ["a"], folded: true })).toBe(true);
    expect(isEdit({ op: "fold", ids: ["a"] })).toBe(false);
    expect(isEdit({ op: "removeItem", id: "x", extra: 1 })).toBe(false);
    expect(
      isEdit({ op: "setValue", node: "n", field: "f", value: "v", kind: "bogus", reason: "" }),
    ).toBe(false);
    expect(isEdit({ op: "nothing" })).toBe(false);
  });
});

describe("Inspector: node details", () => {
  it("renames once on Enter and once on blur, never on Escape or when unchanged", async () => {
    // Mount the real Inspector and its store, without rendering the unrelated shell panels on
    // every draft change. Other inspector tests exercise opening the panel through the shell.
    const { host, store, container: panel } = await mount(lab, true, <Inspector />);
    const node = kindOf(lab.blueprint, "resolver");
    await pick(store, node.id);
    const title = within(panel).getByLabelText("Title") as HTMLInputElement;
    const detail = within(panel).getByLabelText("Detail") as HTMLInputElement;
    expect(within(panel).getByText(node.id).className).toContain("mono");
    expect(within(panel).getByText(node.kind)).toBeTruthy();

    // Unchanged: leaving the field, pressing Enter and trailing blanks send nothing.
    // The in-process host answers with promises; async act flushes them and React's updates.
    await act(async () => {
      fireEvent.focus(title);
      fireEvent.blur(title);
      fireEvent.keyDown(title, { key: "Enter" });
    });
    expect(host.of("project.edit")).toHaveLength(0);
    type(title, node.title + "  ");
    expect(title.value).toBe(node.title + "  ");
    await act(async () => {
      fireEvent.keyDown(title, { key: "Enter" });
    });
    expect(host.of("project.edit")).toHaveLength(0);
    expect(title.value).toBe(node.title);

    // Escape restores and a later blur sends nothing.
    type(title, "Typed then dropped");
    fireEvent.keyDown(title, { key: "Escape" });
    expect(title.value).toBe(node.title);
    await act(async () => {
      fireEvent.blur(title);
    });
    expect(host.of("project.edit")).toHaveLength(0);

    // Enter commits once. The blur that follows has nothing left to send.
    type(title, "Renamed");
    await act(async () => {
      fireEvent.keyDown(title, { key: "Enter" });
    });
    expect(host.of("project.edit")).toHaveLength(1);
    await act(async () => {
      fireEvent.blur(title);
    });
    expect(sent(host)).toEqual([
      { op: "rename", id: node.id, title: "Renamed", detail: node.detail },
    ]);
    expect(within(panel).getByRole("heading", { name: "Renamed" })).toBeTruthy();

    // Leaving the field commits too, and keeps the other field as the host has it.
    type(detail, "A new detail");
    await act(async () => {
      fireEvent.blur(detail);
    });
    expect(host.of("project.edit")).toHaveLength(2);
    expect(sent(host)[1]).toEqual({
      op: "rename",
      id: node.id,
      title: "Renamed",
      detail: "A new detail",
    });
    expect(store.getState().undoable).toHaveLength(2);
  });

  it("does not commit on Enter while an input method is composing", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "gallery");
    await pick(store, node.id);
    const title = within(inspector()).getByLabelText("Title");
    type(title, "한글");
    fireEvent.keyDown(title, { key: "Enter", isComposing: true });
    fireEvent.keyDown(title, { key: "Enter", keyCode: 229 });
    await settle();
    expect(host.of("project.edit")).toHaveLength(0);
    fireEvent.keyDown(title, { key: "Enter" });
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toMatchObject({ op: "rename", title: "한글" });
  });

  it("shows a refusal next to the field and keeps what was typed", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "resolver");
    await pick(store, node.id);
    const title = within(inspector()).getByLabelText("Title") as HTMLInputElement;
    host.failNext("project.edit", hostError("invalid", "That title is not allowed."));
    type(title, "Nope");
    fireEvent.keyDown(title, { key: "Enter" });
    const alert = await within(inspector()).findByRole("alert");
    expect(alert.textContent).toBe("That title is not allowed.");
    expect(title.closest(".inspect-field-edit")?.contains(alert)).toBe(true);
    expect(title.value).toBe("Nope");
    // Leaving the field with refused text does not ask the host again.
    fireEvent.blur(title);
    await settle();
    expect(host.of("project.edit")).toHaveLength(1);
    expect(store.getState().project?.blueprint.nodes.find((n) => n.id === node.id)?.title).toBe(
      node.title,
    );
    // Typing again clears nothing until the next try, which can succeed.
    type(title, "Fine");
    fireEvent.keyDown(title, { key: "Enter" });
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(2));
    await waitFor(() => expect(within(inspector()).queryByRole("alert")).toBeNull());
  });
});

describe("Inspector: values", () => {
  it("sends node, field, value, kind and reason, and shows the earlier value below", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "resolver");
    const old = lab.blueprint.records.find((r) => r.node === node.id && r.kind === "assumption")!;
    await pick(store, node.id);
    const row = within(inspector()).getByRole("listitem", { name: "Field " + old.field });
    expect(within(row).getByText(old.value)).toBeTruthy();
    expect(
      within(row).getByText("Assumption", { selector: ".inspect-kind-assumption" }),
    ).toBeTruthy();
    expect(within(row).getByText("Assumption", { selector: ".inspect-source-agent" })).toBeTruthy();
    expect(within(row).getByText(old.reason)).toBeTruthy();

    fireEvent.click(within(row).getByRole("button", { name: "Set value" }));
    const form = within(row).getByRole("form", { name: "Set value of " + old.field });
    const save = within(form).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.title).toMatch(/Change the value/);
    type(within(form).getByLabelText("Value"), "bucket+key");
    choose(within(form).getByLabelText("Kind"), "Decision");
    type(within(form).getByLabelText("Reason"), "Collisions across cards matter.");
    fireEvent.click(save);
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toEqual({
      op: "setValue",
      node: node.id,
      field: old.field,
      value: "bucket+key",
      kind: "decision",
      reason: "Collisions across cards matter.",
    });
    expect(host.of("project.edit")[0]).toMatchObject({ instruction: false });
    // The row now shows what the host recorded, with the old value collapsed beneath.
    await waitFor(() => expect(within(row).getByText("bucket+key")).toBeTruthy());
    expect(within(row).getByText("Decision")).toBeTruthy();
    expect(within(row).getByText("User")).toBeTruthy();
    const earlier = within(row).getByText(/Earlier values \(1\)/);
    expect(earlier.closest("details")?.open).toBe(false);
    expect(within(row).getByText(old.value)).toBeTruthy();
  });

  it("adds a field that appears from the host's reply", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "gallery");
    await pick(store, node.id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    fireEvent.click(within(fields).getByRole("button", { name: "Add field" }));
    const form = within(fields).getByRole("form", { name: "Add field" });
    const save = within(form).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.title).toMatch(/field name/);
    const existing = lab.blueprint.records.find((r) => r.node === node.id)!;
    type(within(form).getByLabelText("Field name"), existing.field);
    expect(save.title).toMatch(/already has that field/);
    type(within(form).getByLabelText("Field name"), "limit");
    type(within(form).getByLabelText("Value"), "12");
    choose(within(form).getByLabelText("Kind"), "Guard");
    type(within(form).getByLabelText("Reason"), "Keep the gallery short.");
    expect(within(fields).queryByRole("listitem", { name: "Field limit" })).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toEqual({
      op: "setValue",
      node: node.id,
      field: "limit",
      value: "12",
      kind: "guard",
      reason: "Keep the gallery short.",
    });
    const row = await within(fields).findByRole("listitem", { name: "Field limit" });
    expect(within(row).getByText("12")).toBeTruthy();
    expect(within(row).getByText("Guard")).toBeTruthy();
    expect(within(row).getByText("User")).toBeTruthy();
    expect(within(fields).queryByRole("form")).toBeNull();
  });

  it("shows a refused value next to the form and keeps the typed text", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "gallery");
    await pick(store, node.id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    fireEvent.click(within(fields).getByRole("button", { name: "Add field" }));
    const form = within(fields).getByRole("form", { name: "Add field" });
    type(within(form).getByLabelText("Field name"), "limit");
    type(within(form).getByLabelText("Value"), "12");
    type(within(form).getByLabelText("Reason"), "Because.");
    host.failNext("project.edit", hostError("invalid", "A guard needs a longer reason."));
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    const alert = await within(form).findByRole("alert");
    expect(alert.textContent).toBe("A guard needs a longer reason.");
    expect((within(form).getByLabelText("Field name") as HTMLInputElement).value).toBe("limit");
    expect((within(form).getByLabelText("Value") as HTMLInputElement).value).toBe("12");
    expect((within(form).getByLabelText("Reason") as HTMLInputElement).value).toBe("Because.");
  });
});

describe("Inspector: ports", () => {
  it("disconnects and connects with the right edits and offers only compatible free ports", async () => {
    const { host, remote, store } = await mount();
    const resolver = kindOf(lab.blueprint, "resolver");
    const cable = lab.blueprint.edges.find((e) => e.to === resolver.id && e.inlet === "in0")!;
    const from = lab.blueprint.nodes.find((n) => n.id === cable.from)!;
    await pick(store, resolver.id);
    const port = (name: string) =>
      within(inspector()).getByRole("listitem", { name: "Port " + name });

    // Every port of the resolver is listed with its type and cables.
    expect(port("in0").textContent).toContain("items");
    expect(port("groups").textContent).toContain("groups");
    expect(port("issues").textContent).toContain("issues");
    // Inputs 2 and 3 are free, but both sources are already wired to this resolver.
    expect(within(port("in2")).queryByRole("combobox")).toBeNull();
    expect(port("in2").textContent).toContain("No compatible free port");
    // Outputs that already feed their only matching input have nothing to offer either.
    expect(within(port("groups")).queryByRole("combobox")).toBeNull();

    fireEvent.click(
      within(port("in0")).getByRole("button", { name: `Disconnect in0 from ${from.title}` }),
    );
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toEqual({ op: "disconnect", id: cable.id });
    await waitFor(() => expect(port("in0").textContent).toContain("Not connected"));

    // Only the freed source fits: the other source is already wired to this resolver.
    const select = within(port("in0")).getByRole("combobox", { name: "Connect in0 to" });
    expect(optionNames(select)).toEqual(["Connect to…", `${from.title} · items`]);
    const connect = within(port("in0")).getByRole("button", {
      name: "Connect in0",
    }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    expect(connect.title).toMatch(/Choose a port/);
    choose(select, `${from.title} · items`);
    fireEvent.click(connect);
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(2));
    const edit = sent(host)[1] as Extract<Edit, { op: "connect" }>;
    expect(edit.edge).toEqual({
      id: expect.stringMatching(/^edge-/),
      from: from.id,
      out: "items",
      to: resolver.id,
      inlet: "in0",
    });
    await waitFor(() => expect(port("in0").textContent).toContain(from.title));
    expect(remote.blueprint.edges).toHaveLength(lab.blueprint.edges.length);
  });

  it("shows a refused connection next to its port", async () => {
    const { host, store } = await mount();
    const resolver = kindOf(lab.blueprint, "resolver");
    const cable = lab.blueprint.edges.find((e) => e.to === resolver.id && e.inlet === "in0")!;
    const from = lab.blueprint.nodes.find((n) => n.id === cable.from)!;
    await pick(store, resolver.id);
    const port = within(inspector()).getByRole("listitem", { name: "Port in0" });
    host.failNext("project.edit", hostError("invalid", "The cable was refused."));
    fireEvent.click(
      within(port).getByRole("button", { name: `Disconnect in0 from ${from.title}` }),
    );
    expect((await within(port).findByRole("alert")).textContent).toBe("The cable was refused.");
    expect(port.textContent).toContain(from.title);
  });
});

describe("Inspector: items", () => {
  it("adds, edits and removes items of a source under the blueprint's own labels", async () => {
    const { host, store } = await mount();
    const source = kindOf(lab.blueprint, "source");
    const own = lab.blueprint.items.filter((i) => i.source === source.id);
    const labels = lab.blueprint.labels;
    await pick(store, source.id);
    const region = within(inspector()).getByRole("region", { name: "Items" });
    expect(
      within(region)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["ID", labels.bucket, labels.key, labels.variant, "Actions"]);
    expect(within(region).getAllByRole("row")).toHaveLength(own.length + 1);

    fireEvent.click(within(region).getByRole("button", { name: "Add item" }));
    let form = within(region).getByRole("form", { name: "Add item" });
    type(within(form).getByLabelText(labels.bucket), "Slot 9");
    type(within(form).getByLabelText(labels.key), "frame-9");
    type(within(form).getByLabelText(labels.variant), "RAW");
    fireEvent.click(within(form).getByRole("button", { name: "Save item" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    const added = (sent(host)[0] as Extract<Edit, { op: "putItem" }>).item;
    expect(added).toEqual({
      id: expect.stringMatching(/^item-/),
      source: source.id,
      bucket: "Slot 9",
      key: "frame-9",
      variant: "RAW",
    });
    await within(region).findByRole("button", { name: "Edit item " + added.id });
    expect(within(region).getAllByRole("row")).toHaveLength(own.length + 2);

    fireEvent.click(within(region).getByRole("button", { name: "Edit item " + added.id }));
    form = within(region).getByRole("form", { name: "Edit item " + added.id });
    expect((within(form).getByLabelText("ID") as HTMLInputElement).readOnly).toBe(true);
    expect(
      (within(form).getByRole("button", { name: "Save item" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    type(within(form).getByLabelText(labels.variant), "JPG");
    fireEvent.click(within(form).getByRole("button", { name: "Save item" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(2));
    expect(sent(host)[1]).toEqual({ op: "putItem", item: { ...added, variant: "JPG" } });
    await waitFor(() => expect(within(region).queryByRole("form")).toBeNull());
    const row = within(region)
      .getByRole("button", { name: "Edit item " + added.id })
      .closest("tr")!;
    expect(within(row).getByText("JPG")).toBeTruthy();

    fireEvent.click(within(region).getByRole("button", { name: "Remove item " + added.id }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(3));
    expect(sent(host)[2]).toEqual({ op: "removeItem", id: added.id });
    await waitFor(() => expect(within(region).getAllByRole("row")).toHaveLength(own.length + 1));
  });

  it("uses the typed ID, shows a refusal and offers no items on other kinds of node", async () => {
    const { host, store } = await mount();
    const source = kindOf(lab.blueprint, "source");
    await pick(store, source.id);
    const region = within(inspector()).getByRole("region", { name: "Items" });
    fireEvent.click(within(region).getByRole("button", { name: "Add item" }));
    const form = within(region).getByRole("form", { name: "Add item" });
    type(within(form).getByLabelText("ID (optional)"), "my-id");
    host.failNext("project.edit", hostError("invalid", "That item is not allowed."));
    fireEvent.click(within(form).getByRole("button", { name: "Save item" }));
    expect((await within(form).findByRole("alert")).textContent).toBe("That item is not allowed.");
    expect((within(form).getByLabelText("ID (optional)") as HTMLInputElement).value).toBe("my-id");
    expect(sent(host)[0]).toMatchObject({ op: "putItem", item: { id: "my-id" } });
    await pick(store, kindOf(lab.blueprint, "gallery").id);
    expect(within(inspector()).queryByRole("region", { name: "Items" })).toBeNull();
  });
});

describe("Inspector: removing and several nodes", () => {
  it("asks once inline before removing one node", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "check");
    await pick(store, node.id);
    const section = within(inspector()).getByRole("region", { name: "Remove node" });
    fireEvent.click(within(section).getByRole("button", { name: "Remove node" }));
    await settle();
    expect(host.of("project.edit")).toHaveLength(0);
    fireEvent.click(within(section).getByRole("button", { name: "Cancel" }));
    expect(within(section).queryByRole("button", { name: "Confirm remove" })).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Remove node" }));
    fireEvent.click(within(section).getByRole("button", { name: "Confirm remove" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toEqual({ op: "removeNode", id: node.id });
    await waitFor(() => expect(store.getState().selection).toEqual([]));
    expect(within(inspector()).getByText("Select a node to see its details.")).toBeTruthy();
  });

  it("folds and removes several selected nodes", async () => {
    const { host, store } = await mount();
    const [a, b] = [kindOf(lab.blueprint, "gallery"), kindOf(lab.blueprint, "check")];
    const ids = lab.blueprint.nodes.filter((n) => n === a || n === b).map((n) => n.id);
    await pick(store, a.id, b.id);
    const panel = inspector();
    expect(within(panel).getByRole("heading", { name: "2 nodes selected" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Fold" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toEqual({ op: "fold", ids, folded: true });
    expect(await within(panel).findByRole("button", { name: "Unfold" })).toBeTruthy();

    fireEvent.click(within(panel).getByRole("button", { name: "Remove" }));
    expect(host.of("project.edit")).toHaveLength(1);
    fireEvent.click(within(panel).getByRole("button", { name: "Confirm remove" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(3));
    expect(sent(host).slice(1)).toEqual(ids.map((id) => ({ op: "removeNode", id })));
    await waitFor(() => expect(store.getState().project?.blueprint.nodes).toHaveLength(3));
    expect(store.getState().undoable).toHaveLength(3);
  });

  it("keeps the empty texts without a project or a selection", async () => {
    await mount(lab, false);
    expect(inspector().textContent).toBe("Open a project first.");
    cleanup();
    const { store } = await mount();
    await pick(store);
    expect(inspector().textContent).toBe("Select a node to see its details.");
  });
});

describe("while the host is away", () => {
  it("disables every write control with the host's sentence and sends nothing", async () => {
    const { host, store } = await mount();
    const resolver = kindOf(lab.blueprint, "resolver");
    const source = kindOf(lab.blueprint, "source");
    const away = "This host is away. Reconnect to edit.";
    await pick(store, resolver.id);
    await act(async () => store.getState().setAway(away));
    const panel = inspector();
    for (const label of ["Title", "Detail"]) {
      const input = within(panel).getByLabelText(label) as HTMLInputElement;
      expect(input.disabled).toBe(true);
      expect(input.title).toBe(away);
    }
    const buttons = [
      ...within(panel).getAllByRole("button", { name: /^Disconnect / }),
      ...within(panel).getAllByRole("button", { name: /^Set value$/ }),
      within(panel).getByRole("button", { name: "Add field" }),
      within(panel).getByRole("button", { name: "Remove node" }),
    ];
    expect(buttons.length).toBeGreaterThan(4);
    for (const button of buttons) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.title).toBe(away);
      fireEvent.click(button);
    }
    await pick(store, source.id);
    for (const button of [
      within(inspector()).getByRole("button", { name: "Add item" }),
      ...within(inspector()).getAllByRole("button", { name: /^(Edit|Remove) item / }),
    ]) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.title).toBe(away);
    }
    const tests = within(testsPanel());
    for (const name of ["Add case", "Edit", "Remove"]) {
      const button = tests.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe(away);
    }
    await pick(store, resolver.id, source.id);
    for (const name of ["Fold", "Remove"]) {
      const button = within(inspector()).getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe(away);
    }
    await settle();
    expect(host.of("project.edit")).toHaveLength(0);
  });
});

describe("Tests panel: cases", () => {
  /** The frame-lab project plus a source that no resolver reads, so its item must never be offered. */
  function seeded(): { seed: ProjectState; stray: string } {
    const seed = structuredClone(lab);
    seed.blueprint.nodes.push({
      id: "unwired-source",
      title: "Unwired source",
      detail: "",
      kind: "source",
      folded: false,
      x: 0,
      y: 900,
    });
    seed.blueprint.items.push({
      id: "unwired-item",
      source: "unwired-source",
      bucket: "None",
      key: "none",
      variant: "RAW",
    });
    return { seed, stray: "unwired-item" };
  }

  it("adds, edits and removes a case and shows the host's evaluation after each change", async () => {
    const { seed, stray } = seeded();
    const { host, remote } = await mount(seed);
    const resolver = kindOf(seed.blueprint, "resolver");
    const reachable = seed.blueprint.items
      .filter((i) => i.source !== "unwired-source")
      .map((i) => i.id);
    const panel = within(testsPanel());

    fireEvent.click(panel.getByRole("button", { name: "Add case" }));
    const form = panel.getByRole("form", { name: "Add case" });
    expect((within(form).getByLabelText("Resolver") as HTMLSelectElement).value).toBe(resolver.id);
    expect(optionNames(within(form).getByLabelText("Assertion"))).toEqual([
      "Groups",
      "Originals",
      "Collisions",
      "Preview",
      "Value",
    ]);
    const boxes = within(form).getAllByRole("checkbox") as HTMLInputElement[];
    const offered = boxes.map((b) => b.closest("label")?.textContent ?? "");
    expect(boxes).toHaveLength(reachable.length);
    for (const id of reachable) expect(offered.some((text) => text.includes(id))).toBe(true);
    expect(offered.some((text) => text.includes(stray))).toBe(false);
    expect(within(form).getByText(/None chosen means all connected items/)).toBeTruthy();

    const save = within(form).getByRole("button", { name: "Save case" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.title).toMatch(/title/);
    type(within(form).getByLabelText("Title"), "Two cards");
    fireEvent.click(boxes[0]!);
    fireEvent.click(boxes[1]!);
    type(within(form).getByLabelText("Expected"), "3");
    fireEvent.click(save);
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(sent(host)[0]).toEqual({
      op: "putCase",
      case: {
        id: expect.stringMatching(/^case-/),
        node: resolver.id,
        title: "Two cards",
        inputs: reachable.slice(0, 2),
        assertion: "groups",
        field: "",
        expected: "3",
      },
    });
    const caseId = (sent(host)[0] as Extract<Edit, { op: "putCase" }>).case.id;

    // The new check, with what the host observed, is on screen. Nothing is computed here.
    const detail = await panel.findByRole("region", { name: "Two cards" });
    expect(within(detail).getByTestId("expected").textContent).toBe("3");
    expect(within(detail).getByTestId("observed").textContent).toBe("host rev 2");
    expect(panel.queryByRole("form")).toBeNull();

    fireEvent.click(within(detail).getByRole("button", { name: "Edit" }));
    const edit = panel.getByRole("form", { name: "Edit case" });
    expect((within(edit).getByLabelText("Title") as HTMLInputElement).value).toBe("Two cards");
    expect(
      (within(edit).getAllByRole("checkbox") as HTMLInputElement[]).filter((b) => b.checked),
    ).toHaveLength(2);
    type(within(edit).getByLabelText("Expected"), "4");
    fireEvent.click(within(edit).getByRole("button", { name: "Save case" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(2));
    expect((sent(host)[1] as Extract<Edit, { op: "putCase" }>).case).toMatchObject({
      id: caseId,
      expected: "4",
    });
    await waitFor(() =>
      expect(
        within(panel.getByRole("region", { name: "Two cards" })).getByTestId("observed")
          .textContent,
      ).toBe("host rev 3"),
    );
    expect(
      within(panel.getByRole("region", { name: "Two cards" })).getByTestId("expected").textContent,
    ).toBe("4");

    // A value case names a field and may belong to any node.
    fireEvent.click(panel.getByRole("button", { name: "Add case" }));
    const value = panel.getByRole("form", { name: "Add case" });
    type(within(value).getByLabelText("Title"), "A value");
    choose(within(value).getByLabelText("Assertion"), "Value");
    const gallery = kindOf(seed.blueprint, "gallery");
    choose(within(value).getByLabelText("Node"), gallery.title);
    type(within(value).getByLabelText("Field"), "display");
    type(within(value).getByLabelText("Expected"), "Show once.");
    fireEvent.click(within(value).getByRole("button", { name: "Save case" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(3));
    expect((sent(host)[2] as Extract<Edit, { op: "putCase" }>).case).toMatchObject({
      node: gallery.id,
      assertion: "value",
      field: "display",
      inputs: [],
      expected: "Show once.",
    });

    await panel.findByRole("region", { name: "A value" });
    fireEvent.click(panel.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(4));
    expect(sent(host)[3]).toMatchObject({ op: "removeCase" });
    await waitFor(() => expect(panel.queryByRole("button", { name: /^A value/ })).toBeNull());
    expect(remote.blueprint.cases.map((c) => c.id)).toContain(caseId);
  });

  it("shows a refused case next to its form and keeps the typed text", async () => {
    const { host } = await mount();
    const panel = within(testsPanel());
    fireEvent.click(panel.getByRole("button", { name: "Add case" }));
    const form = panel.getByRole("form", { name: "Add case" });
    type(within(form).getByLabelText("Title"), "Refused");
    type(within(form).getByLabelText("Expected"), "9");
    host.failNext("project.edit", hostError("invalid", "That case cannot run."));
    fireEvent.click(within(form).getByRole("button", { name: "Save case" }));
    expect((await within(form).findByRole("alert")).textContent).toBe("That case cannot run.");
    expect((within(form).getByLabelText("Title") as HTMLInputElement).value).toBe("Refused");
    expect((within(form).getByLabelText("Expected") as HTMLInputElement).value).toBe("9");
  });

  it("says a project has no checks and offers Add case only when a resolver exists", async () => {
    await mount(blank);
    let panel = within(testsPanel());
    expect(panel.getByText("This project has no checks yet.")).toBeTruthy();
    const add = panel.getByRole("button", { name: "Add case" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(add.title).toBe("Add a resolver node first.");
    cleanup();

    const empty = structuredClone(lab);
    empty.blueprint.cases = [];
    empty.evaluation = { ...empty.evaluation, checks: [], passed: 0 };
    await mount(empty);
    panel = within(testsPanel());
    expect(panel.getByText("This project has no checks yet.")).toBeTruthy();
    expect((panel.getByRole("button", { name: "Add case" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("building a project by hand", () => {
  it("builds sources, a resolver, a gallery, a check, items, cables, values and cases from a blank project", async () => {
    // This scenario uses the three real surfaces that send the edits, with the same store and
    // host as the shell. The rest of the shell would re-render on each of the seventeen writes.
    const { host, remote, store } = await mount(
      blank,
      true,
      <>
        <section aria-label="Inspector">
          <Inspector />
        </section>
        <section aria-label="Tests">
          <Tests />
        </section>
        <Dialogs />
      </>,
    );
    const details = within(screen.getByRole("region", { name: "Inspector" }));

    async function addNode(kind: string, title: string) {
      act(() =>
        store.getState().openDialog({ kind: "addNode", nodeKind: kind as never, at: null }),
      );
      const dialog = screen.getByRole("dialog", { name: "Add Node" });
      type(within(dialog).getByLabelText("Title"), title);
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      return remote.blueprint.nodes.find((n) => n.title === title)!;
    }
    const readerA = await addNode("source", "Reader A");
    const readerB = await addNode("source", "Reader B");
    const resolver = await addNode("resolver", "Resolver R");
    const gallery = await addNode("gallery", "Gallery G");
    const check = await addNode("check", "Check C");
    expect(remote.blueprint.nodes).toHaveLength(5);

    // Items, under the labels of the blank template.
    async function addItem(source: string, bucket: string, key: string, variant: string) {
      await pick(store, source);
      const region = details.getByRole("region", { name: "Items" });
      fireEvent.click(within(region).getByRole("button", { name: "Add item" }));
      const form = within(region).getByRole("form", { name: "Add item" });
      const labels = remote.blueprint.labels;
      type(within(form).getByLabelText(labels.bucket), bucket);
      type(within(form).getByLabelText(labels.key), key);
      type(within(form).getByLabelText(labels.variant), variant);
      const before = remote.blueprint.items.length;
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Save item" }));
      });
      expect(remote.blueprint.items).toHaveLength(before + 1);
      expect(within(region).queryByRole("form")).toBeNull();
    }
    await addItem(readerA.id, "North", "tee", "S");
    await addItem(readerA.id, "North", "tee", "M");
    await addItem(readerB.id, "South", "tee", "M");

    // Cables.
    await pick(store, resolver.id);
    const port = (name: string) => details.getByRole("listitem", { name: "Port " + name });
    async function wire(name: string, target: string) {
      const before = remote.blueprint.edges.length;
      choose(within(port(name)).getByRole("combobox", { name: `Connect ${name} to` }), target);
      await act(async () => {
        fireEvent.click(within(port(name)).getByRole("button", { name: "Connect " + name }));
      });
      expect(remote.blueprint.edges).toHaveLength(before + 1);
    }
    expect(optionNames(within(port("in0")).getByRole("combobox"))).toEqual([
      "Connect to…",
      "Reader A · items",
      "Reader B · items",
    ]);
    await wire("in0", "Reader A · items");
    // Reader A is now taken for this resolver, so only Reader B is offered for the next input.
    expect(optionNames(within(port("in1")).getByRole("combobox"))).toEqual([
      "Connect to…",
      "Reader B · items",
    ]);
    await wire("in1", "Reader B · items");
    await wire("groups", "Gallery G · groups");
    await wire("issues", "Check C · issues");
    expect(within(port("in2")).queryByRole("combobox")).toBeNull();

    // A decision, an assumption and a guard.
    async function addField(field: string, value: string, kind: string, reason: string) {
      const fields = details.getByRole("region", { name: "Fields" });
      fireEvent.click(within(fields).getByRole("button", { name: "Add field" }));
      const form = within(fields).getByRole("form", { name: "Add field" });
      type(within(form).getByLabelText("Field name"), field);
      type(within(form).getByLabelText("Value"), value);
      choose(within(form).getByLabelText("Kind"), kind);
      type(within(form).getByLabelText("Reason"), reason);
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Save" }));
      });
      expect(within(fields).getByRole("listitem", { name: "Field " + field })).toBeTruthy();
    }
    await addField("retention", "Keep every original.", "Decision", "The user asked for it.");
    await addField("partition", "key", "Assumption", "Group by name until told otherwise.");
    await addField("scope", "Never delete files.", "Guard", "A limit set by the user.");
    const assumed = details.getByRole("listitem", { name: "Field partition" });
    expect(
      within(assumed).getByText("Assumption", { selector: ".inspect-source-agent" }),
    ).toBeTruthy();

    // Two cases.
    const panel = within(screen.getByRole("region", { name: "Tests" }));
    async function addCase(title: string, assertion: string, expected: string, inputs: number[]) {
      fireEvent.click(panel.getByRole("button", { name: "Add case" }));
      const form = panel.getByRole("form", { name: "Add case" });
      type(within(form).getByLabelText("Title"), title);
      choose(within(form).getByLabelText("Assertion"), assertion);
      const boxes = within(form).getAllByRole("checkbox");
      expect(boxes).toHaveLength(3);
      for (const at of inputs) fireEvent.click(boxes[at]!);
      type(within(form).getByLabelText("Expected"), expected);
      const before = remote.blueprint.cases.length;
      await act(async () => {
        fireEvent.click(within(form).getByRole("button", { name: "Save case" }));
      });
      expect(remote.blueprint.cases).toHaveLength(before + 1);
      expect(panel.getByRole("region", { name: title })).toBeTruthy();
    }
    await addCase("Two names", "Groups", "2", []);
    await addCase("Medium preview", "Preview", "$preference", [1, 2]);

    // What the host holds is what was built.
    const built = remote.blueprint;
    expect(built.nodes.map((n) => n.kind).sort()).toEqual([
      "check",
      "gallery",
      "resolver",
      "source",
      "source",
    ]);
    expect(built.items).toHaveLength(3);
    expect(built.edges.map((e) => [e.out, e.inlet]).sort()).toEqual(
      [
        ["groups", "groups"],
        ["issues", "issues"],
        ["items", "in0"],
        ["items", "in1"],
      ].sort(),
    );
    expect(built.edges.find((e) => e.inlet === "in0")?.from).toBe(readerA.id);
    expect(built.edges.find((e) => e.inlet === "in1")?.from).toBe(readerB.id);
    expect(built.edges.find((e) => e.inlet === "groups")?.to).toBe(gallery.id);
    expect(built.edges.find((e) => e.inlet === "issues")?.to).toBe(check.id);
    expect(built.records.map((r) => [r.field, r.kind, r.origin])).toEqual([
      ["retention", "decision", "direct"],
      ["partition", "assumption", "agent"],
      ["scope", "guard", "direct"],
    ]);
    expect(built.cases.map((c) => [c.title, c.assertion, c.node, c.inputs.length])).toEqual([
      ["Two names", "groups", resolver.id, 0],
      ["Medium preview", "preview", resolver.id, 2],
    ]);
    expect(store.getState().project?.evaluation.checks.map((c) => c.title)).toEqual([
      "Two names",
      "Medium preview",
    ]);

    // Every request was one valid Edit, direct, against the revision the client held.
    const requests = host.of("project.edit");
    expect(requests).toHaveLength(built.revision - blank.blueprint.revision);
    for (const [at, request] of requests.entries()) {
      expect(isEdit(request.edit), JSON.stringify(request.edit)).toBe(true);
      expect(request.instruction).toBe(false);
      expect(request.base).toBe(blank.blueprint.revision + at);
    }
    expect(new Set(requests.map((r) => r.change)).size).toBe(requests.length);
    const count = (op: string) => sent(host).filter((e) => e.op === op).length;
    expect([
      count("addNode"),
      count("putItem"),
      count("connect"),
      count("setValue"),
      count("putCase"),
    ]).toEqual([5, 3, 4, 3, 2]);
    expect(sent(host)).toHaveLength(17);
    expect(store.getState().undoable).toHaveLength(17);
  });
});

// ---- Keyboard focus follows a form that takes its button's place -----------------------------

describe("focus of a form that opens in place of its button", () => {
  /** What Enter on a focused button does: the button has the focus, then it is activated. */
  function activate(button: HTMLElement) {
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
  }
  const active = () => document.activeElement as HTMLElement;
  const key = (name: string, extra: object = {}) =>
    fireEvent.keyDown(active(), { key: name, ...extra });
  /** Letters of the single-key shortcuts, as a person typing "cadence" sends them. */
  function typeLetters(text: string) {
    for (const letter of text) key(letter);
  }

  it("Add field: the field name has the focus, the letters land in it, Escape gives it back", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "gallery");
    await pick(store, node.id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    activate(within(fields).getByRole("button", { name: "Add field" }));
    const name = within(fields).getByLabelText("Field name") as HTMLInputElement;
    expect(active()).toBe(name);
    typeLetters("cadence");
    type(name, "cadence");
    expect(name.value).toBe("cadence");
    // No letter was taken as a shortcut: nothing was folded and no change was stored.
    expect(host.of("project.edit")).toHaveLength(0);
    key("Escape");
    expect(within(fields).queryByRole("form")).toBeNull();
    expect(active()).toBe(within(fields).getByRole("button", { name: "Add field" }));
  });

  it("Add field: Cancel and Save give the focus back to the button as well", async () => {
    const { host, store } = await mount();
    await pick(store, kindOf(lab.blueprint, "gallery").id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    activate(within(fields).getByRole("button", { name: "Add field" }));
    const cancel = within(fields).getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    expect(active()).toBe(within(fields).getByRole("button", { name: "Add field" }));

    activate(within(fields).getByRole("button", { name: "Add field" }));
    type(within(fields).getByLabelText("Field name"), "limit");
    // The press on Save disables it while the host answers: the focus is lost, then comes back.
    const save = within(fields).getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    await waitFor(() => expect(within(fields).queryByRole("form")).toBeNull());
    expect(active()).toBe(within(fields).getByRole("button", { name: "Add field" }));
  });

  it("Set value: the value has the focus and Escape gives it back to that row's button", async () => {
    const { host, store } = await mount();
    const node = kindOf(lab.blueprint, "resolver");
    await pick(store, node.id);
    const rows = within(inspector()).getAllByRole("listitem", { name: /^Field / });
    expect(rows.length).toBeGreaterThan(1);
    const row = rows[1]!;
    activate(within(row).getByRole("button", { name: "Set value" }));
    const value = within(row).getByLabelText("Value") as HTMLInputElement;
    expect(active()).toBe(value);
    typeLetters("cadence");
    expect(host.of("project.edit")).toHaveLength(0);
    key("Escape");
    expect(active()).toBe(within(row).getByRole("button", { name: "Set value" }));
    // Saving gives it back as well.
    activate(within(row).getByRole("button", { name: "Set value" }));
    type(within(row).getByLabelText("Value"), "changed");
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    await waitFor(() => expect(within(row).queryByRole("form")).toBeNull());
    expect(active()).toBe(within(row).getByRole("button", { name: "Set value" }));
  });

  it("Add item and Edit item: the first field that can be typed in has the focus", async () => {
    const { host, store } = await mount();
    const source = kindOf(lab.blueprint, "source");
    const own = lab.blueprint.items.filter((i) => i.source === source.id);
    await pick(store, source.id);
    const region = within(inspector()).getByRole("region", { name: "Items" });
    activate(within(region).getByRole("button", { name: "Add item" }));
    expect(active()).toBe(within(region).getByLabelText("ID (optional)"));
    typeLetters("cadence");
    expect(host.of("project.edit")).toHaveLength(0);
    key("Escape");
    expect(active()).toBe(within(region).getByRole("button", { name: "Add item" }));

    // Edit: the ID is read-only, so the focus goes to the bucket. Escape returns to Edit, not Add.
    const edit = () => within(region).getByRole("button", { name: "Edit item " + own[0]!.id });
    activate(edit());
    const form = within(region).getByRole("form", { name: "Edit item " + own[0]!.id });
    expect(active()).toBe(within(form).getByLabelText(lab.blueprint.labels.bucket));
    key("Escape");
    expect(active()).toBe(edit());
    // Cancel as well.
    activate(edit());
    const cancel = within(region).getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    expect(active()).toBe(edit());
  });

  it("Add case and Edit case: the title has the focus and Escape gives it back", async () => {
    const { host } = await mount();
    const panel = within(testsPanel());
    activate(panel.getByRole("button", { name: "Add case" }));
    expect(active()).toBe(panel.getByLabelText("Title"));
    typeLetters("cadence");
    expect(host.of("project.edit")).toHaveLength(0);
    key("Escape");
    expect(panel.queryByRole("form")).toBeNull();
    expect(active()).toBe(panel.getByRole("button", { name: "Add case" }));

    // Edit takes the place of the detail with its own Edit button: the new one has the focus.
    activate(panel.getByRole("button", { name: "Edit" }));
    expect(active()).toBe(panel.getByLabelText("Title"));
    key("Escape");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(active()).toBe(panel.getByRole("button", { name: "Edit" }));
    // Cancel gives it back too.
    activate(panel.getByRole("button", { name: "Edit" }));
    const cancel = panel.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    expect(active()).toBe(panel.getByRole("button", { name: "Edit" }));
  });

  it("goes to a control of the same section when the button cannot take it, never to the body", async () => {
    const { store } = await mount();
    // A field with an earlier value keeps a control in the section that is not a write.
    const node = kindOf(lab.blueprint, "resolver");
    const old = lab.blueprint.records.find((r) => r.node === node.id)!;
    await act(async () => {
      await store.getState().edit(
        {
          op: "setValue",
          node: node.id,
          field: old.field,
          value: "new",
          kind: "decision",
          reason: "",
        },
        false,
      );
    });
    await pick(store, node.id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    activate(within(fields).getByRole("button", { name: "Add field" }));
    // The host goes away while the form is open: Add field is off when the form closes.
    await act(async () => store.getState().setAway("This host is away. Reconnect to edit."));
    const cancel = within(fields).getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    expect(
      (within(fields).getByRole("button", { name: "Add field" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(active()).not.toBe(document.body);
    expect(fields.contains(active())).toBe(true);
    expect(active().tagName).toBe("SUMMARY");
  });

  it("Remove node and Remove: the question has the focus on Cancel and Cancel gives it back", async () => {
    const { host, store } = await mount();
    const [first, second] = lab.blueprint.nodes;
    for (const ids of [[first!.id], [first!.id, second!.id]]) {
      await pick(store, ...ids);
      const panel = within(inspector());
      const name = ids.length === 1 ? "Remove node" : "Remove";
      activate(panel.getByRole("button", { name }));
      expect(active()).toBe(panel.getByRole("button", { name: "Cancel" }));
      expect(panel.getByRole("button", { name: "Confirm remove" })).toBeTruthy();
      fireEvent.click(active());
      expect(active()).toBe(panel.getByRole("button", { name }));
    }
    expect(host.of("project.edit")).toHaveLength(0);
  });

  it("does not take the focus when the form goes away because another node was selected", async () => {
    const { store } = await mount();
    const [first, second] = lab.blueprint.nodes.filter((n) => n.kind !== "source");
    await pick(store, first!.id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    activate(within(fields).getByRole("button", { name: "Add field" }));
    const outline = within(screen.getByRole("list", { name: "Nodes" })).getAllByRole("button")[0]!;
    outline.focus();
    await pick(store, second!.id);
    expect(inspector().querySelector("form")).toBeNull();
    expect(active()).toBe(outline);
  });

  it("keeps an input method's Enter and Escape in the form as before", async () => {
    const { host, store } = await mount();
    await pick(store, kindOf(lab.blueprint, "gallery").id);
    const fields = within(inspector()).getByRole("region", { name: "Fields" });
    activate(within(fields).getByRole("button", { name: "Add field" }));
    type(within(fields).getByLabelText("Field name"), "한");
    fireEvent.keyDown(active(), { key: "Escape", isComposing: true, keyCode: 229 });
    expect(within(fields).getByRole("form", { name: "Add field" })).toBeTruthy();
    fireEvent.keyDown(active(), { key: "Enter", isComposing: true, keyCode: 229 });
    expect(host.of("project.edit")).toHaveLength(0);
    expect(active()).toBe(within(fields).getByLabelText("Field name"));
  });
});
