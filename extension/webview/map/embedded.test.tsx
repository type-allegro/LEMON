// @vitest-environment jsdom
// The map page inside the session window (docs/extension.md section 12.8): the page of the tab, on
// the window's channel, with `Open in tab`.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import type { PageApi } from "../App";
import { windowFixture } from "../session/fixture";
import { SessionPage } from "../session/SessionPage";
import { mountSession } from "../session/testHarness";
import { makeTabState } from "./testFixtures";

afterEach(cleanup);

const withMap = (over: Parameters<typeof makeTabState>[0] = {}): SessionWindowState => ({
  ...windowFixture(),
  mapPage: makeTabState(over),
});

function openMap(state = withMap()) {
  const mounted = mountSession(state, { keys: { find: "Ctrl+F" } });
  mounted.key("map");
  const root = () => mounted.container.querySelector<HTMLElement>(".lm-root.lm-embedded");
  expect(root()).not.toBeNull();
  mounted.posted.length = 0;
  return { ...mounted, root };
}

describe("the map page of the session window", () => {
  it("marks what the map sends, so the window hands it to the map's controller", () => {
    const { posted } = openMap();
    fireEvent.click(screen.getByRole("radio", { name: "Files" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Checks" }));
    expect(posted).toEqual([
      { page: "map", type: "mapLevel", level: "file" },
      { page: "map", type: "mapOptions", checks: false },
    ]);
  });

  it("has Open in tab, which moves the map: the window shows the session again", () => {
    const { posted, root } = openMap();
    fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));
    expect(posted[0]).toMatchObject({ page: "map", type: "openTab", tab: "map" });
    expect(root()).toBeNull();
    // The window is told that the page is closed: it reads no map for it.
    expect(posted.slice(1)).toEqual([{ type: "mapPageClosed" }]);
  });

  it("goes to the session whose episode is opened in the side panel", () => {
    const { posted, root } = openMap();
    fireEvent.click(screen.getByRole("button", { name: /^Open episode/ }));
    expect(posted[0]).toMatchObject({ type: "select", host: "local" });
    expect(posted[0]).not.toHaveProperty("page");
    expect(root()).toBeNull();
  });

  it("stays while another session is chosen in the list", () => {
    const { container, posted, root } = openMap();
    const row = [...container.querySelectorAll<HTMLElement>(".session-row")].find((r) =>
      r.textContent?.includes("CSV import dates"),
    )!;
    const plain = container.querySelectorAll<HTMLElement>(".session-row");
    // A row of a Run opens the Run's tab; any other row selects its session.
    fireEvent.click([...plain].find((r) => r !== row && r.getAttribute("aria-current") === null)!);
    expect(posted.some((m) => m.type === "select")).toBe(true);
    expect(root()).not.toBeNull();
  });

  it("keeps the window's own saved state: the selected session, not the map's position", () => {
    let saved: unknown;
    const api: PageApi = {
      postMessage: () => undefined,
      getState: () => saved,
      setState: (state) => void (saved = state),
    };
    const listeners = new Set<(signal: never) => void>();
    const subscribe = (listener: (signal: never) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    };
    render(
      <SessionPage
        state={withMap()}
        api={api}
        language="en"
        subscribe={subscribe as Parameters<typeof SessionPage>[0]["subscribe"]}
      />,
    );
    const before = saved;
    expect(before).toHaveProperty("selected");
    act(() => listeners.forEach((listen) => listen({ type: "key", command: "map" } as never)));
    expect(document.querySelector(".lm-embedded")).not.toBeNull();
    expect(saved).toEqual(before);
  });

  it("finds with Ctrl+F from anywhere on the page, and Escape in the field stays on the map", () => {
    const { root } = openMap();
    const field = root()!.querySelector<HTMLInputElement>(".lm-find-input")!;
    expect(document.activeElement).not.toBe(field);
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(root()).not.toBeNull();
    // On the map itself, Escape goes back to the session.
    fireEvent.keyDown(root()!, { key: "Escape" });
    expect(root()).toBeNull();
  });
});
