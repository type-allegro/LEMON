// @vitest-environment jsdom
// S4's cards in the session window (docs/extension.md section 8.4 and 8.5): the approval or
// question card above the composer, the keys that decide it, and the rules of the context rail.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import type { Approval, ApprovalRule, Question } from "../../src/shared/session";
import { approveMessage, denyMessage, removeRuleMessage } from "../approval/model";
import { makeTabState } from "../map/testFixtures";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

/** A question an agent asked with two options and no default. */
const asked = (session = 1): Question => ({
  id: "q1",
  session,
  episode: null,
  question: "Which date library should the limits use?",
  options: [
    { label: "date-fns", value: "date-fns" },
    { label: "Temporal", value: "temporal" },
  ],
  default: null,
  why: null,
  key: null,
  state: "pending",
  answer: null,
  option: null,
  decision: null,
  seq: 1,
});

it("shows S4's approval card above the composer; alt+a approves and alt+d denies with the typed reason", () => {
  const state = windowFixture();
  const approval = state.selected!.approvals.find((item) => item.state === "pending")!;
  const page = mountSession(state);
  const bottom = page.container.querySelector(".session-bottom") as HTMLElement;
  expect(within(bottom).getByRole("button", { name: /^Approve/ })).toBeTruthy();
  page.key("approve");
  expect(page.posted).toContainEqual(approveMessage(approval));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "use date-fns 3" } });
  page.key("deny");
  expect(page.posted).toContainEqual(denyMessage(approval, "use date-fns 3"));
});

it("shows S4's question card when an agent asks and nothing waits for approval", () => {
  const state = windowFixture();
  state.selected!.approvals = [];
  state.selected!.questions = [asked(state.selected!.session.id)];
  const page = mountSession(state);
  const bottom = page.container.querySelector(".session-bottom") as HTMLElement;
  expect(within(bottom).getByText("Which date library should the limits use?")).toBeTruthy();
});

it("answers on desktop the card of a desktop session: alt+d takes the reason typed in the composer (B04)", () => {
  const state = windowFixture();
  state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
  const card = { ...state.selected!.approvals[0]!, host: "desktop" };
  state.selected = { ...state.selected!, host: "desktop", approvals: [card] };
  const page = mountSession(state);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "not on a Friday" } });
  page.key("deny");
  expect(page.posted).toContainEqual({
    type: "approve",
    host: "desktop",
    approval: card.id,
    decision: "deny",
    reason: "not on a Friday",
  });
});

it("alt+a on a question goes to its answer and sends nothing; alt+d lets the agent decide (section 8.5)", () => {
  const state = windowFixture();
  const question = asked();
  state.selected!.approvals = [];
  state.selected!.questions = [question];
  const page = mountSession(state, { keys: { approve: "Alt+A", deny: "Alt+D" } });
  const answers = () => page.posted.filter((message) => message.type === "answer");
  const focused = () => document.activeElement?.textContent;

  // The default answer, else the first one: Enter or Space on it answers.
  page.key("approve");
  expect(focused()).toBe("date-fns");
  state.selected!.questions = [{ ...question, default: "temporal" }];
  page.update({ ...state });
  page.key("approve");
  expect(focused()).toBe("Temporal (default)");
  // An answer the person typed goes first; without options it is the only one.
  const field = screen.getByRole("textbox", { name: "Your answer" });
  fireEvent.change(field, { target: { value: "neither" } });
  page.key("approve");
  expect(focused()).toBe("Answer");
  fireEvent.change(field, { target: { value: "" } });
  state.selected!.questions = [{ ...question, options: [] }];
  page.update({ ...state });
  page.key("approve");
  expect(document.activeElement).toBe(field);
  expect(answers()).toEqual([]);

  page.key("deny");
  expect(answers()).toEqual([{ type: "answer", host: "local", question: "q1", dismiss: true }]);
  // The key hint bar names the two keys in the card's own words.
  const hints = page.container.querySelector(".session-keys")!.textContent;
  expect(hints).toContain("Alt+AAnswer");
  expect(hints).toContain("Alt+DLet the agent decide");
});

it("gives the key to the quick pick while the map covers the card: nothing is decided unseen (B04)", () => {
  const state = windowFixture();
  state.mapPage = makeTabState();
  const page = mountSession(state);
  page.key("map");
  expect(page.container.querySelector("[data-session-approval]")).toBeNull();
  page.key("approve");
  page.key("deny");
  expect(page.posted.filter((message) => message.type === "approve")).toEqual([]);
  expect(page.posted.filter((message) => message.type === "command")).toEqual([
    { type: "command", command: "lemon.approve" },
    { type: "command", command: "lemon.deny" },
  ]);
});

