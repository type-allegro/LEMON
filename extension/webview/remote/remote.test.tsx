// @vitest-environment jsdom
// RM13 (docs/extension.md section 15.6): the session window of a desktop session in its three
// link states, as remote-connected-*.png and remote-reconnecting-*.png show them: connected,
// lost (banner, controls off, uncertain note, lost marker, draft kept) and back (the marker of
// the missed events and the answer to the uncertain write). Synthetic data only.
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { windowFixture } from "../session/fixture";
import { makeTabState } from "../map/testFixtures";
import { mountSession } from "../session/testHarness";
import english from "../l10n/remote.en.json";
import { sentence, looseValues } from "../sentence";
import { clockText, desktopFolder, eventsText, stateText } from "./presentation";
import { sheet } from "../session/cascadeTest";

/** A time of this computer today, so the expected clock texts do not depend on the time zone. */
const at = (h: number, m: number, s: number) => new Date(2026, 11, 20, h, m, s).getTime();
const FINGERPRINT = "4F2A-91C0-7B3E-55D1";
const KEYS = { approve: "Alt+A", deny: "Alt+D", retry: "Alt+R", pause: "Alt+P", stop: "Alt+X" };

function desktop(patch: Partial<HostView> = {}): HostView {
  return {
    id: "desktop",
    label: "desktop",
    fingerprint: FINGERPRINT,
    state: "connected",
    rttMs: 23,
    lostAt: null,
    retryInMs: null,
    attempt: null,
    // desktop's clock is 2 s ahead: its 15:31:06 is 15:31:04 here.
    events: { received: 412, waiting: false, last: at(15, 31, 6) },
    clockOffsetMs: 2000,
    back: null,
    reconciled: null,
    ...patch,
  };
}

/** The live fixture as a Codex session on desktop with a pending edit of three files. */
function desktopState(host: HostView, now = at(15, 31, 21)): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  state.now = now;
  state.hosts.push(host);
  const workspace = {
    ...state.workspaces[0]!.workspace,
    root: "/home/user/code/expense-cli",
  };
  state.workspaces.push({ host: "desktop", workspace });
  selected.host = "desktop";
  selected.session = {
    ...selected.session,
    actor: "codex",
    tool: "codex",
    title: "Speed up report for 5 years",
    model: "gpt-5.5-codex",
    branch: null,
    host: "desktop",
  };
  const approval = selected.approvals[0]!;
  selected.approvals = [
    {
      ...approval,
      host: "desktop",
      tool: "codex",
      kind: "edit",
      toolName: "Edit",
      detail: {
        files: [
          { path: "src/commands/report.ts", added: 18, removed: 22 },
          { path: "src/report/monthly.ts", added: 9, removed: 4 },
          { path: "src/core/ledger.ts", added: 6, removed: 0 },
        ],
      },
      risk: [],
    },
  ];
  state.sessions = state.sessions.map((row) =>
    row.session.id === selected.session.id
      ? { ...row, host: "desktop", session: selected.session }
      : row,
  );
  return state;
}

function rail() {
  return within(screen.getByRole("complementary", { name: "Context" }));
}

/** The headings of the session list's groups, the link state after the host's name. */
function listGroups(): string[] {
  return Array.from(document.querySelectorAll("h3.session-group")).map((heading) =>
    Array.from(heading.childNodes)
      .map((node) => node.textContent)
      .join(" "),
  );
}

function connectionRows(): string[] {
  const region = rail().getByRole("region", { name: "CONNECTION" });
  return Array.from(region.querySelectorAll(".rm-rows > div")).map((row) =>
    Array.from(row.children)
      .map((cell) => cell.textContent)
      .join(" "),
  );
}

