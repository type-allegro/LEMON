// @vitest-environment jsdom
// Risk in the session window (docs/extension.md section 16.3): chips on the event row, the RISK
// region and the approval card; the compact mark (a neutral sign and `2 risks`, every chip's words
// in its tooltip and accessible name) on the session row and the session header.
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import type { RiskCount, RiskSignal } from "../../src/shared/session";
import { countsOf } from "../risk/counts";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const words = (root: Element | null) =>
  Array.from(root?.querySelectorAll(".rk-chip .rk-word") ?? []).map((chip) => chip.textContent);

/** The compact mark of a header or a row: its count and its accessible name. */
const mark = (root: Element | null) => {
  const found = root?.querySelector(".rk-mark");
  return found
    ? {
        count: found.querySelector(".rk-mark-count")?.textContent,
        label: found.getAttribute("aria-label"),
      }
    : null;
};

/** Gives the selected session what its host says of its risks: its signals and their counts. */
function raise(state: SessionWindowState, risk: RiskSignal[]) {
  const selected = state.selected!;
  state.selected = { ...selected, risk, session: { ...selected.session, risks: countsOf(risk) } };
}

const force: RiskSignal = {
  id: "force-1",
  kind: "force",
  severity: "danger",
  text: { code: "risk.force.push", args: {}, text: "Force push" },
  event: null,
  approval: null,
  path: null,
  command: "git push --force",
  at: windowFixture().now - 5_000,
};

it("K8 puts the compact mark on the session header and chips on the approval card", () => {
  const { container } = mountSession(windowFixture());
  const header = container.querySelector(".session-live-header");
  // The header keeps its two lines (N-P2-1): one mark, no chip per signal.
  expect(words(header)).toEqual([]);
  expect(mark(header)).toEqual({
    count: "3 risks",
    label:
      "3 risk signals: Warning: Network, Warning: Reads .env, Warning: Changes package.json and package-lock.json",
  });
  const own = header!.querySelector(".rk-mark")!;
  expect(own.getAttribute("title")).toBe(own.getAttribute("aria-label"));
  // The header's mark takes the keyboard focus, so a keyboard reaches its words.
  expect(own.getAttribute("tabindex")).toBe("0");
  // A sign that names no kind (N3-P2-3): the key of the .env read beside a network call read as
  // "2 secrets".
  expect(own.querySelector(".codicon-issues")).toBeTruthy();
  expect(own.querySelector(".codicon-key")).toBeNull();
  expect(words(container.querySelector(".ap-card"))).toEqual([
    "Network",
    "Changes package.json and package-lock.json",
  ]);
});

it("K8 puts chips on the event row of the signal's event", () => {
  const { container } = mountSession(windowFixture());
  const read = container.querySelector('[data-step="2"] .session-step-details');
  expect(words(read)).toEqual(["Reads .env"]);
  // The command row of the verify step raised nothing.
  expect(words(container.querySelector('[data-step="4"] .session-step-details'))).toEqual([]);
});

it("K9 the RISK count and a counted chip read Korean in the catalog the extension sends (en, then ko)", () => {
  const state = windowFixture();
  const massDelete: RiskSignal = {
    id: "mass-1",
    kind: "mass-delete",
    severity: "danger",
    text: { code: "risk.massDelete", args: { count: 51 }, text: "Deletes 51 files" },
    event: null,
    approval: null,
    path: null,
    command: null,
    at: state.now - 5_000,
  };
  raise(state, [...state.selected!.risk, massDelete]);
  const page = mountSession(state);
  page.language("ko");
  const rail = page.container.querySelector(".session-context");
  expect(rail?.textContent).toContain("신호 4개");
  expect(rail?.textContent).not.toMatch(/signals/);
  expect(mark(page.container.querySelector(".session-live-header"))?.label).toContain(
    "파일 51개를 삭제합니다",
  );
  expect(mark(page.container.querySelector(".session-live-header"))?.label).not.toMatch(
    /Deletes|signals/,
  );
});

