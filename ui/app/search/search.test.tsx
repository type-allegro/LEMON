// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasController, CanvasProps } from "../../contract";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { Shell } from "../Shell";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureStates } from "../testing";
import { revealHit, searchProject } from "./find";

const canvas = vi.hoisted(() => ({ reveal: vi.fn() }));
vi.mock("../../canvas", () => ({
  BlueprintCanvas: forwardRef<CanvasController, CanvasProps>(function Mock(props, ref) {
    useImperativeHandle(ref, () => ({
      fit: () => {},
      zoomBy: () => {},
      reveal: canvas.reveal,
      center: () => ({ x: 0, y: 0 }),
    }));
    return <div data-testid="canvas">{props.blueprint.nodes.length} nodes</div>;
  }),
}));

const b = fixtureStates["frame-lab"].blueprint;
const node = b.nodes.find((n) => n.kind === "resolver")!;
const record = b.records[0]!;
const testCase = b.cases[0]!;
const item = b.items[0]!;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("searchProject", () => {
  it("finds nothing for an empty query and for text that is nowhere", () => {
    expect(searchProject(b, "")).toEqual([]);
    expect(searchProject(b, "   ")).toEqual([]);
    expect(searchProject(b, "no such text anywhere \u{1F34B}")).toEqual([]);
  });

  it("finds a node by title, detail and ID, ignoring case", () => {
    const byTitle = searchProject(b, node.title.toUpperCase());
    expect(byTitle[0]).toMatchObject({ kind: "node", title: "Nodes" });
    const hit = byTitle[0]!.hits.find((h) => h.id === node.id)!;
    expect(hit).toMatchObject({ node: node.id, field: "title", match: node.title });
    expect(
      searchProject(b, node.id)
        .flatMap((g) => g.hits)
        .some((h) => h.id === node.id),
    ).toBe(true);
    const word = b.nodes
      .find((n) => n.detail.trim())!
      .detail.trim()
      .split(/\s+/)[0]!;
    expect(searchProject(b, word)[0]!.hits.some((h) => h.field === "detail")).toBe(true);
  });

  it("finds a record by ID, field, value and reason and reveals its node", () => {
    for (const [field, text] of [
      ["ID", record.id],
      ["field", record.field],
      ["value", record.value],
      ["reason", record.reason],
    ] as const) {
      const group = searchProject(b, text).find((g) => g.kind === "record")!;
      const hit = group.hits.find((h) => h.id === record.id)!;
      expect(hit.node, field).toBe(record.node);
      expect(hit.match.toLowerCase(), field).toBe(text.toLowerCase());
    }
  });

  it("finds a case by ID, title and expected value", () => {
    for (const text of [testCase.id, testCase.title])
      expect(
        searchProject(b, text)
          .find((g) => g.kind === "case")!
          .hits.some((h) => h.id === testCase.id && h.node === testCase.node),
      ).toBe(true);
    const group = searchProject(b, testCase.expected).find((g) => g.kind === "case");
    expect(group?.hits.some((h) => h.field === "expected" || h.id === testCase.id)).toBe(true);
  });

  it("finds an item and reveals its source node", () => {
    const group = searchProject(b, item.key).find((g) => g.kind === "item")!;
    const hit = group.hits.find((h) => h.id === item.id)!;
    expect(hit.node).toBe(item.source);
    expect(hit.field).toBe(b.labels.key);
  });

  it("groups in the order nodes, records, cases, items with true counts", () => {
    const groups = searchProject(b, "a");
    expect(groups.map((g) => g.kind)).toEqual(["node", "record", "case", "item"]);
    for (const g of groups) expect(g.total).toBe(g.hits.length);
  });

  it("limits the rows of a group but not its count", () => {
    const many = {
      ...b,
      items: Array.from({ length: 150 }, (_, i) => ({ ...item, id: "i" + i, key: "match " + i })),
    };
    const group = searchProject(many, "match").find((g) => g.kind === "item")!;
    expect(group.total).toBe(150);
    expect(group.hits).toHaveLength(100);
  });

  it("treats the query as text, not as a pattern", () => {
    expect(() => searchProject(b, "(*[")).not.toThrow();
    expect(searchProject(b, ".*")).toEqual([]);
  });
});

