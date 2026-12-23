// @vitest-environment jsdom
// From Start until the host answers (docs/extension.md section 6.5): what the person types is the
// draft of the session that starts, no other session gets it or takes the cursor, and the composer
// is one text field for the life of the page, so an input method finishes its syllable there.
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OutboxItem, SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

afterEach(() => {
  vi.restoreAllMocks();
});

type View = ReturnType<typeof mountSession>;
const TASK = "Add one test";

/** The window on session `showing`, null for the start page, with the sessions 1 and 2 listed. */
function at(
  showing: number | null,
  composer: Partial<SessionWindowState["composer"]> = {},
): SessionWindowState {
  const live = structuredClone(windowFixture());
  const state = showing === null ? structuredClone(windowFixture("empty")) : live;
  const row = live.sessions[0]!;
  state.sessions = [1, 2].map((id) => ({
    ...row,
    pending: 0,
    session: { ...row.session, id, title: `Session ${id}` },
  }));
  if (showing !== null)
    state.selected = {
      ...live.selected!,
      session: { ...live.selected!.session, id: showing },
      approvals: [],
    };
  state.composer = { ...state.composer, ...composer };
  return state;
}
const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (text: string) =>
  fireEvent.change(field(), { target: { value: field().value + text } });
const chosen = () =>
  screen.getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "true")
    ?.textContent;
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name: new RegExp(`^${name}`) });
const row = (id: number) => screen.getByText(`Session ${id}`).closest("button")!;
const texts = (view: View) =>
  view.posted.flatMap((message) =>
    message.type === "start"
      ? [["start", message.prompt]]
      : message.type === "send"
        ? [[message.session, message.text]]
        : [],
  );
const said = () => screen.queryAllByRole("status").map((line) => line.textContent);
const WAITS =
  "Sending is off until Claude Code has started. What you type here is the message to the new session.";
const WAITS_TASK =
  "Start is off until Claude Code has started the task before. What you type stays here.";

/** Starts `TASK` from `showing` with the cursor in the field, and gives the Start's request. */
function begin(showing: number | null) {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const view = mountSession(at(showing));
  if (showing !== null) view.key("newTask");
  field().focus();
  type(TASK);
  view.key("send");
  const start = view.posted.find((message) => message.type === "start") as { request: string };
  const id = start.request;
  const held = (over: Partial<OutboxItem>): OutboxItem => ({
    id,
    host: "local",
    session: null,
    text: TASK,
    at: windowFixture().now,
    state: "sending",
    reason: null,
    ...over,
  });
  return {
    view,
    id,
    sending: { outbox: [held({})], accepted: [] },
    refused: { outbox: [held({ state: "returned", reason: "No." })], accepted: [] },
    /** The host's answer, as the extension tells it with the new session `session`. */
    made: (session = 77) => ({
      outbox: [],
      accepted: [id],
      started: [{ id, host: "local", session }],
    }),
  };
}

/** Every order of the two words typed after Start, the send key and the host's answer. */
const orders = (() => {
  const all: string[][] = [];
  const add = (order: string[], left: string[]) => {
    if (!left.length) all.push(order);
    for (const next of left)
      if (next !== "two" || order.includes("one"))
        add(
          [...order, next],
          left.filter((item) => item !== next),
        );
  };
  add([], ["one", "two", "key", "answer"]);
  return all.flatMap((order) =>
    [null, 1].map((from) => [order.join(", "), from === null ? "start page" : "session"] as const),
  );
})();

