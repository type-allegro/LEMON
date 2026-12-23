// @vitest-environment jsdom
// What the person typed is never lost (docs/extension.md section 6.5, G8-GAPSCAN-1 S1 and S2): a
// refused task, message or isolated run is back in the composer with the reason above it, before
// what was typed since; the messages that wait for a turn's end stand above the composer.
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { FromWebview, OutboxItem, SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

type View = ReturnType<typeof mountSession>;

/** The live window without a pending approval, with these texts not taken yet. */
function state(outbox?: OutboxItem[], accepted?: string[]): SessionWindowState {
  const base = windowFixture();
  base.selected = { ...base.selected!, approvals: [] };
  if (outbox) base.composer.outbox = outbox;
  if (accepted) base.composer.accepted = accepted;
  return base;
}
const now = windowFixture().now;
const item = (over: Partial<OutboxItem>): OutboxItem => ({
  id: "r1",
  host: "local",
  session: 1,
  text: "Go on",
  at: now,
  state: "sending",
  reason: null,
  ...over,
});
const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const last = (view: View, kind: FromWebview["type"]) =>
  view.posted.filter((message) => message.type === kind).at(-1) as
    (FromWebview & { request?: string }) | undefined;
const restored = (view: View) =>
  view.posted.filter((message) => message.type === "outbox" && message.action === "restored");
const lines = () => screen.queryByRole("list", { name: "Not sent yet" });
const chosen = () =>
  screen.getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "true")
    ?.textContent;

it("a refused message is back in the composer with the reason, and the reason goes with it", () => {
  const view = mountSession(state());
  type("Go on");
  view.key("send");
  const id = last(view, "send")!.request!;
  expect(id).toBeTruthy();
  expect(field().value).toBe("");
  view.update(state([item({ id })]));
  expect(field().value).toBe("");
  view.update(state([item({ id, state: "returned", reason: "The session is stopping." })]));
  expect(field().value).toBe("Go on");
  expect(screen.getByRole("alert").textContent).toBe("Not sent. The session is stopping.");
  // The extension can forget it, and a state that still names it puts nothing in twice.
  expect(restored(view)).toContainEqual({ type: "outbox", action: "restored", id });
  view.update(state([item({ id, state: "returned", reason: "The session is stopping." })]));
  expect(field().value).toBe("Go on");
  type("Go on please");
  expect(screen.getByRole("alert")).toBeTruthy();
  view.key("send");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a refused message comes before what the person typed since", () => {
  const view = mountSession(state());
  type("Go on");
  view.key("send");
  const id = last(view, "send")!.request!;
  type("And the doc");
  view.update(state([item({ id, state: "returned", reason: "No." })]));
  expect(field().value).toBe("Go on\n\nAnd the doc");
  expect(screen.getByRole("alert").textContent).toBe("Not sent. No.");
});

it("several texts come back in the order they were sent", () => {
  const view = mountSession(state());
  view.update(
    state([
      item({ id: "a", text: "one", state: "returned", reason: "No." }),
      item({ id: "b", text: "two", state: "returned", reason: "No." }),
    ]),
  );
  expect(field().value).toBe("one\n\ntwo");
});

it("a refused start is back in New task, which the empty message composer turns to", () => {
  const view = mountSession(state());
  view.key("newTask");
  type("Add a test");
  view.key("send");
  const id = last(view, "start")!.request!;
  expect(chosen()).toMatch(/^Message/);
  view.update(
    state([
      item({
        id,
        session: null,
        text: "Add a test",
        state: "returned",
        reason: "Codex is not signed in.",
      }),
    ]),
  );
  expect(chosen()).toMatch(/^New task/);
  expect(field().value).toBe("Add a test");
  expect(screen.getByRole("alert").textContent).toBe("Not started. Codex is not signed in.");
});

