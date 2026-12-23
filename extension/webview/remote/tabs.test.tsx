// @vitest-environment jsdom
// Desktop's tabs and writes in the webviews (docs/extension.md section 15.4): RM18 the host line
// of the Changes, Impact and Run headers, RM19 their Approve, Reject, Revert and Apply off while
// `linkDown` with what was loaded kept, RM20 every write of a desktop session's window off while
// desktop is lost (the question card, Always allow and its menu, the Tools picker, Send) with the
// one dashed style, RM21 the folder and machine of a desktop session's header on one line.
// Synthetic data only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeFile } from "../../src/shared/changes";
import type {
  ChangesState,
  FromWebview,
  HostView,
  ImpactState,
  RunState,
  SessionWindowState,
} from "../../src/shared/messages";
import type { Process, Question } from "../../src/shared/session";
import { ChangesPage } from "../changes/ChangesPage";
import { ImpactPage } from "../impact/ImpactPage";
import { setCatalog } from "../l10n";
import { appliedState, verifiedState } from "../runs/fixtures";
import { RunPage } from "../runs/RunPage";
import { windowFixture } from "../session/fixture";
import { mountSession } from "../session/testHarness";
import { shortFolder } from "./presentation";

afterEach(cleanup);

const catalog = (...areas: string[]) =>
  Object.assign(
    {},
    ...areas.map((area) =>
      JSON.parse(
        readFileSync(join(process.cwd(), `extension/webview/l10n/${area}.en.json`), "utf8"),
      ),
    ),
  ) as Record<string, string>;

const ON = "On desktop";
const DOWN =
  "On desktop · it does not answer: Approve, Reject, Revert and Apply are off until it is back.";

