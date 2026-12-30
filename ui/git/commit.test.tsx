// @vitest-environment jsdom
// What goes to the host for a commit, and what the box knows before and after it.
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { GitFile } from "../../shared/app.ts";
import { useShell } from "../state/shell.ts";
import { useCommit, useSet } from "./commit.ts";
import { tellChanged } from "./status.ts";
import { later, status, useHost } from "./testing.ts";

const host = useHost();
const SHA = "4f9b4dd8c0ffee00000000000000000000000000";
const FILES = ["src/a.ts", "src/b.ts"];
const A: GitFile = { path: "src/a.ts", status: "modified" };
const B: GitFile = { path: "src/b.ts", status: "added" };
const DIFFERS = status({ files: [A, B] });

let made = 0;
/** A project that no other test has said anything of. */
function open(project = `p${made++}`, title = "Cut months in UTC") {
  const { result, unmount } = renderHook(() => useCommit(project, FILES, title));
  const press = () => act(() => void result.current.press());
  return { project, box: result, unmount, press };
}

it("commits the files with the message as it was written, and asks git again", async () => {
  const { project, box, press } = open();
  expect(host.sent("git.status")).toEqual([{ project, files: FILES }]);
  expect(box.current).toMatchObject({ status: null, count: 0, message: "Cut months in UTC" });
  // Nothing is known yet, so nothing goes out.
  press();
  await host.answer("git.status", DIFFERS);
  expect(box.current).toMatchObject({ count: 2, off: false });

  act(() => box.current.type("Cut months in UTC\n\n  The three commands share it.\n"));
  press();
  expect(box.current.busy).toBe(true);
  press();
  expect(host.sent("git.commit")).toEqual([
    { project, files: FILES, message: "Cut months in UTC\n\n  The three commands share it." },
  ]);
  await host.answer("git.commit", { commit: SHA, files: [A, B] });
  // What differed before the commit is not known to differ after it.
  expect(box.current).toMatchObject({ status: null, count: 0, busy: false });
  expect(box.current.made).toEqual({ commit: SHA, files: [A, B] });
  expect(host.sent("git.status")).toHaveLength(2);
  await host.answer("git.status", status());
  expect(box.current).toMatchObject({ count: 0, message: "Cut months in UTC" });
  expect(box.current.made?.commit).toBe(SHA);
});

it("shows a commit of before for as long as nothing differs since", async () => {
  const first = open();
  await host.answer("git.status", DIFFERS);
  first.press();
  await host.answer("git.commit", { commit: SHA, files: [A, B] });
  await host.answer("git.status", status());
  first.unmount();
  const { box } = open(first.project);
  expect(box.current.made?.commit).toBe(SHA);
  await host.answer("git.status", status({ files: [A] }));
  expect(box.current).toMatchObject({ made: null, count: 1 });
});

it("keeps a message while it is hidden, also an empty one, and sends none without words", async () => {
  const first = open();
  act(() => first.box.current.type("Share one way"));
  first.unmount();
  const second = open(first.project);
  expect(second.box.current.message).toBe("Share one way");
  // The title of another set has a message of its own.
  expect(open(first.project, "Other").box.current.message).toBe("Other");
  act(() => second.box.current.type(" \n"));
  await host.answer("git.status", DIFFERS);
  expect(second.box.current.off).toBe(true);
  second.press();
  act(() => second.box.current.type(""));
  second.unmount();
  expect(open(first.project).box.current.message).toBe("");
  expect(host.sent("git.commit")).toEqual([]);
});

it("gives only the name or the e-mail that git does not have", async () => {
  const { project, box, press } = open();
  await host.answer("git.status", { ...DIFFERS, email: null });
  expect(box.current.who).toMatchObject({ isAsked: true, isMissing: true, given: {} });
  expect(box.current.who.fields.name.value).toBe("One");
  expect(box.current.off).toBe(true);
  press();
  expect(host.sent("git.commit")).toEqual([]);
  act(() => box.current.who.fields.email.onType(" two@example.com "));
  expect(box.current.off).toBe(false);
  press();
  expect(host.sent("git.commit")).toEqual([
    { project, files: FILES, message: "Cut months in UTC", email: "two@example.com" },
  ]);
});

