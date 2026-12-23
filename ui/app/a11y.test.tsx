// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasController, CanvasProps } from "../contract";
import { createCommands } from "./commands";
import { AppProvider } from "./context";
import { remember, restore } from "./focus";
import { holdComposedEnter } from "./keys";
import { Shell } from "./Shell";
import { createAppStore, type AppEnv } from "./store";
import { createFakeHost, fixtureInfo, fixtureStates } from "./testing";

vi.mock("../canvas", () => ({
  BlueprintCanvas: forwardRef<CanvasController, CanvasProps>(function Mock(props, ref) {
    useImperativeHandle(ref, () => ({
      fit: vi.fn(),
      zoomBy: vi.fn(),
      reveal: vi.fn(),
      center: () => ({ x: 10, y: 20 }),
    }));
    return (
      <div data-testid="canvas" className="blueprint-canvas" tabIndex={0}>
        {props.blueprint.nodes.length} nodes
      </div>
    );
  }),
}));

const lab = fixtureStates["frame-lab"];
const id = lab.blueprint.id;

function mount() {
  const host = createFakeHost(undefined, fixtureInfo);
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  const commands = createCommands(store);
  render(
    <AppProvider store={store} commands={commands}>
      <Shell />
    </AppProvider>,
  );
  return { host, store };
}
async function mountOpen() {
  const made = mount();
  await made.store.getState().connect();
  await made.store.getState().openProject(id);
  return made;
}
const row = () =>
  within(screen.getByRole("list", { name: "Nodes" })).getByRole("button", { name: "PairResolver" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("focus returns when an overlay closes", () => {
  it.each([
    ["Instruct", { key: "i", ctrlKey: true }],
    ["Command Field", { key: "k", ctrlKey: true }],
    ["Keyboard Shortcuts", { key: "F1" }],
    ["New Project", { key: "n", ctrlKey: true }],
  ])("%s: Escape gives the focus back to the element that had it", async (name, keys) => {
    await mountOpen();
    const before = row();
    before.focus();
    fireEvent.keyDown(before, keys);
    const dialog = await screen.findByRole("dialog", { name });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(before));
  });

  it("the close button and finishing the dialog give it back as well", async () => {
    const { store, host } = await mountOpen();
    const before = row();
    before.focus();
    act(() => store.getState().openDialog({ kind: "addNode", nodeKind: "check", at: null }));
    let dialog = await screen.findByRole("dialog", { name: "Add Node" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(before));

    act(() => store.getState().openDialog({ kind: "addNode", nodeKind: "check", at: null }));
    dialog = await screen.findByRole("dialog", { name: "Add Node" });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Extra" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(host.of("project.edit")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(row()));
  });

  it("a dialog opened from another one gives the focus back to the first origin", async () => {
    await mountOpen();
    const before = row();
    before.focus();
    fireEvent.keyDown(before, { key: "k", ctrlKey: true });
    const palette = await screen.findByRole("dialog", { name: "Command Field" });
    const input = within(palette).getByRole("combobox");
    fireEvent.change(input, { target: { value: "add check" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const adding = await screen.findByRole("dialog", { name: "Add Node" });
    fireEvent.keyDown(adding, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(before));
  });

  it("a dialog opened from a menu returns to the menu title", async () => {
    await mountOpen();
    const title = screen.getByRole("menuitem", { name: "Help" });
    title.focus();
    fireEvent.keyDown(title, { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: /Keyboard Shortcuts/ });
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", { name: "Keyboard Shortcuts" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Help" })),
    );
  });

  it("the command field opened from a menu gives the focus to the canvas, not the menu bar", async () => {
    await mountOpen();
    for (const how of ["Escape", "Enter"]) {
      const title = screen.getByRole("menuitem", { name: "View" });
      title.focus();
      fireEvent.keyDown(title, { key: "Enter" });
      const item = await screen.findByRole("menuitem", { name: /Command Field/ });
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });
      const palette = await screen.findByRole("dialog", { name: "Command Field" });
      const input = within(palette).getByRole("combobox");
      if (how === "Escape") fireEvent.keyDown(palette, { key: "Escape" });
      else {
        fireEvent.change(input, { target: { value: "PairResolver" } });
        fireEvent.keyDown(input, { key: "Enter" });
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("canvas")), {
        timeout: 2000,
      });
      expect(document.activeElement?.closest("[role=menubar]")).toBeNull();
    }
  });

  it("the title bar button of the command field keeps its own focus", async () => {
    await mountOpen();
    const button = screen.getByRole("button", { name: /Command Field/ });
    button.focus();
    fireEvent.click(button);
    const palette = await screen.findByRole("dialog", { name: "Command Field" });
    fireEvent.keyDown(palette, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("tries the preferred place first and falls back to where the focus was", () => {
    document.body.innerHTML =
      '<div class="shell"><div role="menubar"><button id="view">View</button></div><div id="c" class="blueprint-canvas" tabindex="0"></div></div>';
    const view = document.getElementById("view")!;
    view.focus();
    const origin = { ...remember(), prefer: ".blueprint-canvas" };
    expect(restore(origin)).toBe(true);
    expect(document.activeElement?.id).toBe("c");
    // Without the preferred element the focus goes where it was.
    document.getElementById("c")!.remove();
    expect(restore(origin)).toBe(true);
    expect(document.activeElement).toBe(view);
    document.body.innerHTML = "";
  });

  it("goes to a stop in the same region when the element is gone, never to the body", () => {
    document.body.innerHTML =
      '<div class="shell"><button id="top">top</button><section aria-label="Region"><button id="a">a</button><button id="b">b</button></section></div>';
    const a = document.getElementById("a")!;
    a.focus();
    const origin = remember();
    expect(origin.element).toBe(a);
    a.remove();
    expect(restore(origin)).toBe(true);
    expect(document.activeElement?.id).toBe("b");
    // The whole region is gone: the shell still has a stop.
    const b = document.getElementById("b")!;
    const again = (b.focus(), remember());
    b.parentElement!.remove();
    expect(restore(again)).toBe(true);
    expect(document.activeElement?.id).toBe("top");
    document.body.innerHTML = "";
  });

  it("a menu item stands for the title of its menu", () => {
    document.body.innerHTML =
      '<button id="t">File</button><div role="menu" aria-labelledby="t"><div role="menuitem" tabindex="-1" id="i">New</div></div>';
    document.getElementById("i")!.focus();
    const origin = remember();
    expect(origin.element?.id).toBe("t");
    document.body.innerHTML = "";
  });
});

describe("Enter that an input method still uses", () => {
  const press = (field: Element, extra: object = {}) =>
    // fireEvent returns false when the handler called preventDefault.
    fireEvent.keyDown(field, { key: "Enter", ...extra });

  it("is held back by the helper, and a plain Enter is not", () => {
    const stop = vi.fn();
    const e = (extra: object) => ({
      key: "Enter",
      keyCode: 13,
      nativeEvent: {},
      preventDefault: stop,
      ...extra,
    });
    expect(holdComposedEnter(e({ nativeEvent: { isComposing: true } }))).toBe(true);
    expect(holdComposedEnter(e({ keyCode: 229 }))).toBe(true);
    expect(holdComposedEnter(e({ key: "a", keyCode: 229 }))).toBe(false);
    expect(holdComposedEnter(e({}))).toBe(false);
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("never submits Add Node or New Project", async () => {
    const { store, host } = await mountOpen();
    act(() => store.getState().openDialog({ kind: "addNode", nodeKind: "check", at: null }));
    let dialog = await screen.findByRole("dialog", { name: "Add Node" });
    const title = within(dialog).getByLabelText("Title");
    fireEvent.change(title, { target: { value: "한" } });
    expect(press(title, { isComposing: true, keyCode: 229 })).toBe(false);
    expect(press(title, { keyCode: 229 })).toBe(false);
    expect(press(title, { keyCode: 13 })).toBe(true);
    expect(host.of("project.edit")).toHaveLength(0);
    act(() => store.getState().closeDialog());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => store.getState().openDialog({ kind: "newProject" }));
    dialog = await screen.findByRole("dialog", { name: "New Project" });
    const name = within(dialog).getByLabelText("Name");
    expect(press(name, { isComposing: true, keyCode: 229 })).toBe(false);
    expect(press(name, { keyCode: 13 })).toBe(true);
    expect(host.of("project.create")).toHaveLength(0);
  });
});

describe("a command that is off", () => {
  it("is still a stop of the keyboard in its menu, does nothing and says why", async () => {
    const { host } = await mountOpen();
    const title = screen.getByRole("menuitem", { name: "Edit" });
    title.focus();
    fireEvent.keyDown(title, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    const undo = items.find((i) => i.textContent?.startsWith("Undo"))!;
    const redo = items.find((i) => i.textContent?.startsWith("Redo"))!;
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    expect(undo.getAttribute("aria-description")).toBe("Nothing to undo.");
    expect(redo.getAttribute("aria-description")).toBe("Nothing to redo.");
    // ArrowDown from the first item reaches the second, which is off too.
    undo.focus();
    fireEvent.keyDown(undo, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(redo));
    fireEvent.keyDown(redo, { key: "Enter" });
    expect(screen.queryByRole("menu")).not.toBeNull();
    expect(host.of("project.revert")).toHaveLength(0);
    // An item that is on has no reason.
    const all = items.find((i) => i.textContent?.startsWith("Select All"))!;
    expect(all.getAttribute("aria-description")).toBeNull();
  });

  it("is a button that stays focusable, describes why and does nothing", async () => {
    await mountOpen();
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    expect(undo.hasAttribute("disabled")).toBe(false);
    expect(undo.getAttribute("aria-description")).toBe("Nothing to undo.");
    undo.focus();
    expect(document.activeElement).toBe(undo);
  });
});

describe("names and roles of the window", () => {
  it("names the counts of the status bar", async () => {
    await mountOpen();
    const status = screen.getByRole("contentinfo");
    const failed = lab.evaluation.checks.filter((c) => !c.passed).length;
    const passed = lab.evaluation.checks.length - failed;
    expect(within(status).getByRole("group", { name: `Failed checks: ${failed}` })).toBeTruthy();
    expect(within(status).getByRole("group", { name: `Passed checks: ${passed}` })).toBeTruthy();
    expect(within(status).getByRole("group", { name: /^Open assumptions: \d+$/ })).toBeTruthy();
  });

  it("starts the name of the command field button with the text it shows", async () => {
    await mountOpen();
    const button = screen.getByRole("button", { name: /Command Field$/ });
    const shown = button.textContent!.trim();
    expect(shown).toContain(lab.blueprint.name);
    expect(button.getAttribute("aria-label")!.startsWith(shown)).toBe(true);
  });
});

describe("Tab stops", () => {
  it("every element that is a Tab stop only by its tabindex has a role", async () => {
    await mountOpen();
    const bare = Array.from(document.querySelectorAll("[tabindex='0']")).filter(
      (el) =>
        !el.matches("button, a[href], input, select, textarea, summary") &&
        !el.getAttribute("role") &&
        // The stand-in for the canvas above is a bare div. The real canvas names itself.
        el.getAttribute("data-testid") !== "canvas",
    );
    expect(bare.map((el) => el.outerHTML.slice(0, 80))).toEqual([]);
  });
});
