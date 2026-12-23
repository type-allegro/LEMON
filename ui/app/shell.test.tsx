// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasController, CanvasProps } from "../contract";
import { createCommands, menus } from "./commands";
import { AppProvider } from "./context";
import { chordOf, resolveShortcut } from "./keys";
import { Shell } from "./Shell";
import { createAppStore, type AppEnv } from "./store";
import { diffLines, splitLines } from "./code/diff";
import { createFakeHost, fixtureInfo, fixtureStates } from "./testing";
import type { Impact } from "../contract";

const canvas = vi.hoisted(() => ({
  props: undefined as CanvasProps | undefined,
  reveal: vi.fn(),
  fit: vi.fn(),
  zoomBy: vi.fn(),
}));
vi.mock("../canvas", () => ({
  BlueprintCanvas: forwardRef<CanvasController, CanvasProps>(function Mock(props, ref) {
    canvas.props = props;
    useImperativeHandle(ref, () => ({
      fit: canvas.fit,
      zoomBy: canvas.zoomBy,
      reveal: canvas.reveal,
      center: () => ({ x: 10, y: 20 }),
    }));
    return <div data-testid="canvas">{props.blueprint.nodes.length} nodes</div>;
  }),
}));

const lab = fixtureStates["frame-lab"];
const id = lab.blueprint.id;

function mount(
  options: {
    open?: boolean;
    osSandbox?: boolean;
    storage?: AppEnv["storage"];
    hello?: Partial<typeof fixtureInfo>;
  } = {},
) {
  const host = createFakeHost(undefined, { ...fixtureInfo, ...options.hello });
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: options.osSandbox ?? true },
    windowAction: vi.fn(),
    download: vi.fn(),
    storage: options.storage,
  };
  const store = createAppStore(env);
  const commands = createCommands(store);
  const view = render(
    <AppProvider store={store} commands={commands}>
      <Shell />
    </AppProvider>,
  );
  return { host, env, store, commands, view };
}
async function mountOpen() {
  const made = mount();
  await made.store.getState().connect();
  await made.store.getState().openProject(id);
  return made;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  canvas.props = undefined;
});

describe("shell", () => {
  it("shows the failing check from the frame-lab fixture with expected and observed", async () => {
    await mountOpen();
    const failing = lab.evaluation.checks.find((c) => !c.passed)!;
    const passed = lab.evaluation.checks.filter((c) => c.passed).length;
    const panel = await screen.findByRole("tabpanel", { name: /tests/i });
    expect(await screen.findByTestId("canvas")).toBeTruthy();
    expect(within(panel).getByRole("heading", { name: failing.title })).toBeTruthy();
    expect(within(panel).getByTestId("expected").textContent).toBe(failing.expected);
    expect(within(panel).getByTestId("observed").textContent).toBe(failing.observed);
    const detail = within(panel).getByRole("region", { name: failing.title });
    expect(within(detail).getByText("Failed")).toBeTruthy();
    // The failure is listed first and the tab and status bar show the host's counts.
    const rows = within(panel).getAllByRole("button", { name: /Passed|Failed/ });
    expect(rows[0]?.textContent).toContain(failing.title);
    expect(
      screen.getByRole("tab", {
        name: new RegExp(`Tests\\s*${passed}/${lab.evaluation.checks.length}`),
      }),
    ).toBeTruthy();
    const status = screen.getByRole("contentinfo");
    expect(status.textContent).toContain(`${lab.evaluation.checks.length - passed} failed`);
    expect(status.textContent).toContain(`${passed} passed`);
  });

  it("selecting a check selects its node and the Inspector shows its records", async () => {
    const { store } = await mountOpen();
    const failing = lab.evaluation.checks.find((c) => !c.passed)!;
    const panel = await screen.findByRole("tabpanel", { name: /tests/i });
    fireEvent.click(within(panel).getByRole("button", { name: new RegExp(failing.title) }));
    expect(store.getState().selection).toEqual([failing.node]);
    const node = lab.blueprint.nodes.find((n) => n.id === failing.node)!;
    const inspector = await screen.findByRole("tabpanel", { name: /inspector/i });
    expect(within(inspector).getByRole("heading", { name: node.title })).toBeTruthy();
    const record = lab.blueprint.records.find((r) => r.node === node.id)!;
    expect(within(inspector).getByText(record.value)).toBeTruthy();
  });

  it("renders the empty state with exactly two actions and no project", async () => {
    mount();
    const stage = screen.getByRole("main");
    const buttons = within(stage).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["New Project", "Open Project"]);
    expect(screen.queryByTestId("canvas")).toBeNull();
  });

  it("warns permanently when the OS sandbox is off", () => {
    mount({ osSandbox: false });
    const warning = screen.getByRole("button", { name: /OS sandbox off/ });
    expect(warning.getAttribute("title")).toMatch(/Help/);
    cleanup();
    mount({ osSandbox: true });
    expect(screen.queryByText(/OS sandbox off/)).toBeNull();
  });

  it("wires canvas edits to the store and onInspect to the right panel", async () => {
    const { host, store } = await mountOpen();
    await waitFor(() => expect(canvas.props).toBeDefined());
    const node = lab.blueprint.nodes[0]!;
    canvas.props!.onEdit({ op: "move", positions: [{ id: node.id, x: 5, y: 6 }] });
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    store.getState().toggle("right");
    expect(store.getState().layout.right).toBe(false);
    canvas.props!.onInspect(node.id);
    await waitFor(() => expect(store.getState().layout.right).toBe(true));
    expect(store.getState().selection).toEqual([node.id]);
  });

  it("opens the command field with Ctrl+K and reveals a node by title", async () => {
    const { store } = await mountOpen();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox");
    const node = lab.blueprint.nodes.find((n) => n.kind === "resolver")!;
    fireEvent.change(input, { target: { value: node.title } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(store.getState().selection).toEqual([node.id]));
    expect(canvas.reveal).toHaveBeenCalledWith(node.id);
    expect(store.getState().dialog).toBeNull();
  });

  it("shows the host's validation message inline in the New Project dialog", async () => {
    const { store } = mount();
    await store.getState().connect();
    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "New Project" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/name/i);
    expect(store.getState().dialog).not.toBeNull();
  });
});