it("keeps the message and the reason of a refused commit, and looks at the files again", async () => {
  const { box, press } = open();
  await host.answer("git.status", DIFFERS);
  act(() => box.current.type("Share one way"));
  press();
  await host.refuse("git.commit", "A hook of this repository stopped the commit:\n2 errors");
  expect(box.current.refused).toBe("A hook of this repository stopped the commit:\n2 errors");
  expect(box.current).toMatchObject({ message: "Share one way", count: 2, off: false, made: null });
  expect(host.sent("git.status")).toHaveLength(2);
  later();
  press();
  expect(box.current.refused).toBeNull();
  const [one, two] = host.changes("git.commit");
  expect(two).not.toBe(one);
});

it("asks for the answer that was lost under the same change", async () => {
  const { box, press } = open();
  await host.answer("git.status", DIFFERS);
  press();
  await host.refuse("git.commit", "The answer took too long.", "internal");
  later();
  press();
  const [one, two] = host.changes("git.commit");
  expect(two).toBe(one);
  await host.answer("git.commit", { commit: SHA, files: [A, B] });
  expect(box.current.made?.commit).toBe(SHA);
});

it("commits nothing where git cannot, where nothing differs and without the host", async () => {
  const stopped = { code: "git.refused.merge", args: {}, text: "Finish the merge first." };
  const first = open();
  await host.answer("git.status", { ...DIFFERS, refused: { commit: stopped, push: null } });
  expect(first.box.current.stopped).toEqual(stopped);
  first.press();
  const second = open();
  await host.answer("git.status", status());
  second.press();
  const third = open();
  await host.answer("git.status", DIFFERS);
  act(() => useShell.setState({ host: { state: "away" } }));
  expect(third.box.current.off).toBe(true);
  third.press();
  expect(host.sent("git.commit")).toEqual([]);
});

it("does not count what git said before another part committed, and stays through a push", async () => {
  const { project, box } = open();
  await host.answer("git.status", DIFFERS);
  act(() => tellChanged(project, "pushes"));
  expect(host.sent("git.status")).toHaveLength(2);
  expect(box.current.count).toBe(2);
  await host.answer("git.status", DIFFERS);
  act(() => tellChanged(project, "commits"));
  expect(box.current).toMatchObject({ status: null, count: 0 });
  await host.answer("git.status", status({ files: [B], more: 3 }));
  expect(box.current.count).toBe(4);
});

it("holds the field while git is asked about a set that grew, and says nothing of it", async () => {
  const project = `p${made++}`;
  const { result, rerender } = renderHook(
    ({ files }) => useCommit(project, files, "Cut months in UTC"),
    { initialProps: { files: FILES } },
  );
  await host.answer("git.status", { ...DIFFERS, name: null });
  rerender({ files: [...FILES, "src/c.ts"] });
  expect(result.current).toMatchObject({ status: null, count: 0, isWriting: true, off: true });
  expect(result.current.who.isAsked).toBe(true);
  act(() => void result.current.press());
  expect(host.sent("git.commit")).toEqual([]);
  await host.answer("git.status", DIFFERS);
  expect(result.current).toMatchObject({ count: 2, isWriting: true, off: false });
  act(() => void result.current.press());
  expect(host.sent("git.commit")).toMatchObject([{ files: [...FILES, "src/c.ts"] }]);
  await host.answer("git.commit", { commit: SHA, files: [A, B] });
  expect(result.current).toMatchObject({ isWriting: false });
  expect(result.current.made?.commit).toBe(SHA);
});

it("takes a set for another one when no file of before is in it, or its title is another", () => {
  const { result, rerender } = renderHook(({ files, title }) => useSet("one", files, title), {
    initialProps: { files: ["a", "b"], title: "Cut months" },
  });
  const numbers = [result.current];
  for (const next of [
    { files: ["a", "b"], title: "Cut months" },
    { files: ["b", "c"], title: "Cut months" },
    { files: ["d"], title: "Cut months" },
    { files: ["d"], title: "Other" },
  ]) {
    rerender(next);
    numbers.push(result.current);
  }
  expect(numbers).toEqual([0, 0, 0, 1, 2]);
});

it("says why git could not be asked", async () => {
  const { box } = open();
  await host.refuse("git.status", "git is not installed.");
  expect(box.current.known).toMatchObject({ status: null, asking: false });
  expect(box.current.known.problem?.message).toBe("git is not installed.");
  act(() => box.current.known.again());
  await host.answer("git.status", DIFFERS);
  expect(box.current.known.problem).toBeNull();
  expect(box.current.count).toBe(2);
});
