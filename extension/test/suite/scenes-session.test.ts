// Scenes of the session window that the mockups of section 1.4 do not draw and no other suite
// saves (docs/extension.md sections 6.4, 6.5, 8.4, 8.5, 10.3, 14.7 and 17.3): the paused and failed
// session, a done one with a long reply, an answered question with a running script, the person's own
// session after a revert, the reason of a Codex denial, Codex's trust on the start screen, one of 40 steps, a step's events unfolded, one with calls
// that did not run and lines LEMON could not read, one whose risks are not all known, a link to an
// event that is not loaded with the row of what is missing, a session that
// could not be read, the Stop menu, the question card (after a long wait, and with a second question
// waiting), the approval card in a narrow window, the Always allow menu and the rule form, the rules
// list in edit, the billing of an API session, the map page inside the window, the composer with
// Isolated Run, also for a folder of desktop with git and without, the New Run form it opens, and
// the window at narrow widths. The state is the contract's synthetic fixture
// (extension/webview/session/fixture.ts) handed to the window the way W15 does; the states a
// click brings are reached by clicking in the page (./webviews.ts `clickIn`). Each scene is shot
// in dark, light and hc, in English and Korean (./scenes.ts).
import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { HostView, MapTabState, SessionWindowState } from "../../src/shared/messages";
import type { Process, Question, Step } from "../../src/shared/session";
import { emptyOverlays } from "../../src/mapView";
import { isRunning } from "../../src/shared/running";
import { earlier, foldersReady, sessionFixture, windowFixture } from "./expense";
import {
  afterClick,
  atNewestRow,
  clickIn,
  freshWindow,
  lemonApi,
  narrowTo,
  shootScenes,
  until,
  waitFor,
  wide,
  type Look,
  type Scene,
} from "./scenes";
import { shotsWanted } from "./shots";
import { inputIn } from "./webviews";
import type { LemonApi } from "../../src/extension";

export const suite = "scenes-session";

const coded = (code: string, text: string, args: Record<string, string | number> = {}) => ({
  code,
  args,
  text,
});

function processOf(over: Partial<Process>): Process {
  return {
    mode: "direct",
    cwd: windowFixture().workspaces[0]!.workspace.root,
    state: "running",
    turn: "turn-3",
    pid: 4242,
    paused: false,
    tools: { edit: "allow", bash: "ask", web: "ask" },
    model: "claude-sonnet-5",
    started: sessionFixture.started,
    ended: null,
    exit: null,
    error: null,
    ...over,
  };
}

/**
 * The live fixture before it asks to install a package: a running session nobody waits for, whose
 * risks are those of what it did, not of the request (the fixture's NEXT says it will ask).
 */
function running(): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  state.selected = {
    ...selected,
    approvals: [],
    risk: selected.risk.filter((signal) => signal.approval === null),
    session: {
      ...selected.session,
      process: processOf({}),
      risk: 1,
      risks: selected.session.risks!.filter(({ kind }) => kind === "secret"),
    },
  };
  state.sessions = state.sessions.map((row) =>
    row.session.id === selected.session.id
      ? { ...row, pending: 0, session: state.selected!.session }
      : row,
  );
  return state;
}

/** Replaces the selected session of a state, in its list row as well. A map marks only what runs. */
function withSession(
  state: SessionWindowState,
  over: Partial<SessionWindowState["selected"] & object>,
  session: Partial<NonNullable<SessionWindowState["selected"]>["session"]>,
): SessionWindowState {
  const selected = state.selected!;
  const next = { ...selected, ...over, session: { ...selected.session, ...session } };
  const map = state.miniMap;
  return {
    ...state,
    miniMap:
      map && !isRunning(next.session)
        ? { ...map, overlays: { ...map.overlays, editing: [], reading: [] } }
        : map,
    selected: next,
    sessions: state.sessions.map((row) =>
      row.session.id === next.session.id
        ? { ...row, pending: next.approvals.length + next.questions.length, session: next.session }
        : row,
    ),
  };
}

function paused(): SessionWindowState {
  const at = sessionFixture.updated;
  return withSession(
    running(),
    {},
    {
      state: "paused",
      process: processOf({ state: "paused", paused: true }),
      now: {
        activity: "paused",
        since: at - 20_000,
        path: null,
        command: null,
        approval: null,
        text: coded("now.paused", "Paused by you"),
        why: sessionFixture.now!.why,
        where: null,
      },
    },
  );
}

function failed(): SessionWindowState {
  const at = sessionFixture.updated;
  return withSession(
    running(),
    {},
    {
      state: "ended",
      ended: at - 8_000,
      process: processOf({
        state: "failed",
        exit: 1,
        ended: at - 8_000,
        error: coded(
          "session.error.exited",
          "Claude Code exited with code 1. rate limit reached, try again in 5 minutes",
          { tool: "Claude Code", code: "1", line: "rate limit reached, try again in 5 minutes" },
        ),
      }),
      now: {
        activity: "ended",
        since: at - 8_000,
        path: null,
        command: null,
        approval: null,
        text: coded("now.ended", "Ended"),
        why: sessionFixture.now!.why,
        where: null,
      },
    },
  );
}