it("a key held down or pressed twice decides the card it was pressed for, not the next one (B04)", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const state = windowFixture();
    const first = state.selected!.approvals.find((item) => item.state === "pending")!;
    const next = { ...first, id: "a-next" };
    const page = mountSession(state);
    const decided = () =>
      page.posted.flatMap((message) => (message.type === "approve" ? [message.approval] : []));
    page.key("approve");
    expect(decided()).toEqual([first.id]);
    // The next request takes the card's place while the key still repeats.
    page.update({ ...state, selected: { ...state.selected!, approvals: [next] } });
    for (let n = 0; n < 40; n++) {
      vi.advanceTimersByTime(30);
      page.key("approve");
    }
    page.key("deny");
    expect(decided()).toEqual([first.id]);
    // Released, and the person read the new card: the key decides it.
    vi.advanceTimersByTime(1_000);
    page.key("approve");
    expect(decided()).toEqual([first.id, "a-next"]);
  } finally {
    vi.useRealTimers();
  }
});

it("lists the approval rules with S4's RulesList on the start screen, and Remove removes one", () => {
  const state = windowFixture("empty");
  const rule: ApprovalRule = {
    id: "r1",
    workspace: "expense-cli",
    agent: "*",
    toolName: "Bash",
    match: { commandPrefix: ["npm", "test"] },
    session: null,
    risk: [],
    created: 1,
    seq: 1,
  };
  state.rules = [rule];
  const page = mountSession(state);
  const rail = within(screen.getByRole("complementary", { name: "Context" }));
  const remove = rail.getByRole("button", { name: /^Remove the rule .*npm test/ });
  fireEvent.click(remove);
  expect(page.posted).toContainEqual(removeRuleMessage("local", rule));
});

/** The live window whose selected session waits on `requests`, asked one second apart. */
function waiting(requests: ("approval" | "question")[], host = "local"): SessionWindowState {
  const state = windowFixture();
  const sample = state.selected!.approvals.find((item) => item.state === "pending")!;
  const approvals: Approval[] = [];
  const questions: Question[] = [];
  requests.forEach((kind, index) => {
    const at = state.now - 60_000 + index * 1000;
    if (kind === "approval")
      approvals.push({
        ...sample,
        id: `a-000000000000000${index}`,
        host,
        requested: at,
        detail: { command: `npm run step-${index}` },
        risk: [],
      });
    else
      questions.push({
        id: `q-${index}`,
        session: sample.session,
        episode: null,
        question: `Question ${index}?`,
        options: [],
        default: null,
        why: null,
        key: null,
        state: "pending",
        asked: at,
        answer: null,
        option: null,
        decision: null,
        seq: index,
      });
  });
  state.selected = { ...state.selected!, host, approvals, questions };
  return state;
}

/** The same window after the host decided the first approval. */
function decided(state: SessionWindowState, over: Partial<Approval>): SessionWindowState {
  const [first, ...others] = state.selected!.approvals;
  return {
    ...state,
    selected: {
      ...state.selected!,
      approvals: [{ ...first!, decided: state.now, decidedBy: "person", ...over }, ...others],
    },
  };
}

const heading = (container: HTMLElement) =>
  container.querySelector(".ap-card .ap-asks, .ap-question .ap-asks")?.textContent;
const draftOf = () => (screen.getByRole("textbox") as HTMLTextAreaElement).value;
const type = (text: string) =>
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });

describe("requests of one session at once (S14)", () => {
  it("shows the oldest, says how many more wait, and shows the next, approval or question", () => {
    const { container, language } = mountSession(waiting(["question", "approval", "approval"]));
    // A question asked first is not hidden behind an approval.
    expect(heading(container)).toBe("Question 0?");
    expect(screen.getByText("2 more requests wait in this session.")).toBeTruthy();
    const next = () => fireEvent.click(screen.getByRole("button", { name: "Show next" }));
    next();
    expect(heading(container)).toContain("npm run step-1");
    expect(screen.getByText("2 more requests wait in this session.")).toBeTruthy();
    next();
    expect(heading(container)).toContain("npm run step-2");
    next();
    expect(heading(container)).toBe("Question 0?");
    language("ko");
    expect(screen.getByText("이 세션에서 요청 2건이 더 기다리고 있습니다.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "다음 요청 보기" })).toBeTruthy();
  });

  it("answers the request it shows, with the keys too, and goes to the oldest when it ended", () => {
    const state = waiting(["approval", "approval"]);
    const page = mountSession(state);
    fireEvent.click(screen.getByRole("button", { name: "Show next" }));
    page.key("approve");
    expect(page.posted.at(-1)).toMatchObject({
      type: "approve",
      approval: "a-0000000000000001",
      decision: "allow",
    });
    const [first, second] = state.selected!.approvals;
    page.update({
      ...state,
      selected: { ...state.selected!, approvals: [first!, { ...second!, state: "approved" }] },
    });
    expect(heading(page.container)).toContain("npm run step-0");
    expect(page.container.querySelector(".ap-more-requests")).toBeNull();
  });
});

describe("the window opened for one request (R4)", () => {
  it("opens the rule form of the request the notification named, and saves the rule with it", async () => {
    const page = mountSession(waiting(["approval", "approval"]));
    page.signal({
      type: "focus",
      target: { request: "a-0000000000000001", alwaysAllow: true },
    } as never);
    expect(heading(page.container)).toContain("npm run step-1");
    const form = page.container.querySelector<HTMLElement>(".ap-card .ap-rule")!;
    expect(form).toBeTruthy();
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true));
    // What the rule covers is said in the form (N9).
    expect(form.querySelector(".ap-rule-scope")?.textContent).toMatch(/^Covers commands that/);
    fireEvent.click(within(form).getByRole("button", { name: "Save rule and approve" }));
    expect(page.posted.at(-1)).toMatchObject({
      type: "approve",
      approval: "a-0000000000000001",
      decision: "allowAlways",
      rule: { match: { commandPrefix: ["npm", "run"] } },
    });
  });

  it("waits for the state that holds the request, and opens nothing for another", async () => {
    const page = mountSession(waiting(["approval"]));
    page.signal({
      type: "focus",
      target: { request: "a-0000000000000001", alwaysAllow: true },
    } as never);
    expect(page.container.querySelector(".ap-rule")).toBeNull();
    expect(heading(page.container)).toContain("npm run step-0");
    page.update(waiting(["approval", "approval"]));
    expect(heading(page.container)).toContain("npm run step-1");
    expect(page.container.querySelector(".ap-card .ap-rule")).toBeTruthy();
    // Looking at the next closes it: a form is of the request it was asked for.
    fireEvent.click(screen.getByRole("button", { name: "Show next" }));
    expect(page.container.querySelector(".ap-rule")).toBeNull();
  });

  it("without Always allow… shows the card of the request, a question too", async () => {
    const page = mountSession(waiting(["approval", "question"]));
    page.signal({ type: "focus", target: { request: "q-1" } } as never);
    expect(heading(page.container)).toBe("Question 1?");
    page.signal({ type: "focus", target: { request: "a-0000000000000000" } } as never);
    expect(heading(page.container)).toContain("npm run step-0");
    expect(page.container.querySelector(".ap-rule")).toBeNull();
    await waitFor(() =>
      expect(page.container.querySelector(".ap-card")!.contains(document.activeElement)).toBe(true),
    );
  });

  it("puts the focus on the card for the status bar's request", () => {
    const page = mountSession(waiting(["approval"]));
    page.signal({ type: "focus", target: "approval" });
    expect(page.container.querySelector(".ap-card")!.contains(document.activeElement)).toBe(true);
  });

  it("closes the map page for it: the card is under it", async () => {
    const state = waiting(["approval"]);
    state.mapPage = makeTabState();
    const page = mountSession(state);
    page.key("map");
    expect(page.container.querySelector(".ap-card")).toBeNull();
    page.signal({ type: "focus", target: "approval" });
    await waitFor(() =>
      expect(page.container.querySelector(".ap-card")?.contains(document.activeElement)).toBe(true),
    );
  });
});