function key(chord: string): Parameters<typeof resolveShortcut>[0] {
  const plus = chord === "+" || chord.endsWith("++");
  const last = plus ? "+" : chord.split("+").at(-1)!;
  const mods = (plus ? chord.slice(0, -1) : chord.slice(0, chord.lastIndexOf("+") + 1)).split("+");
  return {
    key:
      last.length === 1 && /[A-Z]/.test(last) && !mods.includes("Shift")
        ? last.toLowerCase()
        : last,
    ctrlKey: mods.includes("Ctrl"),
    metaKey: false,
    altKey: mods.includes("Alt"),
    shiftKey: mods.includes("Shift"),
    target: document.body,
  };
}

describe("commands and shortcuts", () => {
  const { commands } = mount();
  cleanup();

  it("resolves every menu item to a registered command", () => {
    const ids = new Set(commands.map((c) => c.id));
    expect(ids.size).toBe(commands.length);
    const used = menus.flatMap((m) => m.items).flatMap((i) => (i === "-" ? [] : [i.command]));
    expect(used.length).toBeGreaterThan(20);
    for (const command of used) expect(ids.has(command), command).toBe(true);
    expect(menus.map((m) => m.label)).toEqual(["File", "Edit", "View", "Graph", "Run", "Help"]);
  });

  it("resolves every shortcut back to exactly its command and implements the keyboard table", () => {
    const seen = new Map<string, string>();
    for (const command of commands)
      for (const chord of command.keys) {
        expect(seen.has(chord), chord).toBe(false);
        seen.set(chord, command.id);
        expect(chordOf(key(chord)), chord).toBe(chord);
        expect(resolveShortcut(key(chord), commands)?.id).toBe(command.id);
      }
    for (const chord of [
      "Ctrl+K",
      "Ctrl+Shift+F",
      "Ctrl+I",
      "S",
      "Ctrl+B",
      "Ctrl+Alt+B",
      "Ctrl+J",
      "Ctrl+Z",
      "Ctrl+Shift+Z",
      "Ctrl+N",
      "Ctrl+O",
      "Ctrl+A",
      "Delete",
      "C",
      "D",
      "0",
      "+",
      "-",
      "F1",
    ])
      expect(seen.has(chord), chord).toBe(true);
  });

  it("ignores single keys in text fields, menus and during composition", () => {
    const input = document.createElement("input");
    const area = document.createElement("textarea");
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const item = document.createElement("div");
    menu.append(item);
    document.body.append(input, area, menu);
    for (const chord of ["C", "D", "S", "0", "+", "-", "Delete"]) {
      expect(resolveShortcut({ ...key(chord), target: input }, commands), chord).toBeUndefined();
      expect(resolveShortcut({ ...key(chord), target: area }, commands), chord).toBeUndefined();
      expect(resolveShortcut({ ...key(chord), target: item }, commands), chord).toBeUndefined();
      expect(
        resolveShortcut({ ...key(chord), isComposing: true }, commands),
        chord,
      ).toBeUndefined();
      expect(resolveShortcut({ ...key(chord), keyCode: 229 }, commands), chord).toBeUndefined();
      expect(resolveShortcut(key(chord), commands), chord).toBeDefined();
    }
    // Text editing chords stay with the field. Other chords still work from inside it.
    expect(resolveShortcut({ ...key("Ctrl+Z"), target: input }, commands)).toBeUndefined();
    expect(resolveShortcut({ ...key("Ctrl+A"), target: input }, commands)).toBeUndefined();
    expect(resolveShortcut({ ...key("Ctrl+K"), target: input }, commands)?.id).toBe(
      "view.commandField",
    );
    expect(resolveShortcut({ ...key("Ctrl+K"), isComposing: true }, commands)).toBeUndefined();
    input.remove();
    area.remove();
    menu.remove();
  });

  it("does not fire a single-key shortcut from the window while an input has focus", async () => {
    const { host, store } = await mountOpen();
    store.getState().select([lab.blueprint.nodes[0]!.id]);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: "c" });
    fireEvent.keyDown(document.body, { key: "c", isComposing: true });
    fireEvent.keyDown(document.body, { key: "c", keyCode: 229 });
    await new Promise((r) => setTimeout(r, 10));
    expect(host.of("project.edit")).toHaveLength(0);
    input.remove();
    fireEvent.keyDown(document.body, { key: "c" });
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(host.of("project.edit")[0]?.edit).toMatchObject({ op: "fold", folded: true });
  });
});