/** A turn that ended with a long final reply, also the newest event of the timeline (section 6.4). */
function done(): SessionWindowState {
  const at = sessionFixture.updated;
  const text = `Added the monthly limits. ${"They are read when an expense is added, and the report shows what is left. ".repeat(5).trim()}\n\nRun npm test to see the 43 tests pass.`;
  const state = running();
  const newest = state.selected!.events.at(-1)!;
  const reply: JournalEvent = {
    ...newest,
    id: 9_001,
    seq: 9_001,
    at,
    step: null,
    call: null,
    summary: `Replied: ${text.slice(0, 131)}…`,
    summaryCode: null,
    detail: { kind: "message", text, phase: "final" },
  };
  const said: Step = {
    ...state.selected!.steps.find((step) => step.kind === "next")!,
    id: 9_002,
    kind: "done",
    text: "Added the monthly limits.",
    textCode: null,
    events: [reply.id],
    at,
  };
  return withSession(
    state,
    {
      events: [...state.selected!.events, reply],
      steps: [...state.selected!.steps, said],
      editingNow: null,
    },
    {
      state: "idle",
      process: processOf({ state: "idle", turn: null }),
      now: {
        ...sessionFixture.now!,
        activity: "idle",
        since: at,
        path: null,
        command: null,
        text: coded("now.done", "Done: Added the monthly limits.", {
          text: "Added the **monthly limits** to [limits.ts](/home/dev/expense-cli/src/budget/limits.ts).",
        }),
      },
    },
  );
}

/**
 * What a session says of a turn (sections 6.4, 9.4 and 10.3): the question the person answered, a
 * check, the reply after it as its DONE alone, and in the next turn, which began in the same minute,
 * a script that still runs.
 */
function said(): SessionWindowState {
  const state = running();
  const selected = state.selected!;
  const [first] = selected.events;
  const from = Math.floor((sessionFixture.updated - 60_000) / 60_000) * 60_000;
  const question = "Which store should the limits use?";
  const reply = "The limits are read from limits.json, and the 43 tests pass.";
  const event = (
    id: number,
    after: number,
    detail: Record<string, unknown>,
    summary: string,
    over: Partial<JournalEvent> = {},
  ) =>
    ({
      ...first!,
      id,
      seq: id,
      episode: id < 8_100 ? 81 : 82,
      at: from + after * 1000,
      step: null,
      call: null,
      kind: detail.kind,
      detail,
      summary,
      summaryCode: null,
      ...over,
    }) as JournalEvent;
  const step = (id: number, after: number, over: Partial<Step>) =>
    ({
      ...selected.steps[0]!,
      id,
      seq: id,
      episode: id < 8_100 ? 81 : 82,
      at: from + after * 1000,
      kind: "progress",
      provenance: "fact",
      source: "event",
      items: [],
      events: [id],
      textCode: null,
      ...over,
    }) as Step;
  const command = (text: string, exitCode: number | null) => ({
    kind: "command",
    command: text,
    exitCode,
    failed: false,
    check: exitCode !== null,
    output: "",
    durationMs: exitCode === null ? null : 4_100,
    declined: false,
  });
  const script =
    "node - <<'EOF'\nconst limits = require('./limits.json');\nconsole.log(limits);\nEOF";
  const answered = coded(
    "steps.fact.answered",
    `You answered "${question}": A file beside the data`,
    {
      question,
      answer: "A file beside the data",
    },
  );
  const passed = coded("steps.fact.passed", "npm test passed", { check: "npm test" });
  const now = { ...sessionFixture.now! };
  return withSession(
    state,
    {
      episodes: [81, 82].map((id, index) => ({
        ...selected.episodes[0]!,
        id,
        number: id,
        title: index === 0 ? "Add monthly limits" : "Print the limits",
        instruction: index === 0 ? 8_001 : 8_101,
        via: "lemon" as const,
        started: from + index * 40_000,
      })),
      events: [
        event(8_001, 0, { kind: "prompt", text: "Add monthly limits", via: "lemon" }, "Prompt"),
        event(
          8_002,
          2,
          {
            kind: "tool",
            name: "mcp__lemon__ask_decision",
            input: {},
            failed: false,
            declined: false,
          },
          "Used mcp__lemon__ask_decision",
          { call: "toolu_ask" },
        ),
        event(
          8_003,
          11,
          {
            kind: "approval",
            approval: "q-80",
            phase: "decided",
            decision: null,
            question,
            answer: "A file beside the data",
          },
          answered.text,
          { actor: "person", summaryCode: answered },
        ),
        event(8_004, 24, command("npm test", 0), "Ran npm test"),
        event(8_005, 30, { kind: "message", text: reply, phase: "final" }, `Replied: ${reply}`, {
          step: 8_004,
        }),
        event(8_101, 40, { kind: "prompt", text: "Print the limits", via: "lemon" }, "Prompt"),
        event(8_102, 44, command(script, null), "Ran a Node script (2 lines)", {
          summaryCode: {
            code: "summary.command.script",
            args: { language: "Node", lines: 2, count: 0 },
            text: "Ran a Node script (2 lines)",
          },
        }),
      ],
      steps: [
        step(8_003, 11, { text: answered.text, textCode: answered }),
        step(8_004, 24, { kind: "verify", text: passed.text, textCode: passed }),
        step(8_005, 30, {
          kind: "done",
          text: reply,
          provenance: "claim",
          source: "final",
          events: [],
        }),
      ],
      risk: [],
      editingNow: null,
    },
    {
      now: {
        ...now,
        activity: "command",
        provenance: "fact",
        since: from + 44_000,
        path: null,
        command: script,
        runs: [8_102],
        text: coded("now.command", "Running node - for 16 s", { command: script, seconds: 16 }),
        where: null,
      },
    },
  );
}

