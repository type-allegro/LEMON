// @vitest-environment jsdom
// The page with a session a real host recorded, and the page's fixture held to what that host sends.
// tests/ext/session.test.mjs records the session with the stand-in agent and fails when the file is
// no longer what the host answers; here it goes through the extension's own `detailState`, so these
// rows are what a person sees of a real session.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { detailState, type SessionDetails } from "../../src/window/journal";
import { windowFixture } from "./fixture";
import { unlike } from "./honest.mjs";
import { mountSession } from "./testHarness";

const english: Record<string, string> = Object.assign(
  {},
  ...Object.values(
    import.meta.glob<Record<string, string>>("../l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
);

type Moments = Record<"editing" | "waiting", SessionDetails> & {
  ended: Pick<SessionDetails, "session">;
};
const recorded = (): Moments =>
  JSON.parse(
    readFileSync(join(process.cwd(), "tests/ext/fixtures/recorded-session.json"), "utf8"),
  ) as Moments;

/** The window with the recorded session selected, `after` ms after its newest edit. */
function windowOf(detail: SessionDetails, after: number): SessionWindowState {
  const now = detail.editing!.at + after;
  return {
    ...windowFixture("empty"),
    now,
    sessions: [
      {
        host: "local",
        session: detail.session,
        pending: detail.approvals.length,
        group: "running",
      },
    ],
    selected: detailState(detail, true, false, null, now),
  };
}

const text = (element: Element | null | undefined) => element?.textContent ?? null;

describe("a session a real host recorded", () => {
  it("shows the edit it is making, with its lines and its revert", () => {
    const { editing } = recorded();
    const view = mountSession(windowOf(editing, 1_000));
    const rows = view.container.querySelectorAll<HTMLElement>("[data-editing]");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(text(row.querySelector(".lm-step-kind"))).toBe("EDITING NOW");
    expect(row.textContent).toContain("add.js · lines 1–7");
    const lines = [...row.querySelectorAll("pre > span")].map((line) =>
      line.textContent?.trimEnd(),
    );
    expect(lines).toEqual([
      "lines 1–2",
      '1+const { over } = require("./limits.js");',
      '2 const { cents } = require("./money.js");',
      "lines 5–7",
      "5   ledger.push(amount);",
      '6+  if (over(amount, 10000)) console.warn("Over the monthly limit.");',
      "7   return cents(amount);",
    ]);
    // The step that lists the edit does not show it a second time.
    const others = [...view.container.querySelectorAll(".session-timeline li")].filter(
      (item) => !row.contains(item) && item.textContent?.includes("Edited src/add.js"),
    );
    expect(others).toEqual([]);

    view.language("ko");
    expect(text(row.querySelector(".lm-step-kind"))).toBe("수정 중");
    view.language("en");

    fireEvent.click(within(row).getByText("Revert this edit"));
    expect(view.posted.at(-1)).toMatchObject({
      type: "revertPreview",
      target: { kind: "edit", event: editing.editing!.event },
    });
  });

  it("says EDITED once something came after it, in the episode the edit was made in", () => {
    const { waiting } = recorded();
    expect(waiting.episodes.map((episode) => episode.id)).toHaveLength(2);
    const view = mountSession(windowOf(waiting, 1_000));
    const rows = view.container.querySelectorAll<HTMLElement>("[data-editing]");
    expect(rows).toHaveLength(1);
    expect(text(rows[0]!.querySelector(".lm-step-kind"))).toBe("EDITED");
    view.language("ko");
    expect(text(rows[0]!.querySelector(".lm-step-kind"))).toBe("수정함");
    view.language("en");
    // The session runs while its request waits: the lines stay.
    expect(rows[0]!.querySelectorAll("pre > span")).toHaveLength(7);
    // The person wrote to the agent since: the row stays under the prompt it was made for.
    const episode = rows[0]!.closest(".session-episode");
    expect(text(episode?.querySelector("summary"))).toMatch(/^Your prompt at/);
  });
});

/** The records of one list of the two recorded moments. */
const sentOf = (name: keyof SessionDetails): unknown[] =>
  Object.values(recorded()).flatMap((detail: Partial<SessionDetails>) =>
    [detail[name] ?? []].flat(),
  );

const LISTS = ["session", "episodes", "events", "steps", "decisions", "approvals"] as const;

describe("the page's fixture", () => {
  // What the recorded session does not show and a host sends all the same, with the reason.
  const ALSO = {
    "now.why.step is null": "WHY quotes the prompt until the agent reported a step (now_fact.rs)",
    "now.command is string": "a command runs (host/tests/journal/now_fact.rs)",
    "run is string": "a session of a Run (host/tests/coderun)",
    "risks[1] has the fields count, kind, severity, text; a host sends no such record":
      "the agent read a secret (host/tests/risk/counts.json)",
  };
  /** Each finding without what `ALSO` explains. */
  const strange = (found: string[]) =>
    found.filter((line) => !Object.keys(ALSO).some((also) => line.endsWith(`.${also}`)));

  it("holds only what a host sends", () => {
    const selected = windowFixture().selected!;
    expect(
      strange(
        LISTS.flatMap((name) =>
          [selected[name]].flat().flatMap((record) => unlike(record, sentOf(name), name)),
        ),
      ),
    ).toEqual([]);
  });

  it("is refused with an edit that has a version and a stored patch", () => {
    const edit = windowFixture().selected!.events.find((event) => event.kind === "edit")!;
    const both = { ...edit, detail: { ...edit.detail, patch: "+x\n" } };
    expect(unlike(both, sentOf("events"), "event")).toEqual([
      expect.stringMatching(
        /^event\.detail has the fields added, kind, patch, path, removed, version;/,
      ),
    ]);
  });

  it("lists sessions a host sends", () => {
    const rows = windowFixture().sessions;
    const found = rows.flatMap(({ session }) =>
      unlike(session, sentOf("session"), `session ${session.id}`),
    );
    expect(strange(found)).toEqual([]);
    // Each exception is one the fixture needs.
    for (const also of Object.keys(ALSO))
      expect(found.some((line) => line.endsWith(also))).toBe(true);
  });

  it("says its sentences by codes the page has", () => {
    const codes = new Set<string>();
    const walk = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      if ("code" in value && typeof value.code === "string") codes.add(value.code);
      Object.values(value).forEach(walk);
    };
    walk(windowFixture().selected);
    walk(windowFixture().sessions);
    const said = new Set(Object.keys(english).map((key) => key.replace(/#.*$/, "")));
    expect([...codes].filter((code) => code !== "" && !said.has(code))).toEqual([]);
  });
});
