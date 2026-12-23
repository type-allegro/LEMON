// @vitest-environment jsdom
// The rows of a Run that waits for a verify command (docs/extension.md section 14.4, B05-1).
import { describe, expect, it } from "vitest";
import { RUN, windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const rowOf = (container: HTMLElement, title: string) =>
  [...container.querySelectorAll<HTMLElement>("[data-session-row]")].find((row) =>
    row.textContent?.includes(title),
  )!;

describe("G8-RUNFIX-1 the session list names what a Run waits for", () => {
  it("says it in the state line and counts the row as running", () => {
    const state = windowFixture();
    // Its Run has no number yet, so it is a row of its own.
    const row = state.sessions.find((r) => r.session.id === 3)!;
    const title = "Rows of a Run";
    row.session = {
      ...row.session,
      title,
      run: "cr-7",
      state: "idle",
      ended: null,
      process: null,
      now: null,
    };
    row.pending = 0;
    const heading = (container: HTMLElement) =>
      container.querySelector(".session-group")!.textContent;
    const idle = mountSession(state);
    const before = heading(idle.container)!;
    expect(rowOf(idle.container, title).textContent).not.toContain("Needs a verify command");
    idle.unmount();

    row.runWaits = true;
    const waiting = mountSession(state);
    const line = rowOf(waiting.container, title).querySelector(".session-tone-warn")!;
    expect(line.textContent).toContain("Needs a verify command");
    const count = (text: string) => Number(/RUNNING (\d+)/.exec(text)?.[1]);
    expect(count(heading(waiting.container)!)).toBe(count(before) + 1);
    waiting.unmount();

    // A request of the session comes first.
    row.pending = 1;
    const asking = mountSession(state);
    expect(rowOf(asking.container, title).textContent).not.toContain("Needs a verify command");
  });

  it("says it once under the title of a Run's row, and its agents say what they did", () => {
    const state = windowFixture();
    for (const row of state.sessions) if (row.session.run === RUN) row.runWaits = true;
    const { container } = mountSession(state);
    const [title, ...agents] = container.querySelectorAll<HTMLElement>(".session-run button");
    expect(title!.querySelector(".session-tone-warn")!.textContent).toBe("Needs a verify command");
    expect(agents.map((line) => line.textContent)).toEqual([
      "XCodex · Running npm test for 4 s",
      "CClaude Code · 1 check failed",
    ]);
  });
});