/** The person's own session after LEMON reverted an edit for them (section 6.4): nothing is saved. */
function own(): SessionWindowState {
  const state = running();
  const selected = state.selected!;
  const at = sessionFixture.updated;
  const event = (
    id: number,
    before: number,
    detail: Record<string, unknown>,
    summary: string,
    code: JournalEvent["summaryCode"] = null,
  ) =>
    ({
      ...selected.events[0]!,
      id,
      seq: id,
      episode: id < 8_300 ? 83 : 84,
      at: at - before,
      actor: "person",
      step: null,
      call: null,
      kind: detail.kind,
      detail,
      summary,
      summaryCode: code,
    }) as JournalEvent;
  const target = "edit in src/money.js (#14)";
  return withSession(
    state,
    {
      episodes: [83, 84].map((id, index) => ({
        ...selected.episodes[0]!,
        id,
        number: id,
        actor: "person" as const,
        title: "Your edits",
        instruction: null,
        via: null,
        started: at - (index === 0 ? 300_000 : 20_000),
      })),
      events: [
        event(
          8_201,
          300_000,
          { kind: "edit", path: "src/report.js", added: 3, removed: 1 },
          "Edited src/report.js (+3 -1)",
        ),
        event(
          8_301,
          20_000,
          { kind: "revert", revert: "r-1", target: {}, files: ["src/money.js"] },
          `Reverted ${target} (1 file)`,
          coded("revert.summary", `Reverted ${target} (1 file)`, { target, files: 1, count: 1 }),
        ),
        event(
          8_302,
          20_000,
          { kind: "edit", path: "src/money.js", added: 1, removed: 2, via: 8_301 },
          "Reverted src/money.js (+1 -2)",
        ),
      ],
      steps: [],
      risk: [],
      editingNow: null,
      usage: null,
    },
    {
      actor: "person",
      tool: "person",
      title: "Your edits",
      origin: "hook",
      control: "observed",
      model: null,
      now: null,
      process: null,
      risk: 0,
      risks: [],
    },
  );
}

/**
 * A Codex session of a terminal whose hooks never ran, with the reason of a denial (sections 8.3 and
 * 19.4): the person's words are the reason alone, and only the header says what to do about `/hooks`.
 */
function denied(look: Look): SessionWindowState {
  const state = running();
  const selected = state.selected!;
  const reason = "Use the standard library.";
  const prompt = {
    ...selected.events[0]!,
    id: 8_401,
    seq: 8_401,
    episode: 85,
    step: null,
    actor: "codex",
    kind: "prompt",
    detail: {
      kind: "prompt",
      text: reason,
      via: "steer",
      sent: `I declined Run npm install left-pad. ${reason}`,
    },
    summary: `Prompt: ${reason}`,
    summaryCode: null,
  } as JournalEvent;
  const next = withSession(
    state,
    {
      episodes: [
        {
          ...selected.episodes[0]!,
          id: 85,
          number: 85,
          actor: "codex",
          title: reason,
          instruction: 8_401,
          via: "steer",
          started: prompt.at,
        },
      ],
      events: [prompt],
      steps: [],
      risk: [],
      editingNow: null,
      plan: [],
    } as never,
    {
      actor: "codex",
      tool: "codex",
      control: "attached",
      hooksMissing: true,
      title: "Trim the dependencies",
      model: "gpt-5.5-codex",
      risk: 0,
      risks: [],
      now: {
        ...sessionFixture.now!,
        activity: "thinking",
        provenance: "inference",
        path: null,
        command: null,
        text: coded("now.thinking", "Thinking"),
        why: {
          text: coded("now.prompt", `Your prompt: “${reason}”`, { text: reason }),
          provenance: "fact",
          step: null,
        },
        where: null,
      },
    },
  );
  return { ...next, banners: [trust(look)] };
}

/** The words of `codexTrust.ts`, which the extension says in the window's language. */
const TRUST = {
  en: {
    banner:
      "Codex runs LEMON's hooks only after you trust them. Start a new Codex session, type /hooks and trust the LEMON hooks.",
    copy: "Copy /hooks",
    done: "Done",
    status: "Needs attention: trust the hooks in Codex (/hooks)",
  },
  ko: {
    banner:
      "Codex는 LEMON 훅을 신뢰한 뒤에만 실행합니다. Codex에서 새 세션을 시작한 뒤 /hooks를 입력하고 LEMON 훅을 신뢰하세요.",
    copy: "/hooks 복사",
    done: "완료",
    status: "확인 필요: Codex에서 훅을 신뢰하세요 (/hooks)",
  },
};

/** The window's own banner about Codex's trust. */
function trust(look: Look): SessionWindowState["banners"][number] {
  const words = TRUST[look.language === "ko" ? "ko" : "en"];
  return {
    id: "codexTrust",
    text: coded("codexTrust.banner", words.banner),
    actions: [
      { label: coded("codexTrust.copy", words.copy), command: "lemon.copyHooksCommand" },
      { label: coded("codexTrust.done", words.done), command: "lemon.codexTrustDone" },
    ],
  };
}