it("K8 puts the compact mark on session rows: the selected one and one whose row carries signals", () => {
  const state = windowFixture();
  const other = state.sessions[3]!;
  state.sessions[3] = { ...other, session: { ...other.session, risks: countsOf([force]) } };
  mountSession(state);
  const selected = screen.getByRole("button", { name: /Add monthly budget limits/ });
  // A row keeps its height (N-P2-4): one mark, no chip per signal, at the end of the state line
  // and apart from its words, so neither the state (N4-P2-1) nor the workspace (N5-P1-1) is cut.
  expect(words(selected)).toEqual([]);
  expect(mark(selected)).toEqual({
    count: "3 risks",
    label:
      "3 risk signals: Warning: Network, Warning: Reads .env, Warning: Changes package.json and package-lock.json",
  });
  expect(selected.querySelector(".rk-mark")?.closest(".session-row-flags")).toBeTruthy();
  expect(selected.querySelector(".session-row-sub .rk-mark")).toBeNull();
  expect(selected.querySelector(".session-row-detail .rk-mark")).toBeNull();
  const speed = screen.getByRole("button", { name: /Speed up report/ });
  expect(mark(speed)).toEqual({ count: "1 risk", label: "1 risk signal: Danger: Force push" });
  // A danger mark is drawn with the double border, and named Danger in its words.
  expect(speed.querySelector(".rk-mark")?.className).toContain("rk-danger");
  // The row's accessible name carries the mark's words, so a screen reader hears each kind.
  expect(screen.getByRole("button", { name: /Danger: Force push/ })).toBe(speed);
  expect(mark(screen.getByRole("button", { name: /Shorter README/ }))).toBeNull();
});

it("K8 counts a command asked twice as one risk of each kind, the same in the header, the list and RISK", () => {
  const state = windowFixture();
  const asked = (
    approval: string,
    kind: RiskSignal["kind"],
    text: RiskSignal["text"],
    at: number,
  ) =>
    ({
      id: `${approval}-${kind}`,
      kind,
      severity: "warn",
      text,
      event: null,
      approval,
      path: null,
      command: "npm install date-fns@4",
      at,
    }) satisfies RiskSignal;
  const network = { code: "risk.network.command", args: { command: "npm install" }, text: "npm" };
  const manifest = { code: "risk.dependencies.one", args: { file: "package.json" }, text: "p" };
  const both = ["a-1", "a-2"].flatMap((id, n) => [
    asked(id, "network", network, state.now - 9_000 + n),
    asked(id, "dependencies", manifest, state.now - 9_000 + n),
  ]);
  raise(state, both);
  state.selected!.approvals = [];
  // The list can be a moment older than the session that is read: the row of the selected one counts
  // what its header does.
  const row = state.sessions[0]!;
  state.sessions[0] = {
    ...row,
    session: { ...row.session, risks: countsOf(both.slice(0, 1)) },
  };
  const page = mountSession(state);
  const { container } = page;
  const label = "2 risk signals: Warning: Network, Warning: Changes package.json";
  expect(mark(container.querySelector(".session-live-header"))).toEqual({
    count: "2 risks",
    label,
  });
  expect(mark(container.querySelector('.session-row[aria-current="true"]'))).toEqual({
    count: "2 risks",
    label,
  });
  expect(container.querySelector(".rk-region .rk-count")?.textContent).toBe("2 signals");
  expect(container.querySelectorAll(".rk-region .rk-row")).toHaveLength(2);
});

it("K12 names a risk whose event is not among the loaded ones, and header and row count it", () => {
  const state = windowFixture();
  // The first of more events than the window reads of a session.
  const first: RiskSignal = { ...force, id: "force-0", event: 1_000_001 };
  expect(state.selected!.events.some((event) => event.id === first.event)).toBe(false);
  state.selected!.approvals = [];
  raise(state, [first]);
  const { container } = mountSession(state);
  const said = { count: "1 risk", label: "1 risk signal: Danger: Force push" };
  expect(mark(container.querySelector(".session-live-header"))).toEqual(said);
  expect(mark(container.querySelector('.session-row[aria-current="true"]'))).toEqual(said);
  const rail = container.querySelector(".rk-region")!;
  expect(rail.querySelector(".rk-count")?.textContent).toBe("1 signal");
  expect(rail.querySelectorAll(".rk-row")).toHaveLength(1);
  expect(rail.querySelector(".rk-clear")?.textContent).toBe(
    "None seen: writes outside the repo, mass delete",
  );
});

it("K12 says nothing of the whole session while its host does not", () => {
  const cases: [RiskCount[] | null | undefined, string][] = [
    [null, "LEMON is still reading the events of this session."],
    [undefined, "The LEMON host of this session is older: only the newest events were checked."],
  ];
  for (const [risks, sentence] of cases) {
    const state = windowFixture();
    state.selected!.approvals = [];
    const selected = state.selected!;
    state.selected = { ...selected, risk: [], session: { ...selected.session, risks } };
    const { container, unmount } = mountSession(state);
    expect(container.querySelector(".rk-region")?.textContent).toBe(`RISK${sentence}`);
    expect(container.querySelector(".session-live-header .rk-mark")).toBeNull();
    expect(container.querySelector('.session-row[aria-current="true"] .rk-mark')).toBeNull();
    unmount();
  }
});
