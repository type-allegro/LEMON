// @vitest-environment jsdom
// The Impact tab with this computer's LEMON host not answering (docs/extension.md sections 6.10
// and 12.9, G8-HOSTDOWN-1): what it loaded stays under the host notice, as not current.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ImpactState } from "../../src/shared/messages";
import { downReach, pageApi, signals, tabStops, useCatalog } from "../hostNoticeTest";
import { ImpactPage } from "./ImpactPage";

afterEach(cleanup);

const state: ImpactState = {
  now: Date.UTC(2026, 11, 18, 14, 20, 0),
  host: "local",
  workspace: "ws-1",
  from: [{ path: "src/budget/limits.ts", symbol: null }],
  impact: {
    level: "file",
    start: { path: "src/budget/limits.ts", symbol: null },
    chain: [],
    files: [{ path: "src/commands/add.ts", distance: 1 }],
    modules: [],
    tests: [],
    decisions: [],
    episodes: [],
    entries: [],
    commands: [],
    inferences: [],
    run: [],
    notReached: [],
    depth: 3,
  },
};

it("keeps the impact under the notice, whose buttons come first", () => {
  useCatalog();
  const api = pageApi();
  const view = render(
    <ImpactPage
      state={{ ...state, reach: downReach() }}
      api={api}
      language="en"
      subscribe={signals().subscribe}
    />,
  );
  const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
  expect(screen.getByRole("heading", { name: "Impact of src/budget/limits.ts" })).toBeTruthy();
  expect(tabStops(view.container)[0]?.textContent).toBe("Start LEMON host");
  fireEvent.click(within(notice).getByRole("button", { name: "Show log" }));
  expect(api.posted).toContainEqual({ type: "showLog" });
});

it.each([
  { name: "desktop's link is down", over: { host: "desktop", linkDown: true }, why: /On desktop/ },
  { name: "this computer's host is down", over: { reach: downReach() }, why: null },
])("Confirm and Change… of a decision are off while $name", ({ over, why }) => {
  useCatalog();
  const api = pageApi();
  const page = (now: ImpactState) => (
    <ImpactPage state={now} api={api} language="en" subscribe={signals().subscribe} />
  );
  const decided = { ...state, impact: { ...state.impact, decisions: [5] } };
  const view = render(page({ ...decided, ...over }));
  const buttons = () =>
    ["Confirm", "Change…"].map((name) => screen.getByRole<HTMLButtonElement>("button", { name }));
  for (const button of buttons()) {
    expect(button.disabled).toBe(true);
    if (why) expect(button.title).toMatch(why);
    else expect(button.title).toBe("");
    fireEvent.click(button);
  }
  expect(api.posted).toEqual([]);
  view.rerender(page({ ...decided, host: "desktop" }));
  for (const button of buttons()) {
    expect(button.disabled).toBe(false);
    expect(button.title).toBe("");
    fireEvent.click(button);
  }
  expect(api.posted).toMatchObject([
    { type: "decide", host: "desktop", action: "confirm", id: 5 },
    { type: "decide", host: "desktop", action: "replace", id: 5 },
  ]);
});

it("without a reach shows no notice", () => {
  useCatalog();
  render(
    <ImpactPage state={state} api={pageApi()} language="en" subscribe={signals().subscribe} />,
  );
  expect(screen.queryByRole("status", { name: "The LEMON host is not running." })).toBeNull();
});
