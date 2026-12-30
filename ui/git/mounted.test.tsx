// @vitest-environment jsdom
// What a part owes to the place it stands in (docs/inside.md section 7): one dark button in a card, no
// word that is said there already, Escape, and what somebody else did meanwhile.
import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { GitFile } from "../../shared/app.ts";
import { useRecorded } from "../pro/data/recorded.ts";
import { useData } from "../state/data.ts";
import { project as made } from "../state/testing.ts";
import { ChecksField, CommitBox, InitCard, PushLine } from "./index.ts";
import { look, status, useHost } from "./testing.ts";

const host = useHost();
const TARGET = { remote: "origin", branch: "main", follows: true, ahead: 2, behind: 0 };
const NOWHERE = { code: "git.refused.noRemote", args: {}, text: "No remote." };
const A: GitFile = { path: "src/a.ts", status: "modified" };
const FILES = ["src/a.ts"];

let count = 0;
let project = "";
beforeEach(() => {
  project = `mounted${count++}`;
});
const dark = () => [...document.querySelectorAll(".kit-btn-dark")].map((one) => one.textContent);
const press = (name: string | RegExp) => act(() => screen.getByRole("button", { name }).click());

it("draws a quiet push only while there is something to push", async () => {
  const { container } = render(<PushLine project={project} look="timeline" isQuiet />);
  expect(container.innerHTML).toBe("");
  await host.answer("git.status", status({ target: { ...TARGET, ahead: 0 } }));
  expect(container.innerHTML).toBe("");
  act(() => useRecorded.setState({ project, changed: 1 }));
  await host.answer(
    "git.status",
    status({ target: null, refused: { commit: null, push: NOWHERE } }),
  );
  expect(container.innerHTML).toBe("");
  act(() => useRecorded.setState({ project, changed: 2 }));
  await host.answer("git.status", status({ target: TARGET }));
  expect(screen.getByRole("button", { name: "Push 2 commits to origin/main" })).toBeTruthy();
});

it("gives the dark button to the question of a push while that is open", async () => {
  render(<CommitBox project={project} files={FILES} title="Cut months" look="canvas" />);
  const known = status({ files: [A], target: TARGET });
  // The push asks after the box has its answer.
  await host.answerAll("git.status", known);
  await host.answerAll("git.status", known);
  expect(dark()).toEqual(["CommitCtrl Enter"]);
  press(/^Push 2/);
  expect(dark()).toEqual(["Push"]);
  press("Cancel");
  expect(dark()).toEqual(["CommitCtrl Enter"]);
});

it("says why the commit is off while git has no name for it", async () => {
  render(<CommitBox project={project} files={FILES} title="Cut months" look="canvas" />);
  const known = status({ files: [A], target: TARGET, name: null, email: null });
  await host.answerAll("git.status", known);
  await host.answerAll("git.status", known);
  const commit = screen.getByRole("button", { name: /^Commit/ });
  expect(commit).toHaveProperty("disabled", true);
  expect(commit.getAttribute("aria-description")).toMatch(/^git has no name/);
});

it("asks nothing for a push while git has not said how the files are, or cannot", async () => {
  render(<CommitBox project={project} files={FILES} title="Cut months" look="canvas" />);
  expect(host.sent("git.status")).toEqual([{ project, files: FILES }]);
  await host.refuse("git.status", "git is not installed.");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(host.sent("git.status")).toHaveLength(1);
});

it("has no dark button where another part of the card has it", async () => {
  const box = { project, files: FILES, title: "Cut months", look: "timeline" } as const;
  const { unmount } = render(<CommitBox {...box} isMain={false} />);
  const known = status({ files: [A], target: TARGET });
  await host.answerAll("git.status", known);
  await host.answerAll("git.status", known);
  expect(screen.getByRole("button", { name: /^Commit/ })).toBeTruthy();
  expect(dark()).toEqual([]);
  press(/^Push 2/);
  expect(screen.getByRole("button", { name: "Push" })).toBeTruthy();
  expect(dark()).toEqual([]);
  unmount();
  render(<InitCard root="C:/made/up" look="canvas" isMain={false} onDone={() => {}} />);
  await host.answer("git.look", look());
  expect(screen.getByRole("button", { name: "Make a repository here" })).toBeTruthy();
  expect(dark()).toEqual([]);
});

it("asks git again when somebody else wrote or committed there, and keeps the field meanwhile", async () => {
  useRecorded.setState({ project, changed: 5 });
  render(<CommitBox project={project} files={FILES} title="Cut months" look="canvas" />);
  await host.answerAll("git.status", status({ files: [A] }));
  const asked = host.sent("git.status").length;
  act(() => useRecorded.setState({ changed: 6 }));
  expect(host.sent("git.status").length).toBeGreaterThan(asked);
  expect(screen.getByRole("textbox")).toBeTruthy();
  await host.answerAll("git.status", status());
  expect(screen.queryByRole("textbox")).toBeNull();
  // What happens in another project says nothing of this one.
  act(() => useRecorded.setState({ project: "another", changed: 0 }));
  const before = host.sent("git.status").length;
  act(() => useRecorded.setState({ changed: 1 }));
  expect(host.sent("git.status")).toHaveLength(before);
});

it("leaves a field with Escape and holds the key back once, and not while letters are composed", async () => {
  const closes = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
  document.addEventListener("keydown", closes);
  useData.setState({ projects: [made(project)] });
  render(<ChecksField project={project} look="canvas" />);
  const field = screen.getByRole("textbox");
  const escape = (more: KeyboardEventInit = {}) =>
    act(() => {
      const init = { key: "Escape", bubbles: true, cancelable: true, ...more };
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", init));
    });
  act(() => field.focus());
  escape({ isComposing: true });
  expect(document.activeElement).toBe(field);
  escape();
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Check command" }));
  escape();
  expect(closes.mock.results.map(({ value }) => value)).toEqual([false, true, false]);
  document.removeEventListener("keydown", closes);
});

it("names the field of a project after it, and after the folder above it", () => {
  useData.setState({ projects: [made(project)] });
  render(<ChecksField project={project} look="canvas" of={{ name: "shop-web", above: "old" }} />);
  const field = screen.getByRole("textbox", { name: "Check command of shop-web (old)" });
  expect(field.closest(".git")?.querySelector("label")?.textContent).toBe("shop-webold");
});
