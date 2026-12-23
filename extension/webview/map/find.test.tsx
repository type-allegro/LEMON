// @vitest-environment jsdom
// P14 (docs/extension.md section 12.10): clustered graph / Ctrl+F and choose a file in a closed
// cluster / every box on its path opens and the file is selected.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MapTabPage } from "./MapTabPage";
import { clusteredGraph, loadMapCatalog, makeApi, makeBus, makeTabState } from "./testFixtures";

afterEach(cleanup);

describe("P14: Project Map Find", () => {
  it("focuses Find on Ctrl+F signal, queries flow.find, and selects a match in a closed cluster", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const bus = makeBus();
    const initial = makeTabState({
      graph: clusteredGraph(false),
      selected: null,
      node: null,
      find: null,
    });
    const { rerender } = render(
      <MapTabPage language="en" state={initial} api={api} subscribe={bus.subscribe} />,
    );

    const input = screen.getByRole("searchbox", { name: "Find file or symbol" });
    act(() => {
      bus.emit({ type: "key", command: "find" });
    });
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "month" } });
    expect(api.posted).toContainEqual({
      type: "mapFind",
      host: "local",
      workspace: "ws-expense",
      query: "month",
    });

    // Extension responds with matches inside closed cluster packages/budget.
    rerender(
      <MapTabPage
        language="en"
        state={{
          ...initial,
          find: {
            query: "month",
            matches: [
              {
                node: "f:packages/budget/limits/month.ts",
                path: "packages/budget/limits/month.ts",
                symbol: "monthKey",
                line: 14,
              },
            ],
          },
        }}
        api={api}
        subscribe={bus.subscribe}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "Find results" });
    const option = within(listbox).getByRole("option");
    expect(option.textContent).toContain("monthKey");
    expect(option.textContent).toContain("packages/budget/limits/month.ts:14");

    fireEvent.click(option);
    expect(api.posted).toContainEqual({
      type: "mapSelect",
      host: "local",
      workspace: "ws-expense",
      node: "f:packages/budget/limits/month.ts",
    });
  });
});
