// @vitest-environment jsdom
// The session window with this computer's LEMON host not answering (docs/extension.md sections
// 6.6 and 6.10, G8-HOSTDOWN-1): one notice at the top with Start LEMON host and Show log and the
// time the host last answered; the sessions it had stay, as not current, with Send, Approve, Stop
// and Pause off; with no session it shows the notice instead of its empty list and start screen.
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { HostReach, SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const down = (state: SessionWindowState, reach: Partial<HostReach> = {}): SessionWindowState => ({
  ...state,
  reach: {
    state: "unreachable",
    since: state.now - 60_000,
    lastReached: state.now - 65_000,
    failure: null,
    ...reach,
  },
});

/** The controls a Tab reaches, in document order, outside what the page hides. */
function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      "button, input, textarea, select, summary, a[href], [tabindex]",
    ),
  ).filter(
    (node) =>
      !node.closest("[hidden]") &&
      !(node as HTMLButtonElement).disabled &&
      node.tabIndex >= 0 &&
      node.getAttribute("tabindex") !== "-1",
  );
}

describe("the session window while the host is not running", () => {
  it("with no session: the notice stands in place of the empty list and the start screen", () => {
    const view = mountSession(down(windowFixture("empty")));
    const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
    expect(within(notice).getByText(/^Last reached at /)).toBeTruthy();
    // "No sessions in … yet" and the start screen would say no agent ran here: they are hidden.
    const empty = screen.getByText(/^No sessions in .* yet$/);
    expect(empty.closest("[hidden]")).not.toBeNull();
    expect(screen.getByText(/^No agent is working in /).closest("[hidden]")).not.toBeNull();
    fireEvent.click(within(notice).getByRole("button", { name: "Start LEMON host" }));
    fireEvent.click(within(notice).getByRole("button", { name: "Show log" }));
    expect(view.posted).toEqual([{ type: "startHost" }, { type: "showLog" }]);
  });

  it("on the first run too: no first-run screen, the notice alone", () => {
    mountSession(down(windowFixture("first")));
    expect(screen.getByRole("status", { name: "The LEMON host is not running." })).toBeTruthy();
    expect(screen.getByText(/^Watch, approve and undo /).closest("[hidden]")).not.toBeNull();
  });

  it("with sessions: they stay, as not current, and Send, Approve, Deny, Pause and Stop are off", () => {
    const view = mountSession(down(windowFixture("live")));
    const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
    expect(within(notice).getByText(/may be out of date/)).toBeTruthy();
    // The session list and the selected session are still there.
    expect(screen.getByRole("button", { name: /Shorter README/ }).closest("[hidden]")).toBeNull();
    expect(screen.getByRole("button", { name: /^Approve/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /^Deny/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /^Pause/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /^Stop/ })).toHaveProperty("disabled", true);
    // The composer says under its field why it is off; what the person types stays.
    const composer = screen.getByRole("textbox", {
      name: /^Steer Claude Code\./,
      description: "Sending is off until the LEMON host answers. What you type stays here.",
    });
    fireEvent.change(composer, { target: { value: "Keep going" } });
    expect(screen.getByRole("button", { name: /^Send/ })).toHaveProperty("disabled", true);
    view.key("approve");
    view.key("pause");
    view.key("stop");
    expect(view.posted.filter((m) => m.type !== "rendered")).toEqual([]);
  });

  it("a desktop session stays live: it goes over desktop's link, not this computer's host", () => {
    const state = down(windowFixture("live"));
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
    state.sessions = state.sessions.map((row) => ({ ...row, host: "desktop" }));
    state.selected!.host = "desktop";
    mountSession(state);
    expect(screen.getByRole("status", { name: "The LEMON host is not running." })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Approve/ })).toHaveProperty("disabled", false);
    expect(
      screen.queryByText("Sending is off until the LEMON host answers. What you type stays here."),
    ).toBeNull();
  });

  it("puts the notice's buttons first in the tab order", () => {
    const view = mountSession(down(windowFixture("live")));
    const stops = tabStops(view.container);
    expect(stops[0]?.textContent).toBe("Start LEMON host");
    expect(stops[1]?.textContent).toBe("Show log");
  });

  it("while it starts: Start is off and the notice says it starts; a failed start says why", () => {
    const view = mountSession(down(windowFixture("empty"), { state: "starting" }));
    expect(screen.getByRole("status", { name: "Starting the LEMON host…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start LEMON host" })).toHaveProperty(
      "disabled",
      true,
    );
    view.update(
      down(windowFixture("empty"), {
        failure: "The connection to the host closed (exit 1).",
      }),
    );
    const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
    expect(within(notice).getByText("The connection to the host closed (exit 1).")).toBeTruthy();
    expect(within(notice).getByText("The start failed:", { exact: false })).toBeTruthy();
  });

  it("once the host answers the notice goes and the page is live again", () => {
    const view = mountSession(down(windowFixture("live")));
    view.update(windowFixture("live"));
    expect(screen.queryByRole("status", { name: "The LEMON host is not running." })).toBeNull();
    expect(screen.getByRole("button", { name: /^Approve/ })).toHaveProperty("disabled", false);
  });

  it("speaks Korean", () => {
    const view = mountSession(down(windowFixture("empty")));
    view.language("ko");
    expect(
      screen.getByRole("status", { name: "LEMON 호스트가 실행되고 있지 않습니다." }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "LEMON 호스트 시작" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "로그 보기" })).toBeTruthy();
  });
});