it("a start the host refused for a login that ran out: the task stays, its reason above it, Start on", () => {
  // The host's own sentence (host/src/session/mod.rs login_refusal), on the page without a session.
  const reason =
    "Claude Code is not signed in. Run claude in a terminal and sign in, then start again.";
  const empty = (outbox?: OutboxItem[]): SessionWindowState => {
    const base = structuredClone(windowFixture("empty"));
    if (outbox) base.composer.outbox = outbox;
    return base;
  };
  const view = mountSession(empty());
  type("Add a test");
  fireEvent.click(screen.getByRole("button", { name: /^Start/ }));
  const id = last(view, "start")!.request!;
  expect(field().value).toBe("");
  view.update(empty([item({ id, session: null, text: "Add a test", state: "returned", reason })]));
  expect(field().value).toBe("Add a test");
  const said = screen.getByRole("alert");
  expect(said.textContent).toBe(`Not started. ${reason}`);
  expect(said.compareDocumentPosition(field())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Start/ }).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /^Start/ }));
  expect(last(view, "start")).toMatchObject({ prompt: "Add a test" });
  expect(last(view, "start")!.request).not.toBe(id);
});

it("a refused start leaves a message the person is typing alone and offers the task", () => {
  const view = mountSession(state());
  view.key("newTask");
  type("Add a test");
  view.key("send");
  const id = last(view, "start")!.request!;
  // The person goes on in the session on screen: what is typed now is the message to it.
  fireEvent.click(document.querySelector("[data-session-row][aria-current]")!);
  type("Go on with");
  view.update(
    state([item({ id, session: null, text: "Add a test", state: "returned", reason: "No." })]),
  );
  expect(chosen()).toMatch(/^Message/);
  expect(field().value).toBe("Go on with");
  expect(within(lines()!).getByRole("alert").textContent).toBe("Not started. No.");
  fireEvent.click(screen.getByRole("button", { name: "Show task" }));
  expect(field().value).toBe("Add a test");
  expect(lines()).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /^Message/ }));
  expect(field().value).toBe("Go on with");
});