/** The start screen with Codex connected and its hooks not trusted yet (section 19.4). */
function untrusted(look: Look): SessionWindowState {
  const state = windowFixture("empty");
  const { status } = TRUST[look.language === "ko" ? "ko" : "en"];
  const attention = coded("codexTrust.status", status);
  return {
    ...state,
    banners: [trust(look)],
    start: {
      ...state.start!,
      tools: state.start!.tools.map((tool) =>
        tool.tool === "codex" ? { ...tool, installed: true, connected: true, attention } : tool,
      ),
    },
  };
}

/** Forty steps, each with two events: a long command, and an edit with its diff (section 6.4). */
function long(): SessionWindowState {
  const state = running();
  const selected = state.selected!;
  const edit = selected.events.find((event) => event.detail.kind === "edit")!;
  const steps: Step[] = [];
  const events: JournalEvent[] = [];
  for (let index = 0; index < 40; index++) {
    const id = 5_000 + index * 10;
    const at = state.now - 400_000 + index * 9_000;
    const command = `npm test -- --run src/budget/limits.test.ts src/commands/add.test.ts --reporter verbose --part ${index + 1}`;
    events.push(
      {
        ...edit,
        id: id + 1,
        seq: id + 1,
        at,
        step: id,
        summary: `Ran ${command} (passed)`,
        summaryCode: coded("summary.command.ran", `Ran ${command} (passed)`, { command, count: 1 }),
        detail: {
          kind: "command",
          command,
          exitCode: 0,
          failed: false,
          check: true,
          output: "43 passed",
          durationMs: 2_400,
          declined: false,
        },
      },
      { ...edit, id: id + 2, seq: id + 2, at: at + 3_000, step: id },
    );
    steps.push({
      ...selected.steps.find((step) => step.kind === "next")!,
      id,
      kind: "progress",
      text: `Part ${index + 1} of 40: read the limit, check it, write the test.`,
      textCode: null,
      events: [id + 1, id + 2],
      at,
    });
  }
  return withSession(state, { steps, events: [...selected.events, ...events] }, {});
}

/**
 * What LEMON says of what did not happen and of what it could not read: a cut title, lines of the
 * transcript it did not read, a search over the whole project, a call a rule allowed and one that
 * was not allowed to run.
 */
function notRun(): SessionWindowState {
  const state = running();
  const selected = state.selected!;
  const episode = selected.episodes.at(-1)!;
  const base = selected.events.find((event) => event.detail.kind === "edit")!;
  const step = selected.steps.find((item) => item.kind === "next")!;
  const at = (second: number) => episode.started + second * 1_000;
  const install = "npm install date-fns@4 --save-exact";
  const event = (
    id: number,
    summary: ReturnType<typeof coded> | string,
    detail: JournalEvent["detail"],
  ): JournalEvent => ({
    ...base,
    id,
    seq: id,
    at: at(id - 6_000),
    episode: episode.id,
    step: id + 100,
    call: null,
    summary: typeof summary === "string" ? summary : summary.text,
    // The host writes a search in words only.
    summaryCode: typeof summary === "string" ? null : summary,
    detail,
  });
  const command = {
    kind: "command" as const,
    exitCode: null,
    failed: true,
    check: false,
    output: "",
    durationMs: null,
    declined: true,
    declinedBy: "config" as const,
  };
  const events = [
    event(6_001, "Searched for TODO in the project", {
      kind: "read",
      paths: ["."],
    }),
    event(6_010, coded("summary.command.ran", "Ran npm test", { command: "npm test", count: 1 }), {
      ...command,
      command: "npm test",
      exitCode: 0,
      failed: false,
      check: true,
      output: "43 passed",
      durationMs: 2_400,
      declined: false,
      declinedBy: undefined,
    }),
    event(
      6_020,
      coded("summary.command.notRun", `Did not run ${install} (not allowed)`, { command: install }),
      { ...command, command: install },
    ),
  ];
  const row = (id: number, kind: Step["kind"], text: ReturnType<typeof coded> | string): Step => ({
    ...step,
    id: id + 100,
    episode: episode.id,
    at: at(id - 6_000),
    kind,
    provenance: typeof text === "string" ? "claim" : "fact",
    text: typeof text === "string" ? text : text.text,
    textCode: typeof text === "string" ? null : text,
    events: typeof text === "string" ? [] : [id],
  });
  return withSession(
    state,
    {
      events,
      editingNow: null,
      steps: [
        row(6_001, "progress", "I look for open tasks before I change the budget."),
        row(
          6_010,
          "progress",
          coded("steps.fact.allowedByRule", "Allowed by rule: npm test", { match: "npm test" }),
        ),
        row(
          6_020,
          "progress",
          coded("steps.fact.notAllowedRun", `It was not allowed to run ${install}`, {
            command: install,
          }),
        ),
      ],
    },
    {
      title: "Add monthly budget limits, warn when a category goes over its limit and show…",
      unread: { long: 2, unknown: 1 },
    },
  );
}

/**
 * The host does not say yet which risks the whole session has (section 16.3): it still reads the
 * events of a journal it took over (`null`), or it is older and never says it (without the field).
 */
function risksUnknown(risks: null | undefined): SessionWindowState {
  const state = running();
  const { risks: _known, ...session } = state.selected!.session;
  const next = risks === null ? { ...session, risks } : session;
  return {
    ...state,
    selected: { ...state.selected!, session: next },
    sessions: state.sessions.map((row) =>
      row.session.id === next.id ? { ...row, session: next } : row,
    ),
  };
}

