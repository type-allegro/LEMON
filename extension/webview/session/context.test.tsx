// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { timeOfDay } from "../../src/shared/time";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

it("W9 shows the desktop connection first, then map, plan, risk, usage and changes (remote-connected-*.png)", () => {
  const state = windowFixture();
  state.selected!.host = "desktop";
  state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "lost" });
  const view = mountSession(state);
  const rail = within(screen.getByRole("complementary", { name: "Context" }));
  expect(
    rail.getAllByRole("region").map((region) => region.querySelector("h2, h3")?.textContent),
  ).toEqual([
    "CONNECTION",
    "WHERE IN THE CODE",
    "PLAN",
    "RISK",
    "TOKENS AND COST · this session",
    "CHANGES",
  ]);
  for (const text of [
    "2 of 5 done",
    "3 signals",
    "Context 12% of 1M",
    "No per-token charge. At API prices: $3.84",
    "Reconnecting",
  ]) {
    expect(rail.getByText(text, { exact: false })).toBeTruthy();
  }
  expect(rail.getByRole("button", { name: /^commands/ })).toBeTruthy();
  fireEvent.click(rail.getByRole("button", { name: "Review all" }));
  expect(view.posted).toContainEqual({
    type: "openTab",
    tab: "changes",
    host: "desktop",
    workspace: "expense-cli",
    scope: { session: 1 },
  });
});

it("S6 PLAN is the PlanPanel of the session's plan, with its source", () => {
  const { container } = mountSession(windowFixture());
  const rail = screen.getByRole("complementary", { name: "Context" });
  const plan = rail.querySelector("section.lm-plan") as HTMLElement;
  expect(plan).toBeTruthy();
  expect(plan.querySelector('[aria-current="step"]')?.textContent).toContain(
    "Check the limit when adding an expense",
  );
  expect(within(plan).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
  expect(plan.textContent).toContain("from its todo list");
  expect(container.querySelector(".session-plan")).toBeNull();
});

it("K8 RISK is the RiskList: a pending approval's signal waits, a read shows its time", () => {
  const state = windowFixture();
  mountSession(state);
  const rail = screen.getByRole("complementary", { name: "Context" });
  const region = rail.querySelector("section.rk-region") as HTMLElement;
  expect(region).toBeTruthy();
  const rows = Array.from(region.querySelectorAll(".rk-row .rk-text")).map(
    (row) => row.textContent,
  );
  // The kind order of section 16.1 (N5-P2-31), and the read's time of day (N5-P2-24).
  const read = state.selected!.risk.find((signal) => signal.kind === "secret")!;
  expect(rows).toEqual([
    "Network command waits for you",
    `Read .env at ${timeOfDay(read.at, "en")}`,
    "Dependency change waits for you",
  ]);
  expect(region.querySelector(".rk-clear")?.textContent).toBe(
    "None seen: writes outside the repo, mass delete, push",
  );
});

it("U7 an API session shows the workspace's total for today on its host", () => {
  const state = windowFixture();
  const selected = state.selected!;
  selected.usage = { ...selected.usage!, billing: "api", costUsd: 1.37 };
  selected.today = { host: "local", costUsd: 2.05 };
  const page = mountSession(state);
  const rail = within(screen.getByRole("complementary", { name: "Context" }));
  expect(rail.getByText("Billed so far: $1.37")).toBeTruthy();
  expect(rail.getByText("today on this computer: $2.05")).toBeTruthy();
  page.unmount();
  selected.host = "desktop";
  state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop" });
  selected.today = { host: "desktop", costUsd: 2.05 };
  mountSession(state);
  expect(screen.getByText("today on desktop: $2.05")).toBeTruthy();
});

it("U7 a subscription session shows it at API prices, and none before the host told it", () => {
  const state = windowFixture();
  state.selected!.today = null;
  const page = mountSession(state);
  expect(screen.queryByText(/^today on/)).toBeNull();
  page.unmount();
  state.selected!.today = { host: "local", costUsd: 2.05, unpriced: 0 };
  mountSession(state);
  expect(screen.getByText("today on this computer: $2.05")).toBeTruthy();
});

it("17.3 the price settings link opens lemon.prices through openSetting", () => {
  const view = mountSession(windowFixture());
  const rail = within(screen.getByRole("complementary", { name: "Context" }));
  fireEvent.click(rail.getByRole("button", { name: "Show how the cost is worked out" }));
  fireEvent.click(rail.getByRole("button", { name: "Change prices" }));
  expect(view.posted).toContainEqual({ type: "openSetting", key: "lemon.prices" });
});
