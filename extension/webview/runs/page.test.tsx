// @vitest-environment jsdom
// The Run tab (docs/extension.md section 14.8: RN18): the header, stages, agent cards, merge box
// and footer of `run-running-*.png`, `run-conflict-*.png` and `run-apply-*.png`, and Approve
// disabled after one press.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileKind } from "../../src/shared/coderun";
import type { FromWebview, RunState } from "../../src/shared/messages";
import type { PageApi, PageSignal } from "../App";
import { setCatalog } from "../l10n";
import { sentence } from "../sentence";
import { sheet, winner } from "../session/cascadeTest";
import {
  APPLIED_AT,
  STARTED,
  appliedState,
  conflictState,
  runningState,
  staleState,
  verifiedState,
} from "./fixtures";
import { RunPage } from "./RunPage";

// Times are the person's local time: the tests run in Seoul, where a UTC time cannot pass for it.
process.env.TZ = "Asia/Seoul";

const catalog = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/run.${language}.json`), "utf8"),
  ) as Record<string, string>;
const usage = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/usage.${language}.json`), "utf8"),
  ) as Record<string, string>;
const session = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/session.${language}.json`), "utf8"),
  ) as Record<string, string>;
const steps = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/steps.${language}.json`), "utf8"),
  ) as Record<string, string>;

// The one time format of every page (extension/src/shared/time.ts, N3-P2-25): the hour as a plain
// number in the language's own clock, seconds only in the event log.
const clock = (language: "en" | "ko", at: number, seconds = false) =>
  new Intl.DateTimeFormat(language, {
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  }).format(at);

beforeEach(() =>
  setCatalog("en", { ...catalog("en"), ...usage("en"), ...steps("en") }, { approve: "Alt+A" }),
);
afterEach(cleanup);

/** A page API that records what the page posts and keeps its presentation state. */
function pageApi(kept?: unknown): PageApi & { posted: FromWebview[]; kept: unknown } {
  const api = {
    posted: [] as FromWebview[],
    kept,
    postMessage(message: FromWebview) {
      api.posted.push(message);
    },
    getState() {
      return api.kept;
    },
    setState(state: unknown) {
      api.kept = state;
    },
  };
  return api;
}

function show(state: RunState, api = pageApi()) {
  const listeners = new Set<(signal: PageSignal) => void>();
  const utils = render(
    <RunPage
      state={state}
      api={api}
      language="en"
      subscribe={(listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }}
    />,
  );
  const signal = (s: PageSignal) => {
    for (const listener of listeners) listener(s);
  };
  return { api, signal, ...utils };
}

const stageMarks = () =>
  screen
    .getAllByRole("listitem")
    .filter((li) => li.classList.contains("rn-stage"))
    .map((li) => [
      li.textContent?.replace(/\d|done|current|failed|pending/g, "").trim(),
      li.dataset.mark,
    ]);

