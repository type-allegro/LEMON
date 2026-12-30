// @vitest-environment jsdom
// When a check command goes to the host, and what stands in its field meanwhile.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { CheckCommand } from "../../shared/app.ts";
import { useData } from "../state/data.ts";
import { project } from "../state/testing.ts";
import { SAID_MS, useChecks } from "./checks.ts";
import { useHost } from "./testing.ts";

const host = useHost();
const NONE: CheckCommand = { set: null, found: "npm test" };
const tell = (checks: CheckCommand) =>
  act(() => useData.setState({ projects: [project("one", { checks })] }));
beforeEach(() => tell(NONE));

function open() {
  const { result, unmount } = renderHook(() => useChecks("one"));
  const type = (text: string) => act(() => result.current.type(text));
  const enter = () => act(() => result.current.save(false));
  const leave = () => act(() => result.current.save(true));
  return { field: result, unmount, type, enter, leave };
}
const asked = () => host.sent("app.checks").map(({ command }) => command);

it("saves what is typed when the field is left, once, and says so for a moment", async () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const { field, type, enter, leave } = open();
  leave();
  type("  npm run check ");
  enter();
  leave();
  expect(host.sent("app.checks")).toEqual([{ project: "one", command: "npm run check" }]);
  expect(field.current.isSaved).toBe(false);
  await host.answer("app.checks", { set: "npm run check", found: "npm test" });
  expect(field.current).toMatchObject({ value: "npm run check", isSaved: true });
  leave();
  act(() => void vi.advanceTimersByTime(SAID_MS));
  expect(field.current.isSaved).toBe(false);
  expect(asked()).toHaveLength(1);
  // What the host tells later counts more than its answer.
  tell({ set: "make test", found: "npm test" });
  expect(field.current.value).toBe("make test");
});

it("takes the command away when the field is empty", async () => {
  tell({ set: "make test", found: "npm test" });
  const { field, type, enter } = open();
  expect(field.current.value).toBe("make test");
  type("");
  enter();
  expect(asked()).toEqual([""]);
  await host.answer("app.checks", NONE);
  expect(field.current).toMatchObject({ value: "", checks: NONE });
});

it("keeps a refused command with the reason, and sends it again only with Enter", async () => {
  const { field, type, enter, leave } = open();
  type("a very long command");
  enter();
  await host.refuse("app.checks", "Give the check command on one line.");
  expect(field.current).toMatchObject({
    value: "a very long command",
    refused: "Give the check command on one line.",
    isSaved: false,
  });
  leave();
  expect(asked()).toHaveLength(1);
  enter();
  expect(asked()).toHaveLength(2);
  await host.refuse("app.checks", "Give the check command on one line.");
  type("npm test");
  expect(field.current.refused).toBeNull();
});

it("sends the last of what was typed while an answer was on its way", async () => {
  const { field, type, enter, leave } = open();
  type("one");
  enter();
  type("two");
  enter();
  type("three");
  leave();
  expect(asked()).toEqual(["one"]);
  await host.answer("app.checks", { set: "one", found: null });
  expect(asked()).toEqual(["one", "three"]);
  expect(field.current.value).toBe("three");
  await host.answer("app.checks", { set: "three", found: null });
  expect(field.current).toMatchObject({ value: "three", isSaved: true });
});

it("saves what is typed when the settings close", () => {
  const { unmount, type } = open();
  type("npm run check");
  unmount();
  expect(asked()).toEqual(["npm run check"]);
});

it("knows nothing of a project that was not told yet", () => {
  act(() => useData.setState({ projects: [] }));
  const { field, type, enter } = open();
  expect(field.current.checks).toBeNull();
  type("npm test");
  enter();
  expect(asked()).toEqual([]);
});
