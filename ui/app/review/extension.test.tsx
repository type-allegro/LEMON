// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createCommands, mergeMenus } from "../commands";
import { AppProvider } from "../context";
import { handleKey, resolveShortcut, type KeyLike } from "../keys";
import { Impact } from "./Impact";
import * as area from "./index";
import { review } from "./index";
import { opened, serve, setup } from "./testing";

afterEach(cleanup);

const press = (target: EventTarget, key = "i"): KeyLike => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  target,
});

describe("review extension", () => {
  it("exports exactly one Extension named review", () => {
    expect(Object.keys(area)).toEqual(["review"]);
    expect(review.id).toBe("review");
    expect(review.panels!.map((p) => [p.id, p.region])).toEqual([
      ["changes", "bottom"],
      ["impact", "bottom"],
      ["decisions", "right"],
    ]);
    expect(new Set(review.panels!.map((p) => p.title))).toEqual(
      new Set(["Changes", "Impact", "Decisions"]),
    );
  });

  it("adds Preview Impact to the Run menu and nowhere else", () => {
    const base = [
      { label: "Run", items: [{ command: "run.tests" }] },
      { label: "Help", items: [{ command: "help.shortcuts" }] },
    ];
    const merged = mergeMenus(base, [review]);
    expect(merged.map((m) => m.label)).toEqual(["Run", "Help"]);
    expect(merged[0]!.items).toEqual([{ command: "run.tests" }, "-", { command: "review.impact" }]);
    const { store } = setup();
    const commands = review.commands!(store);
    expect(commands.map((c) => [c.id, c.title, c.keys])).toEqual([
      ["review.impact", "Preview Impact", ["I"]],
    ]);
  });

  it("does not take a key that a built-in command already has", () => {
    const { store } = setup();
    // The registry now holds this area's commands too, so compare with every other command.
    const own = new Set(review.commands!(store).map((c) => c.id));
    const others = createCommands(store)
      .filter((c) => !own.has(c.id))
      .flatMap((c) => c.keys);
    for (const chord of review.commands!(store).flatMap((c) => c.keys))
      expect(others).not.toContain(chord);
  });

  it("I opens the Impact panel, even when the bottom panel is hidden", async () => {
    const made = await opened();
    serve(made.host);
    made.store.getState().toggle("bottom");
    expect(made.store.getState().layout.bottom).toBe(false);
    const command = resolveShortcut(press(document.body), made.commands);
    expect(command?.id).toBe("review.impact");
    expect(command!.enabled()).toBe(true);
    await command!.run();
    expect(made.store.getState().layout).toMatchObject({ bottom: true, bottomTab: "impact" });
    // Opening it asks the host for nothing and writes nothing.
    expect(
      made.host.calls.filter((c) => /^project\.(propose|impact|edit|confirm)$/.test(c.method)),
    ).toEqual([]);
  });

  it("moves focus to the panel's first control once it is shown", async () => {
    const made = await opened();
    serve(made.host);
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Impact />
      </AppProvider>,
    );
    expect(document.activeElement).toBe(document.body);
    const listener = (e: KeyboardEvent) => void handleKey(e, made.commands);
    window.addEventListener("keydown", listener);
    try {
      fireEvent.keyDown(document.body, { key: "i" });
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "Suggest a correction" }),
        ),
      );
    } finally {
      window.removeEventListener("keydown", listener);
    }
    expect(made.store.getState().layout.bottomTab).toBe("impact");
  });

  it("is disabled with a reason while no project is open", () => {
    const { store, commands } = setup();
    const command = commands.find((c) => c.id === "review.impact")!;
    expect(command.enabled()).toBe(false);
    expect(command.reason).toBe("Open a project first.");
    const before = store.getState().layout.bottomTab;
    expect(handleKey(new KeyboardEvent("keydown", { key: "i" }), commands)).toBe(false);
    expect(store.getState().layout.bottomTab).toBe(before);
  });

  it("is ignored inside a text field, an IME composition and a menu", async () => {
    const made = await opened();
    serve(made.host);
    render(
      <AppProvider store={made.store} commands={made.commands}>
        <Impact />
      </AppProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest a correction" }));
    const value = (await screen.findByLabelText("Value")) as HTMLInputElement;
    const reason = screen.getByLabelText("Reason") as HTMLTextAreaElement;
    made.store.getState().showPanel("bottom", "changes");
    const window_ = (e: KeyboardEvent) => void handleKey(e, made.commands);
    window.addEventListener("keydown", window_);
    try {
      for (const field of [value, reason]) {
        expect(resolveShortcut(press(field), made.commands)).toBeUndefined();
        field.focus();
        fireEvent.keyDown(field, { key: "i" });
      }
      fireEvent.keyDown(value, { key: "i", isComposing: true });
      fireEvent.keyDown(document.body, { key: "i", keyCode: 229 });
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      document.body.append(menu);
      fireEvent.keyDown(menu, { key: "i" });
      menu.remove();
      await new Promise((r) => setTimeout(r, 10));
      expect(made.store.getState().layout.bottomTab).toBe("changes");
      // Outside a field the same key works.
      fireEvent.keyDown(document.body, { key: "i" });
      expect(made.store.getState().layout.bottomTab).toBe("impact");
    } finally {
      window.removeEventListener("keydown", window_);
    }
  });
});
