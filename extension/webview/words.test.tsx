// @vitest-environment jsdom
// The words of a sentence that are drawn in a way of their own (words.tsx), and the sentences of the
// settings that G8-DESIGN-8 found untrue (P2-26).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setCatalog } from "./l10n";
import {
  appliedState,
  conflictState,
  runningState,
  staleState,
  verifiedState,
} from "./runs/fixtures";
import { RunPage } from "./runs/RunPage";
import { looseValues } from "./sentence";
import { sheet, winner } from "./session/cascadeTest";
import { windowFixture } from "./session/fixture";
import { mountSession } from "./session/testHarness";
import { keep, withCode } from "./words";

const json = (path: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", path), "utf8")) as Record<
    string,
    string
  >;

afterEach(cleanup);

describe("withCode", () => {
  const args = { path: "src/a.ts", target: "src/limits.ts" };
  const drawn = (catalog: Record<string, string>, language: "en" | "ko") => {
    setCatalog(language, catalog, {});
    return render(<p>{withCode("session.whereAdds", args, ["path", "target"])}</p>).container
      .firstElementChild!;
  };

  it("draws the marked arguments as code, and the words around them as words", () => {
    const line = drawn(json("webview/l10n/session.en.json"), "en");
    expect(line.textContent).toBe("src/a.ts now imports src/limits.ts");
    expect([...line.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
      "src/a.ts",
      "src/limits.ts",
    ]);
  });

  it("keeps the particle of Korean, chosen by the word it follows, out of the code", () => {
    const line = drawn({ "session.whereAdds": "{path|이/가} 이제 {target|을/를} 가져옴" }, "ko");
    // `s` ends in a vowel when it is read (에스).
    expect(line.textContent).toBe("src/a.ts가 이제 src/limits.ts를 가져옴");
    expect(line.querySelector("code")!.textContent).toBe("src/a.ts");
  });
});

describe("keep", () => {
  /** The values of a text that stay in one piece. */
  const kept = (text: string) => {
    const { container, unmount } = render(<p>{keep(text)}</p>);
    // Nothing is added to the text or taken from it: it is found and copied as it was.
    expect(container.textContent).toBe(text);
    const values = [...container.querySelectorAll(".lm-keep")].map((value) => value.textContent);
    unmount();
    return values;
  };

  it.each([
    // The lines of the audit and of VERDICT-4.
    ["npm install · 2번 거부함(마지막 오후 10:34)", ["2번 거부함", "오후 10:34"]],
    ["LEMON에서 제어하려면 --no-daemon 없이 Codex를 시작하세요.", ["--no-daemon"]],
    ["To control it from LEMON, start Codex without --no-daemon.", ["--no-daemon"]],
    ["Codex declined it, declined 2 times, last at 10:34 PM", ["2 times", "10:34 PM"]],
  ])("keeps the values of %s", (text, values) => expect(kept(text)).toEqual(values));

  it.each([
    ["프롬프트 · 오전 9:05:07", ["오전 9:05:07"]],
    ["12월 18일 오후 2:08에 끝남", ["12월 18일 오후 2:08"]],
    ["Checked at Dec 18, 2:08 PM.", ["Dec 18, 2:08 PM"]],
    // As Intl writes it in newer engines, with a narrow no-break space.
    ["at 2:08\u202fPM", ["2:08\u202fPM"]],
    ["오후 2:31, 16분 5초 걸림", ["오후 2:31", "16분 5초"]],
    ["2:31 PM after 6m 12s", ["2:31 PM", "6m 12s"]],
    ["after 1 h 5 min away", ["1 h 5 min"]],
    ["12 min ago", ["12 min"]],
  ])("a time, and how long: %s", (text, values) => expect(kept(text)).toEqual(values));

  it.each([
    ["LEMON이 파일 31개를 읽어 모듈 5개를 찾았습니다", ["파일 31개", "모듈 5개"]],
    ["npm test 49개 중 49개 통과", ["49개 중 49개"]],
    // As a Run says it after the command: the particle begins the text.
    ["가 52개 중 52개를 통과했습니다.", ["52개 중 52개"]],
    ["npm test passed 49 of 49 on attempt 2", ["49 of 49"]],
    ["add.ts · 27–33번 줄", ["27–33번 줄"]],
    ["You changed lines 30–31 at 11:25 PM", ["lines 30–31", "11:25 PM"]],
    ["2 commands people type, 2 files and 1 decision", ["2 commands", "2 files", "1 decision"]],
    ["1,200 files", ["1,200 files"]],
  ])("a count with its word: %s", (text, values) => expect(kept(text)).toEqual(values));

  // A Korean particle goes with the sign before it as with a word (rules-list-edit-*-ko).
  it("a sign with the particle after it", () => {
    expect(kept("적용됩니다. >, >>, 2>, &>로 파일을 쓰거나")).toEqual(["&>로"]);
    expect(kept("with >, >>, 2> or &>, or passes")).toEqual([]);
  });

  it.each([
    "month key used UTC, so 23:30 on the 31st counted",
    "CSV import breaks on 31.12.2025. Accept dd.mm.yyyy",
    "Reverted #14 so far",
    "passed at 04:20, after the last change",
    "src/a-b.ts and package-lock.json",
    "a - b",
    "expense-cli 2.4.1 was read",
    "Always allow npm install date-fns@4 here",
    "",
  ])("leaves %j to break where it can", (text) => expect(kept(text)).toEqual([]));

  it("draws them on one line, on every page", () => {
    const { container } = render(<p>{keep("오후 10:34")}</p>);
    const styles = sheet("extension/webview/webview.css");
    expect(winner(styles, container.querySelector(".lm-keep")!, "white-space", 220)).toBe("nowrap");
  });
});

describe("every value of a page stays in one piece", () => {
  const styles = sheet(
    "extension/webview/webview.css",
    ...["session/session", "steps/steps", "risk/risk", "approval/approval", "remote/remote"].map(
      (name) => `extension/webview/${name}.css`,
    ),
    "extension/webview/runs/runs.css",
  );

  it.each(["live", "empty", "first"] as const)("of the session window (%s)", (view) => {
    const page = mountSession(windowFixture(view));
    expect(looseValues(page.container, styles)).toEqual([]);
    page.language("ko");
    expect(page.container.querySelector(".lm-keep")).not.toBeNull();
    expect(looseValues(page.container, styles)).toEqual([]);
  });

  it.each([
    ["running", runningState],
    ["conflict", conflictState],
    ["verified", verifiedState],
    ["stale", staleState],
    ["applied", appliedState],
  ])("of the Run tab (%s)", (_, state) => {
    for (const language of ["en", "ko"] as const) {
      const catalog = Object.assign(
        {},
        ...["run", "steps", "usage", "session", "remote"].map((area) =>
          json(`webview/l10n/${area}.${language}.json`),
        ),
      ) as Record<string, string>;
      setCatalog(language, catalog, {});
      const api = { postMessage: () => {}, getState: () => undefined, setState: () => {} };
      const { container, unmount } = render(
        <RunPage language={language} state={state()} api={api} subscribe={() => () => {}} />,
      );
      expect(container.querySelector(".lm-keep")).not.toBeNull();
      expect(looseValues(container, styles)).toEqual([]);
      unmount();
    }
  });
});

describe("the settings", () => {
  it("say what a new task does on its own and what it asks first, as its values do", () => {
    // One of the values is `ask`: "tools a new task may use without asking" was not true of it.
    expect(json("package.nls.json")["config.tools"]).toBe(
      "What a new task may do on its own, and what it asks you first.",
    );
    expect(json("package.nls.ko.json")["config.tools"]).toBe(
      "새 작업이 스스로 할 수 있는 일과 먼저 물어볼 일입니다.",
    );
  });
});
