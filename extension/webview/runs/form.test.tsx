// @vitest-environment jsdom
// The New Run form (docs/extension.md section 14.7): the task, 1 to 6 agents with a tool, model
// and extra instruction each, the verify command and the host; `Start` posts `newRun`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWebview } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { MAX_AGENTS, NewRunForm, type RunFormHostChoice } from "./NewRunForm";

beforeEach(() =>
  setCatalog(
    "en",
    JSON.parse(
      readFileSync(join(process.cwd(), "extension/webview/l10n/run.en.json"), "utf8"),
    ) as Record<string, string>,
  ),
);
afterEach(cleanup);

const local: RunFormHostChoice = {
  id: "local",
  label: "This computer",
  folders: [{ workspace: "ws-synthetic", label: "synthetic", verify: "npm test" }],
  folder: "ws-synthetic",
};
const desktop: RunFormHostChoice = {
  id: "desktop",
  label: "desktop",
  remote: true,
  folders: [{ workspace: "dw-synthetic", label: "~/synthetic", verify: "" }],
  folder: "dw-synthetic",
};

function form(props: Partial<Parameters<typeof NewRunForm>[0]> = {}) {
  const posted: FromWebview[] = [];
  render(<NewRunForm hosts={[local]} post={(m) => posted.push(m)} {...props} />);
  return posted;
}

const type = (label: string | RegExp, value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[index]!, { target: { value } });
const start = () => screen.getByRole("button", { name: "Start" }) as HTMLButtonElement;

describe("NewRunForm", () => {
  it("posts newRun with the task, each agent's tool, model and extra instruction, and the verify command", () => {
    const posted = form();
    type("Task", "  Fix the CSV dates.  ");
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    type("Model", "synthetic-model", 1);
    type("Extra instruction", "Write the tests first.", 0);
    type("Verify command", "npm run check");
    fireEvent.click(start());
    expect(posted).toEqual([
      {
        type: "newRun",
        host: "local",
        workspace: "ws-synthetic",
        task: "Fix the CSV dates.",
        agents: [
          { tool: "claude-code", extra: "Write the tests first." },
          { tool: "codex", model: "synthetic-model" },
        ],
        verify: "npm run check",
      },
    ]);
  });

  it("allows 1 to 6 agents", () => {
    form();
    const add = screen.getByRole("button", { name: "Add agent" }) as HTMLButtonElement;
    const remove = () =>
      screen.getByRole("button", { name: "Remove agent 1" }) as HTMLButtonElement;
    expect(remove().disabled).toBe(true);
    for (let i = 1; i < MAX_AGENTS; i++) fireEvent.click(add);
    expect(screen.getAllByLabelText(/^Agent \d$/)).toHaveLength(MAX_AGENTS);
    expect(add.disabled).toBe(true);
    expect(screen.getByText(`Agents (${MAX_AGENTS} of at most ${MAX_AGENTS})`)).toBeTruthy();
    fireEvent.click(remove());
    expect(screen.getAllByLabelText(/^Agent \d$/)).toHaveLength(MAX_AGENTS - 1);
    expect(add.disabled).toBe(false);
  });

  it("keeps Start off until there is a task, as Start of the composer is (N4-P2-13), and a submit by key with no task says why", () => {
    const posted = form();
    expect(start().disabled).toBe(true);
    fireEvent.click(start());
    expect(posted).toEqual([]);
    // Blank text is no task either.
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "   " } });
    expect(start().disabled).toBe(true);
    // Ctrl+Enter in the session window submits the form without its button (requestSubmit).
    fireEvent.submit(start().closest("form")!);
    expect(posted).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe("Write the task first.");
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "Rename the helper" } });
    expect(start().disabled).toBe(false);
  });

  it("starts from the composer's task, agent and model for an isolated Run, and offers the hosts, each with its workspace", () => {
    const started = vi.fn();
    const posted = form({
      task: "Rename the helper",
      agents: [{ tool: "codex", model: "gpt-5.5-codex" }],
      hosts: [local, desktop],
      onStart: started,
    });
    expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe("gpt-5.5-codex");
    type("Host", "desktop");
    // desktop detects its own verify command when the Run starts: the field says so.
    const verify = screen.getByLabelText("Verify command") as HTMLInputElement;
    expect(verify.value).toBe("");
    expect(verify.placeholder).toBe("Detected on desktop when the Run starts");
    fireEvent.click(start());
    expect(posted).toEqual([
      {
        type: "newRun",
        host: "desktop",
        workspace: "dw-synthetic",
        task: "Rename the helper",
        agents: [{ tool: "codex", model: "gpt-5.5-codex" }],
        verify: "",
      },
    ]);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("starts on the host it is given, and keeps a verify command the person changed when the host changes", () => {
    const posted = form({ hosts: [local, desktop], host: "desktop", task: "Fix it" });
    expect((screen.getByLabelText("Host") as HTMLSelectElement).value).toBe("desktop");
    type("Verify command", "make check");
    type("Host", "local");
    expect((screen.getByLabelText("Verify command") as HTMLInputElement).value).toBe("make check");
    fireEvent.click(start());
    expect(posted).toMatchObject([
      { host: "local", workspace: "ws-synthetic", verify: "make check" },
    ]);
  });

  it("is off while the chosen host does not answer, and says so", () => {
    const posted = form({ hosts: [local, { ...desktop, down: true }], host: "desktop", task: "x" });
    expect(start().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(
      "Desktop does not answer. Start is off until it is back; what you wrote stays here.",
    );
    fireEvent.submit(screen.getByRole("form", { name: "New Run" }));
    expect(posted).toEqual([]);
    type("Host", "local");
    expect(start().disabled).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("B05-1: an empty verify command does not read as set, and says what the Run does then", () => {
    const posted = form({
      hosts: [{ ...local, folders: [{ ...local.folders[0]!, verify: "" }] }],
      task: "Fix it",
    });
    const verify = screen.getByLabelText("Verify command") as HTMLInputElement;
    const hint = () => document.getElementById(verify.getAttribute("aria-describedby")!)!;
    expect(verify.value).toBe("");
    expect(verify.placeholder).toBe("For example: npm test");
    expect(hint().textContent).toBe(
      "Runs in each worktree, then on the merged tree. Left empty, LEMON looks for one when the Run starts. If it finds none, the Run waits before the merge until you set one.",
    );
    fireEvent.change(verify, { target: { value: "npm test" } });
    expect(hint().textContent).toBe("Runs in each worktree, then on the merged tree.");
    fireEvent.click(start());
    expect(posted).toMatchObject([{ type: "newRun", verify: "npm test" }]);
  });

  it("names itself with its visible title and starts with the task in focus", () => {
    form();
    expect(screen.getByRole("heading", { name: "New Run" })).toBeTruthy();
    expect(screen.getByRole("form", { name: "New Run" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Task"));
  });
});
