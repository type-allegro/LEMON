// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApprovalRule } from "../src/shared/session";
import { RulesList } from "./approval/RulesList";
import { setCatalog } from "./l10n";
import { windowFixture } from "./session/fixture";
import { mountSession } from "./session/testHarness";

afterEach(cleanup);

const readArea = (area: string, lang: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/${area}.${lang}.json`), "utf8"),
  ) as Record<string, string>;

describe("Korean typography and catalog rendering (P1-4, P1-5)", () => {
  it("sets word-break: keep-all for :lang(ko) in lang.css and imports it from index.tsx", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/lang.css"), "utf8");
    const entry = readFileSync(join(process.cwd(), "extension/webview/index.tsx"), "utf8");
    expect(css).toMatch(/:lang\(ko\)\s*\{[^}]*word-break:\s*keep-all;/);
    expect(css).toMatch(/:lang\(ko\)\s+code[^}]*overflow-wrap:\s*anywhere;/);
    expect(entry).toContain('import "./lang.css";');
  });

  it("renders Run agent rows in SessionList from catalog codes in Korean", () => {
    const view = mountSession(windowFixture());
    view.language("ko");
    expect(screen.getByText(/npm test 실행 중/)).toBeTruthy();
    expect(screen.getByText(/검사 1개 실패/)).toBeTruthy();
    expect(screen.queryByText(/running npm test/i)).toBeNull();
    expect(screen.queryByText(/1 check failed/i)).toBeNull();
  });

  it("localizes edit and command tool names in RulesList", () => {
    const rules: ApprovalRule[] = [
      {
        id: "r-edit",
        workspace: "w-1",
        agent: "codex",
        toolName: "Edit",
        match: { pathGlob: "src/**" },
        session: null,
        risk: [],
        created: 1,
        seq: 1,
      },
      {
        id: "r-file-change",
        workspace: "w-1",
        agent: "codex",
        toolName: "fileChange",
        match: { pathGlob: "docs/**" },
        session: null,
        risk: [],
        created: 2,
        seq: 2,
      },
      {
        id: "r-cmd",
        workspace: "w-1",
        agent: "codex",
        toolName: "command",
        match: { any: true },
        session: null,
        risk: [],
        created: 3,
        seq: 3,
      },
    ];
    setCatalog("ko", { ...readArea("approval", "en"), ...readArea("approval", "ko") });
    const { container } = render(<RulesList rules={rules} host="local" onMessage={() => {}} />);
    const matches = [...container.querySelectorAll(".ap-rule-match")].map((el) => el.textContent);
    expect(matches).toEqual(["src/ 안의 파일 수정", "docs/ 안의 파일 수정", "모든 명령 호출"]);
  });

  it("formats Korean WHERE line and Tools picker summary cleanly (P2-16 rows 12 and 21)", () => {
    const view = mountSession(windowFixture());
    view.language("ko");
    // The whole paths, as the English line keeps them (K3-3).
    expect(document.querySelector(".session-now .session-where")!.textContent).toBe(
      "src/commands/add.ts가 이제 src/budget/limits.ts를 가져옵니다",
    );
    const state = windowFixture("empty");
    view.unmount();
    const emptyView = mountSession(state);
    emptyView.language("ko");
    // The chip counts; the whole list, with the Korean separator, is its tooltip (N3-P2-7).
    const summary = screen.getByText("도구 4 · 승인 2").closest("summary")!;
    expect(summary.getAttribute("title")).toBe("도구: 읽기 · 수정 · Bash(승인) · 웹(승인)");
  });
});
