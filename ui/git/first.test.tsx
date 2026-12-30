// @vitest-environment jsdom
// What a first commit takes, and what goes to the host for it.
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { takenOf, useFirst } from "./first.ts";
import { later, look, useHost } from "./testing.ts";

const host = useHost();
const MADE = { commit: "4f9b4dd8", branch: "main", files: 49 };

let made = 0;
function open(change = {}) {
  const root = `/work/f${made++}`;
  const onDone = vi.fn();
  const { result, unmount } = renderHook(() => useFirst(root, onDone));
  const press = () => act(() => void result.current.press());
  return { root, onDone, card: result, unmount, press, given: look(change) };
}

it("counts what is left when the ticked folders and files stay out", () => {
  expect(takenOf(look(), new Set())).toEqual({
    ...{ files: 48, bytes: 300_000, isMost: true, over: 0 },
    ignore: ["node_modules", "dist", ".env", "api/key.pem"],
  });
  expect(takenOf(look(), new Set(["dist", ".env", "api/key.pem"]))).toEqual({
    ...{ files: 110, bytes: 1_000_000, isMost: false, over: 0 },
    ignore: ["node_modules"],
  });
  const { files, over } = takenOf(look({ most: 100 }), new Set(["node_modules"]));
  expect([files, over]).toEqual([1148, 1048]);
});

it("makes the repository without what is ticked, and tells its first commit once", async () => {
  const { root, onDone, card, press, given } = open();
  expect(host.sent("git.look")).toEqual([{ root }]);
  await host.answer("git.look", given);
  act(() => card.current.keep(".env", true));
  act(() => card.current.keep("dist", true));
  act(() => card.current.keep("dist", false));
  press();
  press();
  expect(host.sent("git.init")).toEqual([
    { root, ignore: ["node_modules", "dist", "api/key.pem"] },
  ]);
  expect(card.current.busy).toBe(true);
  await host.answer("git.init", MADE);
  expect(card.current.made).toEqual(MADE);
  expect(onDone.mock.calls).toEqual([[MADE.commit]]);
});

it("does not tell a card that was closed", async () => {
  const { onDone, unmount, press, given } = open();
  await host.answer("git.look", given);
  press();
  unmount();
  await host.answer("git.init", MADE);
  expect(onDone).not.toHaveBeenCalled();
});

it("makes none with too many files or without a name", async () => {
  const many = open({ most: 47 });
  await host.answer("git.look", many.given);
  expect(many.card.current.taken?.over).toBe(1);
  many.press();
  const nameless = open({ name: null, email: null });
  await host.answer("git.look", nameless.given);
  nameless.press();
  expect(host.sent("git.init")).toEqual([]);
  act(() => nameless.card.current.who.fields.name.onType("Two"));
  expect(nameless.card.current.off).toBe(true);
  act(() => nameless.card.current.who.fields.email.onType("two@example.com"));
  nameless.press();
  expect(host.sent("git.init")).toMatchObject([{ name: "Two", email: "two@example.com" }]);
});

it("keeps the ticks and the reason when it is refused, and looks at the folder again", async () => {
  const { card, press, given } = open();
  await host.answer("git.look", given);
  act(() => card.current.keep(".env", true));
  press();
  await host.refuse("git.init", "A file changed meanwhile.");
  expect(card.current).toMatchObject({ refused: "A file changed meanwhile.", made: null });
  expect(host.sent("git.look")).toHaveLength(2);
  await host.answer("git.look", { ...given, files: given.files + 1 });
  expect(card.current.taken?.files).toBe(50);
  later();
  press();
  expect(card.current.refused).toBeNull();
});

it("says only why, where the host refuses to look", async () => {
  const { card } = open();
  await host.refuse("git.look", "This folder has a commit.");
  expect(card.current).toMatchObject({ look: null, taken: null });
  expect(card.current.asked.problem?.message).toBe("This folder has a commit.");
});
