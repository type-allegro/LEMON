// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Now } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const activities: Now["activity"][] = [
  "approval",
  "question",
  "step",
  "command",
  "edit",
  "read",
  "writing",
  "thinking",
  "idle",
  "ended",
  "paused",
];

it.each(activities)("W6 shows %s with provenance and the reason and file", (activity) => {
  const state = windowFixture();
  const current = state.selected!.session.now!;
  state.selected = {
    ...state.selected!,
    session: {
      ...state.selected!.session,
      now: {
        ...current,
        activity,
        text: { code: "fixture.activity", args: {}, text: activity.toUpperCase() },
      },
    },
  };
  const { container } = mountSession(state);
  const strip = within(container.querySelector<HTMLElement>(".session-now")!);
  expect(strip.getByText(activity.toUpperCase())).toBeTruthy();
  expect(strip.getByText("WHY")).toBeTruthy();
  expect(strip.getByText("DOING")).toBeTruthy();
  expect(strip.getByText("WHERE")).toBeTruthy();
  expect(container.querySelector(".session-now .session-where")!.textContent).toBe(
    "src/commands/add.ts now imports src/budget/limits.ts",
  );
  expect(strip.getAllByText("Fact").length).toBeGreaterThanOrEqual(2);
  expect(screen.getByRole("button", { name: "Show on map" })).toBeTruthy();
});

/** The DOING line's provenance badge of a session whose Now is `now`. */
function doingBadge(now: Partial<Now>): HTMLElement {
  const state = windowFixture();
  const current = state.selected!.session.now!;
  state.selected = {
    ...state.selected!,
    session: { ...state.selected!.session, now: { ...current, ...now } },
  };
  const { container } = mountSession(state);
  const doing = within(container.querySelector<HTMLElement>(".session-now")!)
    .getByText("DOING")
    .closest("div")!;
  return doing.querySelector<HTMLElement>(".session-provenance")!;
}

it("marks the DOING line of a final message the host calls a claim as Agent claim, not Fact", () => {
  // A recorded session gone idle: `Done: <first line of its last message>` is the agent's words.
  const badge = doingBadge({
    activity: "idle",
    provenance: "claim",
    text: {
      code: "now.done",
      args: { text: "The payment mock answers after the 2 s client timeout." },
      text: "Done: The payment mock answers after the 2 s client timeout.",
    },
  });
  expect(badge.textContent).toBe("Agent claim");
  expect(badge.classList.contains("session-claim")).toBe(true);
  expect(badge.classList.contains("session-fact")).toBe(false);
});

it("keeps Fact for what LEMON saw, as the host states it", () => {
  const ended = doingBadge({
    activity: "ended",
    provenance: "fact",
    text: { code: "now.ended", args: {}, text: "Ended" },
  });
  expect(ended.textContent).toBe("Fact");
  expect(ended.classList.contains("session-fact")).toBe(true);
});

it("reads the badge from the activity when an older host sends no provenance", () => {
  const provenance = undefined;
  const idle = doingBadge({
    provenance,
    activity: "idle",
    text: { code: "now.idle", args: {}, text: "Idle" },
  });
  expect(idle.textContent).toBe("Fact");
  expect(doingBadge({ provenance, activity: "step" }).textContent).toBe("Agent claim");
  expect(doingBadge({ provenance, activity: "thinking" }).textContent).toBe("LEMON inference");
});

it("sets no mark between the file of WHERE and `Show on map`, which a narrow window puts on two rows", () => {
  const view = mountSession(windowFixture());
  const link = (name: string) => screen.getByRole("button", { name });
  for (const [language, name] of [
    ["en", "Show on map"],
    ["ko", "맵에서 보기"],
  ] as const) {
    view.language(language);
    const where = link(name).closest("dd")!;
    expect(where.textContent).toBe(`${where.querySelector(".session-where")!.textContent} ${name}`);
  }
});
