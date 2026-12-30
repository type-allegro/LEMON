// @vitest-environment jsdom
// The names of git in a sentence, and what git wrote below one.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { Phrase, Refused } from "./parts.tsx";

afterEach(() => {
  cleanup();
  setLanguage("en");
});

it("draws the names in a sentence as code, wherever a language has them", () => {
  const code = { remote: "origin", branch: "feat/$1-{x}" };
  const sentence = <Phrase text="git.push.ask" args={{ count: 2 }} code={code} />;
  const { container, unmount } = render(sentence);
  expect(container.textContent).toBe(
    "Push 2 commits to the branch feat/$1-{x} of the remote origin?",
  );
  const names = () => [...document.querySelectorAll("code")].map((one) => one.textContent);
  expect(names()).toEqual(["feat/$1-{x}", "origin"]);
  unmount();
  setLanguage("ko");
  render(sentence);
  expect(document.body.textContent).toBe(
    "원격 저장소 origin의 feat/$1-{x} 브랜치에 커밋 2개를 푸시할까요?",
  );
  expect(names()).toEqual(["origin", "feat/$1-{x}"]);
});

it("keeps the lines of a hook as they are, below the sentence", () => {
  render(<Refused why={"A hook stopped the commit:\nsrc/a.ts\n  12:3  error\n\n1 problem"} />);
  const alert = screen.getByRole("alert");
  expect(alert.querySelector("p")?.textContent).toBe("A hook stopped the commit:");
  const lines = screen.getByRole("group", { name: "Output of git" });
  expect(lines.textContent).toBe("src/a.ts\n  12:3  error\n\n1 problem");
  expect(lines.tabIndex).toBe(0);
  cleanup();
  render(<Refused why="No remote." />);
  expect(document.querySelector("pre")).toBeNull();
});
