// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Process } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

function processOf(overrides: Partial<Process>): Process {
  return {
    mode: "direct",
    cwd: "/work",
    state: "idle",
    turn: null,
    pid: null,
    paused: false,
    tools: { edit: "ask", bash: "ask", web: "ask" },
    model: "gpt-6.3-astra",
    started: 1,
    ended: null,
    exit: null,
    error: null,
    ...overrides,
  };
}

function withProcess(process: Process, control: "driven" | "attached") {
  const state = windowFixture();
  state.selected = {
    ...state.selected!,
    session: { ...state.selected!.session, control, process },
  };
  return state;
}

const systemError = {
  code: "session.error.systemError",
  args: { tool: "Codex" },
  text: "Codex reported a system error for this thread.",
};
const exited = {
  code: "session.error.exited",
  args: { tool: "Claude Code", code: "1", line: "rate limit" },
  text: "Claude Code exited with code 1. rate limit",
};

it("E1 shows the error of an attached Codex thread in system error, in English and Korean", () => {
  const view = mountSession(
    withProcess(processOf({ state: "idle", error: systemError }), "attached"),
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "Codex reported a system error for this thread.",
  );
  view.language("ko");
  expect(screen.getByRole("alert").textContent).toBe(
    "Codex가 이 스레드에 시스템 오류를 보고했습니다.",
  );
});

it("E2 shows the error of a driven session whose process ended with one, in English and Korean", () => {
  const view = mountSession(
    withProcess(processOf({ state: "failed", exit: 1, ended: 2, error: exited }), "driven"),
  );
  // LEMON's sentence, then what the agent said, quoted on a line of its own (N4-P2-3).
  const alert = () => screen.getByRole("alert");
  expect(alert().querySelector(".session-error-text")?.textContent).toBe(
    "Claude Code exited with code 1.",
  );
  expect(alert().querySelector("q.session-error-said")?.textContent).toBe("rate limit");
  view.language("ko");
  expect(alert().querySelector(".session-error-text")?.textContent).toBe(
    "Claude Code가 코드 1로 종료되었습니다.",
  );
  expect(alert().querySelector("q.session-error-said")?.textContent).toBe("rate limit");
});

it("E3 shows no error line when the process has none", () => {
  mountSession(withProcess(processOf({}), "attached"));
  expect(screen.queryByRole("alert")).toBeNull();
});