describe("RN18 the Run tab", () => {
  it("run-running: header, stages, both agent cards, the merge plan and a disabled Approve", () => {
    const { api } = show(runningState());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Run #7: Fix CSV import dates",
    );
    expect(screen.getByText("Running")).toBeTruthy();
    expect(
      screen.getByText(
        sentence(
          `You started it at ${clock("en", STARTED)} · 2 agents, each in its own worktree · base main at 9c41e2a · task: “CSV import breaks on 31.12.2025. Accept dd.mm.yyyy and yyyy-mm-dd.”`,
        ),
      ),
    ).toBeTruthy();
    expect(stageMarks()).toEqual([
      ["Work", "current"],
      ["Merge", "pending"],
      ["Verify", "pending"],
      ["Approve", "pending"],
      ["Recheck base", "pending"],
      ["Apply once", "pending"],
    ]);

    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    expect(within(codex).getByText("synthetic-codex-model")).toBeTruthy();
    expect(within(codex).getByText("worktree a · lemon/run-7-a")).toBeTruthy();
    expect(within(codex).getByText("Running tests")).toBeTruthy();
    expect(within(codex).getByText(sentence("Plan 2 of 4"))).toBeTruthy();
    expect(codex.querySelector(".rn-now")!.textContent).toBe("Now running npm test in worktree a");
    expect(within(codex).getByText("Tokens 31.2k in, 6.1k out · API key: $0.42")).toBeTruthy();
    expect(
      within(codex).getByText("Unknown formats stop the import with the row number"),
    ).toBeTruthy();
    // PLAN and DECISION are the agent's words, VERIFY is a fact (run-running-*.png).
    expect(within(codex).getAllByText("Agent claim")).toHaveLength(2);
    expect(within(codex).getByText("Fact")).toBeTruthy();
    for (const name of ["Open session", "Message", "Stop"]) {
      expect(within(codex).getByRole("button", { name })).toBeTruthy();
    }

    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    expect(within(claude).getByText("Check failed, retrying")).toBeTruthy();
    expect(within(claude).getByText("attempt 2 of 3: editing src/io/csv.ts")).toBeTruthy();
    expect(
      within(claude).getByText(
        sentence(
          "Attempt 1 failed: npm test exit 1. LEMON retries up to 2 times, then stops and asks you.",
        ),
      ),
    ).toBeTruthy();
    fireEvent.click(within(claude).getByRole("button", { name: "Stop" }));
    expect(api.posted.at(-1)).toEqual({
      type: "runAction",
      host: "local",
      run: "cr-0000000000000007",
      action: "cancel",
      agent: "b",
    });
    fireEvent.click(within(claude).getByRole("button", { name: "Open session" }));
    expect(api.posted.at(-1)).toEqual({ type: "select", host: "local", session: 42 });

    const merge = screen.getByRole("region", { name: "Merge and verify" });
    for (const line of [
      "Starts when both agents are done. Nothing reaches main until you approve, and LEMON checks main again right before it writes.",
      "Codex: tests running",
      "Claude Code: attempt 2 of 3",
      "Merge into a scratch tree from main at 9c41e2a",
    ]) {
      expect(within(merge).getByText(sentence(line))).toBeTruthy();
    }
    const steps = within(merge).getAllByRole("listitem");
    expect(steps.at(-1)!.textContent).toBe("Run npm test on the merged tree");

    expect(
      screen.getByText(
        "Approve unlocks when both agents are done, the merge is clean and the merged tests pass.",
      ),
    ).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Approve and apply" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Pause Run" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "runAction", action: "pause" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel Run" }));
    expect(api.posted.at(-1)).toEqual({
      type: "runAction",
      host: "local",
      run: "cr-0000000000000007",
      action: "cancel",
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject Run…" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "runAction", action: "reject" });
  });

  it("run-conflict: the blocked chip, the failed Merge stage, both sides and the three ways out", () => {
    const { api } = show(conflictState());
    expect(screen.getByText("Blocked: conflict")).toBeTruthy();
    expect(stageMarks().slice(0, 3)).toEqual([
      ["Work", "done"],
      ["Merge", "failed"],
      ["Verify", "pending"],
    ]);
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    expect(within(codex).getByText("Done, checks passed")).toBeTruthy();
    expect(within(codex).getByRole("button", { name: "Changes" })).toBeTruthy();
    expect(within(codex).queryByRole("button", { name: "Stop" })).toBeNull();
    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    expect(within(claude).getByText("Done on attempt 2")).toBeTruthy();
    expect(within(claude).getByText("csv.test.ts")).toBeTruthy();

    const merge = screen.getByRole("region", { name: "Merge" });
    expect(within(merge).getByText("1 conflict")).toBeTruthy();
    expect(within(merge).getByText(sentence("3 of 4 files merged cleanly."))).toBeTruthy();
    // The host's range runs over the conflict markers (40–52); the sentence names the two lines
    // each side shows (N3-P2-23).
    expect(
      within(merge).getByText(sentence("Both agents changed src/io/csv.ts, lines 40–41.")),
    ).toBeTruthy();
    expect(within(merge).getByText("Codex, worktree a")).toBeTruthy();
    expect(within(merge).getByText("Claude Code, worktree b")).toBeTruthy();
    expect(merge.textContent).toContain('parseKnownFormats(text, ["yyyy-mm-dd", "dd.mm.yyyy"])');
    expect(
      within(merge).getByText("Verify runs on the merged tree after you choose."),
    ).toBeTruthy();

    const resolve = (name: string) => {
      fireEvent.click(within(merge).getByRole("button", { name }));
      return api.posted.at(-1);
    };
    const base = {
      type: "runResolve",
      host: "local",
      run: "cr-0000000000000007",
      path: "src/io/csv.ts",
    };
    expect(resolve("Use Codex's")).toEqual({ ...base, choice: { agent: "a" } });
    expect(resolve("Use Claude Code's")).toEqual({ ...base, choice: { agent: "b" } });
    expect(resolve("Ask Codex to merge both")).toEqual({
      ...base,
      choice: "agent-merge",
      agent: "a",
    });
    expect(resolve("Open merge editor")).toEqual({ ...base, choice: "editor" });

    expect(screen.getByRole("contentinfo").textContent).toMatch(
      /^Resolve 1 conflict first[.]Then verify runs again on the merged tree[.]Reject Run…/,
    );
    expect(
      (screen.getByRole("button", { name: "Approve and apply" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("run-apply: every stage done, the timeline with local times, the result box and the footer", () => {
    const { api } = show(appliedState());
    expect(screen.getByText("Applied")).toBeTruthy();
    expect(stageMarks().every(([, mark]) => mark === "done")).toBe(true);
    expect(screen.queryByRole("button", { name: "Pause Run" })).toBeNull();
    const timeline = screen.getByRole("region", { name: "Merge, verify, approve, recheck, apply" });
    const rows = within(timeline)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(rows).toEqual([
      `${clock("en", STARTED + 26 * 60_000, true)}Conflict in src/io/csv.ts: you chose Codex's version.`,
      `${clock("en", STARTED + 28 * 60_000, true)}npm test passed 52 of 52 on the merged tree.`,
      `${clock("en", APPLIED_AT - 1_000, true)}Approved by you.`,
      `${clock("en", APPLIED_AT - 1_000, true)}Recheck: main is still at 9c41e2a, the Run's base.`,
      `${clock("en", APPLIED_AT, true)}Applied 4 files to main, once.`,
      `${clock("en", APPLIED_AT + 3_000, true)}Approve pressed again: same result returned, nothing written.`,
    ]);
    expect(within(timeline).getByText("Run #7 is in main")).toBeTruthy();
    expect(
      within(timeline).getByText(sentence("4 files, +65 −13. Worktrees a and b are removed.")),
    ).toBeTruthy();
    fireEvent.click(within(timeline).getByRole("button", { name: "Open Changes" }));
    expect(api.posted.at(-1)).toEqual({
      type: "openTab",
      tab: "changes",
      host: "local",
      workspace: "ws-synthetic",
      scope: { run: "cr-0000000000000007" },
    });
    fireEvent.click(within(timeline).getByRole("button", { name: "Revert Run #7…" }));
    expect(api.posted.at(-1)).toEqual({ type: "command", command: "lemon.revertRun" });
    expect(
      screen.getByText(
        sentence(
          // There is no Approve left to press again (VERDICT-5).
          `Applied once at ${clock("en", APPLIED_AT, true)}.`,
        ),
      ),
    ).toBeTruthy();
    expect(document.querySelector(".rn-footer")!.textContent).not.toMatch(/again/);
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("says how long an agent worked as the session list and its header do, to the second", () => {
    const words = { ...catalog("en"), ...session("en") };
    setCatalog("en", words, {});
    const took = (ms: number, over: object = {}) => {
      const state = verifiedState();
      state.sessions[0] = {
        ...state.sessions[0]!,
        started: STARTED,
        ended: STARTED + ms,
        process: null,
        ...over,
      };
      const view = show(state);
      const line = document.querySelector(".rn-card .rn-now")!.textContent!;
      view.unmount();
      return line;
    };
    const at = clock("en", STARTED);
    // An agent that worked 16 s read `after 1 min` (VERDICT-5, VERDICT-6).
    expect(took(16_000)).toBe(`Ended ${at} after 16s`);
    expect(took(6 * 60_000 + 12_000)).toBe(`Ended ${clock("en", STARTED + 372_000)} after 6m 12s`);
    // Its last check came after it ended: how long it worked is its session's, as in the list.
    expect(took(3_700_000)).toMatch(/ after 1h 1m$/);
    // A session that rests, not ended: until the check of its result.
    expect(took(0, { ended: null })).toMatch(/ after 19m 0s$/);
    const state = verifiedState();
    state.sessions[0] = {
      ...state.sessions[0]!,
      started: STARTED,
      ended: STARTED + 16_000,
      process: null,
    };
    setCatalog("ko", { ...catalog("ko"), ...session("ko") }, {});
    show(state);
    expect(document.querySelector(".rn-card .rn-now")!.textContent).toMatch(/, 16초 걸림$/);
  });

  it("each card header names the model its session reports, and none when nothing is known", () => {
    const state = appliedState();
    state.run.agents = state.run.agents.map((agent) => ({ ...agent, model: null }));
    // Codex reported its model on the session; Claude Code's process carries it.
    state.sessions[0] = { ...state.sessions[0]!, model: "gpt-synthetic-5" };
    state.sessions[1] = {
      ...state.sessions[1]!,
      model: null,
      process: {
        mode: "isolated",
        cwd: "/synthetic/root/worktrees/cr-0000000000000007/b",
        state: "ended",
        turn: null,
        pid: null,
        paused: false,
        tools: { edit: "allow", bash: "ask", web: "ask" },
        model: "claude-synthetic-5",
        started: STARTED + 10_000,
        ended: STARTED + 21 * 60_000,
        exit: 0,
        error: null,
      },
    };
    const { unmount } = show(state);
    const head = (name: string) =>
      screen.getByRole("article", { name }).querySelector(".rn-card-names")!.textContent;
    expect(head("Codex, worktree a")).toBe("Codex gpt-synthetic-5worktree a · lemon/run-7-a");
    expect(head("Claude Code, worktree b")).toBe(
      "Claude Code claude-synthetic-5worktree b · lemon/run-7-b",
    );
    unmount();

    // Nothing reported and nothing asked for: the tool alone.
    const bare = appliedState();
    bare.run.agents = bare.run.agents.map((agent) => ({ ...agent, model: null }));
    show(bare);
    for (const name of ["Codex, worktree a", "Claude Code, worktree b"]) {
      expect(screen.getByRole("article", { name }).querySelector(".rn-model")).toBeNull();
    }
  });

  it("a done agent's card states its worktree check as a fact and drops the Not verified it answers", () => {
    const state = appliedState();
    // The session stored "Not verified" when the agent's turn ended, before LEMON's check ran.
    const unverified = (id: number, session: number, at: number) => ({
      ...state.steps[session]![0]!,
      id,
      session,
      at,
      kind: "next" as const,
      text: "Not verified: no check ran after the last edit",
      provenance: "inference" as const,
      source: "rule:unverified",
      kindBy: "lemon" as const,
    });
    state.steps[41] = [...state.steps[41]!, unverified(11, 41, STARTED + 18 * 60_000)];
    state.steps[42] = [...state.steps[42]!, unverified(12, 42, STARTED + 20 * 60_000)];
    show(state);
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    for (const card of [codex, claude]) {
      expect(within(card).getByText("Done", { exact: false })).toBeTruthy();
      expect(card.textContent).not.toContain("Not verified");
    }
    const lastStep = (card: HTMLElement) =>
      Array.from(card.querySelectorAll(".lm-agent-list li")).at(-1)!.textContent;
    expect(lastStep(codex)).toBe("VERIFYnpm test passed 48 of 48Fact");
    expect(lastStep(claude)).toBe("VERIFYnpm test passed 49 of 49 on attempt 2Fact");

    // While an agent works, its check has not run: the inference stays.
    const running = runningState();
    running.steps[42] = [...running.steps[42]!, unverified(13, 42, STARTED + 11 * 60_000)];
    cleanup();
    show(running);
    expect(
      within(screen.getByRole("article", { name: "Claude Code, worktree b" })).getByText(
        "Not verified: no check ran after the last edit",
      ),
    ).toBeTruthy();
  });

  it("an agent that was asked for the merge keeps the check of its own work", () => {
    // Its first attempt passed 49 of 49; the second one was the merge.
    const state = appliedState();
    state.run.agents[1]!.verify!.attempt = 1;
    show(state);
    const card = () => screen.getByRole("article", { name: "Claude Code, worktree b" });
    expect(within(card()).getByText("Done, checks passed")).toBeTruthy();
    expect(card().textContent).toContain("npm test passed 49 of 49Fact");
    expect(card().textContent).not.toContain("attempt 2");
    cleanup();
    // The record of an older LEMON does not say whose check it was: nothing is said of attempts.
    delete state.run.agents[1]!.verify!.attempt;
    show(state);
    expect(within(card()).getByText("Done, checks passed")).toBeTruthy();
    expect(card().textContent).not.toContain("attempt");
    cleanup();
    // While it merges, that is no second try at its task.
    const merging = runningState();
    merging.run.agents[1] = { ...merging.run.agents[1]!, state: "merging", failure: null };
    show(merging);
    expect(within(card()).getByText("Merging")).toBeTruthy();
    expect(card().textContent).not.toContain("attempt 2 of 3");
  });

  it("Approve opens Changes once: disabled after the first press, also after a reload", () => {
    const { api, unmount, signal } = show(verifiedState());
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(stageMarks()[3]).toEqual(["Approve", "current"]);
    const approve = () =>
      screen.getByRole("button", { name: "Approve and apply" }) as HTMLButtonElement;
    expect(approve().disabled).toBe(false);
    expect(approve().title).toBe("Approve and apply (Alt+A)");
    fireEvent.click(approve());
    fireEvent.click(approve());
    signal({ type: "key", command: "approve" });
    const opened = api.posted.filter((m) => m.type === "openTab");
    expect(opened).toEqual([
      {
        type: "openTab",
        tab: "changes",
        host: "local",
        workspace: "ws-synthetic",
        scope: { run: "cr-0000000000000007" },
      },
    ]);
    expect(approve().disabled).toBe(true);
    expect(
      screen.getByText(
        "The Changes tab shows the Run's files. Applying there writes the checked files once.",
      ),
    ).toBeTruthy();
    // A reload keeps the press: the page state says which Run's Approve was pressed.
    unmount();
    show(verifiedState(), api);
    expect(approve().disabled).toBe(true);
    expect(api.posted.filter((m) => m.type === "openTab")).toHaveLength(1);
  });

  it("an agent card lists its plan and steps with the timeline's step components, in the order of run-running-*.png", () => {
    const state = runningState();
    // A LEMON inference on Claude Code's card: its badge names the rule, as on the timeline.
    state.steps[42] = [
      ...state.steps[42]!,
      {
        ...state.steps[42]![0]!,
        id: 9,
        kind: "next",
        text: "Not verified: no check ran after the last edit",
        provenance: "inference",
        source: "rule:unverified",
        kindBy: "lemon",
      },
    ];
    show(state);
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    const rows = (card: HTMLElement) =>
      Array.from(card.querySelectorAll<HTMLElement>(".lm-agent-steps .lm-agent-list li")).map(
        (row) => [row.dataset.kind, row.dataset.provenance],
      );
    expect(rows(codex)).toEqual([
      ["plan", "claim"],
      ["decision", "claim"],
      ["verify", "fact"],
    ]);
    expect(rows(claude)).toEqual([
      ["cause", "claim"],
      ["next", "inference"],
    ]);
    // The claim badge takes the agent's tool color; the inference names its rule.
    // A claim badge is gray with the dashed outline, whichever tool made it.
    expect(codex.querySelector(".lm-prov-claim")).not.toBeNull();
    expect(codex.querySelector('[class*="lm-tool-"]')).toBeNull();
    expect(claude.querySelector(".lm-prov-inference")!.getAttribute("title")).toBe(
      "LEMON concluded this from facts. Rule: the turn ended with edits and no check after the newest edit",
    );
    // Plan with its bar, then Now, then a failed attempt's banner, then the steps.
    const order = (card: HTMLElement, selectors: string[]) =>
      selectors
        .map((selector) => card.querySelector(selector)!)
        .every(
          (element, index, all) =>
            index === 0 ||
            Boolean(
              all[index - 1]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
        );
    expect(within(codex).getByRole("progressbar")).toBeTruthy();
    expect(order(codex, [".lm-agent-plan", ".rn-now", ".lm-agent-list"])).toBe(true);
    expect(order(claude, [".lm-agent-plan", ".rn-now", ".rn-banner", ".lm-agent-list"])).toBe(true);
    cleanup();

    // An agent that has reported nothing yet says so.
    const quiet = runningState();
    quiet.steps = {};
    show(quiet);
    expect(
      within(screen.getByRole("article", { name: "Codex, worktree a" })).getByText("No steps yet."),
    ).toBeTruthy();
  });

  it("the Approve key works while Approve is available", () => {
    const { api, signal } = show(verifiedState());
    signal({ type: "key", command: "approve" });
    expect(api.posted.filter((m) => m.type === "openTab")).toHaveLength(1);
  });

  it("a stale Run says what moved, writes nothing and offers Recheck", () => {
    const { api } = show(staleState());
    expect(screen.getByText("Base moved")).toBeTruthy();
    expect(stageMarks()[4]).toEqual(["Recheck base", "failed"]);
    expect(
      screen.getByText(
        "main moved since this Run started: README.md, src/io/csv.ts. Nothing was written.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve and apply" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recheck" }));
    expect(api.posted.at(-1)).toEqual({
      type: "runAction",
      host: "local",
      run: "cr-0000000000000007",
      action: "recheck",
    });
  });

  it("a failed merged check shows its output and asks an agent to fix", () => {
    const state = verifiedState({
      state: "blocked",
      block: "verifyFailed",
      stage: "verify",
      verification: {
        passed: false,
        command: "npm test",
        exitCode: 1,
        testsPassed: null,
        testsFailed: null,
        output: "1 failing: parses 31.12.2025",
        at: STARTED,
      },
    });
    const { api } = show(state);
    expect(screen.getByText("Blocked: check failed")).toBeTruthy();
    expect(screen.getByText("1 failing: parses 31.12.2025")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ask Codex to fix" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "runAction", action: "retry", agent: "a" });
    expect(
      screen.getByText(
        "The merged tree failed its check. Ask an agent to fix it, or reject the Run.",
      ),
    ).toBeTruthy();
  });

  it("a merge git failed says so and offers Retry on the done agents", () => {
    const state = verifiedState({ state: "blocked", block: "mergeConflict", verification: null });
    state.run.merge = { ...state.run.merge, state: "pending", commit: null, error: "merge" };
    const { api, unmount } = show(state);
    expect(
      screen.getByText("git could not merge the branches. Retry an agent or reject the Run."),
    ).toBeTruthy();
    // No conflict to resolve, and nothing said to be merged.
    expect(screen.queryByText(/0 conflicts/)).toBeNull();
    expect(screen.queryByText(/merged cleanly/)).toBeNull();
    expect(
      screen.getByText(
        "Approve unlocks when both agents are done, the merge is clean and the merged tests pass.",
      ),
    ).toBeTruthy();
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    expect(within(codex).queryByRole("button", { name: "Changes" })).toBeNull();
    fireEvent.click(within(codex).getByRole("button", { name: "Retry" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "runAction", action: "retry", agent: "a" });
    unmount();

    // A merge without an error leaves the card as it was.
    show(verifiedState());
    const card = screen.getByRole("article", { name: "Codex, worktree a" });
    expect(within(card).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Changes" })).toBeTruthy();
  });

  it("a rechecked Run's agents wait for their worktrees as Starting", () => {
    const state = runningState();
    state.run.agents = state.run.agents.map((agent) => ({
      ...agent,
      state: "queued",
      attempt: 1,
      attempts: 1,
      session: null,
      result: null,
      verify: null,
      failure: null,
    }));
    state.sessions = [];
    state.steps = {};
    show(state);
    for (const name of ["Codex, worktree a", "Claude Code, worktree b"]) {
      const card = screen.getByRole("article", { name });
      expect(within(card).getAllByText("Starting").length).toBeGreaterThan(0);
      expect(within(card).getByRole("button", { name: "Stop" })).toBeTruthy();
    }
  });

  it("each agent card mounts RunTokens: the reported cost, an estimate from the price table, nothing before a report", () => {
    const state = runningState();
    // Codex reported its cost; Claude Code reported tokens on an API key without a cost.
    state.sessions[1] = {
      ...state.sessions[1]!,
      usage: {
        ...state.sessions[0]!.usage!,
        input: 20_000,
        cacheRead: 0,
        output: 4_000,
        costUsd: null,
        models: [
          {
            model: "synthetic-claude-model",
            input: 20_000,
            output: 4_000,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            costUsd: null,
          },
        ],
      },
    };
    const priced = {
      ...state,
      prices: {
        date: "2026-12-01",
        source: "synthetic",
        models: { "synthetic-claude": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 } },
      },
    };
    show(priced);
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    expect(within(codex).getByText("Tokens 31.2k in, 6.1k out · API key: $0.42")).toBeTruthy();
    // 20k input at $10 and 4k output at $50 per million tokens: $0.20 + $0.20.
    const line = within(claude).getByText("Tokens 20k in, 4k out · API key: $0.40");
    expect(line.getAttribute("title")).toContain("2026-12-01");
    cleanup();

    // Before the agent reported tokens, RunTokens draws its empty form: no line at all.
    const empty = runningState();
    empty.sessions = empty.sessions.map((s) => ({ ...s, usage: null }));
    show(empty);
    for (const name of ["Codex, worktree a", "Claude Code, worktree b"]) {
      const card = screen.getByRole("article", { name });
      expect(card.querySelector(".lm-usage-run")).toBeNull();
      expect(within(card).queryByText(/^Tokens /)).toBeNull();
    }
  });

  it("Korean: the catalog's particle forms follow the word before them", () => {
    setCatalog("ko", { ...catalog("ko"), ...usage("ko"), ...steps("ko") });
    show(staleState());
    expect(
      screen.getByText(
        "이 격리 실행이 시작된 뒤 main이 바뀌었습니다: README.md, src/io/csv.ts. 아무것도 쓰지 않았습니다.",
      ),
    ).toBeTruthy();
    cleanup();
    show(appliedState());
    expect(screen.getByText("격리 실행 #7이 main에 들어갔습니다")).toBeTruthy();
    expect(screen.getByText(sentence("파일 4개를 main에 한 번 적용했습니다."))).toBeTruthy();
    expect(
      screen.getByText("다시 확인: main은 여전히 격리 실행의 기준인 9c41e2a에 있습니다."),
    ).toBeTruthy();
  });
});

describe("G8-PAGEPOL-1 the Run tab", () => {
  it("P1-11: the header, the plan and the recheck line name the branch's own commit, not LEMON's snapshot", () => {
    // base.head is the branch tip; base.commit is the snapshot commit LEMON made of the folder.
    const base = {
      head: "b9e65dfffb80b86509a06a955716e8592425e459",
      commit: "60b5512000000000000000000000000000000000",
      dirty: true,
      digest: "d".repeat(64),
      branch: "main",
    };
    const running = runningState();
    show({ ...running, run: { ...running.run, base } });
    expect(screen.getByText(/base main at b9e65df · task:/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("60b5512");
    expect(screen.getByText("Merge into a scratch tree from main at b9e65df")).toBeTruthy();
    cleanup();
    const applied = appliedState();
    show({ ...applied, run: { ...applied.run, base } });
    // The host writes its recheck sentence from the same base.head (host/src/coderun/apply.rs).
    expect(screen.getByText(/base main at b9e65df · task:/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("60b5512");
  });

  it("P1-12: the stages are numbered circles on a line: the current one bold, finished ones checked, a failed one marked", () => {
    show(runningState());
    const items = screen.getAllByRole("listitem").filter((li) => li.classList.contains("rn-stage"));
    expect(items).toHaveLength(6);
    // No radio-like circles, and every pending or current stage shows its number.
    expect(document.querySelector(".codicon-circle-large-filled")).toBeNull();
    expect(document.querySelector(".rn-stages .codicon-circle-large-outline")).toBeNull();
    const dots = items.map((li) => li.querySelector(".rn-stage-dot")!.textContent);
    expect(dots).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(items[0]!.dataset.mark).toBe("current");
    cleanup();

    show(appliedState());
    const done = screen.getAllByRole("listitem").filter((li) => li.classList.contains("rn-stage"));
    for (const li of done) {
      expect(li.querySelector(".rn-stage-dot .codicon-check")).toBeTruthy();
      expect(li.querySelector(".rn-stage-dot")!.textContent).toBe("");
    }
    cleanup();

    show(conflictState());
    const marks = screen
      .getAllByRole("listitem")
      .filter((li) => li.classList.contains("rn-stage"))
      .map((li) => [li.dataset.mark, li.querySelector(".rn-stage-dot")!.innerHTML]);
    const failed = marks.find(([mark]) => mark === "failed");
    expect(failed?.[1]).toContain("codicon-close");
    expect(marks.find(([mark]) => mark === "done")?.[1]).toContain("codicon-check");
  });

  it("P1-12: the stylesheet draws a connector between stages and the current one bold", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/runs/runs.css"), "utf8");
    expect(css).toContain(".rn-stage:not(:last-child)::after");
    expect(/[.]rn-stage-current [{][^}]*font-weight: 600/.test(css)).toBe(true);
    expect(/[.]rn-stage-dot [{][^}]*border-radius: 50%/.test(css)).toBe(true);
  });

  it("P2-14: a disabled button is dashed and unfilled, like Revert's and Changes'", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/runs/runs.css"), "utf8");
    const rule = /[.]rn-btn:disabled [{]([^}]*)[}]/.exec(css)![1]!;
    expect(rule).toContain("background: transparent");
    expect(rule).toContain("1px dashed");
    expect(rule).not.toContain("opacity");
  });

  it("P2-14: a step that only repeats its kind (DONE Done.) is left out of the card", () => {
    const running = runningState();
    const echo = {
      ...running.steps[41]![0]!,
      id: 90,
      kind: "done" as const,
      text: "Done.",
      provenance: "claim" as const,
    };
    const spoken = { ...echo, id: 91, text: "Done: both formats parse" };
    show({ ...running, steps: { ...running.steps, 41: [...running.steps[41]!, echo, spoken] } });
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    expect(within(codex).queryByText("Done.")).toBeNull();
    expect(within(codex).getByText("Done: both formats parse")).toBeTruthy();
  });
});

describe("G8-PAGEPOL-3 the Run tab", () => {
  const css = () => readFileSync(join(process.cwd(), "extension/webview/runs/runs.css"), "utf8");
  const verifyLine = (card: HTMLElement) =>
    [...card.querySelectorAll<HTMLElement>(".lm-agent-list li")]
      .filter((li) => li.dataset.kind === "verify")
      .at(-1)!;

  it("N-P1-1: a passed VERIFY is green with $(pass), never the error red of its kind", () => {
    show(appliedState());
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    const line = verifyLine(codex);
    expect(line.dataset.outcome).toBe("passed");
    expect(line.querySelector(".lm-step-text .codicon-pass")).toBeTruthy();
    expect(line.querySelector(".codicon-error")).toBeNull();
    // The stylesheet colors by outcome; no rule gives every VERIFY the error color.
    expect(css()).not.toMatch(/\[data-kind="verify"\][^{]*[{][^}]*--rn-err/);
    expect(css()).toMatch(/\[data-outcome="passed"\] \.lm-step-mark [{][^}]*--rn-ok/);
    expect(css()).toMatch(/\[data-outcome="failed"\] \.lm-step-kind [{][^}]*--rn-err/);
  });

  it("N-P1-1: a VERIFY the host says failed is red with $(error)", () => {
    const state = runningState();
    // The newest step of the card: it lists the newest three by their time.
    const failed = {
      ...state.steps[41]!.at(-1)!,
      id: 95,
      kind: "verify" as const,
      text: "npm test failed",
      textCode: { code: "steps.fact.failed", args: {}, text: "npm test failed" },
      provenance: "fact" as const,
    };
    show({ ...state, steps: { ...state.steps, 41: [...state.steps[41]!, failed] } });
    const line = verifyLine(screen.getByRole("article", { name: "Codex, worktree a" }));
    expect(line.dataset.outcome).toBe("failed");
    expect(line.querySelector(".lm-step-text .codicon-error")).toBeTruthy();
    expect(css()).toMatch(/\[data-outcome="failed"\] \.lm-step-mark [{][^}]*--rn-err/);
  });

  it("N-P2-27: a card's C and X carry the tool's color, as the session list's marks do", () => {
    show(runningState());
    const codex = screen.getByRole("article", { name: "Codex, worktree a" });
    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    expect(codex.querySelector(".rn-tool-icon")!.className).toContain("mark actor-codex");
    expect(claude.querySelector(".rn-tool-icon")!.className).toContain("mark actor-claude-code");
    expect(/[.]rn-tool-icon[.]mark [{][^}]*var\(--actor/.test(css())).toBe(true);
  });

  it("N-P2-27: the letters of a conflict's two sides carry the tool's color too", () => {
    show(conflictState());
    const marks = [...document.querySelectorAll(".rn-side .rn-tool-icon")].map(
      (el) => el.className,
    );
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every((name) => /mark actor-(codex|claude-code)/.test(name))).toBe(true);
  });

  it("N-P2-28: the count in a box title is a sentence, not capitals", () => {
    show(conflictState());
    const count = document.querySelector(".rn-box-title .rn-box-count")!;
    expect(count.textContent).toBe("1 conflict");
    expect(/[.]rn-box-title [.]rn-box-count [{][^}]*text-transform: none/.test(css())).toBe(true);
  });

  it("run-narrow: the page's own scroll region is marked, so a box cut at its fold is not a clipped text", () => {
    show(runningState());
    // The body scrolls inside the page (a narrow tab shows the box below the fold under the
    // footer); the audit leaves text inside a [data-scroll] region to scroll.
    const main = document.querySelector("main.rn-main")!;
    expect(main.hasAttribute("data-scroll")).toBe(true);
    expect(/[.]rn-main [{][^}]*overflow: auto/.test(css())).toBe(true);
    // The box text itself wraps: no rule keeps a box paragraph on one line.
    expect(/[.]rn-box p [{][^}]*white-space: nowrap/.test(css())).toBe(false);
  });

  it("N-P2-14: a Korean card does not read `완료 Done.`", () => {
    setCatalog("ko", { ...catalog("ko"), ...usage("ko"), ...steps("ko") }, { approve: "Alt+A" });
    const state = appliedState();
    const echo = {
      ...state.steps[41]![0]!,
      id: 96,
      kind: "done" as const,
      text: "Done.",
      textCode: null,
      provenance: "claim" as const,
    };
    render(
      <RunPage
        state={{ ...state, steps: { ...state.steps, 41: [...state.steps[41]!, echo] } }}
        api={pageApi()}
        language="ko"
        subscribe={() => () => undefined}
      />,
    );
    expect(document.body.textContent).not.toContain("Done.");
  });

  it("N-P2-5: the primary button is marked primary and no page rule sets a resting border color", () => {
    show(verifiedState());
    const approve = screen.getByRole("button", { name: /Approve and apply/ });
    expect(approve.classList.contains("primary")).toBe(true);
    for (const name of ["Open session"]) {
      for (const button of screen.queryAllByRole("button", { name })) {
        expect(button.classList.contains("primary")).toBe(false);
      }
    }
    const buttons = css().match(/[.]rn-btn[^{]*[{][^}]*[}]/g) ?? [];
    const resting = buttons.filter((rule) => !/:(disabled|focus|hover)/.test(rule));
    for (const rule of resting) expect(rule).not.toMatch(/focusBorder/);
    expect(/[.]rn-btn [{][^}]*border:/.test(css())).toBe(false);
  });
});

describe("G8-PAGEPOL-4 the Run tab", () => {
  const css = () => readFileSync(join(process.cwd(), "extension/webview/runs/runs.css"), "utf8");
  const rule = (selector: string) => {
    const at = css().indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css().slice(at, css().indexOf("}", at));
  };
  const narrow = () => css().slice(css().indexOf("@media (max-width: 760px)"));
  const conflictOf = (state: RunState) => state.run.merge!.conflicts[0]!;

  it("N5-P2-22: a one-file conflict names the file", () => {
    const state = conflictState();
    state.run.merge.files = 1;
    state.run.merge.merged = [];
    conflictOf(state).path = "README.md";
    for (const agent of state.run.agents) {
      agent.result!.changes = [{ ...agent.result!.changes[0]!, path: "README.md" }];
    }
    show(state);
    expect(screen.getByText("README.md could not be merged cleanly.")).toBeTruthy();
  });

  it("N5-P2-23: the header drops the final sentence period", () => {
    const state = runningState();
    state.run.title = "Fix receipt totals.";
    show(state);
    expect(screen.getByRole("heading", { name: "Run #7: Fix receipt totals" })).toBeTruthy();
  });

  it("N5-P2-19: the plan bar uses a neutral track and a zero-width fill before work starts", () => {
    const state = runningState();
    state.sessions[0]!.plan = state.sessions[0]!.plan.map((item) => ({
      ...item,
      status: "pending",
    }));
    show(state);
    const card = screen.getByRole("article", { name: "Codex, worktree a" });
    expect(card.querySelector<HTMLElement>(".lm-plan-bar-fill")?.style.width).toBe("0%");
    expect(rule(".rn-card .lm-plan-bar")).toContain("--vscode-foreground");
    expect(rule(".rn-card .lm-plan-bar")).not.toContain("--vscode-progressBar-background");
  });

  it("N5-P2-23: the check icon belongs to the value column", () => {
    show(appliedState());
    const verify = document.querySelector(".rn-card .lm-agent-list li[data-outcome=passed]")!;
    expect(verify.querySelector(".lm-step-text .lm-step-mark.codicon-pass")).toBeTruthy();
    expect(verify.querySelector(".lm-step-kind .lm-step-mark")).toBeNull();
  });

  it("N3-P1-7: the header's, each card's and the footer's buttons are one group each", () => {
    show(runningState());
    const head = document.querySelector<HTMLElement>(".rn-head-actions")!;
    expect(within(head).getByRole("button", { name: "Pause Run" })).toBeTruthy();
    expect(within(head).getByRole("button", { name: "Cancel Run" })).toBeTruthy();
    const claude = screen.getByRole("article", { name: "Claude Code, worktree b" });
    const actions = claude.querySelector<HTMLElement>(".rn-card-actions")!;
    expect(within(actions).getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(within(actions).getByRole("button", { name: "Open session" })).toBeTruthy();
    const footer = document.querySelector<HTMLElement>(".rn-footer-actions")!;
    expect(within(footer).getByRole("button", { name: /Approve and apply/ })).toBeTruthy();
  });

  it("N3-P1-7: a button and a stage keep their words on one line; a narrow tab moves whole groups", () => {
    expect(rule(".rn-btn")).toMatch(/white-space: nowrap;/);
    expect(rule(".rn-stage")).toMatch(/white-space: nowrap;/);
    expect(rule(".rn-head-actions,\n.rn-card-actions,\n.rn-footer-actions")).toMatch(
      /flex-wrap: wrap;/,
    );
    expect(narrow()).toMatch(
      /[.]rn-head-actions,\s*[.]rn-footer-actions [{][^}]*flex-basis: 100%;/,
    );
    expect(narrow()).toMatch(/[.]rn-title-row,\s*[.]rn-footer [{][^}]*flex-wrap: wrap;/);
    // Six stages in two rows of three: none is left alone on a second line.
    const stages = css().slice(css().indexOf("@media (max-width: 860px)"));
    expect(stages).toMatch(
      /[.]rn-stages [{][^}]*grid-template-columns: repeat[(]3, max-content[)];/,
    );
  });

  it("N3-P1-8: every Run button has a whole 1 px solid border, which High Contrast draws in one tone", () => {
    expect(rule(".rn-btn")).toMatch(/border-width: 1px;/);
    expect(rule(".rn-btn")).toMatch(/border-style: solid;/);
    expect(rule(".rn-btn.link")).toMatch(/border-color: transparent;/);
    expect(css()).not.toMatch(/[.]rn-btn[.]outline/);
    show(conflictState());
    const merge = screen.getByRole("region", { name: "Merge" });
    const ask = within(merge).getByRole("button", { name: "Ask Codex to merge both" });
    expect([...ask.classList]).toEqual(["rn-btn", "secondary"]);
  });

  it("N3-P2-23: the conflict's sentence names the lines its sides show, not the markers' range", () => {
    const state = conflictState();
    const { unmount } = show(state);
    expect(
      screen.getByText(sentence("Both agents changed src/io/csv.ts, lines 40–41.")),
    ).toBeTruthy();
    unmount();
    const one = conflictState();
    const conflict = conflictOf(one);
    conflict.lines = [3, 7];
    conflict.sides = conflict.sides!.map((side) => ({ ...side, lines: side.lines.slice(0, 1) }));
    show(one);
    const merge = screen.getByRole("region", { name: "Merge" });
    expect(
      within(merge).getByText(sentence("Both agents changed src/io/csv.ts, line 3.")),
    ).toBeTruthy();
    const numbers = [...merge.querySelectorAll(".rn-side")].map((side) =>
      [...side.querySelectorAll(".rn-line-number")].map((n) => n.textContent),
    );
    expect(numbers).toEqual([["3"], ["3"]]);
    // A conflict with no side to show keeps the host's range.
    const bare = conflictState();
    conflictOf(bare).sides = [];
    cleanup();
    show(bare);
    expect(
      screen.getByText(sentence("Both agents changed src/io/csv.ts, lines 40–52.")),
    ).toBeTruthy();
  });

  it("N3-P2-23 Korean: one line reads as one line", () => {
    const one = conflictState();
    const conflict = conflictOf(one);
    conflict.lines = [3, 7];
    conflict.sides = conflict.sides!.map((side) => ({ ...side, lines: side.lines.slice(0, 1) }));
    setCatalog("ko", { ...catalog("ko"), ...usage("ko"), ...steps("ko") });
    show(one);
    expect(
      screen.getByText(sentence("두 에이전트가 모두 src/io/csv.ts의 3번 줄을 바꿨습니다.")),
    ).toBeTruthy();
  });

  it("N-P2-16: the New Run form's select takes its look from the one rule of webview.css", () => {
    expect(css()).not.toMatch(/[.]rn-form select/);
    const shared = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");
    expect(shared).toMatch(/body select:not\(\[multiple\]\) [{][^}]*appearance: none;/);
  });
});

describe("G8-RUNFIX-1 the Run tab", () => {
  const css = () => readFileSync(join(process.cwd(), "extension/webview/runs/runs.css"), "utf8");
  const rule = (selector: string) => {
    const at = css().indexOf(`\n${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css().slice(at, css().indexOf("}", at));
  };
  const card = (name = "Codex, worktree a") => screen.getByRole("article", { name });
  const nowOf = (el: HTMLElement) => el.querySelector<HTMLElement>(".rn-now")!;

  /** Both agents are done and the Run has no command to verify with (B05-1). */
  const waitingForVerify = (change: Partial<RunState["run"]> = {}): RunState => {
    const state = verifiedState({
      state: "blocked",
      stage: "work",
      block: "needsVerify",
      verify: null,
      verification: null,
      ...change,
    });
    state.run.merge = { ...state.run.merge, state: "pending", commit: null, files: 0, changes: [] };
    state.run.agents = state.run.agents.map((agent) => ({ ...agent, attempt: 1, verify: null }));
    state.events = [];
    return state;
  };

  it("B05-1: a Run without a verify command says so and takes one", () => {
    const { api } = show(waitingForVerify());
    expect(screen.getByText("Needs a verify command")).toBeTruthy();
    expect(stageMarks()[0]).toEqual(["Work", "current"]);
    const box = screen.getByRole("region", { name: "Merge and verify" });
    expect(
      within(box).getByText("No verify command: set one to let LEMON test the result."),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/conflicts only|checks passed/);
    expect(within(card()).getByText("Done, not checked")).toBeTruthy();
    expect(card().querySelector(".rn-chip .codicon-pass")).toBeNull();
    expect(
      screen.getByText(
        "Approve unlocks once a verify command is set and passes on the merged tree.",
      ),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Approve and apply" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    const field = within(box).getByLabelText("Verify command") as HTMLInputElement;
    const set = within(box).getByRole("button", {
      name: "Set verify command",
    }) as HTMLButtonElement;
    expect(field.value).toBe("");
    expect(field.placeholder).toBe("For example: npm test");
    expect(set.disabled).toBe(true);
    fireEvent.change(field, { target: { value: "  npm test  " } });
    fireEvent.click(set);
    expect(api.posted.at(-1)).toEqual({
      type: "runAction",
      host: "local",
      run: "cr-0000000000000007",
      action: "setVerify",
      verify: "npm test",
    });
  });

  it("B05-1: the command can be set while the agents work, and not over a dead link", () => {
    const state = runningState();
    state.run.verify = null;
    show(state);
    expect(screen.getByRole("button", { name: "Set verify command" })).toBeTruthy();
    expect(
      screen.getByText(
        "Approve unlocks once a verify command is set and passes on the merged tree.",
      ),
    ).toBeTruthy();
    cleanup();
    show({ ...waitingForVerify(), linkDown: true });
    expect((screen.getByLabelText("Verify command") as HTMLInputElement).disabled).toBe(true);
    cleanup();
    show(waitingForVerify({ state: "cancelled", block: null }));
    expect(screen.queryByRole("button", { name: "Set verify command" })).toBeNull();
  });

  it("B05-1 Korean: the chip and the sentence", () => {
    setCatalog("ko", { ...catalog("ko"), ...usage("ko"), ...steps("ko") });
    show(waitingForVerify());
    expect(screen.getByText("검증 명령 필요")).toBeTruthy();
    expect(
      screen.getByText("검증 명령이 없습니다. LEMON이 결과를 테스트하도록 정하세요."),
    ).toBeTruthy();
  });

  it("N1: a conflict shows every place, numbers its lines and says what one choice settles", () => {
    const state = conflictState();
    const conflict = state.run.merge.conflicts[0]!;
    const side = (agent: string, lines: string[], more = 0) => ({ agent, lines, more });
    // Marker lines 3 to 7 and 20 to 26: the second place starts four lines lower in the file with
    // markers than in either version.
    conflict.places = [
      { lines: [3, 7], sides: [side("a", ["one a"]), side("b", ["one b"])] },
      { lines: [20, 26], sides: [side("a", ["two a", "three a"]), side("b", ["two b"], 1)] },
    ];
    show(state);
    const merge = screen.getByRole("region", { name: "Merge" });
    expect(
      within(merge).getByText(
        sentence(
          "Both agents changed src/io/csv.ts in 2 places. The version you use settles all of them.",
        ),
      ),
    ).toBeTruthy();
    const sides = [...merge.querySelectorAll(".rn-side")];
    expect(sides.map((el) => el.querySelectorAll(".rn-place").length)).toEqual([2, 2]);
    expect(
      sides.map((el) => [...el.querySelectorAll(".rn-line-number")].map((n) => n.textContent)),
    ).toEqual([
      ["3", "16", "17"],
      ["3", "16"],
    ]);
    expect(within(merge).getAllByText("Place 2 of 2")).toHaveLength(2);
    expect(within(merge).getByText("1 more line")).toBeTruthy();
  });

  it("G8-APPLYFIX-1: a conflict of kinds says so and names the kind of each side", () => {
    const state = conflictState();
    const conflict = state.run.merge.conflicts[0]!;
    const sides = (a: FileKind, b: FileKind) => [
      { agent: "a", kind: a, lines: [] },
      { agent: "b", kind: b, lines: [] },
    ];
    const merge = () => screen.getByRole("region", { name: "Merge" });
    conflict.places = [];
    conflict.sides = sides("file", "program");
    show(state);
    expect(
      within(merge()).getByText(
        "The agents' versions of src/io/csv.ts do not fit together: they are not the same kind of file.",
      ),
    ).toBeTruthy();
    expect(within(merge()).getByText("a file that cannot be run")).toBeTruthy();
    expect(within(merge()).getByText("a file that can be run")).toBeTruthy();
    cleanup();
    conflict.sides = sides("file", "link");
    show(state);
    expect(within(merge()).getByText("a file")).toBeTruthy();
    expect(within(merge()).getByText("a link")).toBeTruthy();
    cleanup();
    conflict.sides = sides("link", "link");
    show(state);
    expect(
      within(merge()).getByText(
        "The agents' versions of the link src/io/csv.ts lead to different files.",
      ),
    ).toBeTruthy();
    expect(within(merge()).queryByText("a link")).toBeNull();
  });

  it("G8-APPLYFIX-1: a link in a conflict says where it leads", () => {
    const state = conflictState();
    const conflict = state.run.merge.conflicts[0]!;
    const heads = () =>
      [...document.querySelectorAll(".rn-side-head .rn-muted")].map((el) => el.textContent);
    conflict.places = [];
    conflict.sides = [
      { agent: "a", kind: "link", target: "../shared/csv.ts", lines: [] },
      { agent: "b", kind: "link", target: "csv.old.ts", lines: [] },
    ];
    show(state);
    expect(heads()).toEqual(["a link to ../shared/csv.ts", "a link to csv.old.ts"]);
    cleanup();
    conflict.sides[0] = { agent: "a", kind: "file", lines: [] };
    show(state);
    expect(heads()).toEqual(["a file", "a link to csv.old.ts"]);
    cleanup();
    // A host that does not say it yet.
    delete conflict.sides[1]!.target;
    show(state);
    expect(heads()).toEqual(["a file", "a link"]);
  });

  it("G8-APPLYFIX-1: a conflict without a line to edit has no merge editor, here and on desktop", () => {
    const state = conflictState();
    const conflict = state.run.merge.conflicts[0]!;
    const buttons = () =>
      within(screen.getByRole("region", { name: "Merge" }))
        .getAllByRole("button")
        .map((el) => el.textContent)
        .sort();
    const all = ["Ask Codex to merge both", "Use Claude Code's", "Use Codex's"];
    show(state);
    expect(buttons()).toEqual(["Open merge editor", ...all].sort());
    cleanup();
    const kinds: [FileKind | null, FileKind | null][] = [
      ["file", "program"],
      ["file", "link"],
      ["link", "link"],
      [null, "file"],
      ["file", "file"],
    ];
    for (const host of ["local", "desktop"]) {
      for (const [a, b] of kinds) {
        conflict.places = [];
        conflict.sides = [
          { agent: "a", kind: a, lines: [] },
          { agent: "b", kind: b, lines: [] },
        ];
        show({ ...state, host });
        expect(buttons(), `${a} and ${b} on ${host}`).toEqual(all);
        expect(screen.getByText("Verify runs on the merged tree after you choose.")).toBeTruthy();
        cleanup();
      }
    }
  });

  it("G8-APPLYFIX-1: a card says what a file without a changed line became", () => {
    const state = verifiedState();
    state.run.agents[0]!.result!.changes = [
      { path: "tool.sh", status: "modified", added: 0, removed: 0, kind: "program", was: "file" },
      { path: "conf", status: "modified", added: 1, removed: 1, kind: "link", was: "file" },
      { path: "a.txt", status: "added", added: 0, removed: 0, kind: "file" },
    ];
    show(state);
    expect(document.querySelector(".rn-files")!.textContent).toBe(
      "tool.sh can now be run · conf +1 −1 now a link · a.txt +0",
    );
  });

  it("G8-APPLYFIX-1: an apply that stopped is no step forward, and no line says nothing was written", () => {
    const stopped = {
      code: "run.notice.applyStoppedHalf",
      args: { path: "docs/a.md", files: "docs/a.md" },
      text: "",
    };
    const state = staleState();
    state.run.notice = stopped;
    state.run.stalePaths = ["docs/a.md"];
    state.events = [...state.events, { at: STARTED, text: stopped }];
    show(state);
    const last = document.querySelector(".rn-timeline li:last-child")!;
    expect(last.textContent).toContain("could not put everything back");
    expect(last.querySelector(".codicon")!.className).toBe("codicon codicon-warning");
    const footer = document.querySelector("footer")!;
    expect(footer.textContent).toContain("main moved since this Run started: docs/a.md.");
    expect(footer.textContent).toContain("These files hold the Run's version: docs/a.md.");
    expect(footer.textContent).not.toContain("Nothing was written");
    expect(within(footer).getByRole("button", { name: "Recheck" })).toBeTruthy();
  });

  it("N1: three agents in a conflict are named, never `both agents`", () => {
    const state = conflictState();
    const third = {
      ...state.run.agents[1]!,
      id: "cr-0000000000000007-c",
      letter: "c",
      session: null,
    };
    state.run.agents = [...state.run.agents, third];
    const conflict = state.run.merge.conflicts[0]!;
    conflict.agents = ["a", "b", "c"];
    conflict.sides = [
      { agent: "b", agents: ["a", "b"], lines: ["ours"] },
      { agent: "c", lines: ["theirs"] },
    ];
    conflict.places = [{ lines: [3, 7], sides: conflict.sides }];
    const { api } = show(state);
    const merge = screen.getByRole("region", { name: "Merge" });
    expect(merge.textContent).not.toContain("Both agents");
    expect(
      within(merge).getByText(
        sentence("Codex, Claude Code b and Claude Code c changed src/io/csv.ts, line 3."),
      ),
    ).toBeTruthy();
    fireEvent.click(within(merge).getByRole("button", { name: "Use Codex and Claude Code b's" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "runResolve", choice: { agent: "b" } });
    expect(
      within(merge).getByRole("button", { name: "Ask Codex to merge all versions" }),
    ).toBeTruthy();
  });

  it("S2: the merge editor of a desktop Run is off, with the reason", () => {
    show({ ...conflictState(), host: "desktop" });
    const editor = screen.getByRole("button", { name: "Open merge editor" }) as HTMLButtonElement;
    expect(editor.disabled).toBe(true);
    expect(screen.getByText(/The file is on desktop: open the merge editor there/)).toBeTruthy();
    cleanup();
    const { api } = show(conflictState());
    fireEvent.click(screen.getByRole("button", { name: "Open merge editor" }));
    expect(api.posted.at(-1)).toMatchObject({ type: "runResolve", choice: "editor" });
  });

  it("says in the header that desktop's history of the Run lacks an event (section 15.5)", () => {
    const remote = (language: "en" | "ko") =>
      JSON.parse(
        readFileSync(join(process.cwd(), `extension/webview/l10n/remote.${language}.json`), "utf8"),
      ) as Record<string, string>;
    setCatalog("en", { ...catalog("en"), ...usage("en"), ...steps("en"), ...remote("en") });
    show({ ...runningState(), host: "desktop", incomplete: true });
    expect(screen.getByText("Run history on desktop is incomplete.")).toBeTruthy();
    cleanup();
    show({ ...runningState(), host: "desktop" });
    expect(screen.queryByText("Run history on desktop is incomplete.")).toBeNull();
    cleanup();
    setCatalog("ko", { ...catalog("ko"), ...usage("ko"), ...steps("ko"), ...remote("ko") });
    show({ ...runningState(), host: "desktop", incomplete: true });
    expect(screen.getByText("데스크톱의 격리 실행 기록이 완전하지 않습니다.")).toBeTruthy();
  });

  it("N1: after Approve the page leads back to a closed Changes tab", () => {
    const { api } = show(verifiedState());
    expect(screen.queryByRole("button", { name: "Open Changes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve and apply" }));
    const opened = api.posted.at(-1);
    fireEvent.click(screen.getByRole("button", { name: "Open Changes" }));
    expect(api.posted.filter((m) => m.type === "openTab")).toEqual([opened, opened]);
  });

  it("P2-15: a card's mark takes the agent's color, never a status color, and its edge none", () => {
    show(runningState());
    expect(card().className).toContain("actor-codex");
    expect(card("Claude Code, worktree b").className).toContain("actor-claude-code");
    expect(rule(".rn-card,\n.rn-box")).toMatch(/border: 1px solid var\(--rn-border\)/);
    expect(rule(".rn-card")).not.toMatch(/border/);
    expect(css()).not.toMatch(/rn-card-(codex|claude-code)/);
    // The session list's look: a tint, the text color for the letter, an outline.
    expect(rule(".rn-tool-icon.mark")).toMatch(/color-mix\(in srgb, var\(--actor/);
    expect(rule(".rn-tool-icon.mark")).toMatch(/\n  color: var\(--vscode-foreground\)/);
    expect(rule(".rn-tool-icon.mark")).toMatch(/border: 1px solid var\(--actor/);
  });

  it("item 14: the parts the mockups show: the running blue, a command as code, the conflict's mark", () => {
    // progressBar.background is gray in the newest themes: a Run at work looked like one that ended.
    expect(css()).toMatch(/--rn-run: var\(--vscode-textLink-foreground/);
    expect(rule(".rn-card")).toMatch(/background: var\(--rn-raised\)/);
    // The numbers of a side read at 4.5:1 on its tint, which lies on the editor's background.
    expect(rule(".rn-side-code")).toMatch(/var\(--rn-add\) 8%, var\(--vscode-editor-background\)/);
    show(runningState());
    expect([...card().querySelectorAll("code")].map((n) => n.textContent)).toEqual(["npm test"]);
    const merge = screen.getByRole("region", { name: "Merge and verify" });
    expect(within(merge).getByText("npm test").tagName).toBe("CODE");
    cleanup();
    show(conflictState());
    const chip = screen.getByText("Blocked: conflict").parentElement!;
    expect(chip.querySelector(".codicon-git-merge")).toBeTruthy();
    // The footer: what stops the Run in the error color, what follows in the quiet one.
    const [first, then] = [/^Resolve 1 conflict/, /^Then verify runs/].map((words) =>
      within(screen.getByRole("contentinfo")).getByText(sentence(words)),
    );
    expect(first!.className).toBe("rn-err-text");
    expect(then!.className).toBe("rn-muted");
    // A side without lines is left out: `+31`, not `+31 −0`.
    expect(card().querySelector(".rn-files")!.textContent).toBe(
      "csv.ts +9 −4 · dates.ts +31 · import.ts +3 −1",
    );
  });

  it("item 14: a field of the New Run form has the box of a select, so that a row lines up", () => {
    const shared = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");
    const select = /\nselect [{]([^}]*)[}]/.exec(shared)![1]!;
    const field = /\n[.]rn-form input,\n[.]rn-set-verify input [{]([^}]*)[}]/.exec(css())![1]!;
    for (const property of [
      "box-sizing",
      "min-height",
      "padding",
      "border-radius",
      "line-height",
    ]) {
      const value = (rules: string) => new RegExp(`\\n\\s*${property}: ([^;]+);`).exec(rules)?.[1];
      expect(value(field), property).toBe(value(select));
    }
  });

  it("P2-16: no mark or word of a pass takes the mint of testing.iconPassed", () => {
    expect(css()).not.toMatch(/var\(\s*--vscode-testing-iconPassed/);
    expect(css()).toMatch(/--rn-ok: var\(--vscode-gitDecoration-addedResourceForeground/);
  });

  it("item 9a: every time of the timeline has seconds, in one column", () => {
    show(appliedState());
    const times = [...document.querySelectorAll(".rn-timeline .rn-time")].map((n) => n.textContent);
    expect(times.length).toBeGreaterThan(3);
    for (const time of times) expect(time).toMatch(/\d:\d\d:\d\d/);
    expect(css()).toMatch(/[.]rn-timeline li [{][^}]*grid-template-columns: subgrid/);
  });

  it("item 9b: an agent that ended without finishing its plan says how far it came", () => {
    const state = appliedState();
    const plan = (done: number) =>
      state.sessions[0]!.plan.map((item, index) => ({
        ...item,
        status: index < done ? ("completed" as const) : ("pending" as const),
      }));
    show({ ...state, sessions: [{ ...state.sessions[0]!, plan: plan(2) }, state.sessions[1]!] });
    expect(within(card()).getByText(sentence("Plan: ended with 2 of 4 marked done"))).toBeTruthy();
    expect(within(card()).queryByRole("progressbar")).toBeNull();
    expect(within(card("Claude Code, worktree b")).getByRole("progressbar")).toBeTruthy();
    cleanup();
    show({ ...state, sessions: [{ ...state.sessions[0]!, plan: plan(0) }, state.sessions[1]!] });
    expect(
      within(card()).getByText(sentence("Plan: ended without marking any of its 4 steps done")),
    ).toBeTruthy();
    cleanup();
    // While the agent works the bar stands, empty or not.
    const working = runningState();
    working.sessions[0] = { ...working.sessions[0]!, plan: plan(0) };
    show(working);
    expect(within(card()).getByRole("progressbar")).toBeTruthy();
    cleanup();
    // Until the agent says it is done: LEMON's check of its work is no work on the plan.
    const own = working.steps[41]!;
    const items = [...plan(0)];
    const stated = { ...own[0]!, id: 90, at: 1, kind: "plan" as const, items };
    const done = {
      ...own[0]!,
      id: 91,
      at: 2,
      kind: "done" as const,
      text: "Both parse",
      items: [],
    };
    show({ ...working, steps: { ...working.steps, 41: [stated, done] } });
    expect(within(card()).queryByRole("progressbar")).toBeNull();
    expect(
      within(card()).getByText(sentence("Plan: ended without marking any of its 4 steps done")),
    ).toBeTruthy();
  });

  it("item 12: the Now line shows the first line of a script, in two rows, whole in its tooltip", () => {
    const script = ["cat > src/filter.js <<'EOF'", ...Array(33).fill("const a = 1;"), "EOF"].join(
      "\n",
    );
    const withNow = (command: string) => {
      const state = runningState();
      state.sessions[1] = {
        ...state.sessions[1]!,
        now: {
          activity: "approval",
          text: {
            code: "now.waitingApproval",
            args: { command },
            text: `waiting for approval: ${command}`,
          },
          since: STARTED,
          path: null,
          command,
          approval: "ap-1",
          why: null,
          where: null,
        },
      };
      return state;
    };
    show(withNow(script));
    const now = nowOf(card("Claude Code, worktree b"));
    expect(now.textContent).toContain("cat > src/filter.js <<'EOF' …");
    expect(now.textContent).not.toContain("const a");
    expect(now.title).toContain(script);
    cleanup();
    show(withNow("x".repeat(400)));
    const long = nowOf(card("Claude Code, worktree b"));
    expect(long.textContent).toContain("x".repeat(400));
    expect(long.title, "what two rows cut is in the tooltip").toContain("x".repeat(400));
    expect(rule(".rn-now")).toMatch(/-webkit-line-clamp: 2/);
    expect(rule(".rn-now")).toMatch(/overflow-wrap: anywhere/);
    // A tab narrower than a card does not cut it.
    expect(rule(".rn-cards")).toMatch(/minmax\(min\(320px, 100%\), 1fr\)/);
    expect(rule(".rn-sides")).toMatch(/minmax\(min\(280px, 100%\), 1fr\)/);
  });

  it("item 11c: a card's steps are plain words, without links and worktree paths", () => {
    const state = runningState();
    const tree = state.run.agents[0]!.worktree;
    const said = {
      ...state.steps[41]![0]!,
      id: 97,
      kind: "done" as const,
      text: `Done: **changed** [README.md](${tree}/README.md)`,
    };
    show({ ...state, steps: { ...state.steps, 41: [...state.steps[41]!, said] } });
    expect(card().textContent).toContain("changed README.md");
    expect(card().textContent).not.toContain(tree);
    expect(card().textContent).not.toContain("**");
  });

  it("item 13a: a Run whose base could not be made says why, not that a person cancelled it", () => {
    const state = verifiedState({
      state: "cancelled",
      stage: "work",
      verification: null,
      notice: {
        code: "run.refused.noCommit",
        args: {},
        text: "This repository has no commit yet: commit once, then start the Run.",
      },
    });
    state.run.base = { ...state.run.base, commit: "" };
    show(state);
    expect(screen.getByText("Could not start")).toBeTruthy();
    expect(screen.getByText("This Run could not start. Nothing was applied.")).toBeTruthy();
    expect(
      screen.getByText("This repository has no commit yet: commit once, then start the Run."),
    ).toBeTruthy();
  });
});

it("P2-24: a long title or notice wraps beside the buttons and never pushes them into a column", () => {
  show(runningState());
  const styles = sheet("extension/webview/webview.css", "extension/webview/runs/runs.css");
  for (const row of [".rn-head-actions", ".rn-footer-actions"])
    for (const width of [761, 1600])
      expect(winner(styles, document.querySelector(row)!, "flex-shrink", width), row).toBe("0");
});

it("P2-24: Stop stands with the button before it, and Revert Run with Open Changes", () => {
  const groups = (row: Element) =>
    Array.from(row.querySelectorAll(".lm-together"), (group) =>
      Array.from(group.children, (button) => button.textContent),
    );
  const view = show(runningState());
  const cards = [...document.querySelectorAll(".rn-card-actions")].map(groups);
  expect(cards).toContainEqual([
    ["Open session", "Message"],
    ["Mark done", "Stop"],
  ]);
  for (const card of cards) expect(card.at(-1)!.length).toBeGreaterThan(1);
  view.unmount();
  show(appliedState());
  expect(groups(document.querySelector(".rn-result")!)).toEqual([
    ["Open Changes", "Revert Run #7…"],
  ]);
});
