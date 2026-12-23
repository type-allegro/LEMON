// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

it("W5 groups running, Run, and recent sessions, including desktop status", () => {
  const state = windowFixture();
  const desktop = {
    ...state.hosts[0]!,
    id: "desktop",
    label: "desktop" as const,
    state: "lost" as const,
  };
  state.hosts.push(desktop);
  state.sessions.find((row) => row.session.id === 4)!.host = desktop.id;
  const view = mountSession(state);
  expect(
    screen.getByRole("heading", { name: /^THIS COMPUTER · 3 RUNNING ?· 1 DONE$/ }),
  ).toBeTruthy();
  expect(screen.getByRole("heading", { name: /DESKTOP.*Reconnecting/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Run #7 · CSV import dates/ })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /Add monthly budget limits.*Waiting for approval/ }),
  ).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Shorter README" } });
  const row = screen.getByRole("button", { name: /Shorter README/ });
  expect(
    screen.queryByRole("button", { name: /Add monthly budget limits.*Waiting for approval/ }),
  ).toBeNull();
  fireEvent.click(row);
  expect(view.posted).toContainEqual({ type: "select", host: "local", session: 3 });
});

it("W5 reads ages the way session-live-*.png does: minutes while running, then hours, Yesterday and a weekday", () => {
  const { container } = mountSession(windowFixture());
  const ages = Array.from(container.querySelectorAll("[data-session-row] time")).map(
    (time) => time.textContent,
  );
  expect(ages).toEqual(["6m", "3m", "12m", "18m", "2 h", "Yesterday", "Mon"]);
  // The outcomes of the recent sessions.
  const details = Array.from(container.querySelectorAll("[data-session-row] .session-row-detail"))
    .slice(-3)
    .map((detail) => detail.textContent);
  expect(details.slice(0, 2)).toEqual(["Checks passed", "2 checks failed"]);
});

it("DF1 shows a three-minute-old finish in Running and a twelve-minute-old finish in Recent", () => {
  const state = windowFixture();
  const running = state.sessions[0]!;
  const recent = state.sessions.find((row) => row.group === "recent")!;
  state.sessions = [
    {
      ...running,
      pending: 0,
      session: { ...running.session, state: "ended", ended: state.now - 3 * 60_000 },
    },
    { ...recent, session: { ...recent.session, ended: state.now - 12 * 60_000 } },
  ];
  const { container } = mountSession(state);
  const groups = Array.from(container.querySelectorAll(".session-group"));
  // The finish stays listed under RUNNING, which counts what runs, as the status bar's `<n>
  // running` does (N4-P2-7): nothing runs, and the finish is counted as one (N5-P2-1).
  expect(groups.map((group) => group.textContent)).toEqual(["RUNNING 0 · 1 ENDED", "RECENT"]);
  expect(groups[0]?.nextElementSibling?.textContent).toContain("Ended 3m ago");
  expect(groups[1]?.nextElementSibling?.textContent).toContain(recent.session.title);
});