/**
 * The long session after a link led to an older page of it: the events of its steps 9 to 32 are
 * not here (section 6.4).
 */
function withGap(): SessionWindowState {
  const state = long();
  const [after, before] = [5_072, 5_321];
  const events = state.selected!.events.filter(({ id }) => id <= after || id >= before);
  return withSession(
    state,
    {
      events,
      gaps: [{ after, before }],
      target: { id: 1, want: { event: after }, event: after, state: "here", reason: null },
    },
    {},
  );
}

/** A link of this session to an event that is not loaded: while its page is read, and after. */
function linked(state: "loading" | "gone" | "failed"): SessionWindowState {
  const korean = vscode.workspace.getConfiguration().get("lemon.language") === "ko";
  const silent = korean ? "LEMON 호스트가 응답하지 않았습니다." : "The LEMON host did not answer.";
  const reason = state === "failed" ? silent : null;
  // Each link has a number of its own: a page that opens is sent the scene before this one first.
  const id = { loading: 2, gone: 3, failed: 4 }[state];
  return withSession(
    running(),
    { hasEarlier: true, target: { id, want: { event: 5 }, event: null, state, reason } },
    {},
  );
}

/** The first minute of a quick start: ten events of telemetry, then a request, and no step yet. */
function firstEvents(): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  const prompt = selected.events.find((event) => event.detail.kind === "prompt")!;
  const telemetry = Array.from({ length: 10 }, (_, index): JournalEvent => ({
    ...prompt,
    id: 8_000 + index,
    seq: 8_000 + index,
    at: prompt.at + 200 * (index + 1),
    summary: "Telemetry: hook_registered",
    summaryCode: null,
    detail: { kind: "telemetry", name: "hook_registered" } as JournalEvent["detail"],
  }));
  return {
    ...state,
    selected: { ...selected, steps: [], editingNow: null, events: [prompt, ...telemetry] },
  };
}

/** The selected session's record did not come from its host (section 6.10). */
function unreadable(): SessionWindowState {
  const state = running();
  const { host, session } = state.selected!;
  return {
    ...state,
    selected: null,
    // Without the session's record the window has the folder's map and no path on it.
    miniMap: state.miniMap && { ...state.miniMap, overlays: emptyOverlays() },
    unreadable: {
      host,
      session: session.id,
      title: session.title,
      reason:
        vscode.workspace.getConfiguration().get("lemon.language") === "ko"
          ? "LEMON 호스트가 응답하지 않았습니다."
          : "The LEMON host did not answer.",
      silent: true,
    },
  };
}

/**
 * The session asks with `ask_decision`: the question of section 10.3, asked `waited` ms before
 * the window's clock, and with `second` another question waiting after it.
 */
function asking(waited = 12_000, second = false): SessionWindowState {
  const question: Question = {
    id: "q-1",
    session: sessionFixture.id,
    episode: 14,
    question: "Should a limit reset on the 1st of the month or 30 days after it was set?",
    options: [
      { label: "On the 1st of each month", value: "calendar" },
      { label: "30 days after it was set", value: "rolling" },
    ],
    default: "calendar",
    why: "Expenses are reported per calendar month, so the 1st keeps both views equal.",
    key: "Monthly reset",
    state: "pending",
    answer: null,
    option: null,
    decision: null,
    seq: 31,
  };
  const next: Question = {
    ...question,
    id: "q-2",
    question: "Should the budget command print cents, or whole dollars?",
    options: [
      { label: "Cents, as the expenses are stored", value: "cents" },
      { label: "Whole dollars", value: "dollars" },
    ],
    default: "cents",
    why: "The report prints cents; one format keeps the two outputs comparable.",
    key: "Budget amounts",
    seq: 32,
  };
  // The question is the last the session did, 10 s after its NEXT at most: one that has waited longer
  // is of a session that began earlier.
  const state = running();
  const selected = earlier(state.selected!, Math.max(0, waited - 10_000));
  return withSession(
    state,
    { ...selected, questions: second ? [question, next] : [question] },
    {
      ...selected.session,
      now: {
        activity: "question",
        since: sessionFixture.updated - waited,
        path: null,
        command: null,
        approval: null,
        text: coded("now.question", "Waiting for your answer: Should a limit reset on the 1st…", {
          text: "Should a limit reset on the 1st…",
        }),
        why: sessionFixture.now!.why,
        where: null,
      },
    },
  );
}

/** The session ran with an API key: the billing line, the cost and what the workspace spent today. */
function api(): SessionWindowState {
  const state = running();
  const usage = { ...state.selected!.usage!, billing: "api" as const, reported: true };
  // The mini map is left out: the rail would push the billing line below the fold of the window.
  return {
    ...withSession(state, { usage }, { usage }),
    miniMap: null,
  };
}

/** The map page of the window: the module graph of the fixture, as the window builds it. */
function mapPage(): SessionWindowState {
  const state = running();
  const workspace = state.workspaces[0]!.workspace;
  return {
    ...state,
    mapPage: {
      // The fixture's `read` is a file count where the page expects the time of the last read.
      graph: { ...state.miniMap!.graph, read: state.now - 90_000 },
      overlays: state.miniMap!.overlays,
      now: state.now,
      workspace,
      host: "local",
      selected: null,
      node: null,
      toggles: { path: true, checks: true, decisions: true },
      activity: "hour",
    },
  };
}