describe("what is typed between Start and the started session", () => {
  it.each(orders)("is the message to that session: %s, from the %s", (order, from) => {
    const showing = from === "session" ? 1 : null;
    const { view, sending, made } = begin(showing);
    view.update(at(showing, sending));
    let answered = false;
    let typed = "";
    const goes: unknown[] = [["start", TASK]];
    for (const step of order.split(", ")) {
      if (step === "answer") {
        view.update(at(77, made()));
        answered = true;
      } else if (step === "key") {
        view.key("send");
        if (answered && typed) {
          goes.push([77, typed]);
          typed = "";
        }
      } else {
        const word = typed ? ` ${step}` : step;
        type(word);
        typed += word;
      }
    }
    expect(texts(view)).toEqual(goes);
    expect(field().value).toBe(typed);
    expect(field().dataset.draft).toBe("local:77");
    expect(document.activeElement).toBe(field());
    expect(chosen()).toMatch(/^Message/);
    expect(said()).not.toContain(WAITS);
  });

  it.each(orders)("comes behind the task that was refused: %s, from the %s", (order, from) => {
    const showing = from === "session" ? 1 : null;
    const { view, sending, refused } = begin(showing);
    view.update(at(showing, sending));
    let answered = false;
    let text = "";
    const goes: unknown[] = [["start", TASK]];
    for (const step of order.split(", ")) {
      if (step === "answer") {
        view.update(at(showing, refused));
        answered = true;
        text = text ? `${TASK}\n\n${text}` : TASK;
      } else if (step === "key") {
        view.key("send");
        // Once it is refused the person can start it again, with what was added.
        if (answered) {
          goes.push(["start", text]);
          text = "";
        }
      } else {
        const word = text ? ` ${step}` : step;
        type(word);
        text += word;
      }
    }
    expect(texts(view)).toEqual(goes);
    expect(field().value).toBe(text);
    expect(document.activeElement).toBe(field());
    if (goes.length === 1) {
      expect(screen.getByRole("alert").textContent).toBe("Not started. No.");
      if (showing !== null) expect(chosen()).toMatch(/^New task/);
    }
  });

  describe.each(["start", "send"])("typed before VS Code brought ctrl+enter back (%s)", (kind) => {
    const goes = (text: string) => [[kind === "start" ? "start" : 1, text]];
    const pressed = () => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const view = mountSession(at(kind === "start" ? null : 1));
      field().focus();
      return view;
    };
    const press = () => fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });

    it("is the next text, not the end of the one sent", () => {
      const view = pressed();
      type(TASK);
      press();
      type("Now");
      view.key("send");
      expect(texts(view)).toEqual(goes(TASK));
      expect(field().value).toBe("Now");
      type(" this");
      expect(field().value).toBe("Now this");
      if (kind === "send") view.key("send");
      if (kind === "send") expect(texts(view).at(-1)).toEqual([1, "Now this"]);
    });

    it("is the next text also with the cursor inside the one sent", () => {
      const view = pressed();
      type(TASK);
      field().setSelectionRange(4, 7);
      press();
      fireEvent.change(field(), { target: { value: "Add Now test" } });
      view.key("send");
      expect(texts(view)).toEqual(goes(TASK));
      expect(field().value).toBe("Now");
    });

    it("sends nothing when the field was empty at the key", () => {
      const view = pressed();
      press();
      type("Now");
      view.key("send");
      expect(texts(view)).toEqual([]);
      expect(field().value).toBe("Now");
      // The next press is for what is there then.
      press();
      view.key("send");
      expect(texts(view)).toEqual(goes("Now"));
    });

    it("sends what is there where the person took letters back since", () => {
      const view = pressed();
      type(TASK);
      press();
      fireEvent.change(field(), { target: { value: "Add one" } });
      view.key("send");
      expect(texts(view)).toEqual(goes("Add one"));
      expect(field().value).toBe("");
    });

    it("waits for the end of a syllable that began after the key", () => {
      const view = pressed();
      type(TASK);
      press();
      const input = inputMethod();
      input.step("ㅎ");
      const writes = vi.spyOn(HTMLTextAreaElement.prototype, "value", "set");
      view.key("send");
      expect(texts(view)).toEqual([]);
      expect(writes).not.toHaveBeenCalled();
      input.step("하");
      input.end();
      expect(texts(view)).toEqual(goes(TASK));
      expect(field().value).toBe("하");
      expect(field()).toBe(input.node);
    });
  });

  it("goes into the New Run form with the task that ctrl+enter opened it with", () => {
    const state = at(null);
    const view = mountSession(state);
    type(TASK);
    fireEvent.click(screen.getByRole("radio", { name: /Isolated Run/ }));
    fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
    type(" more");
    view.key("send");
    expect(texts(view)).toEqual([]);
    expect(screen.getAllByRole<HTMLTextAreaElement>("textbox")[0]!.value).toBe(`${TASK} more`);
  });

  it("starts a task before the host has answered for the folder of the window", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const early = at(null);
    early.workspaces = [];
    const view = mountSession(early);
    field().focus();
    expect(said()).toEqual([]);
    type(TASK);
    expect(button("Start").disabled).toBe(false);
    view.key("send");
    const start = view.posted.find((message) => message.type === "start")!;
    expect(start).toMatchObject({ host: "local", workspace: null, prompt: TASK });
    expect(field().value).toBe("");
    expect(said()).toContain(WAITS);
    type("Now this");
    view.key("send");
    expect(texts(view)).toEqual([["start", TASK]]);
    // Its session has what was typed since, as after any other Start.
    const id = (start as { request: string }).request;
    view.update(at(77, { accepted: [id], started: [{ id, host: "local", session: 77 }] }));
    expect(field().value).toBe("Now this");
    expect(field().dataset.draft).toBe("local:77");
  });

  it("says that no folder is open, where a task would start on this computer", () => {
    const state = at(null);
    state.workspaces = [];
    state.start = null;
    state.selected = { ...at(1).selected!, host: "local" };
    const view = mountSession(state);
    view.key("newTask");
    type(TASK);
    expect(said()).toContain(
      "Start is off: no folder is open in this window. What you type stays here.",
    );
    expect(button("Start").disabled).toBe(true);
    view.key("send");
    expect(texts(view)).toEqual([]);
    expect(field().value).toBe(TASK);
  });

  it.each(["send", "approve", "deny", "pause", "previousSession", "nextSession"] as const)(
    "%s asks for the window only when it was pressed outside the page",
    (command) => {
      const has = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const view = mountSession(at(1));
      const asks = () =>
        view.posted.filter(
          (it) => it.type === "command" && it.command === "lemon.openSessionWindow",
        );
      view.key(command);
      expect(asks()).toEqual([]);
      has.mockReturnValue(false);
      view.key(command);
      expect(asks()).toHaveLength(1);
      // The extension revealed the window for this one itself.
      view.key("newTask");
      expect(asks()).toHaveLength(1);
    },
  );

  it("waits in the composer, which says for what", () => {
    const { view, sending } = begin(1);
    // At once, before any state: the next key can come before one.
    expect(said()).toContain(WAITS);
    view.update(at(1, sending));
    expect(chosen()).toBe("Message Claude Code");
    type("Go on");
    expect(button("Send").disabled).toBe(true);
    expect(said()).toContain(WAITS);
    const describes = field().getAttribute("aria-describedby")!.split(" ");
    expect(describes.map((id) => document.getElementById(id)?.textContent)).toContain(WAITS);
    // A second task can be written, not started.
    view.key("newTask");
    expect(field().value).toBe("");
    type("Next task");
    expect(button("Start").disabled).toBe(true);
    expect(said()).toContain(WAITS_TASK);
    view.key("send");
    expect(texts(view)).toEqual([["start", TASK]]);
    fireEvent.click(screen.getByRole("radio", { name: "Message Claude Code" }));
    expect(field().value).toBe("Go on");
  });

  it("leaves the draft of the session on screen as it was", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const view = mountSession(at(1));
    type("For session one");
    view.key("newTask");
    type(TASK);
    view.key("send");
    expect(field().value).toBe("");
    type("For the new one");
    const { request } = view.posted.find((message) => message.type === "start") as {
      request: string;
    };
    view.update(
      at(77, { accepted: [request], started: [{ id: request, host: "local", session: 77 }] }),
    );
    expect(field().value).toBe("For the new one");
    view.update(at(1));
    expect(field().value).toBe("For session one");
  });

  it("is kept for that session when the person went to another one meanwhile", () => {
    const { view, sending, made } = begin(1);
    type("Go on");
    fireEvent.click(row(2));
    view.update(at(2, sending));
    expect(field().value).toBe("");
    expect(said()).not.toContain(WAITS);
    type("For two");
    view.key("send");
    expect(texts(view)).toEqual([
      ["start", TASK],
      [2, "For two"],
    ]);
    view.update(at(2, made()));
    expect(field().dataset.draft).toBe("local:2");
    expect(field().value).toBe("");
    view.update(at(77, made()));
    expect(field().value).toBe("Go on");
  });

  it("is refused where the person sees it, also in the composer of another session", () => {
    const first = begin(1);
    type("Go on");
    fireEvent.click(row(2));
    first.view.update(at(2, first.sending));
    type("For two");
    first.view.update(at(2, first.refused));
    // The words for session 2 stay; the line above them says it and leads to the task.
    expect(field().value).toBe("For two");
    expect(screen.getByRole("alert").textContent).toBe("Not started. No.");
    fireEvent.click(screen.getByRole("button", { name: "Show task" }));
    expect(field().value).toBe(`${TASK}\n\nGo on`);
    expect(screen.getByRole("alert").textContent).toBe("Not started. No.");
    first.view.unmount();

    // With nothing typed for session 2 the composer turns to the task.
    const second = begin(1);
    fireEvent.click(row(2));
    second.view.update(at(2, second.sending));
    second.view.update(at(2, second.refused));
    expect(chosen()).toMatch(/^New task/);
    expect(field().value).toBe(TASK);
    expect(screen.getByRole("alert").textContent).toBe("Not started. No.");
  });

  it("stays with the session that starts when the person goes back to the one on screen", () => {
    const { view, sending, made } = begin(1);
    type("Go on");
    fireEvent.click(row(1));
    expect(view.posted.at(-1)).toEqual({ type: "select", host: "local", session: 1 });
    view.update(at(1, sending));
    type("For one");
    view.key("send");
    expect(texts(view)).toEqual([
      ["start", TASK],
      [1, "For one"],
    ]);
    view.update(at(1, made()));
    view.update(at(77, made()));
    expect(field().value).toBe("Go on");
  });

  it("is seen as a new task when nobody can name the session any more", () => {
    const { view, id } = begin(1);
    type("Go on");
    view.update(at(1, { outbox: [], accepted: [id] }));
    expect(chosen()).toMatch(/^New task/);
    expect(field().value).toBe("Go on");
  });

  it("is still there after a reload of the window, whatever became of the Start", () => {
    const first = begin(null);
    type("Go on");
    first.view.reload(at(null, first.sending));
    expect(field().value).toBe("Go on");
    expect(said()).toContain(WAITS);
    first.view.reload(at(77, first.made()));
    expect(field().value).toBe("Go on");
    expect(field().dataset.draft).toBe("local:77");
    first.view.unmount();

    // The extension knows nothing of it: the task comes back, and the words behind it.
    const second = begin(null);
    type("Go on");
    second.view.reload(at(null));
    expect(field().value).toBe(`${TASK}\n\nGo on`);
  });

  it("is no reason for the request of the session on screen", () => {
    const { view, sending } = begin(1);
    type("Go on");
    const asks = at(1, sending);
    asks.selected!.approvals = structuredClone(windowFixture().selected!.approvals);
    view.update(asks);
    view.key("deny");
    const denied = view.posted.filter((message) => message.type === "approve");
    expect(denied).toHaveLength(1);
    expect(JSON.stringify(denied)).not.toContain("Go on");
    expect(field().value).toBe("Go on");
  });
});