function mount() {
  const host = createFakeHost();
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  render(
    <AppProvider store={store} commands={createCommands(store)}>
      <Shell />
    </AppProvider>,
  );
  return store;
}
async function open() {
  const store = mount();
  await store.getState().connect();
  await store.getState().openProject(b.id);
  return store;
}

describe("Search view", () => {
  it("opens with Ctrl+Shift+F, takes the focus and leaves Ctrl+K as the command field", async () => {
    const store = await open();
    fireEvent.keyDown(document.body, { key: "F", ctrlKey: true, shiftKey: true });
    const input = await screen.findByRole("searchbox", { name: "Search the project" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(store.getState().layout).toMatchObject({ left: true, leftView: "search" });
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(await screen.findByRole("combobox")).toBeTruthy();
  });

  it("searches as the user types, groups with counts and marks the match", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const input = await screen.findByRole("searchbox");
    fireEvent.change(input, { target: { value: record.value.slice(0, 6) } });
    const group = await screen.findByRole("region", { name: "Records" });
    expect(
      within(group).getByText(
        String(searchProject(b, record.value.slice(0, 6)).find((g) => g.kind === "record")!.total),
      ),
    ).toBeTruthy();
    const marks = within(group).getAllByText(record.value.slice(0, 6), { selector: "mark" });
    expect(marks.length).toBeGreaterThan(0);
  });

  it("says when nothing matches", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "zzzz nothing" } });
    expect(await screen.findByText("No matches for \u201czzzz nothing\u201d.")).toBeTruthy();
  });

  it("reveals the node with Enter and with a click", async () => {
    const store = await open();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const input = await screen.findByRole("searchbox");
    fireEvent.change(input, { target: { value: node.title } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(store.getState().selection).toEqual([node.id]);
    expect(canvas.reveal).toHaveBeenCalledWith(node.id);
    store.getState().select([]);
    fireEvent.change(input, { target: { value: testCase.title } });
    const group = await screen.findByRole("region", { name: "Cases" });
    fireEvent.click(within(group).getAllByRole("button")[0]!);
    expect(store.getState().selection).toEqual([testCase.node]);
    // The Tests panel is registered, so a case opens it.
    expect(store.getState().layout.bottomTab).toBe("tests");
  });

  it("does not reveal during an IME composition", async () => {
    const store = await open();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const input = await screen.findByRole("searchbox");
    fireEvent.change(input, { target: { value: node.title } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(store.getState().selection).toEqual([]);
  });
});

describe("revealHit", () => {
  function fake() {
    const calls: unknown[][] = [];
    const store = {
      getState: () => ({
        reveal: (id: string) => calls.push(["reveal", id]),
        showPanel: (region: string, id: string) => calls.push(["panel", region, id]),
      }),
    } as unknown as Parameters<typeof revealHit>[0];
    return { calls, store };
  }
  const hit = (kind: "node" | "record" | "case" | "item") => ({
    kind,
    id: "x",
    node: "n",
    label: "",
    field: "",
    before: "",
    match: "",
    after: "",
  });
  const registry = [
    { id: "decisions", region: "right" as const },
    { id: "tests", region: "bottom" as const },
  ];

  it("opens Decisions for a record and Tests for a case, when they are registered", () => {
    const record = fake();
    revealHit(record.store, hit("record"), registry);
    expect(record.calls).toEqual([
      ["reveal", "n"],
      ["panel", "right", "decisions"],
    ]);
    const test = fake();
    revealHit(test.store, hit("case"), registry);
    expect(test.calls).toEqual([
      ["reveal", "n"],
      ["panel", "bottom", "tests"],
    ]);
  });

  it("only reveals the node for a node, an item or a missing panel", () => {
    for (const kind of ["node", "item"] as const) {
      const made = fake();
      revealHit(made.store, hit(kind), registry);
      expect(made.calls).toEqual([["reveal", "n"]]);
    }
    const none = fake();
    revealHit(none.store, hit("record"), []);
    expect(none.calls).toEqual([["reveal", "n"]]);
  });
});
