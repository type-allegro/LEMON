// @vitest-environment jsdom
// A LEMON tab with nothing to show while this computer's host does not answer (docs/extension.md
// sections 6.10 and 23.2, G8-HOSTDOWN-1): a Run, Revert or Impact tab restored with the host down
// has no Run, preview or impact to post, so its panel sends `unavailable` with the reach, and the
// shell shows the host notice in its place, with Start LEMON host and Show log, instead of the
// page that could not be shown (App.screens.test.tsx).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromWebview, HostReach, ToWebview, WebviewView } from "../src/shared/messages";
import { timeOfDay } from "../src/shared/time";
import { App, type PageApi } from "./App";

vi.mock("./session/SessionPage", () => ({ SessionPage: () => null }));
vi.mock("./map/MapViewPage", () => ({ MapViewPage: () => null }));
vi.mock("./map/MapTabPage", () => ({ MapTabPage: () => null }));
vi.mock("./changes/ChangesPage", () => ({ ChangesPage: () => null }));
vi.mock("./impact/ImpactPage", () => ({ ImpactPage: () => null }));
vi.mock("./revert/RevertPage", () => ({ RevertPage: () => null }));
vi.mock("./runs/RunPage", () => ({ RunPage: () => null }));

afterEach(cleanup);

const english = Object.assign(
  {},
  ...Object.values(
    import.meta.glob<Record<string, string>>("./l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
) as Record<string, string>;

const reason = { code: "common.host.notRunning", args: {}, text: "The LEMON host is not running." };
const reach: HostReach = {
  state: "unreachable",
  since: Date.UTC(2026, 11, 21, 9, 0, 0),
  lastReached: Date.UTC(2026, 11, 21, 9, 0, 0),
  failure: null,
};

function mount(view: WebviewView) {
  const posted: FromWebview[] = [];
  const api: PageApi = {
    postMessage: (message) => posted.push(message),
    getState: () => undefined,
    setState: () => undefined,
  };
  render(<App api={api} view={view} />);
  const send = (message: ToWebview) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: message }));
    });
  send({ type: "init", language: "en", catalog: english, keys: {} });
  return { posted, send };
}

describe("a tab restored with the host down", () => {
  it.each(["run", "revert", "impact"] as const)(
    "the %s tab shows the host notice with its two buttons",
    (view) => {
      const { posted, send } = mount(view);
      send({ type: "unavailable", reason, reach });
      expect(screen.queryByText("LEMON is unavailable")).toBeNull();
      const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
      const date = new Date(reach.lastReached!).toDateString() !== new Date().toDateString();
      expect(
        within(notice).getByText(
          `Last reached at ${timeOfDay(reach.lastReached!, "en", { date })}.`,
        ),
      ).toBeTruthy();
      fireEvent.click(within(notice).getByRole("button", { name: "Start LEMON host" }));
      fireEvent.click(within(notice).getByRole("button", { name: "Show log" }));
      expect(posted.filter((m) => m.type !== "ready")).toEqual([
        { type: "startHost" },
        { type: "showLog" },
      ]);
    },
  );

  it("while the host starts, then once it failed, the notice says so", () => {
    const { send } = mount("run");
    send({ type: "unavailable", reason, reach: { ...reach, state: "starting" } });
    expect(screen.getByRole("status", { name: "Starting the LEMON host…" })).toBeTruthy();
    send({ type: "unavailable", reason, reach: { ...reach, failure: "exit 1" } });
    expect(screen.getByText("exit 1")).toBeTruthy();
  });

  it("an unavailable page without a reach says what it could not show, not the host notice", () => {
    const { send } = mount("revert");
    send({
      type: "unavailable",
      reason: { code: "runs.unavailable", args: { message: "no Run" }, text: "no Run" },
    });
    const main = screen.getByRole("main", { name: "The revert preview could not be shown." });
    // The panel sends the sentence in the person's language (runs.unavailable is a bundle key).
    expect(within(main).getByRole("status").textContent).toBe("no Run");
    expect(within(main).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start LEMON host" })).toBeNull();
  });
});

describe("the host notice alone is the page's empty state (N3-P2-26)", () => {
  const css = () => readFileSync(join(process.cwd(), "extension/webview/HostNotice.css"), "utf8");
  const alone = () => css().slice(css().indexOf(".host-notice-alone {"));

  it("says when the host was last reached and why the page waits, one sentence a line", () => {
    const { send } = mount("impact");
    send({ type: "unavailable", reason, reach });
    const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
    expect(notice.classList.contains("host-notice-alone")).toBe(true);
    const lines = [...notice.querySelectorAll(".host-notice-text p")].map((p) => p.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Last reached at /);
    expect(lines[1]).toBe(
      "LEMON reads the sessions, the Project Map and the changes from the host, so this page fills in once it answers.",
    );
  });

  it("stands in the middle of the page: icon, title, body and buttons centred in a column", () => {
    const rule = /[.]host-notice-alone [{]([^}]*)[}]/.exec(alone())![1]!;
    expect(rule).toContain("flex-direction: column;");
    expect(rule).toContain("align-items: center;");
    expect(rule).toContain("justify-content: center;");
    expect(rule).toContain("min-height: 100vh;");
    expect(rule).toContain("text-align: center;");
    expect(alone()).toMatch(
      /[.]host-notice-alone [.]host-notice-actions [{][^}]*justify-content: center;/,
    );
    // The band of a page that keeps what it showed is not the alone variant's.
    expect(css().indexOf(".host-notice-alone {")).toBeGreaterThan(css().indexOf(".host-notice {"));
  });
});