describe("the wish for the cursor (section 6.5)", () => {
  /** On the start page with the cursor in the empty field. */
  const onStartPage = (view: View, composer = {}) => {
    view.update(at(null, composer));
    field().focus();
    expect(field().value).toBe("");
  };

  it("ends with a refused Start: a session that shows later takes no cursor", () => {
    const { view, refused } = begin(null);
    view.update(at(null, refused));
    expect(field().value).toBe(TASK);
    // The person clears it and does nothing else; an agent then starts elsewhere.
    fireEvent.change(field(), { target: { value: "" } });
    expect(document.activeElement).toBe(field());
    view.update(at(2));
    expect(document.activeElement).toBe(document.body);
  });

  it("is not set by a click on the row of the session on screen", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const view = mountSession(at(1));
    fireEvent.click(row(1));
    onStartPage(view);
    view.update(at(2));
    expect(document.activeElement).toBe(document.body);
  });

  it("names the session it waits for: no other one takes the cursor", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const view = mountSession(at(1));
    onStartPage(view);
    // The key goes to a session of the list and leaves the cursor in the field.
    view.key("nextSession");
    const { session } = view.posted.at(-1) as { type: "select"; session: number };
    view.update(at(session === 1 ? 2 : 1));
    expect(document.activeElement).toBe(document.body);

    onStartPage(view);
    view.key("nextSession");
    const wanted = view.posted.at(-1) as { type: "select"; session: number };
    view.update(at(wanted.session));
    expect(document.activeElement).toBe(field());
    expect(field().dataset.draft).toBe(`local:${wanted.session}`);
  });
});