function api(sent: FromWebview[]) {
  return {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
}

const NOW = Date.UTC(2026, 11, 18, 14, 15, 0);
const reason = { code: "changes.confidence.exactCapture", args: {}, text: "Captured." };

function file(path: string): ChangeFile {
  return {
    path,
    tree: "",
    status: "modified",
    added: 3,
    removed: 1,
    base: 1,
    head: 2,
    edits: [
      {
        event: 101,
        at: NOW - 60_000,
        actor: "codex",
        tool: "codex",
        session: 12,
        episode: 4,
        number: 4,
        step: null,
        instruction: "Speed up the report",
        via: null,
        confidence: { level: "exact", percent: null, reason },
        added: 3,
        removed: 1,
        version: 2,
        revertable: true,
      },
    ],
    verification: {
      then: "passed",
      now: "passed",
      text: { code: "changes.check.passed", args: {}, text: "Passed" },
    },
    confidence: { level: "exact", percent: null, reason },
    revertable: true,
  } as ChangeFile;
}

function sessionChanges(patch: Partial<ChangesState> = {}): ChangesState {
  const report = file("src/report/monthly.ts");
  return {
    now: NOW,
    host: "desktop",
    workspace: "dw1",
    scope: { session: 12 },
    scopes: [{ session: 12 }],
    who: "everyone",
    checks: "any",
    summary: { code: "changes.summary.plain", args: {}, text: "Codex session · 1 file" },
    files: [report],
    groups: [],
    selected: { ...report, baseText: "old\n", headText: "new\n" },
    checked: ["src/report/monthly.ts"],
    run: null,
    ...patch,
  };
}

function runChanges(patch: Partial<ChangesState> = {}): ChangesState {
  const run = verifiedState().run;
  return sessionChanges({ scope: { run: run.id }, scopes: [{ run: run.id }], run, ...patch });
}

function impact(patch: Partial<ImpactState> = {}): ImpactState {
  return {
    now: NOW,
    host: "desktop",
    workspace: "dw1",
    from: [{ path: "src/report/monthly.ts", symbol: null }],
    impact: {
      level: "file",
      start: { path: "src/report/monthly.ts", symbol: null },
      chain: [],
      files: [],
      modules: [],
      tests: [],
      decisions: [],
      episodes: [],
      entries: [],
      commands: [],
      inferences: [],
      run: ["npm test -- report"],
      notReached: [],
      depth: 5,
    },
    ...patch,
  } as ImpactState;
}

function run(state: RunState, patch: Partial<RunState> = {}): RunState {
  return { ...state, host: "desktop", ...patch };
}

const mountChanges = (state: ChangesState, sent: FromWebview[] = []) => {
  setCatalog("en", catalog("changes", "remote"), {});
  return render(
    <ChangesPage language="en" state={state} api={api(sent)} subscribe={() => () => undefined} />,
  );
};
const mountRun = (state: RunState, sent: FromWebview[] = []) => {
  setCatalog("en", catalog("run", "usage", "steps", "remote"), {});
  return render(
    <RunPage language="en" state={state} api={api(sent)} subscribe={() => () => undefined} />,
  );
};
const off = (name: string | RegExp) =>
  screen.getByRole("button", { name }).hasAttribute("disabled");

describe("RM18 the host line of desktop's tabs", () => {
  it("says On desktop under the Changes, Impact and Run headers, and nothing for this computer", () => {
    const changes = mountChanges(sessionChanges());
    expect(screen.getByRole("note").textContent?.trim()).toBe(ON);
    expect(screen.getByRole("heading", { name: "Changes" })).toBeTruthy();
    changes.unmount();
    mountChanges(sessionChanges({ host: "local" }));
    expect(screen.queryByRole("note")).toBeNull();
    cleanup();

    setCatalog("en", catalog("impact", "remote"), {});
    render(
      <ImpactPage language="en" state={impact()} api={api([])} subscribe={() => () => undefined} />,
    );
    expect(screen.getByRole("note").textContent?.trim()).toBe(ON);
    cleanup();

    mountRun(run(verifiedState()));
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("note").textContent?.trim()).toBe(ON);
    cleanup();
    mountRun(verifiedState());
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("RM19 desktop's writes off while its link is down", () => {
  it("keeps the Changes of a session and turns off each Revert", () => {
    const sent: FromWebview[] = [];
    const view = mountChanges(sessionChanges(), sent);
    const writes = ["Revert file…", "Revert this edit", "Revert session…", "Revert 1 change…"];
    for (const name of writes) expect(off(name), name).toBe(false);
    view.rerender(
      <ChangesPage
        language="en"
        state={sessionChanges({ linkDown: true })}
        api={api(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByRole("note").textContent?.trim()).toBe(DOWN);
    expect(screen.getAllByText("src/report/monthly.ts").length).toBeGreaterThan(0);
    for (const name of writes) {
      expect(off(name), name).toBe(true);
      fireEvent.click(screen.getByRole("button", { name }));
    }
    expect(sent).toEqual([]);
  });

  it("turns off Discard and Apply of a desktop Run in Changes", () => {
    const view = mountChanges(runChanges());
    expect(off("Discard Run…")).toBe(false);
    expect(off("Apply to main…")).toBe(false);
    view.rerender(
      <ChangesPage
        language="en"
        state={runChanges({ linkDown: true })}
        api={api([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(off("Discard Run…")).toBe(true);
    expect(off("Apply to main…")).toBe(true);
  });

  it("turns off Approve and apply, Reject and Revert of the Run tab, and the approve key", () => {
    const sent: FromWebview[] = [];
    const view = mountRun(run(verifiedState()), sent);
    expect(off(/^Approve and apply/)).toBe(false);
    expect(off("Reject Run…")).toBe(false);
    view.rerender(
      <RunPage
        language="en"
        state={run(verifiedState(), { linkDown: true })}
        api={api(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByRole("note").textContent?.trim()).toBe(DOWN);
    expect(off(/^Approve and apply/)).toBe(true);
    expect(off("Reject Run…")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Approve and apply/ }));
    expect(sent.filter((m) => m.type !== "rendered")).toEqual([]);
    cleanup();
    mountRun(run(appliedState(), { linkDown: true }));
    expect(off(/^Revert Run #/)).toBe(true);
    cleanup();
    mountRun(run(appliedState()));
    expect(off(/^Revert Run #/)).toBe(false);
  });
});

describe("RM20 a desktop session's window while desktop is lost", () => {
  const running: Process = {
    mode: "direct",
    cwd: "/home/user/code/expense-cli",
    state: "running",
    turn: null,
    pid: 4242,
    paused: false,
    tools: { edit: "ask", bash: "ask", web: "ask" },
    model: null,
    started: NOW - 600_000,
    ended: null,
    exit: null,
    error: null,
  };
  const question: Question = {
    id: "q-1",
    session: 0,
    episode: null,
    question: "Keep the old loader?",
    options: [
      { label: "Keep it", value: "keep" },
      { label: "Remove it", value: "remove" },
    ],
    default: "keep",
    why: null,
    key: null,
    state: "pending",
    answer: null,
    option: null,
    decision: null,
    seq: 9,
  };
  function host(state: HostView["state"]): HostView {
    return {
      id: "desktop",
      label: "desktop",
      fingerprint: "4F2A-91C0-7B3E-55D1",
      state,
      rttMs: state === "connected" ? 23 : null,
      lostAt: state === "connected" ? null : NOW - 14_000,
      retryInMs: state === "connected" ? null : 4000,
      attempt: state === "connected" ? null : 3,
      events: { received: 412, waiting: state !== "connected", last: NOW - 15_000 },
      clockOffsetMs: 0,
      back: null,
      reconciled: null,
    };
  }
  /** The live fixture as a Codex session on desktop, with its approval or its question. */
  function desktopWindow(
    link: HostView["state"],
    ask: "approval" | "question",
  ): SessionWindowState {
    const state = windowFixture();
    const selected = state.selected!;
    state.now = NOW;
    state.hosts.push(host(link));
    state.workspaces.push({ host: "desktop", workspace: { ...state.workspaces[0]!.workspace } });
    selected.host = "desktop";
    selected.session = {
      ...selected.session,
      actor: "codex",
      tool: "codex",
      host: "desktop",
      process: running,
    };
    if (ask === "question") {
      selected.approvals = [];
      selected.questions = [{ ...question, session: selected.session.id }];
    } else {
      selected.approvals = selected.approvals.map((a) => ({
        ...a,
        host: "desktop",
        tool: "codex",
      }));
    }
    state.sessions = state.sessions.map((row) =>
      row.session.id === selected.session.id
        ? { ...row, host: "desktop", session: selected.session }
        : row,
    );
    return state;
  }
  const questionCard = () =>
    within(screen.getByText("Keep the old loader?").closest("section") as HTMLElement);

  it("answers a desktop question while connected, and keeps the answer, sending nothing, while lost", () => {
    const view = mountSession(desktopWindow("connected", "question"));
    const card = questionCard();
    for (const name of [/^Keep it/, "Remove it", "Let the agent decide"]) {
      expect(card.getByRole("button", { name }).hasAttribute("disabled")).toBe(false);
    }
    view.update(desktopWindow("lost", "question"));
    const lost = questionCard();
    for (const name of [/^Keep it/, "Remove it", "Let the agent decide", "Answer"]) {
      expect(lost.getByRole("button", { name }).hasAttribute("disabled"), String(name)).toBe(true);
    }
    const answer = lost.getByRole("textbox", { name: "Your answer" });
    fireEvent.change(answer, { target: { value: "Keep it for a week" } });
    expect((answer as HTMLTextAreaElement).value).toBe("Keep it for a week");
    fireEvent.submit(answer.closest("form")!);
    fireEvent.click(lost.getByRole("button", { name: "Let the agent decide" }));
    expect(view.posted.filter((m) => m.type === "answer")).toEqual([]);
  });

  it("shows Always allow and its menu off, as Approve and Deny, and opens no menu", () => {
    const view = mountSession(desktopWindow("lost", "approval"));
    const card = within(screen.getByRole("region", { name: /on desktop asks/ }));
    for (const name of [/^Approve/, /^Deny/, /^Always allow/, "More choices"]) {
      expect(card.getByRole("button", { name }).hasAttribute("disabled"), String(name)).toBe(true);
    }
    fireEvent.click(card.getByRole("button", { name: "More choices" }));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(card.getByRole("button", { name: /^Always allow/ }));
    expect(view.posted.filter((m) => m.type === "saveRule" || m.type === "approve")).toEqual([]);
  });

  it("keeps the Tools picker closed and its choices fixed, and Send off in the dashed style", () => {
    const view = mountSession(desktopWindow("connected", "approval"));
    const summary = () => screen.getByText(/^Tools: /).closest("summary") as HTMLElement;
    expect(summary().getAttribute("aria-disabled")).toBeNull();
    view.update(desktopWindow("lost", "approval"));
    expect(summary().getAttribute("aria-disabled")).toBe("true");
    expect(summary().classList.contains("rm-off")).toBe(true);
    fireEvent.click(summary());
    expect((summary().parentElement as HTMLDetailsElement).open).toBe(false);
    const popup = summary().parentElement as HTMLElement;
    for (const select of Array.from(popup.querySelectorAll("select"))) {
      expect(select.disabled).toBe(true);
      fireEvent.change(select, { target: { value: "allow" } });
    }
    expect(view.posted.filter((m) => m.type === "tools")).toEqual([]);
    const send = screen.getByRole("button", { name: /^Send/ });
    expect(send.hasAttribute("disabled")).toBe(true);
    expect(send.classList.contains("rm-off")).toBe(true);
  });

  it("gives every off control one dashed rule that outranks the window's own button rules", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/remote/remote.css"), "utf8");
    const rule = /([^{}]+)\{([^{}]*border: 1px dashed[^{}]*)\}/.exec(css);
    const selectors = rule![1]!.split(",").map((s) => s.replace(/\/\*[\s\S]*?\*\//g, "").trim());
    expect(selectors).toEqual(
      expect.arrayContaining([
        ".session-window .ap-card button:disabled",
        ".session-window button.rm-off:disabled",
        '.session-window .session-popup > summary.rm-off[aria-disabled="true"]',
      ]),
    );
    // Off controls drop the colours of a working one: Send is not primary blue while desktop is
    // lost.
    expect(rule![2]).toContain("background: transparent");
    expect(rule![2]).toContain("color: var(--vscode-disabledForeground");
    expect(rule![2]).toContain("opacity: 0.75");
  });
});

describe("RM21 the folder and machine of a desktop session's header", () => {
  it("keeps a short folder, and puts the middle of a long one as …", () => {
    expect(shortFolder("~/code/expense-cli")).toBe("~/code/expense-cli");
    expect(shortFolder("/tmp/lemon-home-7Qk2/lemon-remote-ZYUmhE/checkout")).toBe(
      "/tmp/…/checkout",
    );
    expect(shortFolder("~/work/clients/acme/expense-cli")).toBe("~/work/clients/acme/expense-cli");
    expect(shortFolder("~/work/clients/acme-industries/apps/expense-cli")).toBe(
      "~/…/apps/expense-cli",
    );
    expect(shortFolder("C:/Users/Public/lemon-home-KZLLJu/lemon-remote-XsVdow/checkout")).toBe(
      "C:/…/checkout",
    );
    expect(shortFolder("/a-very-long-folder-name-that-is-alone-here")).toBe(
      "/a-very-long-folder-name-that-is-alone-here",
    );
  });

  it("draws desktop as a chip after the folder, the whole path in its title, in English and Korean", () => {
    const long = "/tmp/lemon-home-7Qk2/lemon-remote-ZYUmhE/checkout";
    const state = windowFixture();
    const selected = state.selected!;
    state.hosts.push({
      id: "desktop",
      label: "desktop",
      fingerprint: "4F2A-91C0-7B3E-55D1",
      state: "connected",
      rttMs: 23,
      lostAt: null,
      retryInMs: null,
      attempt: null,
      events: { received: 3, waiting: false, last: NOW },
      clockOffsetMs: 0,
      back: null,
      reconciled: null,
    });
    state.workspaces.push({
      host: "desktop",
      workspace: { ...state.workspaces[0]!.workspace, root: long },
    });
    selected.host = "desktop";
    selected.session = { ...selected.session, host: "desktop" };
    const view = mountSession(state);
    const meta = document
      .querySelector(".rm-folder-on-host")
      ?.closest(".session-meta") as HTMLElement;
    expect(meta.textContent).toContain("/tmp/…/checkout on desktop");
    expect(meta.querySelector(".rm-folder")?.getAttribute("title")).toBe(long);
    const chip = meta.querySelector(".rm-host-chip") as HTMLElement;
    expect(chip.textContent).toBe("desktop");
    expect(chip.querySelector(".codicon-device-desktop")).toBeTruthy();
    view.language("ko");
    const korean = document.querySelector(".rm-folder-on-host") as HTMLElement;
    expect(korean.textContent).toBe("데스크톱 /tmp/…/checkout");
    expect(korean.firstElementChild?.classList.contains("rm-host-chip")).toBe(true);
  });
});