const impact = (lab as unknown as { impact: Impact }).impact;
const codeOf = (view: HTMLElement) =>
  Array.from(view.querySelectorAll(".code-body code")).map((c) =>
    c.textContent === " " ? "" : c.textContent,
  );

describe("code beside the canvas", () => {
  it("S splits the center, shows the host's code with line numbers and switches files", async () => {
    const { store } = await mountOpen();
    expect(screen.queryByRole("region", { name: "Generated code" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "s" });
    const view = await screen.findByRole("region", { name: "Generated code" });
    expect(store.getState().layout.split).toBe(true);
    expect(codeOf(view)).toEqual(splitLines(lab.evaluation.code));
    const numbers = Array.from(view.querySelectorAll(".code-line .no")).map((n) => n.textContent);
    expect(numbers.slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(within(view).getByRole("tab", { name: "blueprint.mjs" })).toBeTruthy();
    fireEvent.click(within(view).getByRole("tab", { name: "regression.mjs" }));
    expect(codeOf(view)).toEqual(splitLines(lab.evaluation.testCode));
    expect(screen.getByTestId("canvas")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "s" });
    expect(screen.queryByRole("region", { name: "Generated code" })).toBeNull();
  });

  it("shows the preview as a line diff marked in words and signs, and leaves the project alone", async () => {
    const { store, host } = await mountOpen();
    fireEvent.keyDown(document.body, { key: "s" });
    const view = await screen.findByRole("region", { name: "Generated code" });
    expect(within(view).queryByText(/Preview, not applied/)).toBeNull();
    act(() => store.getState().setPreview(impact));
    expect(await within(view).findByText(/Preview, not applied/)).toBeTruthy();
    const diff = diffLines(impact.before.code, impact.after.code);
    const added = diff.filter((l) => l.op === "add").length;
    const removed = diff.filter((l) => l.op === "remove").length;
    expect(added + removed).toBeGreaterThan(0);
    expect(within(view).getAllByRole("img", { name: "Added" })).toHaveLength(added);
    expect(within(view).getAllByRole("img", { name: "Removed" })).toHaveLength(removed);
    const signs = Array.from(view.querySelectorAll(".code-line .sign")).map((s) => s.textContent);
    expect(signs.filter((s) => s === "+")).toHaveLength(added);
    expect(signs.filter((s) => s === "-")).toHaveLength(removed);
    expect(codeOf(view)).toEqual(diff.map((l) => l.text));
    // The other file is unchanged by this proposal and says so.
    fireEvent.click(within(view).getByRole("tab", { name: "regression.mjs" }));
    expect(await within(view).findByText(/does not change regression\.mjs/)).toBeTruthy();
    // Nothing was written, and clearing the preview brings the host's code back.
    expect(host.of("project.edit")).toHaveLength(0);
    act(() => store.getState().setPreview(null));
    fireEvent.click(within(view).getByRole("tab", { name: "blueprint.mjs" }));
    expect(within(view).queryByText(/Preview, not applied/)).toBeNull();
    expect(codeOf(view)).toEqual(splitLines(lab.evaluation.code));
  });

  it("copies the shown code, or the diff while a preview is set", async () => {
    const { store } = await mountOpen();
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    fireEvent.keyDown(document.body, { key: "s" });
    const view = await screen.findByRole("region", { name: "Generated code" });
    fireEvent.click(within(view).getByRole("button", { name: /Copy/ }));
    await waitFor(() => expect(written).toEqual([lab.evaluation.code]));
    act(() => store.getState().setPreview(impact));
    fireEvent.click(await within(view).findByRole("button", { name: /Copy diff|Copied/ }));
    await waitFor(() => expect(written).toHaveLength(2));
    expect(written[1]).toContain("\n+ ");
  });

  it("opens the two read-only tabs full width from the center tab strip", async () => {
    const { store } = await mountOpen();
    const strip = await screen.findByRole("tablist", { name: "Editors" });
    expect(
      within(strip)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Blueprint", "blueprint.mjs", "regression.mjs"]);
    fireEvent.click(within(strip).getByRole("tab", { name: "regression.mjs" }));
    const view = await screen.findByRole("region", { name: "Generated code" });
    expect(store.getState().layout).toMatchObject({ center: "code", codeFile: "regression" });
    expect(codeOf(view)).toEqual(splitLines(lab.evaluation.testCode));
    expect(
      within(strip).getByRole("tab", { name: "regression.mjs" }).getAttribute("aria-selected"),
    ).toBe("true");
    // The canvas stays mounted under it, out of the way of the keyboard.
    expect(screen.getByTestId("canvas").closest("[inert]")).not.toBeNull();
    fireEvent.click(within(strip).getByRole("tab", { name: "Blueprint" }));
    expect(screen.queryByRole("region", { name: "Generated code" })).toBeNull();
    expect(screen.getByTestId("canvas").closest("[inert]")).toBeNull();
  });
});

describe("Instruct", () => {
  async function instruct(text: string) {
    const made = await mountOpen();
    fireEvent.keyDown(document.body, { key: "i", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Instruct" });
    const input = within(dialog).getByRole("textbox", { name: "Instruction" });
    fireEvent.change(input, { target: { value: text } });
    return { ...made, dialog, input };
  }
  const node = lab.blueprint.nodes.find((n) => n.kind === "gallery")!;

  it("opens with Ctrl+I, lists the forms and shows the parsed edit in words before sending", async () => {
    const { host, dialog } = await instruct(`rename ${node.id} to Better`);
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(8);
    expect(within(dialog).getByText(/Will do/).parentElement?.textContent).toContain(
      `Rename \u201c${node.title}\u201d to \u201cBetter\u201d.`,
    );
    expect(host.of("project.edit")).toHaveLength(0);
    expect(within(dialog).getByRole("button", { name: "Apply" })).toHaveProperty("disabled", false);
  });

  it("Apply sends the edit with instruction true and closes", async () => {
    const { host, store, dialog } = await instruct(`rename ${node.id} to Better`);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(host.of("project.edit")[0]).toMatchObject({
      instruction: true,
      edit: { op: "rename", id: node.id, title: "Better" },
    });
    await waitFor(() => expect(store.getState().dialog).toBeNull());
    expect(store.getState().project?.blueprint.nodes.find((n) => n.id === node.id)?.title).toBe(
      "Better",
    );
    expect(store.getState().undoable).toHaveLength(1);
  });

  it("sends a setValue as a decision, with the reason", async () => {
    const { host, dialog } = await instruct(
      `set ${node.id} display to Hidden because the user said so`,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    expect(host.of("project.edit")[0]).toMatchObject({
      instruction: true,
      edit: {
        op: "setValue",
        node: node.id,
        field: "display",
        value: "Hidden",
        kind: "decision",
        reason: "the user said so",
      },
    });
  });

  it("refuses text it does not understand with a sentence and sends nothing", async () => {
    const { host, dialog, input } = await instruct("remove Nothing Here");
    expect((await within(dialog).findByRole("alert")).textContent).toContain("No node is named");
    expect(within(dialog).getByRole("button", { name: "Apply" })).toHaveProperty("disabled", true);
    fireEvent.submit(input.closest("form")!);
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 10));
    expect(host.of("project.edit")).toHaveLength(0);
  });

  it("is off while the host is away, with that sentence as the reason", async () => {
    const { store, commands } = await mountOpen();
    store.getState().setAway("Studio is not connected. Changes are disabled.");
    const command = commands.find((c) => c.id === "edit.instruct")!;
    expect(command.enabled()).toBe(false);
    expect(command.reason).toBe("Studio is not connected. Changes are disabled.");
    fireEvent.keyDown(document.body, { key: "i", ctrlKey: true });
    expect(store.getState().dialog).toBeNull();
  });
});

describe("New Project while the host is away", () => {
  const sentence =
    "Studio is not connected. Showing what was loaded at 14:02:11. Changes are disabled.";
  const sidebarButton = () =>
    within(screen.getByRole("complementary", { name: "Project" })).getByRole("button", {
      name: "New Project",
    });

  it("is off in the sidebar, the menu and Ctrl+N with the same reason, and stays a stop of the keyboard", async () => {
    const { store } = await mountOpen();
    expect(sidebarButton().getAttribute("aria-disabled")).toBeNull();
    act(() => store.getState().setAway(sentence));

    const button = sidebarButton();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe(sentence);
    expect(button.getAttribute("aria-description")).toBe(sentence);
    // aria-disabled, not disabled: the keyboard still reaches it and reads the reason.
    expect((button as HTMLButtonElement).disabled).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(store.getState().dialog).toBeNull();

    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    expect(store.getState().dialog).toBeNull();

    fireEvent.pointerDown(screen.getByRole("menuitem", { name: "File" }), {
      button: 0,
      ctrlKey: false,
    });
    const item = await screen.findByRole("menuitem", { name: /^New Project/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("title")).toBe(sentence);
    fireEvent.click(item);
    expect(store.getState().dialog).toBeNull();
  });

  it("is on again when the host is back", async () => {
    const { store } = await mountOpen();
    act(() => store.getState().setAway(sentence));
    act(() => store.getState().setAway(null));
    expect(sidebarButton().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(sidebarButton());
    expect(store.getState().dialog).toEqual({ kind: "newProject" });
  });

  it("still says to connect first when the app is not connected", () => {
    mount();
    expect(sidebarButton().getAttribute("title")).toBe("Connect to the host first.");
  });
});

describe("Search from the rail", () => {
  it("the Search button shows the search view and Ctrl+K stays the command field", async () => {
    const { store } = await mountOpen();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(store.getState().layout.leftView).toBe("search");
    expect(await screen.findByRole("searchbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    expect(store.getState().layout.leftView).toBe("project");
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});

describe("the activity rail", () => {
  const rail = () => within(screen.getByRole("navigation", { name: "Activity" }));
  const pressed = (name: string) =>
    rail().getByRole("button", { name }).getAttribute("aria-pressed");

  it("holds Project, Search, Changes and Runs, each with a name and a tooltip, and no Settings", async () => {
    await mountOpen();
    const buttons = rail().getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Project",
      "Search",
      "Changes",
      "Runs",
    ]);
    for (const button of buttons) {
      expect(button.getAttribute("title"), button.getAttribute("aria-label")!).toBeTruthy();
      expect(button.hasAttribute("aria-pressed")).toBe(true);
    }
    expect(rail().queryByRole("button", { name: /settings/i })).toBeNull();
  });

  it("Changes shows the Changes tab of the bottom panel, and a second press hides the panel", async () => {
    const { store } = await mountOpen();
    expect(pressed("Changes")).toBe("false");
    fireEvent.click(rail().getByRole("button", { name: "Changes" }));
    expect(store.getState().layout).toMatchObject({ bottom: true, bottomTab: "changes" });
    expect(pressed("Changes")).toBe("true");
    expect(screen.getByRole("tab", { name: /^Changes/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.click(rail().getByRole("button", { name: "Changes" }));
    expect(store.getState().layout.bottom).toBe(false);
    expect(pressed("Changes")).toBe("false");
    // Pressed exactly while that view is the one shown: another tab or a hidden panel is not pressed.
    fireEvent.click(rail().getByRole("button", { name: "Changes" }));
    expect(pressed("Changes")).toBe("true");
    act(() => store.getState().showPanel("bottom", "tests"));
    expect(pressed("Changes")).toBe("false");
  });

  it("Runs shows Sessions in the right panel, and a second press hides the panel", async () => {
    const { store } = await mountOpen();
    expect(pressed("Runs")).toBe("false");
    fireEvent.click(rail().getByRole("button", { name: "Runs" }));
    expect(store.getState().layout).toMatchObject({ right: true, rightTab: "sessions" });
    expect(pressed("Runs")).toBe("true");
    expect(screen.getByRole("tab", { name: /^Sessions/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    fireEvent.click(rail().getByRole("button", { name: "Runs" }));
    expect(store.getState().layout.right).toBe(false);
    expect(pressed("Runs")).toBe("false");
    act(() => store.getState().showPanel("right", "inspector"));
    expect(pressed("Runs")).toBe("false");
  });

  it("the buttons follow the menu: the Sessions command and Toggle Bottom Panel move them too", async () => {
    const { store, commands } = await mountOpen();
    act(() => void commands.find((c) => c.id === "runs.sessions")!.run());
    expect(pressed("Runs")).toBe("true");
    act(() => store.getState().toggle("right"));
    expect(pressed("Runs")).toBe("false");
    act(() => store.getState().showPanel("bottom", "changes"));
    expect(pressed("Changes")).toBe("true");
    fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
    expect(pressed("Changes")).toBe("false");
  });

  it("Runs is off with the host's reason while the host has no runs, and still a stop of the keyboard", async () => {
    const { store } = mount({
      hello: { methods: ["hello", "project.list", "project.open", "project.edit"] },
    });
    await store.getState().connect();
    await store.getState().openProject(id);
    const button = rail().getByRole("button", { name: "Runs" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe("This host has no runs.");
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect(store.getState().layout.rightTab).not.toBe("sessions");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("layout that holds", () => {
  it("sets the window title to the project and LEMON", async () => {
    const { store } = mount();
    expect(document.title).toBe("LEMON");
    await store.getState().connect();
    await store.getState().openProject(id);
    await waitFor(() => expect(document.title).toBe(`${lab.blueprint.name} - LEMON`));
  });

  it("closes the right panel once when the window becomes narrower than 1000 pixels", async () => {
    const { store } = await mountOpen();
    const width = window.innerWidth;
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 999 });
      fireEvent(window, new Event("resize"));
      expect(store.getState().layout.right).toBe(false);
      store.getState().toggle("right");
      fireEvent(window, new Event("resize"));
      expect(store.getState().layout.right).toBe(true);
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
      fireEvent(window, new Event("resize"));
      expect(store.getState().layout.right).toBe(true);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    }
  });

  it("restores the layout from storage into the shell", async () => {
    const data = new Map<string, string>([
      ["lemon.layout", JSON.stringify({ bottom: false, density: "comfortable", theme: "light" })],
    ]);
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const { view } = mount({ storage });
    expect(screen.queryByRole("region", { name: "Bottom panel" })).toBeNull();
    expect(view.container.querySelector(".shell")?.getAttribute("data-density")).toBe(
      "comfortable",
    );
    expect(document.documentElement.dataset.theme).toBe("light");
    cleanup();
    delete document.documentElement.dataset.theme;
    mount({ storage: { getItem: () => "{broken", setItem: () => {} } });
    expect(screen.getByRole("region", { name: "Bottom panel" })).toBeTruthy();
  });

  it("resizes the bottom panel with the keyboard and keeps it at least 120 pixels", async () => {
    const { store } = await mountOpen();
    const handle = screen.getByRole("separator", { name: "Resize bottom panel" });
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(store.getState().layout.bottomHeight).toBe(225);
    fireEvent.keyDown(handle, { key: "ArrowDown", shiftKey: true });
    expect(store.getState().layout.bottomHeight).toBe(185);
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(handle, { key: "ArrowDown", shiftKey: true });
    expect(store.getState().layout.bottomHeight).toBe(120);
  });

  it("keeps the toolbar in one row with names for the icons", async () => {
    await mountOpen();
    const toolbar = screen.getByRole("toolbar", { name: "Blueprint" });
    for (const name of ["Add", "Zoom Out", "Zoom In", "Fit", "Code Split", "Run Tests"])
      expect(within(toolbar).getByRole("button", { name }).getAttribute("title")).toBeTruthy();
  });
});

describe("status bar host text", () => {
  it("names the host kind and the state, and never shows the identity the host reports", async () => {
    const { store } = mount({ hello: { host: "0123456789abcdef" } });
    await store.getState().connect();
    const status = screen.getByRole("contentinfo");
    await waitFor(() => expect(status.textContent).toContain("Connected"));
    expect(status.textContent).toContain("This computer");
    expect(status.textContent).not.toContain("01234567");
    for (const el of status.querySelectorAll("[title]"))
      expect(el.getAttribute("title")).not.toContain("0123456789abcdef");
  });

  it("says Remote host for a remote host, and hides the host text while an extension shows it", async () => {
    const { store } = mount({ hello: { remote: true, host: "feedface00" } });
    await store.getState().connect();
    const status = screen.getByRole("contentinfo");
    await waitFor(() => expect(status.textContent).toContain("Remote host"));
    act(() => store.getState().setHostShown(true));
    expect(status.textContent).not.toContain("Remote host");
    expect(status.textContent).not.toContain("Connected");
    expect(status.textContent).not.toContain("feedface");
    act(() => store.getState().setHostShown(false));
    expect(status.textContent).toContain("Connected");
  });
});

describe("host that cannot do everything", () => {
  it("disables a command whose method the host does not list", async () => {
    const methods = ["hello", "project.list", "project.open", "project.edit"];
    const { store, commands } = mount({ hello: { methods } });
    await store.getState().connect();
    const byId = (id: string) => commands.find((c) => c.id === id)!;
    expect(byId("file.new").enabled()).toBe(false);
    expect(byId("file.new").reason).toBe("This host does not support it.");
    expect(byId("file.open").enabled()).toBe(true);
    await store.getState().openProject(id);
    expect(byId("edit.instruct").enabled()).toBe(true);
    expect(byId("file.export").enabled()).toBe(false);
    expect(byId("file.export").reason).toBe("This host does not support it.");
    expect(byId("view.split").enabled()).toBe(true);
  });

  it("asks nothing of a host that sends no method list", async () => {
    const { store, commands } = mount({ hello: { methods: [] } });
    await store.getState().connect();
    expect(commands.find((c) => c.id === "file.new")!.enabled()).toBe(true);
  });

  it("disables every write command while the host is away, with the sentence as the reason", async () => {
    const { store, commands } = await mountOpen();
    store.getState().select([lab.blueprint.nodes[0]!.id]);
    const sentence = "Studio is not connected. Showing what was loaded. Changes are disabled.";
    const writes = [
      "file.new",
      "edit.remove",
      "edit.instruct",
      "graph.fold",
      "graph.add.source",
      "graph.add.resolver",
      "graph.add.gallery",
      "graph.add.check",
      "graph.add.feature",
    ];
    for (const command of writes)
      expect(commands.find((c) => c.id === command)!.enabled(), command).toBe(true);
    await store
      .getState()
      .edit({ op: "move", positions: [{ id: lab.blueprint.nodes[0]!.id, x: 1, y: 1 }] });
    act(() => store.getState().setAway(sentence));
    for (const command of [...writes, "edit.undo", "edit.redo"]) {
      const found = commands.find((c) => c.id === command)!;
      expect(found.enabled(), command).toBe(false);
      expect(found.reason, command).toBe(sentence);
    }
    // Reading stays possible.
    for (const command of ["view.split", "view.search", "file.export", "run.tests"])
      expect(commands.find((c) => c.id === command)!.enabled(), command).toBe(true);
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.getAttribute("title")).toBe(sentence);
    act(() => store.getState().setAway(null));
    expect(commands.find((c) => c.id === "edit.remove")!.enabled()).toBe(true);
  });
});
