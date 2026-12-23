// @vitest-environment jsdom
// The B15 re-audit of the session window, the start screen, the composer, the approval card, the
// context rail, the session list and the remote rail (G8-UIPOL-4): each finding where the DOM or
// the stylesheet can show it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Episode, JournalEvent } from "../../src/shared/journal";
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import type { Step } from "../../src/shared/session";
import { setCatalog } from "../l10n";
import { matchLabel, menuPlace } from "../approval/model";
import { stateText } from "../remote/presentation";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const stylesheet = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const webview = stylesheet("extension/webview/webview.css");
const session = stylesheet("extension/webview/session/session.css");
const approval = stylesheet("extension/webview/approval/approval.css");

/** The declarations of the rule whose selector list is exactly `selector`; the last one by default. */
function rule(css: string, selector: RegExp, which: "first" | "last" = "last"): string {
  const pattern = new RegExp(`(?:^|\\}|\\*/)\\s*${selector.source}\\s*\\{([^}]*)\\}`, "g");
  const found = Array.from(css.matchAll(pattern));
  expect(found.length, `no rule ${selector.source}`).toBeGreaterThan(0);
  return found[which === "first" ? 0 : found.length - 1]![1]!;
}

const KEYS = { approve: "Alt+A", deny: "Alt+D", send: "Ctrl+Enter", pause: "Ctrl+Shift+P" };

const english = Object.assign(
  {},
  ...Object.values(
    import.meta.glob<Record<string, string>>("../l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
) as Record<string, string>;
const korean = Object.assign(
  {},
  english,
  ...Object.values(
    import.meta.glob<Record<string, string>>("../l10n/*.ko.json", {
      eager: true,
      import: "default",
    }),
  ),
) as Record<string, string>;

function desktop(patch: Partial<HostView> = {}): HostView {
  return {
    id: "desktop",
    label: "desktop",
    fingerprint: "SHA256:ab12",
    state: "connected",
    rttMs: 23,
    lostAt: null,
    retryInMs: null,
    attempt: null,
    events: { received: 412, waiting: false, last: null },
    clockOffsetMs: 0,
    back: null,
    reconciled: null,
    ...patch,
  };
}

/** The live fixture as a session on desktop; the map of desktop's folder has not arrived. */
function onDesktop(host: HostView = desktop()): SessionWindowState {
  const state = windowFixture();
  state.hosts.push(host);
  state.workspaces.push({ host: "desktop", workspace: { ...state.workspaces[0]!.workspace } });
  state.selected!.host = "desktop";
  state.selected!.session = { ...state.selected!.session, host: "desktop" };
  state.selected!.approvals = state.selected!.approvals.map((item) => ({
    ...item,
    host: "desktop",
  }));
  state.sessions = state.sessions.map((row, index) =>
    index === 0 ? { ...row, host: "desktop", session: { ...row.session, host: "desktop" } } : row,
  );
  state.miniMap = null;
  return state;
}

describe("N-P2-5, P1-1, N-P2-6: one rule decides every page's buttons", () => {
  it("rests a secondary button on the theme's secondary border, not the primary's blue", () => {
    const shared = rule(
      webview,
      /button:is\(\.secondary, \.ap-secondary, \.rn-btn\.secondary, \.rv-btn\.secondary, \.ch-btn\.secondary\),\s*\.session-window\s*button:not\([^)]*\),\s*\.session-popup > summary/,
    );
    expect(shared).toMatch(
      /border-color:\s*var\(\s*--vscode-button-secondaryBorder,\s*var\(--vscode-button-border, var\(--vscode-contrastBorder, transparent\)\)\s*\)/,
    );
    // The primaries are not secondaries: the window's rule leaves them out.
    const own = /\.session-window\s*button:not\(([^)]*)\),\s*\.session-popup > summary \{/.exec(
      webview,
    )![1]!;
    for (const name of [".session-primary", ".ap-primary", ".session-icon"])
      expect(own).toContain(name);
    // The window's base rule no longer paints the primary's border on every button.
    const base = /\.session-popup > summary \{([^}]*padding: 2px 7px;[^}]*)\}/.exec(webview)![1]!;
    expect(base).toMatch(/border-width:\s*1px;\s*border-style:\s*solid/);
    expect(base).not.toMatch(/--vscode-button-border/);
    // An icon button has no border at rest; focus draws the outline.
    expect(rule(webview, /\.session-window button\.session-icon/)).toMatch(
      /border-color:\s*transparent/,
    );
    // The approval card's Deny takes the shared rule, not a border of its own.
    expect(rule(approval, /\.ap-secondary/, "first")).not.toMatch(/border/);
  });

  it("rings the primary with the active border, focus outside it; no ring on a chosen segment", () => {
    const primaries =
      /button:is\(\s*\.primary,\s*\.session-primary,\s*\.ap-primary,\s*\.rn-btn:not\(\.secondary, \.danger, \.outline, \.link\),\s*\.rv-btn:not\(\.secondary\),\s*\.ch-btn:not\(\.secondary\)\s*\):not\(:disabled\)/;
    // N3-P2-8: a chosen segment keeps its 1px active border and its check; the ring is the
    // primary's alone (audit3.test.tsx reads the cascade).
    const ring = rule(webview, primaries);
    expect(ring).toMatch(
      /box-shadow:\s*0 0 0 2px var\(--vscode-contrastActiveBorder, transparent\)/,
    );
    const focus = rule(webview, new RegExp(`${primaries.source}:focus-visible`));
    expect(focus).toMatch(/outline-offset:\s*3px/);
    // The card's own focus rule no longer pulls Approve's outline onto its ring.
    expect(approval).not.toMatch(/\.ap-primary:focus-visible/);
  });

  it("draws Approve's and Deny's keys as key chips in the button's color", () => {
    mountSession(windowFixture(), { keys: KEYS });
    const approve = screen.getByRole("button", { name: "Approve Alt+A" });
    expect(approve.querySelector("kbd")?.textContent).toBe("Alt+A");
    const deny = screen.getByRole("button", { name: /^Deny Alt\+D/ });
    expect(deny.querySelector("kbd")?.textContent).toBe("Alt+D");
    expect(rule(webview, /button kbd/, "first")).toMatch(/border-color:\s*currentColor/);
    expect(rule(webview, /\.session-window button kbd/)).toMatch(/border-color:\s*currentColor/);
  });
});

