// @vitest-environment jsdom
// The session window against its mockups (docs/extension.md sections 6.2 to 6.5, 8.5 and 15.4;
// docs/design/beta/png/session-live-*, session-new-task-*, remote-connected-*): the findings of
// the design audit G8-DESIGN-1 that the markup or the stylesheets decide. A rule of a stylesheet
// is read from the file, as map/compact.test.tsx does.
import { readFileSync } from "node:fs";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { JournalEvent } from "../../src/shared/journal";
import type { SessionRow } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { heading } from "./Timeline";
import { mountSession } from "./testHarness";

/** A stylesheet on one line, as Prettier would write each rule if it fit: `a:is(.b, .c) {`. */
function stylesheet(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/,?\s+\)/g, ")");
}

const webview = stylesheet("extension/webview/webview.css");
const sessionCss = stylesheet("extension/webview/session/session.css");

/**
 * The declarations of the last rule whose whole selector list is `selector`: of two rules with the
 * same selector, the later one wins.
 */
function rule(css: string, selector: RegExp, which: "first" | "last" = "last"): string {
  const pattern = new RegExp(`(?:^|\\}|\\*/)\\s*${selector.source}\\s*\\{([^}]*)\\}`, "g");
  const found = Array.from(css.matchAll(pattern));
  expect(found.length, `no rule ${selector.source}`).toBeGreaterThan(0);
  return found[which === "first" ? 0 : found.length - 1]![1]!;
}

const KEYS = { approve: "Alt+A", deny: "Alt+D", send: "Ctrl+Enter" };

