// @vitest-environment jsdom
// What a letter typed in the composer costs (docs/extension.md section 6.5): the list, the header, the
// timeline and the context column are not drawn again for it, and are for all that they do show.
import { fireEvent, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { windowFixture } from "./fixture";
import { mountSession, painted } from "./testHarness";

const drawn = vi.hoisted(() => ({ counts: {} as Record<string, number> }));

/** The module with its component `name` counted. */
async function counted<T extends object>(load: () => Promise<T>, ...names: (keyof T & string)[]) {
  const actual = await load();
  const parts = names.map((name) => {
    const Part = actual[name] as ComponentType<object>;
    const Counted = (props: object) => {
      drawn.counts[name] = (drawn.counts[name] ?? 0) + 1;
      return <Part {...props} />;
    };
    return [name, Counted];
  });
  return { ...actual, ...Object.fromEntries(parts) };
}
vi.mock("./Timeline", (load) => counted(load<typeof import("./Timeline")>, "Timeline"));
vi.mock("./ContextRail", (load) => counted(load<typeof import("./ContextRail")>, "ContextRail"));
vi.mock("./SessionList", (load) => counted(load<typeof import("./SessionList")>, "SessionList"));
vi.mock("./LiveSession", (load) =>
  counted(load<typeof import("./LiveSession")>, "LiveHeader", "NowStrip"),
);

const PARTS = ["Timeline", "ContextRail", "SessionList", "LiveHeader", "NowStrip"];
const none = Object.fromEntries(PARTS.map((name) => [name, 0]));
/** How often each part was drawn while `run` ran. */
const during = (run: () => void) => {
  drawn.counts = { ...none };
  run();
  return drawn.counts;
};
const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (text: string) => {
  for (const letter of text)
    fireEvent.change(field(), { target: { value: field().value + letter } });
};
const quiet = () => {
  const state = windowFixture();
  state.selected!.approvals = [];
  return state;
};

beforeEach(() => {
  drawn.counts = {};
});

it.each(["message", "new task"])("draws no part again for five letters of a %s", (kind) => {
  const view = mountSession(quiet());
  if (kind === "new task") view.key("newTask");
  // The first letter of a text takes the reason of the last one away.
  expect(during(() => type("Steer"))).toEqual(none);
  expect(field().value).toBe("Steer");
});

it("says nothing of a paint for a letter, and does for a new state", async () => {
  const view = mountSession(quiet());
  await painted();
  const said = () => view.posted.filter((message) => message.type === "rendered").length;
  const before = said();
  expect(before).toBeGreaterThan(0);
  type("Steer");
  await painted();
  expect(said()).toBe(before);
  view.update(quiet());
  await painted();
  expect(said()).toBe(before + 1);
});

it("draws them for a new state, another language and other key labels", () => {
  const view = mountSession(quiet());
  const missing = (counts: Record<string, number>) => PARTS.filter((name) => !counts[name]);
  expect(missing(during(() => view.update(quiet())))).toEqual([]);
  expect(missing(during(() => view.language("ko")))).toEqual([]);
  // The extension sends `init` again when the person changed a key: the App draws the page then,
  // with the state it has.
  const state = quiet();
  view.update(state);
  expect(missing(during(() => view.update(state)))).toEqual([]);
});

it("a click in a part that was not drawn since does what the page can do now", () => {
  const state = quiet();
  const view = mountSession(state);
  type("Steer it");
  const other = state.sessions.find(({ session }) => session.title === "Shorter README examples")!;
  fireEvent.click(screen.getByText(other.session.title).closest("button")!);
  expect(view.posted).toContainEqual({
    type: "select",
    host: other.host,
    session: other.session.id,
  });
  expect(field().value).toBe("Steer it");
});