describe("RM13 a desktop session in the window", () => {
  it("connected: the CONNECTION rows, the approval answered on desktop, steering on desktop", () => {
    const view = mountSession(desktopState(desktop()), { keys: KEYS });
    // remote-connected-*.png: this computer's groups, then desktop's with its link, one heading
    // of the same shape as this computer's (N3-P2-12).
    expect(listGroups()).toEqual([
      "THIS COMPUTER · 3 RUNNING · 1 DONE",
      "RECENT",
      "DESKTOP · 1 RUNNING Connected · 23 ms",
    ]);
    expect(connectionRows()).toEqual([
      `Host desktop · ${FINGERPRINT}`,
      "State Connected · 23 ms",
      "Events All 412 received, last 3:31:04 PM",
      "Clock desktop is 2 s ahead, shown in your time",
    ]);
    // The folder on desktop and the machine as a chip (FolderOnHost).
    expect(
      document.querySelector(".rm-folder-on-host")?.closest(".session-meta")?.textContent,
    ).toMatch(
      /gpt-5\.5-codex · ~\/code\/expense-cli on desktop · Driven by LEMON · Direct in this folder/,
    );
    expect(
      document.querySelector(".session-meta .rm-host-chip .codicon-device-desktop"),
    ).toBeTruthy();
    expect(screen.queryByText(/Lost desktop/)).toBeNull();
    const card = within(
      screen.getByRole("region", { name: "Codex on desktop asks to edit 3 files" }),
    );
    expect(card.getByText("Answered on desktop as if you were there.")).toBeTruthy();
    const approve = card.getByRole("button", { name: /^Approve/ });
    expect((approve as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(approve);
    expect(view.posted).toContainEqual(
      expect.objectContaining({ type: "approve", host: "desktop", approval: "fixture" }),
    );
    expect(
      screen.getByRole("textbox", {
        name: "Steer Codex on desktop. It reads this before its next step.",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: "New task on desktop" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Pause/ }).hasAttribute("disabled")).toBe(false);
    view.key("approve");
    expect(view.posted.filter((message) => message.type === "approve")).toHaveLength(2);
  });

  it("lost: the banner, Retry now, every write off, the uncertain note, the lost marker", () => {
    const lostAt = at(15, 31, 7);
    const host = desktop({
      state: "lost",
      rttMs: null,
      lostAt,
      retryInMs: 4000,
      attempt: 3,
      events: { received: 412, waiting: true, last: at(15, 31, 6) },
    });
    const state = desktopState(host, lostAt + 14_000);
    state.selected!.uncertain = {
      method: "approval.decide",
      sentAt: at(15, 31, 5),
      approval: "fixture",
      decision: "allow",
    };
    const view = mountSession(state, { keys: KEYS });
    const banner = screen.getByText(
      sentence("Lost desktop at 3:31:07 PM. Retrying in 4 s, attempt 3."),
    );
    const box = banner.closest(".rm-banner") as HTMLElement;
    expect(box.textContent).toContain(
      "You see what was loaded before. Approve, Deny, Send, Pause and Stop are off until desktop answers. The session keeps running there; nothing is lost.",
    );
    fireEvent.click(within(box).getByRole("button", { name: /Retry now/ }));
    expect(view.posted).toContainEqual({ type: "retryLink", host: "desktop" });
    expect(listGroups()).toEqual([
      "THIS COMPUTER · 3 RUNNING · 1 DONE",
      "RECENT",
      "DESKTOP · 1 RUNNING Reconnecting",
    ]);
    // A duration, not a clock-like `0:14` (N-P2-14).
    expect(connectionRows().slice(1, 3)).toEqual([
      "State Reconnecting · lost 14 s ago",
      "Events 412 received, more waiting on desktop",
    ]);
    // The rail says it in one short line (N3-P2-10); the card under the session keeps the
    // sentence, which is the short line's tooltip.
    const short = rail().getByRole("region", { name: "CONNECTION" }).querySelector(".rm-note")!;
    expect(short.textContent).toBe("Approve sent before the drop · checking");
    expect(short.getAttribute("title")).toBe(
      "Your Approve at 3:31:05 PM was sent before the connection dropped. LEMON checks it when desktop is back, and shows Applied or the reason.",
    );
    expect(short.querySelector(".codicon-history")).toBeTruthy();
    // The state in the sentence's case after the colon (N3-P2-11).
    expect(screen.getByText("Last known: waiting for approval", { exact: false })).toBeTruthy();
    for (const name of [/^Pause/, /^Stop/]) {
      expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
    const card = within(
      screen.getByRole("region", { name: "Codex on desktop asks to edit 3 files" }),
    );
    // Always allow and its menu are writes too: shown, off, as Approve and Deny are.
    for (const name of [/^Approve/, /^Deny/, /^Always allow/, "More choices"]) {
      expect(card.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
    expect(
      card.getByText(
        sentence(
          "Your Approve at 3:31:05 PM was sent before the connection dropped. LEMON checks it when desktop is back, and shows Applied or the reason.",
        ),
      ),
    ).toBeTruthy();
    expect(card.queryByText("Answered on desktop as if you were there.")).toBeNull();
    const marker = screen.getByText(
      sentence(
        "Connection to desktop lost at 3:31:07 PM. Events after this arrive when it is back.",
      ),
    );
    const rows = Array.from(document.querySelectorAll(".session-timeline li"));
    expect(rows.at(-1)?.contains(marker)).toBe(true);
    // The draft stays; Send is off.
    const input = screen.getByRole("textbox", {
      name: "Steer Codex on desktop. It reads this before its next step.",
      description: "Sending is off until desktop is back. What you type stays here.",
    });
    fireEvent.change(input, { target: { value: "Keep the old loader" } });
    expect((input as HTMLTextAreaElement).value).toBe("Keep the old loader");
    const sendButton = screen.getByRole("button", { name: /^Send/ });
    expect(sendButton.hasAttribute("disabled")).toBe(true);
    fireEvent.submit(input.closest("form")!);
    view.key("approve");
    view.key("deny");
    view.key("pause");
    view.key("stop");
    expect(
      view.posted.filter((message) =>
        ["send", "approve", "deny", "pause", "interrupt", "stop"].includes(message.type),
      ),
    ).toEqual([]);
    view.key("retry");
    expect(view.posted.filter((message) => message.type === "retryLink")).toHaveLength(2);
    expect(screen.getByText("Retry now", { selector: "footer span" })).toBeTruthy();
  });

  it("back: the marker of the missed events before the first of them, and Applied", () => {
    const back = at(15, 29, 40);
    const host = desktop({
      back: { at: back, awayMs: 120_000, missed: 23, after: 3 },
      reconciled: { method: "approval.decide", outcome: "applied", reason: null, at: back },
    });
    mountSession(desktopState(host, back + 5000));
    const marker = screen.getByText(
      sentence(
        "Back at 3:29:40 PM after 2 min away. 23 events you missed were loaded; none were lost.",
      ),
    );
    const rows = Array.from(document.querySelectorAll(".session-timeline .lm-steps > li"));
    const index = rows.findIndex((row) => row.contains(marker));
    expect(rows[index - 1]?.textContent).toContain("Limits reset on the 1st of each month");
    expect(rows[index + 1]?.textContent).toContain("npm test failed");
    // What desktop did with the answer sent as the link dropped is a sentence of the marker, not
    // a line without a label under Clock in CONNECTION (N5-P2-16).
    expect(rows[index]?.querySelector("[data-reconciled]")?.textContent).toBe(
      " Your answer sent before the drop was applied on desktop.",
    );
    expect(rail().queryByText(/applied on desktop/i)).toBeNull();
    expect(
      Array.from(rail().getByRole("region", { name: "CONNECTION" }).children).map(
        (child) => child.className.split(" ")[0],
      ),
    ).toEqual(["session-region-heading", "rm-rows"]);
    expect(screen.queryByText(/Connection to desktop lost/)).toBeNull();
    // Show all events splits the raw rows at the same place.
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const all = Array.from(document.querySelectorAll(".session-timeline li"));
    const at4 = all.findIndex((row) => row.getAttribute("data-event-seq") === "4");
    const at3 = all.findIndex((row) => row.getAttribute("data-event-seq") === "3");
    const markerAt = all.findIndex((row) => row.getAttribute("data-link-marker") === "back");
    expect(at3).toBeLessThan(markerAt);
    expect(markerAt).toBeLessThan(at4);
  });

  it("back: the marker stands before a session that began after the return", () => {
    const back = at(15, 29, 40);
    const host = desktop({ back: { at: back, awayMs: 7000, missed: 3, after: 100 } });
    const state = desktopState(host, back + 60_000);
    const selected = state.selected!;
    const [episode] = selected.episodes;
    const [event] = selected.events;
    const [step] = selected.steps;
    // The start of a session belongs to no episode; the person sent two messages after it.
    selected.episodes = [1, 2].map((id) => ({
      ...episode!,
      id,
      started: back + id * 10_000,
      instruction: null,
    }));
    selected.events = [
      {
        ...event!,
        id: 101,
        seq: 101,
        episode: null,
        step: null,
        at: back + 9000,
        summary: "Started",
        summaryCode: null,
        detail: { kind: "session", phase: "start", reason: null },
      },
    ] as typeof selected.events;
    selected.steps = [1, 2].map((id) => ({
      ...step!,
      id,
      kind: "done" as const,
      episode: id,
      at: back + id * 10_000 + 500,
      text: `The limit is ${id}.`,
      textCode: null,
      events: [],
      supersedes: null,
    }));
    selected.editingNow = null;
    mountSession(state);
    const rows = Array.from(document.querySelectorAll(".session-timeline .lm-steps > li"));
    const place = (words: string) => rows.findIndex((row) => row.textContent?.includes(words));
    expect(place("Back at")).toBeGreaterThanOrEqual(0);
    expect(place("Back at")).toBeLessThan(place("The limit is 1."));
    expect(place("The limit is 1.")).toBeLessThan(place("The limit is 2."));
  });

  it("refused: no retry, the reason and Pair again", () => {
    const view = mountSession(desktopState(desktop({ state: "refused", rttMs: null })));
    expect(
      screen.getByText(
        "desktop did not prove the paired key. If LEMON on desktop was reinstalled or rotated its key, pair again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry now/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pair again" }));
    expect(view.posted).toContainEqual({ type: "command", command: "lemon.pairDesktop" });
    expect(connectionRows()[1]).toBe("State Refused: pair again");
  });

  it("speaks Korean with the same parts", () => {
    const lostAt = at(15, 31, 7);
    const host = desktop({ state: "lost", rttMs: null, lostAt, retryInMs: 4000, attempt: 3 });
    const state = desktopState(host, lostAt + 14_000);
    state.selected!.uncertain = {
      method: "approval.decide",
      sentAt: at(15, 31, 5),
      approval: "fixture",
      decision: "deny",
    };
    const view = mountSession(state);
    view.language("ko");
    expect(
      screen.getByRole("region", { name: "연결" }).querySelector(".rm-note")?.textContent,
    ).toBe("끊기기 전에 보낸 거부 · 확인 중");
    expect(
      screen.getByText(
        sentence("오후 3:31:07에 데스크톱 연결이 끊겼습니다. 4초 뒤 다시 시도합니다(시도 3)."),
        {
          exact: false,
        },
      ),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "연결" })).toBeTruthy();
    expect(
      screen.getByRole("textbox", {
        name: "데스크톱 Codex에 지시를 보내세요. 다음 단계 전에 읽습니다.",
        description: "데스크톱이 돌아올 때까지 보낼 수 없습니다. 입력한 내용은 여기에 남습니다.",
      }),
    ).toBeTruthy();
    expect(screen.getByText("다시 연결 중 · 14초 전에 끊김", { exact: false })).toBeTruthy();
  });
});

describe("RM13 the words of the link", () => {
  beforeEach(() => setCatalog("en", english));
  const base = desktop();

  it("names every state", () => {
    const now = at(15, 31, 21);
    expect(stateText({ ...base, rttMs: null }, now)).toBe("Connected");
    expect(stateText({ ...base, state: "connecting", lostAt: null }, now)).toBe("Connecting");
    expect(stateText({ ...base, state: "connecting", lostAt: now - 75_000 }, now)).toBe(
      "Reconnecting · lost 1 min ago",
    );
    expect(stateText({ ...base, state: "incompatible" }, now)).toBe(
      "Incompatible: update the older LEMON",
    );
    expect(stateText({ ...base, state: "idle" }, now)).toBe("Disconnected");
  });

  it("counts events and reads the clock", () => {
    expect(eventsText({ ...base, events: { received: 0, waiting: false, last: null } })).toBe(
      "none received yet",
    );
    expect(eventsText({ ...base, events: { received: 1, waiting: true, last: null } })).toBe(
      "1 received, more waiting on desktop",
    );
    expect(clockText({ ...base, clockOffsetMs: -3000 })).toBe(
      "desktop is 3 s behind, shown in your time",
    );
    expect(clockText({ ...base, clockOffsetMs: 400 })).toBe("Same time as this computer");
    expect(clockText({ ...base, clockOffsetMs: 600_000 })).toBe(
      "desktop's clock differs by 10 min. Times are shown in your time.",
    );
    expect(clockText({ ...base, clockOffsetMs: null })).toBe("not measured yet");
  });

  it("writes desktop's home folder as ~", () => {
    expect(desktopFolder("/home/user/code/expense-cli")).toBe("~/code/expense-cli");
    expect(desktopFolder("C:\\Users\\user\\code\\x")).toBe("~/code/x");
    expect(desktopFolder("/work/expense-cli")).toBe("/work/expense-cli");
  });
});

describe("the map page of a desktop session (sections 12.8 and 15.4)", () => {
  const head = (state: SessionWindowState) => {
    state.mapPage = makeTabState({ host: state.selected!.host });
    const page = mountSession(state);
    page.key("map");
    const row = page.container.querySelector(".session-map-back")!;
    expect(page.container.querySelector(".lm-embedded"), "the map is shown").not.toBeNull();
    return row;
  };

  it("names the folder on desktop over the map, as the session's header does", () => {
    const row = head(desktopState(desktop()));
    expect(row.textContent).toBe("Back to session~/code/expense-cli on desktop");
    expect(row.querySelector(".rm-folder")?.getAttribute("title")).toBe("~/code/expense-cli");
    expect(row.querySelector(".rm-host-chip")?.textContent).toBe("desktop");
  });

  it("keeps saying so while desktop does not answer", () => {
    const row = head(desktopState(desktop({ state: "lost", lostAt: at(15, 31, 7) })));
    expect(row.textContent).toContain("~/code/expense-cli on desktop");
  });

  it("says nothing more over the map of this computer", () => {
    expect(head(windowFixture()).textContent).toBe("Back to session");
  });
});

it("keeps every time and count of a session on desktop in one piece, connected, lost and back", () => {
  const styles = sheet("extension/webview/webview.css", "extension/webview/remote/remote.css");
  const lost = {
    state: "lost" as const,
    lostAt: at(15, 31, 7),
    rttMs: null,
    retryInMs: 4000,
    attempt: 3,
  };
  const back = { back: { at: at(15, 29, 40), awayMs: 125_000, missed: 23, after: 0 } };
  for (const over of [{}, lost, back]) {
    const view = mountSession(desktopState(desktop(over)), { keys: KEYS });
    for (const language of ["en", "ko"] as const) {
      view.language(language);
      const parts = view.container.querySelectorAll(".rm-connection, .rm-banner, .rm-marker");
      expect([...parts].flatMap((part) => looseValues(part, styles))).toEqual([]);
    }
    view.unmount();
  }
});