/** An input method that writes one syllable into the field that had the focus as it began. */
function inputMethod() {
  const node = field();
  const from = node.value.length;
  const write = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  let written = "";
  fireEvent.compositionStart(node);
  return {
    node,
    step(text: string) {
      // Chromium replaces the range of the syllable; what else is in the field stays.
      const value = node.value;
      const next = value.slice(0, from) + text + value.slice(from + written.length);
      written = text;
      fireEvent.compositionUpdate(node, { data: text });
      write.call(node, next);
      fireEvent.input(node, { data: text, inputType: "insertCompositionText", isComposing: true });
    },
    end() {
      fireEvent.compositionEnd(node, { data: written });
    },
  };
}

describe("a syllable an input method is writing", () => {
  it.each(["start page", "session"])(
    "ends whole in the draft of the session that started, from the %s",
    (from) => {
      const showing = from === "session" ? 1 : null;
      const { view, sending, made } = begin(showing);
      const writes = vi.spyOn(HTMLTextAreaElement.prototype, "value", "set");
      type("안녕");
      const input = inputMethod();
      input.step("ㅎ");
      view.update(at(showing, sending));
      input.step("하");
      writes.mockClear();
      view.update(at(77, made()));
      // The same field, untouched: the input method goes on where it was.
      expect(writes).not.toHaveBeenCalled();
      expect(field()).toBe(input.node);
      expect(document.activeElement).toBe(input.node);
      input.step("한");
      input.end();
      expect(field().value).toBe("안녕한");
      expect(field().dataset.draft).toBe("local:77");
      view.key("send");
      expect(texts(view).at(-1)).toEqual([77, "안녕한"]);
    },
  );

  it("ends before the refused task comes back above it", () => {
    const { view, sending, refused } = begin(null);
    view.update(at(null, sending));
    const input = inputMethod();
    input.step("하");
    view.update(at(null, refused));
    expect(field().value).toBe("하");
    input.step("한");
    expect(field().value).toBe("한");
    // It is over with the next key, before any other state.
    input.end();
    expect(field().value).toBe(`${TASK}\n\n한`);
    expect(screen.getByRole("alert").textContent).toBe("Not started. No.");
  });
});

it("the field of the start page, a session and one that cannot be read is one element", () => {
  const view = mountSession(at(null));
  const first = field();
  view.update(at(1));
  expect(field()).toBe(first);
  const unread = at(null);
  unread.start = null;
  unread.unreadable = { host: "local", session: 2, title: "Session 2", reason: "No." };
  view.update(unread);
  expect(field()).toBe(first);
  const asks = at(1);
  asks.selected!.approvals = structuredClone(windowFixture().selected!.approvals);
  view.update(asks);
  expect(field()).toBe(first);
});

it("the choices of the composer begin anew between the start page and a session", () => {
  const start = at(null);
  const view = mountSession(start);
  const picker = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent and model" });
  const plain = picker().value;
  const other = Array.from(picker().options).find((option) => option.value !== plain)!.value;
  fireEvent.change(picker(), { target: { value: other } });
  expect(picker().value).toBe(other);
  view.update(at(1));
  view.key("newTask");
  expect(picker().value).toBe(plain);
});