describe("P1-1 Approve is the primary action of the session window", () => {
  it("fills Approve with the button colors, as Send", () => {
    const { container } = mountSession(windowFixture(), { keys: KEYS });
    const approve = screen.getByRole("button", { name: "Approve Alt+A" });
    expect(approve.className).toContain("ap-primary");
    expect(container.querySelector(".session-window")?.contains(approve)).toBe(true);
    // The window's own button rule (0,2,1) beat .ap-primary (0,1,0); this rule names it.
    const primary = rule(webview, /\.session-window button:is\(\.session-primary, \.ap-primary\)/);
    expect(primary).toMatch(/color:\s*var\(--vscode-button-foreground/);
    expect(primary).toMatch(/background:\s*var\(--vscode-button-background/);
    // It comes after the window's own button rule, which has the same specificity.
    expect(webview.indexOf("button:is(.session-primary, .ap-primary) {")).toBeGreaterThan(
      webview.indexOf(".session-popup > summary {"),
    );
  });
});

describe("one disabled look for every button of the webviews", () => {
  it("draws a disabled primary or secondary button dashed and without fill, not only faded", () => {
    const disabled = rule(
      webview,
      /button:is\(\.primary, \.secondary, \.session-primary, \.ap-primary, \.ap-secondary, \.rn-btn, \.rv-btn, \.ch-btn\):disabled,\s*\.session-window button:not\(\.link, \.session-row, \.session-icon\):disabled/,
    );
    expect(disabled).toMatch(/background:\s*transparent/);
    expect(disabled).toMatch(/border:\s*1px dashed var\(--vscode-disabledForeground/);
    expect(disabled).toMatch(/opacity:\s*1/);
    // The old faded look is gone from the window's buttons.
    expect(webview).not.toMatch(/\.session-window :is\(button, select, summary\):disabled/);
  });

  it("disables Send with no text, and it keeps its accessible name and focus outline", () => {
    mountSession(windowFixture(), { keys: KEYS });
    const send = screen.getByRole("button", { name: /^Send/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.className).toContain("session-primary");
    expect(webview).toMatch(/:focus-visible \{\s*outline: 1px solid var\(--vscode-focusBorder/);
  });
});

describe("P1-3 the chosen mode is visible", () => {
  it("fills the chosen segment and gives it a check; the other stays clear", () => {
    const view = mountSession(windowFixture());
    const mode = within(screen.getByRole("radiogroup", { name: "Send as" }));
    const [message, task] = mode.getAllByRole("radio");
    expect(message!.querySelector(".codicon-check")).toBeTruthy();
    expect(task!.querySelector(".codicon-check")).toBeNull();
    view.key("newTask");
    expect(message!.querySelector(".codicon-check")).toBeNull();
    expect(task!.querySelector(".codicon-check")).toBeTruthy();
    const place = within(screen.getByRole("radiogroup", { name: "Where the task runs" }));
    const [folder, isolated] = place.getAllByRole("radio");
    expect(folder!.querySelector(".codicon-check")).toBeTruthy();
    expect(isolated!.querySelector(".codicon-git-branch")).toBeTruthy();

    const chosen = rule(
      webview,
      /\.session-window \.session-segments button\[aria-checked="true"\]/,
    );
    expect(chosen).toMatch(/color:\s*var\(--vscode-button-foreground/);
    expect(chosen).toMatch(/background:\s*var\(--vscode-button-background/);
    expect(chosen).toMatch(/border-color:\s*var\(--vscode-contrastActiveBorder/);
    expect(rule(webview, /\.session-window \.session-segments button\[role="radio"\]/)).toMatch(
      /background:\s*transparent/,
    );
  });
});

describe("P2-3 the header controls stay at the top right", () => {
  it("keeps the controls at the top right whatever the title's length, under it only when the main column is narrow (N-P1-6)", () => {
    // The title's room does not hang on its length (a basis of 22em, not its content), so a long
    // title is cut and the controls stay beside it; only a main column narrower than that room and
    // the controls puts them under the title, instead of squeezing it to a few letters.
    const header = rule(webview, /\.session-live-header/, "first");
    expect(header).toMatch(/display:\s*flex/);
    expect(header).toMatch(/flex-wrap:\s*wrap/);
    expect(header).toMatch(/justify-content:\s*space-between/);
    expect(rule(webview, /\.session-live-identity/, "first")).toMatch(/flex:\s*1 1 22em/);
    expect(rule(webview, /\.session-live-controls/, "first")).toMatch(
      /margin-inline-start:\s*auto/,
    );
    // The main column, not the window, decides: it is narrow beside the list in a wide window.
    expect(rule(webview, /\.session-main/, "first")).toMatch(
      /container:\s*session-main \/ inline-size/,
    );
    expect(webview).toMatch(
      /@container session-main \(max-width: 560px\) \{\s*\.session-live-controls \{[^}]*justify-content:\s*flex-start/,
    );
    const state = windowFixture();
    state.selected!.session.title = "A".repeat(200);
    const { container } = mountSession(state);
    const parts = Array.from(container.querySelector(".session-live-header")!.children);
    expect(parts.map((part) => part.className)).toEqual([
      "session-live-identity",
      "session-live-controls",
    ]);
    expect(container.querySelector(".session-live-header h1")?.className).toContain(
      "session-ellipsis",
    );
  });
});

describe("P2-4 the context rail", () => {
  it("leaves the risk rows, the usage toggle and the card's links out of the window's button look", () => {
    const own = /\.session-window\s+button:not\(([^)]*)\),\s*\.session-popup > summary \{/.exec(
      webview,
    );
    expect(own).not.toBeNull();
    for (const name of [".rk-link", ".rk-more", ".lm-usage-toggle", ".ap-link", ".ap-icon-button"])
      expect(own![1]).toContain(name);
    const { container } = mountSession(windowFixture());
    const rail = container.querySelector(".session-context")!;
    // The ⓘ of TOKENS AND COST sits in its heading row, not alone under the billing line.
    const toggle = within(rail as HTMLElement).getByRole("button", {
      name: "Show how the cost is worked out",
    });
    expect(toggle.parentElement?.className).toBe("lm-usage-head");
    expect(toggle.parentElement?.querySelector("h3")?.textContent).toBe(
      "TOKENS AND COST · this session",
    );
  });

  it("gives the rules list the height of its rows on the start screen", () => {
    const css = stylesheet("extension/webview/approval/approval.css");
    expect(rule(css, /\.ap-rules ul/)).toMatch(/flex:\s*none/);
    // It comes after the card's rows rule that gives the lists a 240px basis.
    expect(css.lastIndexOf(".ap-rules ul {")).toBeGreaterThan(css.indexOf("flex: 1 1 240px"));
  });

  it("puts CONNECTION at the top for a desktop session", () => {
    const state = windowFixture();
    state.selected!.host = "desktop";
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
    const { container } = mountSession(state);
    const first = container.querySelector(".session-context section");
    expect(first?.textContent).toContain("CONNECTION");
  });

  it("draws the plan bar's track apart from its fill in every theme", () => {
    const css = stylesheet("extension/webview/steps/steps.css");
    const bar = rule(css, /\.lm-plan-bar/);
    expect(bar).toMatch(/color-mix\(\s*in srgb,\s*var\(--vscode-progressBar-background/);
    expect(bar).toMatch(/border:\s*1px solid var\(--vscode-contrastBorder, transparent\)/);
    expect(bar).not.toMatch(/editorWidget-border/);
  });
});

describe("P2-5 the timeline rows", () => {
  function withRaw(extra: Partial<JournalEvent>[]) {
    const state = windowFixture();
    const base = state.selected!.events[0]!;
    const last = Math.max(...state.selected!.steps.map((step) => step.at));
    // The fixture's arrays are shared between tests: the rows go into a copy.
    state.selected!.events = [
      ...state.selected!.events,
      ...extra.map(
        (event, index) =>
          ({
            ...base,
            id: 100 + index,
            seq: 100 + index,
            at: last + 1000,
            step: null,
            summaryCode: null,
            ...event,
          }) as JournalEvent,
      ),
    ];
    return state;
  }

  it("writes token counts and edit sizes from the detail, with the numbers of the language", () => {
    const state = withRaw([
      {
        kind: "usage",
        summary: "Used 27616 tokens (claude-sonnet-5)",
        detail: {
          kind: "usage",
          input: 20_000,
          output: 2_616,
          cacheRead: 4_000,
          cacheWrite: 1_000,
          reasoning: 500,
          costUsd: null,
          model: "claude-sonnet-5",
        },
      },
      {
        kind: "edit",
        summary: "Edited src/a.ts (+1200 -0)",
        detail: { kind: "edit", path: "src/a.ts", added: 1200, removed: 0, version: null },
      },
      {
        kind: "edit",
        summary: "Edited src/b.ts (+2 -1)",
        detail: { kind: "edit", path: "src/b.ts", added: 2, removed: 1, version: null },
      },
    ]);
    const view = mountSession(state);
    const rows = Array.from(
      view.container.querySelectorAll(
        '[data-event-id="100"], [data-event-id="101"], [data-event-id="102"]',
      ),
    );
    expect(rows.map((row) => row.querySelector(".session-event-summary")?.textContent)).toEqual([
      "Used 27,616 tokens (claude-sonnet-5)",
      "Edited src/a.ts (+1,200 −0)",
      "Edited src/b.ts (+2 −1)",
    ]);
    // A token count is no row of its own after the newest step (TOKENS AND COST adds it up): it
    // stays under Raw events; the edits are rows.
    expect(rows[0]!.closest("details.session-raw")).toBeTruthy();
    expect(rows[1]!.closest("details.session-raw")).toBeNull();
    // A raw row is a sentence with the icon of what it records, not a bold heading.
    expect(rows[0]!.querySelector("strong")).toBeNull();
    expect(rows[0]!.querySelector(".codicon-dashboard")).toBeTruthy();
    expect(rows[1]!.querySelector(".codicon-edit")).toBeTruthy();
    // The third row is in the same second as the second: its time is not written again.
    expect(rows[2]!.querySelector("time")?.className).toBe("session-time-same");
    view.language("ko");
    expect(
      view.container.querySelector('[data-event-id="100"] .session-event-summary')?.textContent,
    ).toBe("토큰 27,616개 사용 (claude-sonnet-5)");
  });

  it("writes a file the person saved as theirs, and WHY says so in their session", () => {
    const state = withRaw([
      {
        kind: "edit",
        actor: "person",
        summary: "Edited src/b.ts (+1 -0)",
        detail: { kind: "edit", path: "src/b.ts", added: 1, removed: 0, version: null },
      },
    ]);
    const view = mountSession(state);
    expect(
      view.container.querySelector('[data-event-id="100"] .session-event-summary')?.textContent,
    ).toBe("You saved src/b.ts in VS Code");
    view.unmount();
    const person = windowFixture();
    const saved = { ...person.selected!.events[0]!, id: 9, seq: 9, actor: "person" as const };
    person.selected = {
      ...person.selected!,
      session: { ...person.selected!.session, actor: "person", tool: "person", now: null },
      events: [
        {
          ...saved,
          kind: "edit",
          detail: { kind: "edit", path: "src/c.ts", added: 2, removed: 1, version: null },
        },
      ],
      approvals: [],
      steps: [],
    };
    mountSession(person);
    const why = screen.getByText("WHY").closest("div")!;
    expect(why.querySelector("dd")?.textContent).toBe("You saved src/c.ts in VS Code");
    expect(why.querySelector(".session-provenance")?.textContent).toBe("Fact");
  });

  it("puts no Fact badge on a WHY or WHERE that states nothing yet", () => {
    const state = windowFixture();
    state.selected = {
      ...state.selected!,
      session: { ...state.selected!.session, now: null },
      events: state.selected!.events.filter((event) => event.detail.kind !== "prompt"),
    };
    mountSession(state);
    const why = screen.getByText("WHY").closest("div")!;
    expect(why.querySelector("dd")?.textContent).toBe("No instruction recorded yet");
    expect(why.querySelector(".session-provenance")).toBeNull();
    const where = screen.getByText("WHERE").closest("div")!;
    expect(where.querySelector(".session-provenance")).toBeNull();
  });

  it("tells two episode headings of one minute apart by their seconds", () => {
    const state = windowFixture();
    const first = { ...state.selected!.episodes[0]!, id: 1, instruction: null, via: null };
    const second = { ...first, id: 2, started: first.started + 20_000 };
    const one = heading(first, [first, second], []);
    const two = heading(second, [first, second], []);
    expect(one).not.toBe(two);
    expect(one.startsWith(`${first.title} at`)).toBe(true);
    expect(heading(first, [first], [])).not.toBe(one);
    // The headings of one timeline have one form: with two that need the seconds, all have them.
    const other = { ...first, id: 3, started: first.started + 3_600_000 };
    expect(heading(other, [first, second, other], [])).toMatch(/ at \d+:\d+:\d+ [AP]M$/);
    expect(heading(other, [first, other], [])).toMatch(/ at \d+:\d+ [AP]M$/);
  });

  it("says that an episode began with a prompt also when the prompt is older than the loaded events", () => {
    const state = windowFixture();
    const episode = { ...state.selected!.episodes[0]!, instruction: 1, via: null };
    expect(heading(episode, [episode], [])).toMatch(/^Your prompt at /);
  });

  it("gives each command of a step its own line", () => {
    expect(rule(sessionCss, /\.session-step-facts > \.session-command-detail/)).toMatch(
      /flex-basis:\s*100%/,
    );
  });

  it("gives an open command or output lines of its own, as wide as the row at most", () => {
    const open = rule(webview, /\.session-command-detail > details\[open\]/);
    expect(open).toMatch(/flex-basis:\s*100%/);
    expect(open).toMatch(/min-width:\s*0/);
    expect(rule(webview, /\.session-command-detail pre/)).toMatch(/overflow:\s*auto/);
  });

  it("W15 the sticky prompt line hides the rows that scroll under it, from the timeline's top edge", () => {
    // The timeline paints its own background and names its top padding once.
    const timeline = rule(webview, /\.session-timeline/);
    expect(timeline).toMatch(/--session-timeline-top:\s*[\d.]+px;/);
    expect(timeline).toMatch(/padding:\s*var\(--session-timeline-top\) /);
    expect(timeline).toMatch(/--session-timeline-background:\s*var\(--vscode-editor-background\);/);
    expect(timeline).toMatch(/background:\s*var\(--session-timeline-background\);/);
    expect(webview.match(/\.session-timeline\s*\{/g)).toHaveLength(1);
    // A sticky box sticks to the content edge, the top padding below the visible top: the line's
    // negative top puts it at the visible top, so no row shows in a strip above it. It has the
    // timeline's opaque background over its box and sits above the rows.
    const summary = rule(webview, /\.session-episode > summary/);
    expect(summary).toMatch(/position:\s*sticky/);
    expect(summary).toMatch(/top:\s*calc\(-1 \* var\(--session-timeline-top\)\)/);
    expect(summary).toMatch(/background:\s*var\(--session-timeline-background\)/);
    expect(Number(/z-index:\s*(\d+)/.exec(summary)?.[1])).toBeGreaterThanOrEqual(1);
    // Nothing in a row stacks above it.
    for (const path of [
      "extension/webview/session/session.css",
      "extension/webview/steps/steps.css",
      "extension/webview/risk/risk.css",
    ])
      expect(stylesheet(path), path).not.toMatch(/z-index/);
    // With nothing scrolled it is in the flow: the episode's first row starts below it.
    const { container } = mountSession(windowFixture());
    const episode = container.querySelector(".session-timeline details.session-episode")!;
    expect(episode.firstElementChild?.tagName).toBe("SUMMARY");
    expect(episode.firstElementChild?.nextElementSibling).toBeTruthy();
  });
});

describe("P2-6 the composer", () => {
  it("names the model in the agent picker: the agent's default until one is chosen", () => {
    const view = mountSession(windowFixture());
    view.key("newTask");
    const picker = screen.getByRole("combobox", { name: "Agent and model" });
    const label = picker.parentElement!;
    expect(label.querySelector(".session-agent-model")?.textContent).toBe("Default model");
    fireEvent.change(picker, { target: { value: "claude-code\nclaude-sonnet-5" } });
    expect(label.querySelector(".session-agent-model")?.textContent).toBe("claude-sonnet-5");
  });

  it("keeps Tools on the row of the other choices, its whole label in the tooltip", () => {
    const view = mountSession(windowFixture());
    view.key("newTask");
    const tools = view.container.querySelector("details.session-tools > summary") as HTMLElement;
    expect(tools.title).toBe("Tools: Read, Edit, Bash ask, Web ask");
    // The chip counts and the tooltip lists (N3-P2-7, audit3.test.tsx).
    expect(tools.querySelector(".session-tools-label")?.textContent).toBe("Tools: 4 · 2 ask");
    const box = rule(sessionCss, /\.session-tools/);
    expect(box).toMatch(/flex:\s*1 1 12em/);
    expect(box).toMatch(/min-width:\s*0/);
    expect(rule(sessionCss, /\.session-tools-label/)).toMatch(/text-overflow:\s*ellipsis/);
  });
});

describe("P2-7 the session list", () => {
  it("cuts only the workspace of the second line and colors a failed check of a Run red", () => {
    const state = windowFixture();
    const { container } = mountSession(state);
    const meta = container.querySelector(".session-row-meta")!;
    expect(Array.from(meta.children).map((part) => part.textContent)).toEqual([
      "Claude Code",
      "expense-cli",
      "Local",
    ]);
    expect(meta.children[1]!.className).toBe("session-ellipsis session-row-workspace");
    // It keeps its first letters before it is cut (N5-P1-1).
    expect((meta.children[1] as HTMLElement).style.minWidth).toBe("8ch");
    const run = screen.getByRole("group", { name: "Run #7 · CSV import dates" });
    expect(within(run).getByText("1 check failed").className).toContain("session-tone-error");
    expect(within(run).getByText("Running npm test for 4 s").className).toContain(
      "session-tone-plain",
    );
    const title = rule(webview, /\.session-row-head > strong/);
    expect(title).toMatch(/white-space:\s*nowrap/);
    expect(title).toMatch(/text-overflow:\s*ellipsis/);
    expect(sessionCss).not.toMatch(/\.session-row-(?:content|head) > strong/);
  });

  it("with two computers, shows five running rows per computer and folds RECENT", () => {
    const state = windowFixture();
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
    const template = state.sessions[2]!;
    const many: SessionRow[] = Array.from({ length: 8 }, (_, index) => ({
      ...template,
      pending: index === 7 ? 1 : 0,
      session: { ...template.session, id: 50 + index, title: `Local task ${index}` },
    }));
    state.sessions = [...many, ...state.sessions.filter((row) => row.group === "recent")];
    state.sessions.push({
      ...template,
      host: "desktop",
      session: { ...template.session, id: 90, title: "Desktop task" },
    });
    state.selected = null;
    const { container } = mountSession(state);
    const titles = () =>
      Array.from(container.querySelectorAll("[data-session-row] strong")).map(
        (title) => title.textContent,
      );
    // Five, then the one waiting for the person; the desktop group follows on the first screen.
    expect(titles()).toEqual([
      "Local task 0",
      "Local task 1",
      "Local task 2",
      "Local task 3",
      "Local task 4",
      "Local task 7",
      "Desktop task",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(titles()).toHaveLength(9);
    const recent = screen.getByRole("button", { name: "RECENT" });
    expect(recent.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(recent);
    expect(recent.getAttribute("aria-expanded")).toBe("true");
    expect(titles().length).toBeGreaterThan(9);
  });
});
