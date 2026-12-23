// @vitest-environment jsdom
// The Project Map tab and the sidebar map with this computer's LEMON host not answering
// (docs/extension.md sections 6.10 and 12.8, G8-HOSTDOWN-1): the map they drew stays under the
// host notice, as not current; the map inside the session window shows no second notice.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { downReach, pageApi, signals, tabStops, useCatalog } from "../hostNoticeTest";
import { MapPage, MapTabPage } from "./MapTabPage";
import { MapViewPage } from "./MapViewPage";
import { expenseModulesGraph, makeTabState, richOverlays } from "./testFixtures";

afterEach(cleanup);

it("the Project Map tab keeps its map under the notice", () => {
  useCatalog();
  const api = pageApi();
  const view = render(
    <MapTabPage
      state={makeTabState({ reach: downReach() })}
      api={api}
      language="en"
      subscribe={signals().subscribe}
    />,
  );
  const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
  expect(within(notice).getByText(/^Last reached at /)).toBeTruthy();
  expect(view.container.querySelector(".lm-root")).not.toBeNull();
  expect(tabStops(view.container)[0]?.textContent).toBe("Start LEMON host");
  fireEvent.click(within(notice).getByRole("button", { name: "Start LEMON host" }));
  expect(api.posted).toContainEqual({ type: "startHost" });
});

it("the state VS Code keeps of a tab names its host, so a map of desktop comes back as one", () => {
  useCatalog();
  const kept: unknown[] = [];
  const api = { ...pageApi(), setState: (value: unknown) => kept.push(value) };
  render(
    <MapTabPage
      state={makeTabState({ host: "desktop" })}
      api={api as never}
      language="en"
      subscribe={signals().subscribe}
    />,
  );
  expect(kept.at(-1)).toMatchObject({ host: "desktop", workspace: makeTabState({}).workspace.id });
});

it("the map embedded in the session window draws no notice of its own", () => {
  useCatalog();
  render(
    <MapPage
      state={makeTabState({ reach: downReach() })}
      api={pageApi()}
      language="en"
      subscribe={signals().subscribe}
      embedded
    />,
  );
  expect(screen.queryByRole("status", { name: "The LEMON host is not running." })).toBeNull();
});

it("the sidebar map keeps its map under the notice", () => {
  useCatalog();
  const graph = expenseModulesGraph();
  render(
    <MapViewPage
      state={{
        now: Date.now(),
        workspace: { id: "ws-expense", root: "/tmp/expense-cli", name: "expense-cli", seq: 1 },
        graph,
        overlays: richOverlays(),
        line: null,
        reach: downReach({ state: "starting" }),
      }}
      api={pageApi()}
      language="en"
      subscribe={signals().subscribe}
    />,
  );
  expect(screen.getByRole("status", { name: "Starting the LEMON host…" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start LEMON host" })).toHaveProperty("disabled", true);
});
