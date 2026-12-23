// @vitest-environment jsdom
// The person's own session and Git's (docs/extension.md section 6.4): WHY says what the person did, a
// revert as a revert and only a save as one, no plan is awaited of a session no agent works in, and
// its title and the line under it say two things.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Coded, EventDetail, JournalEvent } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const merge = (files: Record<string, Record<string, string>>) =>
  Object.assign({}, ...Object.values(files));
const english = merge(
  import.meta.glob<Record<string, string>>("../l10n/*.en.json", { eager: true, import: "default" }),
);
beforeEach(() => setCatalog("en", english, {}));
afterEach(() => setCatalog("en", english, {}));

const event = (
  id: number,
  detail: Record<string, unknown>,
  summary: string,
  over: Partial<JournalEvent> = {},
): JournalEvent => ({
  ...windowFixture().selected!.events[0]!,
  id,
  seq: id,
  episode: id < 20 ? 1 : 2,
  actor: "person",
  step: null,
  call: null,
  summary,
  summaryCode: null,
  kind: detail.kind as JournalEvent["kind"],
  detail: detail as EventDetail,
  ...over,
});
const edit = (id: number, path: string, summary: string, via?: number) =>
  event(id, { kind: "edit", path, added: 1, removed: 2, ...(via ? { via } : {}) }, summary);
const saved = (id: number, path = "src/app.js") => edit(id, path, `Edited ${path} (+1 -2)`);
/** What the host stores of a revert: its own event, then the edit of each file it wrote. */
const reverted = (id: number, target: string, path = "src/money.js") => {
  const text = `Reverted ${target} (1 file)`;
  const args = { target, files: 1, count: 1 };
  return [
    event(id, { kind: "revert", revert: "r1", target: {}, files: [path] }, text, {
      summaryCode: { code: "revert.summary", args, text } as Coded,
    }),
    edit(id + 1, path, `Reverted ${path} (+1 -2)`, id),
  ];
};

function own(events: JournalEvent[], actor: "person" | "git" = "person"): SessionWindowState {
  const state = structuredClone(windowFixture());
  const selected = state.selected!;
  const title = actor === "person" ? "Your edits" : "Commits";
  Object.assign(selected.session, { actor, tool: actor, title, now: null, plan: [] });
  const [episode] = selected.episodes;
  selected.episodes = [1, 2].map((id) => ({
    ...episode!,
    id,
    number: id,
    actor,
    title,
    instruction: null,
    via: null,
  }));
  Object.assign(selected, { events, steps: [], approvals: [], risk: [], editingNow: null });
  return state;
}
const why = () => document.querySelectorAll(".session-now > div")[1]!;
const words = () => why().querySelector(".session-now-text")!.textContent;

describe("WHY of the person's own session", () => {
  it.each([
    ["episode #14", "episode #14", "에피소드 #14를"],
    ["session Raise the limit", "the session Raise the limit", "Raise the limit 세션을"],
    ["edit in src/money.js (#14)", "the edit in src/money.js (#14)", "#14의 src/money.js 수정을"],
    ["Run #7", "Run #7", "격리 실행 #7을"],
  ])("a revert of %s is no save", (target, en, ko) => {
    const view = mountSession(own([saved(10), ...reverted(20, target)]));
    expect(words()).toBe(`You reverted ${en}`);
    expect(why().textContent).toContain("Fact");
    view.language("ko");
    expect(words()).toBe(`${ko} 되돌렸습니다`);
  });

  it("a save after the revert is what the person did last", () => {
    mountSession(own([...reverted(10, "episode #14"), saved(20)]));
    expect(words()).toBe("You saved src/app.js in VS Code");
  });

  it("names the file when the event of the revert is not loaded", () => {
    mountSession(own(reverted(20, "episode #14").slice(1)));
    expect(words()).toBe("You reverted src/money.js");
  });
});

describe("a session no agent works in", () => {
  const plan = () => document.querySelector(".session-plan-region");

  it("has no PLAN, an agent's has", () => {
    const view = mountSession(own([saved(10)]));
    expect(plan()).toBeNull();
    expect(document.body.textContent).not.toContain(
      "The agent has not listed the steps of its plan yet.",
    );
    view.update(own([], "git"));
    expect(plan()).toBeNull();
    view.update(windowFixture());
    expect(plan()).not.toBeNull();
  });

  it("says who in the line under the title in other words than the title", () => {
    const view = mountSession(own([saved(10)]));
    const title = () => document.querySelector("h1")!.textContent!;
    const line = () => document.querySelector(".session-live-header .session-meta")!.textContent!;
    for (const language of ["en", "ko"] as const) {
      view.language(language);
      expect(title().length).toBeGreaterThan(0);
      expect(line()).not.toContain(title());
    }
  });
});