describe("the reason typed for Deny (section 8.5)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const REASON = "use date-fns 3";
  const byKey = (page: ReturnType<typeof mountSession>) => page.key("deny");
  const byCard = () => fireEvent.click(screen.getByRole("button", { name: /^Deny/ }));
  const byMenu = () => {
    fireEvent.click(screen.getByRole("button", { name: "More choices" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Deny and stop the turn" }));
  };
  const ROADS: [string, (page: ReturnType<typeof mountSession>) => unknown][] = [
    ["the key", byKey],
    ["the card", byCard],
    ["the card's menu", byMenu],
  ];

  for (const host of ["local", "3F2A"])
    for (const [road, deny] of ROADS)
      it(`leaves the composer once the host took the denial: ${road}, ${host}`, () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const state = waiting(["approval", "approval"], host);
        const page = mountSession(state);
        type(`  ${REASON} `);
        deny(page);
        expect(page.posted.at(-1)).toMatchObject({ type: "approve", host, reason: REASON });
        // Sent, not yet taken: the text is still here.
        expect(draftOf()).toBe(`  ${REASON} `);
        page.update(decided(state, { state: "denied", decision: "deny", reason: REASON }));
        expect(draftOf()).toBe("");
        // The next denial goes without the old reason; a press of its own (0.7 s, section 8.5).
        vi.setSystemTime(Date.now() + 1000);
        page.key("deny");
        expect(page.posted.at(-1)).toMatchObject({ approval: "a-0000000000000001" });
        expect(page.posted.at(-1)).not.toHaveProperty("reason");
      });

  it("stays when the denial was refused, and when the request ended another way", () => {
    const state = waiting(["approval", "approval"]);
    const page = mountSession(state);
    type(REASON);
    page.key("deny");
    page.update({ ...state, now: state.now + 1000 });
    expect(draftOf()).toBe(REASON);
    page.update(decided(state, { state: "cancelled", decidedBy: null }));
    expect(draftOf()).toBe(REASON);
  });

  it("stays when another window denied it first with a reason of its own", () => {
    const state = waiting(["approval"]);
    const page = mountSession(state);
    type(REASON);
    page.key("deny");
    page.update(decided(state, { state: "denied", decision: "deny", reason: "not now" }));
    expect(draftOf()).toBe(REASON);
  });

  it("stays when more was typed after Deny", () => {
    const state = waiting(["approval"]);
    const page = mountSession(state);
    type(REASON);
    page.key("deny");
    type(`${REASON}, and then the tests`);
    page.update(decided(state, { state: "denied", decision: "deny", reason: REASON }));
    expect(draftOf()).toBe(`${REASON}, and then the tests`);
  });

  it("is left alone by Approve and Always allow", () => {
    for (const press of [
      (page: ReturnType<typeof mountSession>) => page.key("approve"),
      () => fireEvent.click(screen.getByRole("button", { name: /^Always allow/ })),
    ]) {
      const state = waiting(["approval"]);
      const page = mountSession(state);
      type("then run the tests");
      press(page);
      page.update(decided(state, { state: "approved", decision: "allow" }));
      expect(draftOf()).toBe("then run the tests");
      act(() => page.unmount());
    }
  });
});

it("A29 the row of a waiting request says what its command does, in the words of its card", () => {
  const does = [{ code: "approval.does.delete.one", args: { path: "src" }, text: "Deletes src" }];
  const state = waiting(["approval"]);
  const asked = state.selected!.approvals[0]!;
  asked.detail = { command: "rm -r src", does };
  asked.title = {
    code: "approval.title.run",
    args: { command: "rm -r src" },
    text: "Run rm -r src",
  };
  const last = state.selected!.events.at(-1)!;
  state.selected!.events = [
    ...state.selected!.events,
    {
      ...last,
      id: 9001,
      seq: 9001,
      step: null,
      call: null,
      kind: "approval",
      summary: asked.title.text,
      summaryCode: asked.title,
      detail: { kind: "approval", approval: asked.id, phase: "requested", decision: null },
    },
  ];
  const { container, language, update } = mountSession(state);
  const row = () => container.querySelector('[data-event-id="9001"] .session-event')?.textContent;
  const card = () => container.querySelector(".ap-card .ap-does")?.textContent;
  expect(row()).toBe("Run rm -r srcDeletes src");
  expect(card()).toBe("Deletes src");
  language("ko");
  expect(row()).toContain("src 삭제");
  expect(card()).toBe("src 삭제");
  language("en");
  // An older host says nothing of it, and an answered request is no question any more.
  update({
    ...state,
    selected: {
      ...state.selected!,
      approvals: [{ ...asked, detail: { command: "rm -r src" } }],
    },
  });
  expect(row()).toBe("Run rm -r src");
  update(decided(state, { state: "approved", decision: "allow" }));
  expect(row()).toBe("Run rm -r src");
});
