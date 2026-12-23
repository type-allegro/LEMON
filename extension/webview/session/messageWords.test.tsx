// @vitest-environment jsdom
// What a message does, in one set of words (docs/extension.md section 6.5): the empty field, the
// button, the key hint bar and the line of a message that waits say the same for every agent,
// control and state, on this computer and on desktop.
import { describe, expect, it } from "vitest";
import type { Session } from "../../src/shared/journal";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const STATES = ["running", "idle", "paused", "ended"] as const;
type State = (typeof STATES)[number];

/** The live window, its selected session as told, with one message that waits for it. */
function windowOf(tool: Session["tool"], control: Session["control"], state: State, host: string) {
  const window = windowFixture();
  const selected = window.selected!;
  Object.assign(selected, { host, approvals: [], questions: [] });
  selected.session = {
    ...selected.session,
    ...{ actor: tool as Session["actor"], tool, control, state, hooked: true, process: null },
    now: { ...selected.session.now!, activity: "thinking" },
  };
  window.sessions = [{ host, session: selected.session, pending: 0, group: "running" }];
  if (host !== "local")
    window.hosts.push({ ...window.hosts[0]!, id: host, label: "desktop", state: "connected" });
  window.composer.outbox = [
    {
      id: "q1",
      host,
      session: selected.session.id,
      text: "Then update the README",
      state: "waiting",
      reason: null,
      at: window.now,
    } as NonNullable<typeof window.composer.outbox>[number],
  ];
  return window;
}

const read = () => ({
  field: document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!.placeholder,
  button:
    document.querySelector(".session-send")?.textContent?.replace("Ctrl+Enter", "").trim() ?? null,
  hint:
    Array.from(document.querySelectorAll(".session-keys > span"), (item) => item.textContent!)
      .find((text) => text.startsWith("Ctrl+Enter"))
      ?.replace("Ctrl+Enter", "") ?? null,
  queue: document.querySelector(".session-outbox-state")!.textContent,
});

const ends = "Goes when this turn ends";
const continues = "Goes after Continue, when this turn ends";
const next = "Write the next message. ";
/** Per state: the field on this computer, the field on desktop, the button, the queue's line. */
type Words = Record<State, [here: string, desktop: string, button: string | null, queue: string]>;
const led = (name: string): Words => ({
  running: [
    `Steer ${name}. It reads this before its next step.`,
    `Steer ${name} on desktop. It reads this before its next step.`,
    "Send",
    ends,
  ],
  idle: [
    `${next}${name} starts a new turn with it.`,
    `${next}${name} on desktop starts a new turn with it.`,
    "Send",
    ends,
  ],
  paused: [
    `Write a message. ${name} continues with it.`,
    `Write a message. ${name} on desktop continues with it.`,
    "Send",
    continues,
  ],
  ended: [
    `Continue this session. ${name} starts again with your message.`,
    `Continue this session. ${name} on desktop starts again with your message.`,
    "Send",
    ends,
  ],
});
const here: Words["idle"] = [
  `${next}LEMON continues this session with it.`,
  `${next}LEMON on desktop continues this session with it.`,
  "Continue in LEMON",
  ends,
];
const own: Words = {
  running: [
    `${next}LEMON continues this session with it when the turn ends.`,
    `${next}LEMON on desktop continues this session with it when the turn ends.`,
    "Continue in LEMON when this turn ends",
    ends,
  ],
  idle: here,
  paused: [
    `${next}After Continue, LEMON continues this session with it when the turn ends.`,
    `${next}After Continue, LEMON on desktop continues this session with it when the turn ends.`,
    "Continue in LEMON when this turn ends",
    continues,
  ],
  ended: here,
};
const call: Words["idle"] = [
  "Write a message. Codex reads it at its next tool call. If the turn ends first, LEMON continues with it.",
  "Write a message. Codex on desktop reads it at its next tool call. If the turn ends first, LEMON continues with it.",
  "Send",
  ends,
];
const hooks: Words = { running: call, idle: here, paused: led("Codex").paused, ended: here };
const copyTo = "Write a message to copy into Cursor chat.";
const copy = Object.fromEntries(
  STATES.map((state) => [state, [copyTo, copyTo, null, ends]]),
) as Words;

const TABLE: [Session["tool"], Session["control"], Words][] = [
  ["claude-code", "driven", led("Claude Code")],
  ["claude-code", "observed", own],
  ["claude-code", null, own],
  ["codex", "driven", led("Codex")],
  ["codex", "attached", led("Codex")],
  ["codex", "observed", hooks],
  ["codex", null, hooks],
  ["cursor", "observed", copy],
  ["cursor", null, copy],
];

describe("the words of a message", () => {
  for (const [tool, control, words] of TABLE)
    it(`say what it does in every state of ${tool} ${control ?? "with no control"}`, () => {
      for (const state of STATES)
        for (const host of ["local", "desktop"]) {
          const view = mountSession(windowOf(tool, control, state, host), {
            keys: { send: "Ctrl+Enter" },
          });
          const [local, desktop, button, queue] = words[state];
          expect(read(), `${tool} ${control} ${state} on ${host}`).toEqual({
            field: host === "local" ? local : desktop,
            button,
            hint: button,
            queue,
          });
          view.unmount();
        }
    });

  it("are complete in Korean, with the particle of the agent's name", () => {
    const korean = (tool: Session["tool"], state: State, host = "local") => {
      const view = mountSession(windowOf(tool, "observed", state, host));
      view.language("ko");
      const { field, queue } = read();
      view.unmount();
      return [field, queue];
    };
    expect(korean("claude-code", "running")).toEqual([
      "다음 메시지를 입력하세요. 이 턴이 끝나면 LEMON에서 이어 갑니다.",
      "이 턴이 끝나면 보냅니다",
    ]);
    expect(korean("claude-code", "paused")).toEqual([
      "다음 메시지를 입력하세요. 계속을 누르고 이 턴이 끝나면 LEMON에서 이어 갑니다.",
      "계속을 누르고 이 턴이 끝나면 보냅니다",
    ]);
    expect(korean("claude-code", "idle", "desktop")[0]).toBe(
      "다음 메시지를 입력하세요. 데스크톱 LEMON에서 이 세션을 이어 갑니다.",
    );
    expect(korean("codex", "running")[0]).toBe(
      "메시지를 입력하세요. Codex가 다음 도구 호출 때 읽고, 그 전에 턴이 끝나면 LEMON에서 이어 갑니다.",
    );
    expect(korean("codex", "running", "desktop")[0]).toBe(
      "메시지를 입력하세요. 데스크톱 Codex가 다음 도구 호출 때 읽고, 그 전에 턴이 끝나면 LEMON에서 이어 갑니다.",
    );
    expect(korean("codex", "idle")[0]).toBe(
      "다음 메시지를 입력하세요. LEMON에서 이 세션을 이어 갑니다.",
    );
  });
});