/** The composer in New task mode of the live window, on the way to a Run. */
function newTask(): SessionWindowState {
  const state = windowFixture();
  return { ...state, composer: { ...state.composer, mode: "newTask" } };
}

/**
 * The running window with desktop paired beside this computer, each with its workspace, and the
 * verify command detected in this computer's: the New Run form has every field of section 14.7.
 */
function withDesktop(): SessionWindowState {
  const state = running();
  const desktop: HostView = {
    id: "desktop",
    label: "desktop",
    fingerprint: "3F2A-9C11-77D0-1B4E",
    state: "connected",
    rttMs: 23,
    lostAt: null,
    retryInMs: null,
    attempt: null,
    events: { received: 0, waiting: false, last: null },
    clockOffsetMs: 0,
  };
  return foldersReady({
    ...state,
    hosts: [...state.hosts, desktop],
    workspaces: [
      ...state.workspaces,
      {
        host: "desktop",
        workspace: { id: "dw-1", root: "/home/dev/expense-cli", name: "expense-cli", seq: 4 },
      },
    ],
    runVerify: [
      { host: "local", workspace: state.workspaces[0]!.workspace.name, command: "npm test" },
    ],
  });
}

/**
 * A session of desktop selected, in New task: desktop said whether a Run can start in its folder,
 * which is not on this computer.
 */
function desktopTask(refused?: Coded): SessionWindowState {
  const state = withDesktop();
  const selected = state.selected!;
  const session = { ...selected.session, host: "desktop", workspace: "dw-1" };
  return {
    ...state,
    sessions: state.sessions.map((row) =>
      row.session.id === session.id ? { ...row, host: "desktop", session } : row,
    ),
    selected: {
      ...selected,
      host: "desktop",
      session,
      today: { host: "desktop", costUsd: 12.05 },
    },
    ...(refused ? { runReady: [{ host: "desktop", workspace: "dw-1", answer: refused }] } : {}),
  };
}

const NEW_TASK = '.session-segments button[role="radio"]:nth-child(2)';
const ISOLATED = ".session-segments button:has(.codicon-git-branch)";

/** The task the person types in the composer before Isolated Run, in the language of the shot. */
function runTask(look: Look): string {
  return look.language === "ko"
    ? "CSV 가져오기가 31.12.2025에서 깨집니다. dd.mm.yyyy와 yyyy-mm-dd를 받으세요."
    : "CSV import breaks on 31.12.2025. Accept dd.mm.yyyy and yyyy-mm-dd.";
}

/** The New Run form as Isolated Run opens it from the composer, with two agents added. */
async function newRunForm(lemon: LemonApi, look: Look): Promise<void> {
  await shown(lemon, withDesktop(), ['.session-segments button[role="radio"]:nth-child(2)']);
  await inputIn(lemon, "session", ".session-composer textarea", runTask(look));
  await clickIn(lemon, "session", ".session-segments button:has(.codicon-git-branch)");
  await afterClick();
  await clickIn(lemon, "session", ".session-composer-end button.session-primary");
  await afterClick();
  for (let added = 0; added < 2; added++) {
    await clickIn(lemon, "session", ".rn-form-agents > button");
    await afterClick();
  }
  // The second agent (Codex) gets a model, the third an instruction only it reads.
  await inputIn(
    lemon,
    "session",
    ".rn-form-agent:nth-of-type(2) label:nth-of-type(2) input",
    "gpt-5.5-codex",
  );
  await inputIn(
    lemon,
    "session",
    ".rn-form-agent:nth-of-type(3) label:nth-of-type(3) input",
    look.language === "ko" ? "테스트를 먼저 쓰세요." : "Write the tests first.",
  );
  await afterClick();
}

/** Shows `state` in a fresh window; `clicks` follow, each after the repaint of the one before. */
async function shown(
  lemon: LemonApi,
  state: SessionWindowState,
  clicks: string[] = [],
  narrowShare?: number,
): Promise<void> {
  await freshWindow(lemon);
  if (narrowShare) await narrowTo(lemon, "session", narrowShare);
  await lemon.window.captureState(state);
  await lemon.window.painted();
  // A link stands at the row it led to (section 6.4).
  if (state.selected?.target?.state !== "here") await atNewestRow(lemon);
  for (const selector of clicks) {
    await clickIn(lemon, "session", selector);
    await afterClick();
  }
}

const APPROVAL_MENU = ".ap-card .ap-more";
const RULE_ITEM = '.ap-menu [role="menuitem"]:nth-child(2)';

