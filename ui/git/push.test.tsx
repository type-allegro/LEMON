// @vitest-environment jsdom
// The push and its question.
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useShell } from "../state/shell.ts";
import { usePush } from "./push.ts";
import { later, status, useHost } from "./testing.ts";

const host = useHost();
const TARGET = { remote: "origin", branch: "main", follows: true, ahead: 2, behind: 0 };
const READY = status({ target: TARGET });
const DONE = { remote: "origin", branch: "main", commits: 2 };

let made = 0;
function open(project = `p${made++}`) {
  const { result, unmount } = renderHook(() => usePush(project));
  const push = () => act(() => void result.current.push());
  const ask = () => act(() => result.current.ask());
  return { project, line: result, unmount, push, ask };
}

it("asks first, and pushes with the second press", async () => {
  const { project, line, push, ask } = open();
  // It is about no file, so git need not look at any.
  expect(host.sent("git.status")).toEqual([{ project, files: [] }]);
  expect(line.current.form).toBe("unknown");
  await host.answer("git.status", READY);
  expect(line.current.form).toBe("ready");
  ask();
  expect(line.current.form).toBe("asks");
  expect(host.sent("git.push")).toEqual([]);
  // The second press of a double click falls on the question.
  push();
  expect(host.sent("git.push")).toEqual([]);
  later();
  push();
  push();
  expect(host.sent("git.push")).toEqual([{ project }]);
  expect(line.current).toMatchObject({ form: "asks", busy: true });
  await host.answer("git.push", DONE);
  expect(line.current).toMatchObject({ form: "pushed", busy: false, pushed: DONE });
  expect(host.sent("git.status")).toHaveLength(2);
  await host.answer("git.status", status({ target: { ...TARGET, ahead: 0 } }));
  expect(line.current.form).toBe("pushed");
});

it("pushes nothing after Cancel", async () => {
  const { line, ask } = open();
  await host.answer("git.status", READY);
  ask();
  act(() => line.current.cancel());
  expect(line.current.form).toBe("ready");
  expect(host.sent("git.push")).toEqual([]);
});

it("says that a push was done only where it was pressed", async () => {
  const first = open();
  await host.answer("git.status", READY);
  first.ask();
  later();
  first.push();
  await host.answer("git.push", DONE);
  await host.answer("git.status", status({ target: { ...TARGET, ahead: 0 } }));
  first.unmount();
  const { line } = open(first.project);
  await host.answer("git.status", status({ target: { ...TARGET, ahead: 0 } }));
  expect(line.current.form).toBe("nothing");
  // A commit that came since can be pushed again.
  act(() => line.current.known.again());
  await host.answer("git.status", READY);
  expect(line.current.form).toBe("ready");
});

it("goes back to the button with the reason of a refused push, until it is asked again", async () => {
  const { line, push, ask } = open();
  await host.answer("git.status", READY);
  ask();
  later();
  push();
  await host.refuse("git.push", "The remote has commits that are not here.");
  expect(line.current).toMatchObject({
    form: "ready",
    refused: "The remote has commits that are not here.",
  });
  ask();
  expect(line.current).toMatchObject({ form: "asks", refused: null });
  act(() => line.current.cancel());
  expect(line.current.refused).toBeNull();
});

it("asks for the answer that was lost under the same change", async () => {
  const { push, ask } = open();
  await host.answer("git.status", READY);
  ask();
  later();
  push();
  await host.refuse("git.push", "The answer took too long.", "internal");
  ask();
  later();
  push();
  const [one, two] = host.changes("git.push");
  expect(two).toBe(one);
});

it("has no button without a place to push to, and none without a commit to send", async () => {
  const first = open();
  const why = { code: "git.refused.noRemote", args: {}, text: "No remote." };
  await host.answer("git.status", status({ refused: { commit: null, push: why } }));
  expect(first.line.current).toMatchObject({ form: "nowhere", target: null });
  const second = open();
  await host.answer("git.status", status({ target: { ...TARGET, ahead: 0 } }));
  expect(second.line.current.form).toBe("nothing");
});

it("leaves the question open when the host went away under it", async () => {
  const { line, push, ask } = open();
  await host.answer("git.status", READY);
  ask();
  later();
  act(() => useShell.setState({ host: { state: "away" } }));
  push();
  expect(line.current).toMatchObject({ form: "asks", isReady: false });
  expect(host.sent("git.push")).toEqual([]);
});