it("a refused message for another session waits in that session's composer", () => {
  const view = mountSession(state());
  view.update(state([item({ session: 2, text: "For two", state: "returned", reason: "No." })]));
  expect(field().value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
  const other = state();
  other.selected = { ...other.selected!, session: { ...other.selected!.session, id: 2 } };
  view.update(other);
  expect(field().value).toBe("For two");
  expect(screen.getByRole("alert").textContent).toBe("Not sent. No.");
});

it("an accepted text is gone for good", () => {
  const view = mountSession(state());
  type("Go on");
  view.key("send");
  view.update(state([], [last(view, "send")!.request!]));
  expect(field().value).toBe("");
  expect(lines()).toBeNull();
});

it("a text the extension never got is back after a reload of the page", () => {
  const view = mountSession(state());
  type("Go on");
  view.key("send");
  view.reload(state());
  expect(field().value).toBe("Go on");
  expect(screen.getByRole("alert").textContent).toBe(
    "Not sent. LEMON reloaded before this was sent.",
  );
  // One it did get is the extension's to give back.
  view.key("send");
  const id = last(view, "send")!.request!;
  view.reload(state([item({ id })]));
  expect(field().value).toBe("");
});

const run = (id: string, reason: string | null): OutboxItem =>
  item({ id, session: null, text: "Accept dates", state: "returned", reason });
const form = () => screen.queryByRole("form", { name: "New Run" });
function startRun(view: View) {
  view.key("newTask");
  fireEvent.click(screen.getByRole("radio", { name: "Isolated Run" }));
  type("Accept dates");
  view.key("send");
  fireEvent.change(within(form()!).getByLabelText("Extra instruction"), {
    target: { value: "Tests first." },
  });
  view.key("send");
  return last(view, "newRun")!.request!;
}

it("a refused isolated run shows its form again with everything typed in it and the reason", () => {
  const view = mountSession(state());
  const id = startRun(view);
  expect(form()).toBeNull();
  expect(field().value).toBe("");
  view.update(state([run(id, "The branch has no commit.")]));
  expect(within(form()!).getByLabelText<HTMLTextAreaElement>("Task").value).toBe("Accept dates");
  expect(within(form()!).getByLabelText<HTMLInputElement>("Extra instruction").value).toBe(
    "Tests first.",
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "The Run did not start. The branch has no commit.",
  );
  expect(restored(view)).toContainEqual({ type: "outbox", action: "restored", id });
  // Cancel gives the task to the composer, once.
  view.update(state([run(id, "The branch has no commit.")]));
  fireEvent.click(within(form()!).getByRole("button", { name: "Cancel" }));
  expect(field().value).toBe("Accept dates");
});

it("a refused isolated run waits while the person types, and its form opens on request", () => {
  const view = mountSession(state());
  const id = startRun(view);
  type("Another task");
  view.update(state([run(id, "No.")]));
  expect(form()).toBeNull();
  expect(field().value).toBe("Another task");
  expect(within(lines()!).getByRole("alert").textContent).toBe("The Run did not start. No.");
  fireEvent.click(screen.getByRole("button", { name: "Show form" }));
  expect(within(form()!).getByLabelText<HTMLInputElement>("Extra instruction").value).toBe(
    "Tests first.",
  );
  // It starts now, and the other task stays where it was typed.
  view.key("send");
  view.update(state([], [last(view, "newRun")!.request!]));
  expect(form()).toBeNull();
  expect(field().value).toBe("Another task");
});

it("a New Run form opened from elsewhere leaves the composer's text alone", () => {
  const view = mountSession(state());
  view.key("newTask");
  type("Another task");
  view.signal({ type: "focus", target: "newRun" });
  fireEvent.change(within(form()!).getByLabelText("Task"), { target: { value: "Accept dates" } });
  view.key("send");
  expect(field().value).toBe("Another task");
});

it("the messages that wait for the turn's end stand above the composer and can be taken back", () => {
  const waiting = [
    item({ id: "a", text: "first", state: "waiting" }),
    item({ id: "b", text: "second", state: "waiting" }),
    item({ id: "c", text: "elsewhere", session: 2, state: "waiting" }),
  ];
  const view = mountSession(state(waiting));
  const rows = within(lines()!).getAllByRole("listitem");
  expect(rows.map((row) => row.querySelector(".session-outbox-text")?.textContent)).toEqual([
    "first",
    "second",
  ]);
  expect(rows[0]!.textContent).toContain("Goes when this turn ends");
  expect(rows[1]!.textContent).toContain("Goes after the one above");
  fireEvent.click(within(rows[1]!).getByRole("button", { name: "Take back: second" }));
  expect(last(view, "outbox")).toEqual({ type: "outbox", action: "takeBack", id: "b" });
  view.update(state([waiting[0]!, item({ id: "b", text: "second", state: "returned" })]));
  expect(field().value).toBe("second");
  // It is there because the person asked: there is no reason to give.
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a waiting message its host refused says why and can be tried again", () => {
  const view = mountSession(
    state([
      item({ id: "a", text: "first", state: "waiting", reason: "Claude Code is not signed in." }),
    ]),
  );
  expect(within(lines()!).getByRole("alert").textContent).toBe(
    "Not sent. Claude Code is not signed in.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(last(view, "outbox")).toEqual({ type: "outbox", action: "tryAgain", id: "a" });
});

it("a text its host is slow to answer is shown as being sent; a quick one is not", () => {
  const view = mountSession(state([item({ at: now - 500 })]));
  expect(lines()).toBeNull();
  view.update(state([item({ at: now - 3000 })]));
  expect(lines()!.textContent).toContain("Sending…");
  view.update(state([item({ session: null, at: now, reason: "desktop is away." })]));
  expect(lines()!.textContent).toContain("desktop is away.");
});