export const scenes: Scene[] = [
  {
    name: "session-paused",
    views: ["session"],
    show: (lemon) => shown(lemon, paused()),
  },
  {
    name: "session-failed",
    views: ["session"],
    show: (lemon) => shown(lemon, failed()),
  },
  {
    name: "session-done",
    views: ["session"],
    show: (lemon) => shown(lemon, done()),
  },
  {
    // Every event: the reply is written once, whole.
    name: "session-done-events",
    views: ["session"],
    show: (lemon) => shown(lemon, done(), [".session-timeline-actions button:last-child"]),
  },
  {
    // An answered question, a reply that is its DONE, two turns of one minute and a running script.
    name: "session-said",
    views: ["session"],
    show: (lemon) => shown(lemon, said()),
  },
  {
    // The person's own session after a revert: WHY says it, and no plan is awaited.
    name: "session-own",
    views: ["session"],
    show: (lemon) => shown(lemon, own()),
  },
  {
    // The reason of a Codex denial with what Codex got unfolded, and one instruction about /hooks.
    name: "session-denied",
    views: ["session"],
    show: (lemon, look) => shown(lemon, denied(look), ['[data-note="sent"] > summary']),
  },
  {
    // The start screen names Codex as the agent picker does while its hooks wait for trust.
    name: "session-codex-trust",
    views: ["session"],
    show: (lemon, look) => shown(lemon, untrusted(look)),
  },
  {
    name: "session-long",
    views: ["session"],
    show: (lemon) => shown(lemon, long()),
  },
  {
    // The events of a step in the columns of the timeline, with a long command and a diff.
    name: "session-step-events",
    views: ["session"],
    show: (lemon) =>
      shown(lemon, long(), [".lm-steps > li:nth-last-child(2) .lm-step-events > summary"]),
  },
  {
    // A command longer than the timeline is wide, open: it scrolls in its own box alone.
    name: "session-step-command",
    views: ["session"],
    show: (lemon) =>
      shown(lemon, long(), [
        ".lm-steps > li:nth-last-child(2) .lm-step-events > summary",
        ".lm-steps > li:nth-last-child(2) .session-command-detail > details > summary",
      ]),
  },
  {
    name: "session-not-run",
    views: ["session"],
    show: (lemon) => shown(lemon, notRun()),
  },
  {
    // The same events as rows: the refused command says that it did not run.
    name: "session-not-run-events",
    views: ["session"],
    show: (lemon) => shown(lemon, notRun(), [".session-timeline-actions button:last-child"]),
  },
  {
    name: "session-first-events",
    views: ["session"],
    show: (lemon) => shown(lemon, firstEvents()),
  },
  {
    name: "session-risks-reading",
    views: ["session"],
    show: (lemon) => shown(lemon, risksUnknown(null)),
  },
  {
    name: "session-risks-older-host",
    views: ["session"],
    show: (lemon) => shown(lemon, risksUnknown(undefined)),
  },
  {
    // The event a link led to, and the row of what is not loaded after it.
    name: "session-gap",
    views: ["session"],
    show: (lemon) => shown(lemon, withGap()),
  },
  {
    name: "session-link-loading",
    views: ["session"],
    show: (lemon) => shown(lemon, linked("loading")),
  },
  {
    name: "session-link-gone",
    views: ["session"],
    show: (lemon) => shown(lemon, linked("gone")),
  },
  {
    name: "session-link-failed",
    views: ["session"],
    show: (lemon) => shown(lemon, linked("failed")),
  },
  {
    name: "session-unreadable",
    views: ["session"],
    show: (lemon) => shown(lemon, unreadable()),
  },
  {
    name: "session-stop-menu",
    views: ["session"],
    show: (lemon) => shown(lemon, running(), ["details.session-stop > summary"]),
  },
  {
    name: "session-question",
    views: ["session"],
    show: (lemon) => shown(lemon, asking()),
  },
  {
    // The question card after a long wait: the wait in hours on the heading row (N3-P1-2).
    name: "question-long-wait",
    views: ["session"],
    show: (lemon) => shown(lemon, asking(3_725_000)),
  },
  {
    // Two questions waiting at once: the card shows the first and says one more waits.
    name: "question-two",
    views: ["session"],
    show: (lemon) => shown(lemon, asking(40_000, true)),
  },
  {
    // The approval card in a narrow window: its heading, files and buttons wrap in half the
    // width, and Always allow's menu opens under its chevron.
    name: "approval-narrow",
    views: ["session"],
    show: (lemon) => shown(lemon, windowFixture(), [], 0.5),
    hide: wide,
  },
  {
    name: "approval-always-menu",
    views: ["session"],
    show: (lemon) => shown(lemon, windowFixture(), [APPROVAL_MENU]),
  },
  {
    name: "approval-rule-form",
    views: ["session"],
    show: (lemon) => shown(lemon, windowFixture(), [APPROVAL_MENU, RULE_ITEM]),
  },
  {
    name: "rules-list-edit",
    views: ["session"],
    show: (lemon) =>
      shown(lemon, windowFixture("empty"), [".ap-rule-row:nth-child(1) .ap-icon-button"]),
  },
  {
    name: "session-api-billing",
    views: ["session"],
    show: (lemon) => shown(lemon, api()),
  },
  {
    name: "session-map-page",
    views: ["session"],
    show: async (lemon) => {
      await shown(lemon, mapPage());
      await lemon.window.key("map");
    },
  },
  {
    name: "composer-isolated-run",
    views: ["session"],
    show: (lemon) =>
      shown(lemon, newTask(), [
        // The mode is the page's own state: a selected session starts in "message"; the first
        // radio group's second button is New task, then the place group's Isolated.
        '.session-segments button[role="radio"]:nth-child(2)',
        ".session-segments button:has(.codicon-git-branch)",
      ]),
  },
  {
    // The folder is on desktop, and desktop said that a Run can start in it.
    name: "composer-desktop-run",
    views: ["session"],
    show: (lemon) => shown(lemon, desktopTask(), [NEW_TASK, ISOLATED]),
  },
  {
    name: "composer-desktop-no-git",
    views: ["session"],
    show: (lemon) =>
      shown(
        lemon,
        desktopTask({
          code: "run.refused.notARepository",
          args: {},
          text: "This folder is not a git repository: a Run needs git.",
        }),
        [NEW_TASK],
      ),
  },
  {
    name: "new-run-form",
    views: ["session"],
    show: newRunForm,
  },
  {
    name: "session-narrow",
    views: ["session"],
    show: (lemon) => shown(lemon, running(), [], 0.5),
    hide: wide,
  },
  {
    name: "session-narrow-list",
    views: ["session"],
    show: (lemon) =>
      shown(lemon, running(), [".session-mobile-header button[aria-expanded]:first-of-type"], 0.5),
    hide: wide,
  },
  {
    name: "session-narrow-context",
    views: ["session"],
    show: (lemon) =>
      shown(lemon, running(), [".session-mobile-header button[aria-expanded]:last-of-type"], 0.5),
    hide: wide,
  },
  {
    name: "session-narrow-map-page",
    views: ["session"],
    show: async (lemon) => {
      await shown(lemon, mapPage(), [], 0.5);
      await lemon.window.key("map");
    },
    hide: wide,
  },
];

