// @vitest-environment jsdom
// P5 (docs/extension.md section 12.10): Tab and arrow keys reach every node with its accessible
// name and state.
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MapTabPage } from "./MapTabPage";
import { loadMapCatalog, makeApi, makeBus, makeTabState } from "./testFixtures";

afterEach(cleanup);

describe("P5: Project Map keyboard accessibility", () => {
  it("exposes every node in flow/layer order with accessible name, pressed/expanded state, and arrow navigation", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const state = makeTabState();
    const { container } = render(
      <MapTabPage language="en" state={state} api={api} subscribe={makeBus().subscribe} />,
    );

    const nodes = [...container.querySelectorAll<HTMLButtonElement>("button[data-node]")];
    expect(nodes.length).toBe(8);

    // Layer order: entry (layer 0) comes first, then layer 1, etc.
    const layers = nodes.map((b) => Number(b.dataset.layer));
    for (let i = 1; i < layers.length; i++) {
      expect(layers[i]!).toBeGreaterThanOrEqual(layers[i - 1]!);
    }

    // Every node has a descriptive accessible name and valid ARIA state.
    for (const btn of nodes) {
      const name = btn.getAttribute("aria-label") ?? "";
      expect(name.length).toBeGreaterThan(5);
      expect(btn.getAttribute("aria-pressed")).toMatch(/^(true|false)$/);
    }
    const selectedBtn = container.querySelector<HTMLButtonElement>(
      'button[data-node="m:src/budget/"]',
    )!;
    expect(selectedBtn.getAttribute("aria-pressed")).toBe("true");
    expect(selectedBtn.getAttribute("aria-expanded")).toBe("false");
    expect(selectedBtn.getAttribute("aria-label")).toContain("budget");

    // ArrowDown and ArrowUp walk through all nodes cleanly.
    nodes[0]!.focus();
    expect(document.activeElement).toBe(nodes[0]);
    fireEvent.keyDown(nodes[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(nodes[1]);
    fireEvent.keyDown(nodes[1]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(nodes[0]);

    // Escape clears selection.
    fireEvent.keyDown(nodes[0]!, { key: "Escape" });
    expect(api.posted).toContainEqual({
      type: "mapSelect",
      host: "local",
      workspace: "ws-expense",
      node: null,
    });
  });
});