describe("N-P2-16: one look for every <select>", () => {
  it("uses the theme's dropdown colors, the buttons' height, padding and radius, focus on :focus-visible", () => {
    const select = rule(webview, /select/, "first");
    expect(select).toMatch(/color:\s*var\(--vscode-dropdown-foreground/);
    expect(select).toMatch(/background:\s*var\(--vscode-dropdown-background/);
    expect(select).toMatch(/border:\s*1px solid\s*var\(\s*--vscode-dropdown-border,/);
    expect(select).toMatch(/padding:\s*2px 7px/);
    expect(select).toMatch(/border-radius:\s*3px/);
    expect(select).toMatch(/min-height:\s*24px/);
    expect(rule(webview, /select:focus-visible/, "first")).toMatch(
      /outline:\s*1px solid var\(--vscode-focusBorder/,
    );
    // No component rule of these screens gives a select the input's look over it.
    expect(webview).not.toMatch(/\.session-window :is\(input, textarea, select\)/);
    expect(approval).not.toMatch(/\.ap-field select/);
  });
});

describe("N-P2-34: an idle session LEMON does not drive has no Pause or Stop", () => {
  it("shows neither, and the keys and the footer do not offer them", () => {
    const state = windowFixture();
    state.selected!.session = { ...state.selected!.session, state: "idle", control: "observed" };
    state.selected!.approvals = [];
    const view = mountSession(state, { keys: KEYS });
    const header = view.container.querySelector(".session-live-header") as HTMLElement;
    expect(within(header).queryByRole("button", { name: /^Pause/ })).toBeNull();
    expect(within(header).queryByText("Stop")).toBeNull();
    view.key("pause");
    view.key("stop");
    expect(view.posted.filter((message) => ["pause", "stop"].includes(message.type))).toEqual([]);
    expect(view.container.querySelector("footer")?.textContent).not.toContain("Pause");
  });

  it("keeps Pause for a driven idle session, which pauses before its next turn (section 7.1)", () => {
    const state = windowFixture();
    state.selected!.session = { ...state.selected!.session, state: "idle", control: "driven" };
    state.selected!.approvals = [];
    const view = mountSession(state, { keys: KEYS });
    const header = view.container.querySelector(".session-live-header") as HTMLElement;
    expect(within(header).getByRole("button", { name: /^Pause/ })).toBeTruthy();
  });
});

describe("N-P2-1, K-7, N-P1-6: the header keeps two lines", () => {
  it("writes the meta as parts that each carry their own separator, whole in the tooltip", () => {
    const view = mountSession(windowFixture());
    const meta = () => view.container.querySelector(".session-live-meta") as HTMLElement;
    const check = () => {
      const parts = Array.from(meta().querySelectorAll(":scope > .session-meta-part"));
      expect(parts.length).toBeGreaterThan(3);
      for (const [index, part] of parts.entries()) {
        // No part starts with `·`: a line never opens with a separator, whichever part wraps.
        expect(part.textContent!.startsWith("·")).toBe(false);
        expect(part.textContent!.trim().startsWith("·")).toBe(false);
        const sep = part.querySelector(".session-meta-sep");
        expect(sep === null).toBe(index === parts.length - 1);
      }
      expect(meta().getAttribute("title")).toBe(meta().textContent);
    };
    check();
    expect(meta().querySelector(".session-meta-model")?.textContent).toContain("claude-sonnet-5");
    view.language("ko");
    check();
    // The title line holds the title, the state and the risk mark; nothing else makes a third line.
    const title = view.container.querySelector(".session-live-title") as HTMLElement;
    expect(Array.from(title.children).map((child) => child.className.split(" ")[0])).toEqual([
      "session-ellipsis",
      "session-state-chip",
      "rk-mark",
    ]);
    expect(view.container.querySelector(".session-live-header .rk-chips")).toBeNull();
  });

  it("keeps the meta on one line, the less important parts giving way first", () => {
    const meta = rule(webview, /\.session-live-meta/, "first");
    expect(meta).toMatch(/white-space:\s*nowrap/);
    expect(meta).toMatch(/overflow:\s*hidden/);
    expect(rule(webview, /\.session-meta-part/, "first")).toMatch(/flex:\s*none/);
    // They give way whole, least important first, and only the last of them left is cut
    // (headerFit.test.tsx measures the order).
    expect(rule(webview, /\.session-meta-part\[data-fit="drop"\]/)).toMatch(/display:\s*none/);
    expect(rule(webview, /\.session-meta-part\[data-fit="cut"\]/)).toMatch(/flex:\s*0 1 auto/);
    expect(rule(webview, /\.session-meta-text/)).toMatch(/text-overflow:\s*ellipsis/);
    // The agent's mark stands on the title's line, not in the middle of the two lines.
    expect(rule(webview, /\.session-live-identity/)).toMatch(/align-items:\s*baseline/);
    expect(rule(webview, /\.session-live-identity > \.mark/)).not.toMatch(/align-self/);
  });
});

describe("N-P2-2: the sticky episode line", () => {
  it("draws a rule under the line only while it is stuck, above the rows", () => {
    const { container } = mountSession(windowFixture());
    const summary = container.querySelector(".session-episode > summary") as HTMLElement;
    expect(summary.querySelector(".session-episode-rule")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    const line = rule(webview, /\.session-episode > summary/);
    expect(line).toMatch(/z-index:\s*2/);
    expect(line).toMatch(/container-type:\s*scroll-state/);
    expect(rule(webview, /\.session-episode-rule/, "first")).toMatch(/display:\s*none/);
    expect(webview).toMatch(
      /@container scroll-state\(stuck: top\) \{\s*\.session-episode-rule \{\s*display:\s*block;/,
    );
  });
});

describe("N-P2-3: a step that says what its events record", () => {
  it("keeps its event fold out of sight until the row is clicked; another step keeps it", () => {
    const state = windowFixture();
    const base = state.selected!.events[0]!;
    // The agent's own words under the CAUSE step, which its line does not say.
    state.selected!.events = [
      ...state.selected!.events,
      {
        ...base,
        id: 50,
        seq: 50,
        at: base.at + 213_000,
        step: 5,
        kind: "message",
        summary: "Replied",
        summaryCode: null,
        detail: { kind: "message", text: "I think the month key is in UTC.", phase: "commentary" },
      } as JournalEvent,
    ];
    const { container } = mountSession(state);
    const read = container.querySelector('[data-step="2"]') as HTMLElement;
    expect(read.querySelector(".session-step-details")?.hasAttribute("data-said")).toBe(true);
    const fold = read.querySelector(".lm-step-events") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    fireEvent.click(read.querySelector(".lm-step-text")!);
    expect(fold.open).toBe(true);
    fireEvent.click(read.querySelector(".lm-step-text")!);
    expect(fold.open).toBe(false);
    // A DECISION states the decision its event records: no `▶ 1 event` under it
    // (session-live-*.png), and the fact VERIFY states its command.
    for (const id of [3, 4]) {
      const said = container.querySelector(`[data-step="${id}"] .session-step-details`);
      expect(said?.hasAttribute("data-said")).toBe(true);
    }
    // The agent's words say more than the CAUSE line: its fold is shown and a click leaves it.
    const cause = container.querySelector('[data-step="5"]') as HTMLElement;
    expect(cause.querySelector(".session-step-details")?.hasAttribute("data-said")).toBe(false);
    const other = cause.querySelector(".lm-step-events") as HTMLDetailsElement;
    expect(other.textContent).toContain("I think the month key is in UTC.");
    fireEvent.click(cause.querySelector(".lm-step-text")!);
    expect(other.open).toBe(false);
    const hidden = rule(
      webview,
      /\.session-step-details\[data-said\] ~ \.lm-step-events:not\(\[open\]\):not\(:focus-within\)/,
    );
    // Out of sight, not out of reach: a keyboard still lands on it and it shows then.
    expect(hidden).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(hidden).not.toMatch(/display:\s*none/);
  });
});

describe("P2-5: the timeline rows", () => {
  function withEvents(extra: Partial<JournalEvent>[]) {
    const state = windowFixture();
    const base = state.selected!.events[0]!;
    const last = Math.max(...state.selected!.steps.map((step) => step.at));
    state.selected!.events = [
      ...state.selected!.events,
      ...extra.map(
        (event, index) =>
          ({
            ...base,
            id: 100 + index,
            seq: 100 + index,
            at: last + 500,
            step: null,
            summaryCode: null,
            ...event,
          }) as JournalEvent,
      ),
    ];
    return state;
  }

  it("writes a command's outcome once: `Ran npm test`, then `Exit 3 · 0.1 s`", () => {
    const state = withEvents([
      {
        kind: "command",
        summary: "Ran npm test (exit 3)",
        summaryCode: {
          code: "summary.command.ran",
          args: { command: "npm test", count: 2, exit: 3 },
          text: "Ran npm test (exit 3)",
        },
        detail: {
          kind: "command",
          command: "npm test",
          exitCode: 3,
          failed: true,
          check: false,
          output: "",
          durationMs: 100,
          declined: false,
        },
      },
    ]);
    const { container } = mountSession(state);
    const row = container.querySelector('[data-event-id="100"]') as HTMLElement;
    expect(row.querySelector(".session-event-summary")?.textContent).toBe("Ran npm test");
    const detail = row.querySelector(".session-command-detail") as HTMLElement;
    expect(
      Array.from(detail.children).map(
        (child) => child.querySelector("summary")?.textContent ?? child.textContent,
      ),
    ).toEqual(["Exit 3", "·", "0.1 s", "·", "Show command"]);
    // The row is in the second of the newest step above it: its time is not written again.
    expect(row.querySelector("time")?.className).toBe("session-time-same");
  });

  it("separates a step's command outcome and duration (`Exit 1 · 4.1 s · Output`)", () => {
    // The hooks and Codex say how long a command ran; the stream of a driven Claude Code does not.
    const state = windowFixture();
    const command = state.selected!.events.find(({ kind }) => kind === "command")!;
    command.detail = { ...command.detail, durationMs: 4100 } as typeof command.detail;
    const { container } = mountSession(state);
    const detail = container.querySelector(
      '[data-step="4"] .session-step-details .session-command-detail',
    ) as HTMLElement;
    expect(
      Array.from(detail.children)
        .slice(0, 5)
        .map((child) => child.querySelector("summary")?.textContent ?? child.textContent),
    ).toEqual(["Exit 1", "·", "4.1 s", "·", "Output"]);
  });

  it("names the command of an outcome where the step's words do not", () => {
    const state = windowFixture();
    const selected = state.selected!;
    const ran = selected.events.find((e) => e.detail.kind === "command")!;
    // A hook tells how long the command ran.
    const detail = { ...ran.detail, durationMs: 4100 } as typeof ran.detail;
    const failed = { ...ran, step: 4, detail };
    const own = (id: number, command: string, step: number) => ({
      ...failed,
      id,
      seq: id,
      step,
      call: `toolu_${id}`,
      detail: { ...failed.detail, command, exitCode: 0, durationMs: 2400, output: "ok" },
      summary: `Ran ${command}`,
      summaryCode: { code: "summary.command.ran", args: { command, count: 0 }, text: command },
    });
    // The agent's words of a cause, and of a check that name it; the fact the host wrote of one.
    const texts: Record<number, string> = {
      5: "Without date-fns the number format stays as it is.",
      7: "I ran npm run lint: nothing to fix.",
    };
    selected.steps = selected.steps.map((step) =>
      texts[step.id] ? { ...step, text: texts[step.id]!, textCode: null } : step,
    );
    selected.events = [
      ...selected.events.map((e) => (e === ran ? failed : e)),
      own(901, "ls -la src", 5),
      own(902, "npm run lint", 7),
    ] as typeof selected.events;
    const { container, language } = mountSession(state);
    const lines = (step: number) =>
      [
        ...container.querySelectorAll(
          `[data-step="${step}"] > .lm-step-main > .session-step-details .session-command-detail`,
        ),
      ].map((line) =>
        Array.from(line.children, (c) => c.querySelector("summary")?.textContent ?? c.textContent)
          .slice(0, 3)
          .join(" "),
      );
    expect(lines(5)).toEqual(["Ran ls -la src · Exit 0"]);
    expect(lines(7)).toEqual(["Exit 0 · 2.4 s"]);
    expect(lines(4)).toEqual(["Exit 1 · 4.1 s"]);
    language("ko");
    expect(lines(5)[0]).toContain("ls -la src");
    expect(lines(5)[0]).not.toMatch(/Ran|Exit/);
  });

  it("puts an edit before the reply of the same millisecond, as a row and as EDITING NOW", () => {
    for (const editing of [false, true]) {
      const state = windowFixture();
      const selected = state.selected!;
      const episode = selected.episodes[selected.episodes.length - 1]!;
      const edit = selected.events.find((event) => event.detail.kind === "edit")!;
      const base = selected.steps[0]!;
      const at = episode.started + 5000;
      const step = (id: number, kind: Step["kind"], text: string, own: Partial<Step>) => ({
        ...base,
        id,
        episode: episode.id,
        kind,
        at,
        text,
        textCode: null,
        events: [],
        supersedes: null,
        ...own,
      });
      selected.steps = [
        step(31, "progress", "You said: Raise the limit", {
          at: at - 100,
          provenance: "fact",
          events: [900],
        }),
        step(32, "done", "The limit is 4.", { provenance: "claim" }),
        step(33, "next", "Not verified: no check ran after the last edit", {
          provenance: "inference",
        }),
      ];
      selected.events = [{ ...edit, id: 901, seq: 901, episode: episode.id, step: 31, at }];
      if (!editing) selected.editingNow = null;
      else selected.editingNow = { ...selected.editingNow!, event: 901, at };
      const { container, unmount } = mountSession(state);
      const rows = [...container.querySelectorAll(".session-timeline .lm-steps > li")];
      const words = [
        "You said",
        editing ? "EDITING NOW" : "Edited",
        "The limit is 4",
        "Not verified",
      ];
      expect(
        words.map((word) => rows.findIndex((row) => row.textContent?.includes(word))),
        editing ? "EDITING NOW" : "a row",
      ).toEqual([0, 1, 2, 3]);
      unmount();
    }
  });

  it("does not write the prompt the WHY line quotes again under its heading", () => {
    const state = windowFixture();
    const view = mountSession(state);
    const episode = view.container.querySelector(".session-episode") as HTMLElement;
    expect(episode.querySelector(".session-instruction")).toBeNull();
    // The heading's tooltip holds the words.
    expect(episode.querySelector("summary > span")?.getAttribute("title")).toBe(
      "Warn me when a category goes over its monthly limit",
    );
    // When WHY says something else, the prompt is written under its heading.
    const other = windowFixture();
    other.selected!.session = {
      ...other.selected!.session,
      now: {
        ...other.selected!.session.now!,
        why: {
          text: { code: "now.why.test", args: {}, text: "Checks the limit" },
          provenance: "claim",
          step: null,
        },
      },
    };
    view.update(other);
    expect(view.container.querySelector(".session-instruction")?.textContent).toBe(
      "Warn me when a category goes over its monthly limit",
    );
  });

  it("puts two runs of the person's edits in one second under one heading", () => {
    const state = windowFixture();
    const selected = state.selected!;
    const first = selected.episodes[0]!;
    const at = first.started + 400_000;
    const twin = (id: number): Episode => ({
      ...first,
      id,
      number: id,
      title: "Your edits",
      instruction: null,
      via: null,
      started: at,
    });
    selected.episodes = [...selected.episodes, twin(15), twin(16)];
    selected.events = [
      ...selected.events,
      ...[15, 16].map(
        (episode, index) =>
          ({
            ...selected.events[4]!,
            id: 200 + index,
            seq: 200 + index,
            episode,
            at: at + 100 * index,
            actor: "person",
            step: null,
            detail: {
              kind: "edit",
              path: `src/${index}.ts`,
              added: 1,
              removed: 0,
              version: null,
            },
          }) as JournalEvent,
      ),
    ];
    const { container } = mountSession(state);
    const headings = Array.from(container.querySelectorAll(".session-episode > summary")).map(
      (summary) => summary.textContent,
    );
    expect(headings.filter((text) => text?.startsWith("Your edits"))).toHaveLength(1);
    const fold = Array.from(container.querySelectorAll(".session-episode")).find((item) =>
      item.querySelector("summary")?.textContent?.startsWith("Your edits"),
    )!;
    expect(fold.querySelectorAll('[data-event-id="200"], [data-event-id="201"]')).toHaveLength(2);
  });

  it("leaves EDITING NOW's time blank when the step above shows the same", () => {
    const state = windowFixture();
    const selected = state.selected!;
    const above = selected.steps.find((step) => step.id === 6)!;
    selected.events = selected.events.map((event) =>
      event.id === 5 ? { ...event, at: above.at + 300 } : event,
    );
    selected.editingNow = { ...selected.editingNow!, at: above.at + 300 };
    const { container } = mountSession(state);
    const editing = container.querySelector(".session-step-editing > time") as HTMLElement;
    expect(editing.className).toContain("lm-step-time-same");
  });
});

describe("P2-6: the bottom of the window", () => {
  it("lists the approval's files on one line with Show diff, and wraps the help without an orphan", () => {
    const state = windowFixture();
    const pending = state.selected!.approvals[0]!;
    state.selected!.approvals = [
      {
        ...pending,
        kind: "edit",
        detail: {
          ...pending.detail,
          command: undefined,
          files: [
            { path: "src/commands/add.ts", added: 5, removed: 1 },
            { path: "src/budget/limits.ts", added: 12, removed: 0 },
          ],
          diff: ["--- a/src/commands/add.ts", "+++ b/src/commands/add.ts", "@@ -1 +1 @@"].join(
            String.fromCharCode(10),
          ),
        },
      },
    ];
    const { container } = mountSession(state, { keys: KEYS });
    const line = container.querySelector(".ap-card .ap-files-line") as HTMLElement;
    expect(line.querySelector(":scope > ul.ap-files")).toBeTruthy();
    expect(line.querySelector(":scope > button.ap-link")?.textContent).toBe("Show diff");
    expect(rule(approval, /\.ap-files-line > \.ap-files/)).toMatch(/flex-direction:\s*row/);
    expect(rule(approval, /\.ap-card/, "first")).toMatch(/padding:\s*6px 12px/);
    // `pretty` left two words alone (`you approve.`); the short help is balanced (audit3).
    expect(rule(webview, /\.session-composer-end > p/)).toMatch(/text-wrap:\s*balance/);
    expect(rule(webview, /\.session-bottom/)).toMatch(/padding:\s*4px 18px 8px/);
  });
});

describe("P2-7: the session list", () => {
  it("starts `Show n more` where the rows' titles start", () => {
    // The mark is 1.5em at 0.85em; the rule names the button, so `button.link { margin: 0 }`
    // does not take its margin (audit3.test.tsx reads the cascade).
    expect(rule(webview, /\.session-list button\.session-more/)).toMatch(
      /margin-inline:\s*calc\(14px \+ 1\.275em \+ 6px\) 12px/,
    );
  });

  it("writes desktop's link state with its icon in the state's color", () => {
    mountSession(onDesktop());
    const link = document.querySelector(".session-group-link") as HTMLElement;
    expect(link.textContent).toBe("Connected · 23 ms");
    expect(link.className).toContain("rm-state-connected");
    expect(link.querySelector(".codicon")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("P2-4, N-P2-8, P2-2: the context rail", () => {
  it("leaves room under the last region, and checks finished plan items in the added-file green", () => {
    // Room under the last region, 12 px since the rail's spacing was held for P2-4 (audit3).
    expect(rule(webview, /\.session-context/)).toMatch(/padding:\s*0 14px 12px/);
    expect(rule(session, /\.session-context \.lm-plan-completed \.codicon-pass/)).toMatch(
      /color:\s*var\(--session-ok\)/,
    );
    expect(webview).toMatch(
      /--session-ok: var\(\s*--vscode-gitDecoration-addedResourceForeground,/,
    );
  });

  it("draws every claim badge of the window gray with the dashed outline", () => {
    const { container } = mountSession(windowFixture());
    expect(container.querySelector(".session-window .lm-prov-claim")).toBeTruthy();
    const claim = rule(webview, /\.session-window \.lm-prov-claim/);
    expect(claim).toMatch(/color:\s*var\(--session-muted\)/);
    expect(claim).toMatch(/border-style:\s*dashed/);
  });
});

describe("N-P2-9: an edit rule in words", () => {
  it("names the folder, every folder or the files matching, in English and Korean", () => {
    setCatalog("en", english, {});
    expect(matchLabel({ pathGlob: "src/payments/**" }, "Edit")).toBe("Edits in src/payments/");
    expect(matchLabel({ pathGlob: "**" }, "fileChange")).toBe("Edits in every folder");
    expect(matchLabel({ pathGlob: "src/*.ts" }, "Write")).toBe("Edits of files matching src/*.ts");
    // Another tool keeps its name.
    expect(matchLabel({ pathGlob: "docs/**" }, "WebFetch")).toBe("WebFetch in docs/**");
    setCatalog("ko", korean, {});
    expect(matchLabel({ pathGlob: "src/payments/**" }, "Edit")).toBe(
      "src/payments/ 안의 파일 수정",
    );
    setCatalog("en", english, {});
  });
});

describe("N-P2-10: the map of a folder on desktop", () => {
  it("says it is not loaded yet, without `Open a folder` or Open map", () => {
    mountSession(onDesktop());
    const rail = document.querySelector(".session-context") as HTMLElement;
    expect(rail.textContent).toContain("The map of the folder on desktop is not loaded yet.");
    expect(rail.textContent).not.toContain("Open a folder");
    expect(within(rail).queryByRole("button", { name: "Open map" })).toBeNull();
  });

  it("keeps the map and Open map for a local session", () => {
    mountSession(windowFixture());
    const rail = document.querySelector(".session-context") as HTMLElement;
    expect(within(rail).getByRole("button", { name: "Open map" })).toBeTruthy();
    expect(rail.textContent).not.toContain("is not loaded yet");
  });
});

describe("N-P2-11: TOKENS AND COST before the first count", () => {
  it("says no tokens are reported, not a grid of zeros, and no `At API prices: —`", () => {
    const state = windowFixture();
    const usage = state.selected!.usage!;
    state.selected = {
      ...state.selected!,
      usage: {
        ...usage,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        total: 0,
        costUsd: null,
        billing: "unknown",
        models: [],
      },
    };
    const { container } = mountSession(state);
    const panel = container.querySelector(".lm-usage") as HTMLElement;
    expect(panel.textContent).toContain("No tokens reported yet.");
    expect(panel.querySelector(".lm-usage-grid")).toBeNull();
    expect(panel.textContent).not.toContain("At API prices");
  });
});

describe("N-P2-12: Show diff reads as a link", () => {
  it("has the link color, underlined on hover only", () => {
    expect(rule(approval, /\.ap-link/)).toMatch(/text-decoration:\s*none/);
    expect(rule(approval, /\.ap-link:hover/)).toMatch(/text-decoration:\s*underline/);
  });
});

describe("N-P2-13, N-P2-14: a lost link", () => {
  it("offers Retry now on the banner only, not again in CONNECTION", () => {
    const lostAt = windowFixture().now - 14_000;
    mountSession(onDesktop(desktop({ state: "lost", rttMs: null, lostAt, retryInMs: 4000 })));
    const connection = document.querySelector(".rm-connection") as HTMLElement;
    expect(within(connection).queryByRole("button", { name: /Retry now/ })).toBeNull();
    const banner = document.querySelector(".rm-banner") as HTMLElement;
    expect(within(banner).getByRole("button", { name: /Retry now/ })).toBeTruthy();
  });

  it("says `lost just now` in the first second, not `lost 0:00 ago`", () => {
    setCatalog("en", english, {});
    const now = 1_000_000;
    expect(stateText(desktop({ state: "connecting", lostAt: now - 400 }), now)).toBe(
      "Reconnecting · lost just now",
    );
    expect(stateText(desktop({ state: "lost", lostAt: now }), now)).toBe(
      "Reconnecting · lost just now",
    );
    // A duration, as the Clock line writes one (N-P2-14, audit3.test.tsx).
    expect(stateText(desktop({ state: "lost", lostAt: now - 14_000 }), now)).toBe(
      "Reconnecting · lost 14 s ago",
    );
    setCatalog("ko", korean, {});
    expect(stateText(desktop({ state: "lost", lostAt: now }), now)).toBe(
      "다시 연결 중 · 방금 끊김",
    );
    setCatalog("en", english, {});
  });
});

describe("session-narrow-context, session-narrow-list: a drawer is one layer (section 6.2)", () => {
  /** matchMedia of a window `width` px wide; jsdom has none. */
  function at(width: number): () => void {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? Infinity),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    return () => {
      window.matchMedia = original;
    };
  }
  /** The controls Tab moves between in a drawer, first and last. */
  const ends = (drawer: Element) => {
    const items = Array.from(
      drawer.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((item) => !item.closest("[inert], details:not([open]) > :not(summary)"));
    return [items[0]!, items[items.length - 1]!] as const;
  };

  it("opens the rail fixed over the page with a scrim, the page inert, the focus kept in it and given back", () => {
    const restore = at(691);
    try {
      const view = mountSession(windowFixture());
      const header = view.container.querySelector(".session-mobile-header") as HTMLElement;
      const toggle = within(header).getByRole("button", { name: "Context" });
      toggle.focus();
      fireEvent.click(toggle);
      const rail = view.container.querySelector(".session-context") as HTMLElement;
      expect(rail.className).toContain("session-context-open");
      expect(rail.getAttribute("role")).toBe("dialog");
      expect(rail.getAttribute("aria-modal")).toBe("true");
      expect(rail.contains(document.activeElement)).toBe(true);
      for (const behind of ["main", "footer", "aside.session-list"])
        expect(view.container.querySelector(behind)!.hasAttribute("inert")).toBe(true);
      expect(view.container.querySelector(".session-scrim")?.getAttribute("data-drawer")).toBe(
        "context",
      );
      // Tab from the last control goes to the first, Shift+Tab from the first to the last.
      const [first, last] = ends(rail);
      last.focus();
      fireEvent.keyDown(last, { key: "Tab" });
      expect(document.activeElement).toBe(first);
      fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(last);
      // Escape closes it and the focus goes back to the button that opened it.
      fireEvent.keyDown(last, { key: "Escape" });
      expect(rail.className).not.toContain("session-context-open");
      expect(view.container.querySelector(".session-scrim")).toBeNull();
      expect(view.container.querySelector("main")!.hasAttribute("inert")).toBe(false);
      expect(document.activeElement).toBe(toggle);
      // A click on the scrim closes it too.
      fireEvent.click(toggle);
      fireEvent.click(view.container.querySelector(".session-scrim")!);
      expect(rail.className).not.toContain("session-context-open");
      expect(document.activeElement).toBe(toggle);
    } finally {
      restore();
    }
  });

  it("opens the list the same way below 760 px", () => {
    const restore = at(691);
    try {
      const view = mountSession(windowFixture());
      const header = view.container.querySelector(".session-mobile-header") as HTMLElement;
      const toggle = within(header).getByRole("button", { name: "Sessions" });
      toggle.focus();
      fireEvent.click(toggle);
      const list = view.container.querySelector("aside.session-list") as HTMLElement;
      expect(list.getAttribute("role")).toBe("dialog");
      expect(list.contains(document.activeElement)).toBe(true);
      expect(view.container.querySelector("main")!.hasAttribute("inert")).toBe(true);
      expect(view.container.querySelector(".session-context")!.hasAttribute("inert")).toBe(true);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(document.activeElement).toBe(toggle);
    } finally {
      restore();
    }
  });

  it("is no drawer in a wide window: the columns stay as they are", () => {
    const restore = at(1400);
    try {
      const view = mountSession(windowFixture());
      fireEvent.click(view.container.querySelectorAll("button.session-context-toggle")[0]!);
      expect(view.container.querySelector(".session-scrim")).toBeNull();
      expect(view.container.querySelector("main")!.hasAttribute("inert")).toBe(false);
      expect(view.container.querySelector(".session-context")!.getAttribute("role")).toBeNull();
    } finally {
      restore();
    }
  });

  it("fixes each drawer to the webview over its whole height, opaque, above a fixed scrim", () => {
    for (const drawer of [
      /\.session-context\.session-context-open/,
      /\.session-list\.session-list-open/,
    ]) {
      const css = rule(webview, drawer);
      expect(css).toMatch(/position:\s*fixed/);
      expect(css).toMatch(/inset-block:\s*0/);
      expect(css).toMatch(/z-index:\s*7/);
      expect(css).toMatch(/background:\s*var\(--session-panel\)/);
    }
    const scrim = rule(webview, /\.session-scrim/);
    expect(scrim).toMatch(/position:\s*fixed/);
    expect(scrim).toMatch(/inset:\s*0/);
    expect(scrim).toMatch(/z-index:\s*6/);
    expect(webview).toMatch(
      /--session-panel: var\(--vscode-sideBar-background, var\(--vscode-editor-background\)\)/,
    );
  });
});

describe("approval-always-menu: the card's ⌄ menu and its heading", () => {
  it("places the menu where it fits: below, else above, else the larger side with its height held", () => {
    const bounds = { top: 0, bottom: 600 };
    expect(menuPlace({ top: 100, bottom: 130 }, 140, bounds)).toEqual({
      side: "below",
      maxHeight: null,
    });
    expect(menuPlace({ top: 540, bottom: 570 }, 140, bounds)).toEqual({
      side: "above",
      maxHeight: null,
    });
    expect(menuPlace({ top: 100, bottom: 130 }, 590, bounds)).toEqual({
      side: "below",
      maxHeight: 466,
    });
    expect(menuPlace({ top: 400, bottom: 430 }, 590, bounds)).toEqual({
      side: "above",
      maxHeight: 396,
    });
  });

  it("opens above the buttons at the window's bottom edge, with the focus on its items", () => {
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const box = (top: number, height: number) =>
        ({
          top,
          bottom: top + height,
          height,
          left: 0,
          right: 300,
          width: 300,
          x: 0,
          y: top,
        }) as DOMRect;
      // The menu is placed against its split button, Always allow and `⌄` (N3-P2-9).
      if (this.classList.contains("ap-split")) return box(window.innerHeight - 40, 30);
      if (this.classList.contains("ap-menu")) return box(0, 140);
      return original.call(this);
    };
    try {
      mountSession(windowFixture(), { keys: KEYS });
      const more = screen.getByRole("button", { name: "More choices" });
      fireEvent.click(more);
      const menu = screen.getByRole("menu");
      expect(menu.getAttribute("data-side")).toBe("above");
      // A layer in the window's coordinates: its bottom 2 px over the split button (728 px from the
      // top of jsdom's 768 px window), its left edge under Always allow's as the menu is as wide as
      // the split, held 4 px inside the window.
      expect(menu.getAttribute("data-align")).toBe("start");
      expect(menu.style.top).toBe(`${window.innerHeight - 40 - 2 - 140}px`);
      expect(menu.style.left).toBe("4px");
      const items = within(menu).getAllByRole("menuitem");
      expect(document.activeElement).toBe(items[0]);
      fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[1]);
      fireEvent.keyDown(items[1]!, { key: "End" });
      expect(document.activeElement?.textContent).toBe("Deny and stop the turn");
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[0]);
      fireEvent.keyDown(items[0]!, { key: "Escape" });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(more);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
    // Fixed in the window, with no edge of its own from a rule, and shown only in the top layer.
    const layer = rule(approval, /\.ap-menu/, "first");
    expect(layer).toMatch(/position:\s*fixed/);
    expect(layer).toMatch(/inset:\s*auto/);
    expect(layer).toMatch(/overflow-y:\s*auto/);
    expect(rule(approval, /\.ap-menu:not\(:popover-open\)/)).toMatch(/display:\s*none/);
  });

  it("wraps the question before the wait, which keeps its words whole at the right", () => {
    const asks = rule(approval, /\.ap-asks/);
    expect(asks).toMatch(/flex:\s*1 1 12em/);
    expect(asks).toMatch(/min-width:\s*0/);
    const waiting = rule(approval, /\.ap-waiting/, "first");
    expect(waiting).toMatch(/flex:\s*none/);
    expect(waiting).toMatch(/white-space:\s*nowrap/);
    expect(rule(approval, /\.ap-head/)).toMatch(/flex-wrap:\s*wrap/);
  });
});