export const tests: [string, () => Promise<void>][] = [
  [
    "scenes of the session window: paused, failed, done, an answered question and a running script, a revert, a denial, Codex's trust, long, unfolded events, not read, Stop menu, question, long wait, two questions, narrow approval card, Always allow menu, rule form, rules list, API billing, map page, Isolated Run, on desktop, New Run form, narrow",
    async () => {
      await shootScenes(scenes, async (lemon) => {
        await waitFor("the session window opens", () => {
          lemon.window.open();
          return lemon.window.isOpen ? true : undefined;
        });
      });
    },
  ],
  [
    "lemon.newRun without an argument opens the New Run form in the session window (section 14.7)",
    async () => {
      // The page answers the probe only in the test mode of the screenshots.
      if (!shotsWanted()) return;
      const lemon = await lemonApi();
      lemon.window.close();
      await waitFor("the session window closed", () => (!lemon.window.isOpen ? true : undefined));
      try {
        // The window opens on this state, with the form the command asked for.
        await lemon.window.captureState(withDesktop());
        await vscode.commands.executeCommand("lemon.newRun");
        await waitFor("the session webview ready", () => (lemon.window.isReady ? true : undefined));
        await lemon.window.painted();
        // One Claude Code agent and the workspace's verify command, nothing typed yet.
        const found = await until("the New Run form in the session window", async () => {
          try {
            await clickIn(
              lemon,
              "session",
              'form.rn-form .rn-form-agent:only-of-type option[value="claude-code"]:checked',
            );
            return true;
          } catch {
            return undefined;
          }
        });
        assert.equal(found, true);
      } finally {
        await lemon.window.captureState(null);
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
  [
    "Alt+M shows the map of the selected session's workspace, and every control of it works (section 12.8)",
    async () => {
      // The page answers a click only in the test mode of the screenshots.
      if (!shotsWanted()) return;
      const lemon = await lemonApi();
      lemon.window.close();
      await waitFor("the session window closed", () => (!lemon.window.isOpen ? true : undefined));
      try {
        lemon.window.open();
        await waitFor("the session webview ready", () => (lemon.window.isReady ? true : undefined));
        await vscode.commands.executeCommand("lemon.openMapPage");
        // The page's own map, as the window last posted it, and not the mini map's.
        const shows = (what: string, check: (map: MapTabState) => boolean) =>
          until(what, () => {
            const map = lemon.window.mapPage.view;
            return map && map === lemon.window.state.mapPage && check(map) ? map : undefined;
          });
        const first = await shows("the page's own map", (m) => m.graph.indexing === null);
        assert.equal(first.graph.level, "module");
        assert.ok(first.graph.nodes.length > 0);
        const click = (selector: string) => clickIn(lemon, "session", `.lm-embedded ${selector}`);

        await click(".lm-seg-btn:nth-of-type(3)");
        const files = await shows("the files", (m) => m.graph.level === "file");
        await click(".lm-toggle:nth-of-type(2) input");
        await shows("the checks off", (m) => !m.toggles.checks && m.toggles.path);

        const box = files.graph.nodes.find((n) => n.level === "file" && !n.open)!;
        await click(`[data-node="${box.id}"]`);
        await shows("the box's side panel", (m) => m.selected === box.id && m.node !== null);
        await lemon.window.painted();
        await click("aside .lm-p-head");

        await inputIn(lemon, "session", ".lm-embedded .lm-find-input", box.name);
        const found = await shows("the find result", (m) => (m.find?.matches.length ?? 0) > 0);
        assert.ok(found.find!.matches.some((match) => match.path === box.path));

        const id = found.workspace.id;
        await click(".lm-tools-right > .lm-btn");
        const tab = await until("the tab with the page's map", () => {
          const last = lemon.map.lastMessage(id);
          return last?.type === "state" && (last.state as MapTabState).node
            ? (last.state as MapTabState)
            : undefined;
        });
        assert.deepEqual(
          [tab.graph.level, tab.toggles, tab.activity, tab.selected],
          ["file", { path: true, checks: false, decisions: true }, "hour", box.id],
        );
      } finally {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    },
  ],
];
