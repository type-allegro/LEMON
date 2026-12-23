// @vitest-environment jsdom
// The approval card, the question card and the rules list (docs/extension.md section 8.8: A13 and
// A18; section 10.3), standalone with synthetic fixtures, in English and in Korean.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval, ApprovalRule, Question, RiskSignal } from "../../src/shared/session";
import { setCatalog } from "../l10n";
import { sheet, winner } from "../session/cascadeTest";
import { ApprovalCard } from "./ApprovalCard";
import {
  type ApprovalMessage,
  alwaysMenuPlace,
  approveMessage,
  relativeCwd,
  treeFolder,
  commonFolder,
  denyMessage,
  prefill,
  waited,
} from "./model";
import { QuestionCard } from "./QuestionCard";
import { RulesList } from "./RulesList";

const catalog = (language: "en" | "ko") => {
  const read = (area: string) =>
    JSON.parse(
      readFileSync(join(process.cwd(), `extension/webview/l10n/${area}.${language}.json`), "utf8"),
    ) as Record<string, string>;
  return { ...read("risk"), ...read("approval") };
};
const KEYS = { approve: "Alt+A", deny: "Alt+D" };

const T0 = 1_797_000_000_000;

function signal(
  kind: RiskSignal["kind"],
  severity: RiskSignal["severity"],
  text: RiskSignal["text"],
): RiskSignal {
  return {
    id: `k-${kind}`,
    kind,
    severity,
    text,
    event: null,
    approval: "a-0000000000000001",
    path: null,
    command: null,
    at: T0,
  };
}

function approval(over: Partial<Approval> = {}): Approval {
  return {
    id: "a-0000000000000001",
    session: 7,
    episode: 3,
    workspace: "w-1",
    host: "local",
    tool: "claude-code",
    kind: "command",
    toolName: "Bash",
    title: {
      code: "approval.title.run",
      args: { command: "npm install date-fns@4" },
      text: "Run npm install date-fns@4",
    },
    detail: { command: "npm install date-fns@4", cwd: "/work/expense" },
    risk: [],
    state: "pending",
    decision: null,
    reason: null,
    rule: null,
    requested: T0,
    decided: null,
    decidedBy: null,
    seq: 40,
    ...over,
  };
}

const EDIT = approval({
  id: "a-0000000000000002",
  kind: "edit",
  toolName: "Edit",
  title: {
    code: "approval.title.files",
    args: { count: 3 },
    text: "Edit 3 files",
  },
  detail: {
    files: [
      { path: "src/budget/limits.ts", added: 12, removed: 3 },
      { path: "src/budget/index.ts", added: 1, removed: 0 },
      { path: "src/commands/add.ts", added: 4, removed: 1 },
    ],
    diff: "--- a/src/budget/limits.ts\n+++ b/src/budget/limits.ts\n@@ -1,2 +1,2 @@\n-const LIMIT = 10;\n+const LIMIT = 20;\n",
  },
});

const RISKY = approval({
  id: "a-0000000000000003",
  title: {
    code: "approval.title.run",
    args: { command: "git push --force" },
    text: "Run git push --force",
  },
  detail: { command: "git push --force", cwd: "/work/expense" },
  risk: [
    signal("force", "danger", { code: "risk.force.push", args: {}, text: "Force push" }),
    signal("network", "warn", {
      code: "risk.network.command",
      args: { command: "git push --force" },
      text: "Network command: git push --force",
    }),
  ],
});

const DESKTOP = approval({
  id: "a-0000000000000004",
  host: "3F2A-9C11",
  tool: "codex",
  toolName: "command",
  detail: {
    command: "npm test",
    cwd: "/home/dev/expense",
    reason: { text: "Run the tests before the commit.", provenance: "claim" },
  },
  title: { code: "approval.title.run", args: { command: "npm test" }, text: "Run npm test" },
});

function mount(
  item: Approval,
  composer?: string | Partial<ComponentProps<typeof ApprovalCard>>,
  now = T0 + 42_000,
) {
  const props = typeof composer === "string" ? { composerText: composer } : composer;
  const sent: ApprovalMessage[] = [];
  const view = render(
    <ApprovalCard approval={item} now={now} onMessage={(m) => sent.push(m)} {...props} />,
  );
  return { sent, ...view };
}

beforeEach(() => setCatalog("en", catalog("en"), KEYS));
afterEach(cleanup);

describe("A13: a pending command and an edit", () => {
  it("draws the command card and sends allow, deny, allowAlways and the menu's choices", () => {
    const { sent } = mount(approval());
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "Claude Code asks to run npm install date-fns@4",
    );
    expect(screen.getByText("Waiting 0:42 · the agent is paused")).toBeTruthy();
    expect(screen.getByText("npm install date-fns@4", { selector: "code" })).toBeTruthy();
    expect(screen.getByText("in /work/expense")).toBeTruthy();
    // It starts a line of its own, so it starts with a capital (N3-P2-13).
    expect(screen.getByText("No risk rule matches this request")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve Alt+A" }));
    fireEvent.click(screen.getByRole("button", { name: "Deny Alt+D" }));
    fireEvent.click(screen.getByRole("button", { name: "Always allow npm install here" }));
    expect(sent).toEqual([
      { type: "approve", host: "local", approval: "a-0000000000000001", decision: "allow" },
      { type: "approve", host: "local", approval: "a-0000000000000001", decision: "deny" },
      {
        type: "approve",
        host: "local",
        approval: "a-0000000000000001",
        decision: "allowAlways",
        rule: {
          match: { commandPrefix: ["npm", "install"] },
          agent: "claude-code",
          session: null,
          risk: [],
        },
      },
    ]);
    sent.length = 0;
    const more = screen.getByRole("button", { name: "More choices" });
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((b) => b.textContent),
    ).toEqual([
      "Allow for this session only",
      "Edit rule…",
      "Approve once",
      "Deny and stop the turn",
    ]);
    expect(document.activeElement?.textContent).toBe("Allow for this session only");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Allow for this session only" }));
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Approve once" }));
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Deny and stop the turn" }));
    expect(sent).toEqual([
      {
        type: "approve",
        host: "local",
        approval: "a-0000000000000001",
        decision: "allowSession",
        rule: {
          match: { commandPrefix: ["npm", "install"] },
          agent: "claude-code",
          session: 7,
          risk: [],
        },
      },
      { type: "approve", host: "local", approval: "a-0000000000000001", decision: "allow" },
      { type: "approve", host: "local", approval: "a-0000000000000001", decision: "denyStop" },
    ]);
  });

  it("draws the edit card with its files and diff, and Edit rule… saves the edited rule", () => {
    const { sent } = mount(EDIT);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "Claude Code asks to edit 3 files",
    );
    expect(screen.getByText("src/budget/limits.ts")).toBeTruthy();
    expect(screen.getByText("+12 −3")).toBeTruthy();
    expect(screen.queryByLabelText("Diff of the request")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show diff" }));
    const diff = screen.getByLabelText("Diff of the request");
    expect(diff.querySelector(".ap-diff-add")?.textContent).toBe("+const LIMIT = 20;\n");
    expect(diff.querySelector(".ap-diff-del")?.textContent).toBe("-const LIMIT = 10;\n");
    fireEvent.click(screen.getByRole("button", { name: "Hide diff" }));
    expect(screen.getByRole("button", { name: "Always allow edits in src/" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More choices" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit rule…" }));
    const form = screen.getByRole("form", { name: "Rule" });
    const glob = within(form).getByLabelText("Files matching") as HTMLInputElement;
    expect(glob.value).toBe("src/**");
    fireEvent.change(glob, { target: { value: "/etc/**" } });
    expect(
      (within(form).getByRole("button", { name: "Save rule and approve" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.change(glob, { target: { value: "src/budget/**" } });
    fireEvent.change(within(form).getByLabelText("Agents"), { target: { value: "*" } });
    fireEvent.click(within(form).getByRole("checkbox", { name: "Only for this session" }));
    fireEvent.click(within(form).getByRole("button", { name: "Save rule and approve" }));
    expect(sent).toEqual([
      {
        type: "approve",
        host: "local",
        approval: "a-0000000000000002",
        decision: "allowSession",
        rule: { match: { pathGlob: "src/budget/**" }, agent: "*", session: 7, risk: [] },
      },
    ]);
    expect(screen.queryByRole("form", { name: "Rule" })).toBeNull();
  });
});

describe("approval-always-menu: the ⌄ menu is a layer (G8-APPMENU-1)", () => {
  const VIEW = { width: 1000, height: 700 };
  const MENU = { width: 220, height: 120 };

  it("opens under the split button where it fits, else above it, its right edge under the ⌄", () => {
    // Near the top of the window: under the buttons, 2 px apart, its right edge at the split's.
    expect(alwaysMenuPlace({ top: 100, bottom: 126, left: 300, right: 520 }, MENU, VIEW)).toEqual({
      side: "below",
      maxHeight: null,
      align: "end",
      top: 128,
      left: 300,
    });
    // Near the bottom: 30 px are left under the buttons, so it opens above them.
    expect(alwaysMenuPlace({ top: 640, bottom: 666, left: 300, right: 520 }, MENU, VIEW)).toEqual({
      side: "above",
      maxHeight: null,
      align: "end",
      top: 518,
      left: 300,
    });
    // A window too short for it on either side: the larger side, its height held, 4 px inside.
    expect(
      alwaysMenuPlace({ top: 90, bottom: 116, left: 300, right: 520 }, MENU, {
        width: 1000,
        height: 200,
      }),
    ).toEqual({ side: "above", maxHeight: 84, align: "end", top: 4, left: 300 });
  });

  it("lines up its left edge with Always allow near the left edge, and stays inside the window", () => {
    expect(alwaysMenuPlace({ top: 100, bottom: 126, left: 8, right: 160 }, MENU, VIEW)).toEqual(
      expect.objectContaining({ align: "start", left: 8 }),
    );
    // A window narrower than the split and the menu: the menu keeps 4 px from the right edge.
    expect(
      alwaysMenuPlace({ top: 100, bottom: 126, left: 100, right: 200 }, MENU, {
        width: 320,
        height: 700,
      }).left,
    ).toBe(96);
    // Right to left the `⌄` is the split's left end: the menu's left edge goes under it, or its
    // right edge under Always allow's near the window's right edge.
    expect(
      alwaysMenuPlace({ top: 100, bottom: 126, left: 300, right: 520 }, MENU, VIEW, true),
    ).toEqual(expect.objectContaining({ align: "end", left: 300 }));
    expect(
      alwaysMenuPlace({ top: 100, bottom: 126, left: 850, right: 990 }, MENU, VIEW, true),
    ).toEqual(expect.objectContaining({ align: "start", left: 770 }));
  });

  describe("in the card", () => {
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const saved = {
      show: proto.showPopover,
      hide: proto.hidePopover,
      box: HTMLElement.prototype.getBoundingClientRect,
    };
    let shown: HTMLElement[] = [];
    /** The split button's box, Always allow and its `⌄`; the menu is 220 by 120 px. */
    let split = { top: 100, left: 300, width: 220 };

    beforeEach(() => {
      shown = [];
      proto.showPopover = vi.fn(function (this: HTMLElement) {
        shown.push(this);
      });
      proto.hidePopover = vi.fn(function (this: HTMLElement) {
        shown = shown.filter((element) => element !== this);
      });
      split = { top: 100, left: 300, width: 220 };
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        const box = (top: number, left: number, width: number, height: number) =>
          ({
            top,
            left,
            width,
            height,
            bottom: top + height,
            right: left + width,
            x: left,
            y: top,
          }) as DOMRect;
        if (this.classList.contains("ap-split")) return box(split.top, split.left, split.width, 26);
        if (this.classList.contains("ap-menu")) return box(0, 0, MENU.width, MENU.height);
        return saved.box.call(this);
      };
      for (const [name, value] of Object.entries({ clientWidth: 1000, clientHeight: 700 }))
        Object.defineProperty(document.documentElement, name, { configurable: true, value });
    });

    afterEach(() => {
      proto.showPopover = saved.show;
      proto.hidePopover = saved.hide;
      HTMLElement.prototype.getBoundingClientRect = saved.box;
      delete (document.documentElement as unknown as Record<string, unknown>).clientWidth;
      delete (document.documentElement as unknown as Record<string, unknown>).clientHeight;
    });

    /** Opens the menu of a fresh card: the `⌄` and the menu, found with what jsdom hides. */
    function openMenu(props: Partial<Parameters<typeof ApprovalCard>[0]> = {}) {
      const sent: ApprovalMessage[] = [];
      const view = render(
        <ApprovalCard approval={approval()} now={T0} onMessage={(m) => sent.push(m)} {...props} />,
      );
      const more = screen.getByRole("button", { name: "More choices" });
      fireEvent.click(more);
      const menu = view.container.querySelector<HTMLElement>(".ap-menu");
      return { sent, view, more, menu };
    }

    it("is a manual popover shown in the top layer, gone with its state when it closes", () => {
      const { more, menu } = openMenu();
      expect(menu?.getAttribute("popover")).toBe("manual");
      expect(menu?.getAttribute("role")).toBe("menu");
      expect(shown).toEqual([menu]);
      expect(more.getAttribute("aria-expanded")).toBe("true");
      // Still in the split button's markup: the keys and the reading order follow the `⌄`.
      expect(menu?.parentElement?.className).toBe("ap-split");
      fireEvent.click(more);
      expect(menu?.isConnected).toBe(false);
      expect(more.getAttribute("aria-expanded")).toBe("false");
      // The stylesheet takes it out of the card's flow and shows it only while it is open.
      const css = readFileSync(
        join(process.cwd(), "extension/webview/approval/approval.css"),
        "utf8",
      );
      expect(css).toMatch(/\.ap-menu \{[^}]*position: fixed;[^}]*inset: auto;[^}]*margin: 0;/);
      expect(css).toMatch(/\.ap-menu:not\(:popover-open\) \{\s*display: none;\s*\}/);
      expect(css).not.toMatch(/\.ap-menu\[data-(side|align)/);
    });

    it("opens under the ⌄ near the window's top and above it near the bottom", () => {
      const below = openMenu().menu!;
      expect(below.getAttribute("data-side")).toBe("below");
      expect(below.getAttribute("data-align")).toBe("end");
      expect([below.style.top, below.style.left, below.style.maxHeight]).toEqual([
        "128px",
        "300px",
        "",
      ]);
      cleanup();
      split = { top: 640, left: 300, width: 220 };
      const above = openMenu().menu!;
      expect(above.getAttribute("data-side")).toBe("above");
      expect([above.style.top, above.style.left]).toEqual(["518px", "300px"]);
    });

    it("lines up with Always allow near the left edge, holds its height and follows a scroll", () => {
      split = { top: 100, left: 8, width: 152 };
      const { menu, view } = openMenu();
      expect(menu?.getAttribute("data-align")).toBe("start");
      expect(menu?.style.left).toBe("8px");
      // The column scrolls the card to the window's bottom edge: the menu follows, above it.
      split = { top: 640, left: 8, width: 152 };
      fireEvent.scroll(view.container.querySelector(".ap-card")!);
      expect([menu?.getAttribute("data-side"), menu?.style.top]).toEqual(["above", "518px"]);
      // A window resized too short for it: its height held to the larger side, its items scroll.
      Object.defineProperty(document.documentElement, "clientHeight", {
        configurable: true,
        value: 200,
      });
      split = { top: 90, left: 8, width: 152 };
      fireEvent(window, new Event("resize"));
      expect([menu?.style.top, menu?.style.maxHeight]).toEqual(["4px", "84px"]);
    });

    it("moves the focus with the arrows, Home and End, and gives it back to ⌄ on Escape", () => {
      // jsdom focuses nothing in a popover it cannot show; the keys are the same without it.
      proto.showPopover = saved.show;
      const { more, menu } = openMenu();
      expect(menu?.hasAttribute("popover")).toBe(false);
      const items = within(menu!).getAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "Allow for this session only",
        "Edit rule…",
        "Approve once",
        "Deny and stop the turn",
      ]);
      expect(document.activeElement).toBe(items[0]);
      fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
      expect(document.activeElement).toBe(items[3]);
      fireEvent.keyDown(items[3]!, { key: "Home" });
      expect(document.activeElement).toBe(items[0]);
      fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[1]);
      fireEvent.keyDown(items[1]!, { key: "End" });
      expect(document.activeElement).toBe(items[3]);
      const outer = vi.fn();
      document.addEventListener("keydown", outer);
      try {
        fireEvent.keyDown(items[3]!, { key: "Escape" });
      } finally {
        document.removeEventListener("keydown", outer);
      }
      // Escape is the menu's own: the window's Escape does not see it.
      expect(outer).not.toHaveBeenCalled();
      expect(menu?.isConnected).toBe(false);
      expect(document.activeElement).toBe(more);
    });

    it("closes on a press outside it, not on a press inside it or on its ⌄", () => {
      const { more, menu, view } = openMenu();
      fireEvent.pointerDown(within(menu!).getAllByRole("menuitem", { hidden: true })[1]!);
      fireEvent.pointerDown(more);
      expect(menu?.isConnected).toBe(true);
      const heading = view.container.querySelector("h3")!;
      fireEvent.pointerDown(heading);
      expect(menu?.isConnected).toBe(false);
      expect(more.getAttribute("aria-expanded")).toBe("false");
    });

    it("closes on a choice, and when the card is turned off, and stays closed after", () => {
      const { sent, menu } = openMenu();
      fireEvent.click(within(menu!).getByRole("menuitem", { name: "Approve once", hidden: true }));
      expect(sent).toEqual([approveMessage(approval())]);
      expect(menu?.isConnected).toBe(false);
      cleanup();
      const card = openMenu();
      expect(card.menu?.isConnected).toBe(true);
      const props = { approval: approval(), now: T0, onMessage: () => undefined };
      card.view.rerender(<ApprovalCard {...props} disabled />);
      expect(card.view.container.querySelector(".ap-menu")).toBeNull();
      expect(card.more.getAttribute("aria-expanded")).toBe("false");
      card.view.rerender(<ApprovalCard {...props} />);
      expect(card.view.container.querySelector(".ap-menu")).toBeNull();
      expect(card.more.getAttribute("aria-expanded")).toBe("false");
    });
  });
});

describe("A18: a desktop request, a risky request and text in the composer", () => {
  it("draws the desktop card of remote-connected and deny carries the composer text", () => {
    const { sent } = mount(DESKTOP, "  use the fixture runner  ");
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "Codex on desktop asks to run npm test",
    );
    expect(screen.getByText("Answered on desktop as if you were there.")).toBeTruthy();
    expect(screen.getByText("A message typed below goes with Deny.")).toBeTruthy();
    expect(screen.getByText("Run the tests before the commit.")).toBeTruthy();
    expect(screen.getByText("Agent claim")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deny Alt+D" }));
    expect(sent).toEqual([
      {
        type: "approve",
        host: "3F2A-9C11",
        approval: "a-0000000000000004",
        decision: "deny",
        reason: "use the fixture runner",
      },
    ]);
  });

  it("draws the risk chips of a risky request and its rule is made for those kinds", () => {
    const { sent, container } = mount(RISKY);
    // The Risk row shows RiskChips (section 16.3) in the kind order of section 16.1, the RISK
    // rows' order (N5-P2-31); the command stays in each chip's tooltip.
    const chips = [...container.querySelectorAll(".rk-chip")].map((c) => c.textContent);
    expect(chips).toEqual(["Network", "Force push"]);
    expect(container.querySelector(".rk-chip.rk-danger .codicon-error")).toBeTruthy();
    expect(container.querySelector(".rk-chip.rk-warn .codicon-globe")).toBeTruthy();
    expect(container.querySelector(".rk-chip.rk-warn")?.getAttribute("title")).toContain(
      "Network command: git push --force",
    );
    // The card always says what Deny sends (section 8.5), with or without text typed below.
    expect(screen.getByText("A message typed below goes with Deny.")).toBeTruthy();
    expect(screen.queryByText("Answered on desktop as if you were there.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Always allow git push here" }));
    expect(sent[0]).toMatchObject({
      decision: "allowAlways",
      rule: { match: { commandPrefix: ["git", "push"] }, risk: ["force", "network"] },
    });
  });

  it("a reason is cut to 500 characters and an empty one is left out", () => {
    const long = "x".repeat(600);
    expect(denyMessage(RISKY, long)).toMatchObject({ reason: "x".repeat(500) });
    expect(denyMessage(RISKY, "   ")).toEqual({
      type: "approve",
      host: "local",
      approval: RISKY.id,
      decision: "deny",
    });
    expect(approveMessage(RISKY)).toEqual({
      type: "approve",
      host: "local",
      approval: RISKY.id,
      decision: "allow",
    });
  });
});

describe("the card of session-live-*.png (G8-UIPOL-1)", () => {
  it("says a one-line command once, in the heading, with the wait on its row and the folder under it", () => {
    const { container } = mount(approval());
    const head = container.querySelector(".ap-head") as HTMLElement;
    expect(head.querySelector("h3 code.ap-asks-command")?.textContent).toBe(
      "npm install date-fns@4",
    );
    // The folder never stands beside the command: a long path would narrow it.
    expect(head.querySelector(".ap-cwd")).toBeNull();
    expect(head.nextElementSibling?.textContent).toBe("in /work/expense");
    expect(within(head).getByText("Waiting 0:42 · the agent is paused")).toBeTruthy();
    expect(screen.queryByText("Command")).toBeNull();
    expect(screen.getAllByText("npm install date-fns@4")).toHaveLength(1);
    // What Deny sends is said beside the buttons before anything is typed (section 8.5).
    const actions = container.querySelector(".ap-actions") as HTMLElement;
    expect(within(actions).getByText("A message typed below goes with Deny.")).toBeTruthy();
  });

  it("shows what Claude Code says about its command as its reason, not as raw input", () => {
    // The detail as the host makes it for a Bash call with a description (section 8.1).
    const { container } = mount(
      approval({
        detail: {
          command: "npm install date-fns@4",
          words: ["npm", "install"],
          cwd: "/work/expense",
          reason: { text: "Month boundaries are simpler with date-fns.", provenance: "claim" },
        },
      }),
      { root: "/work/expense" },
    );
    const reason = container.querySelector(".ap-reason");
    expect(reason?.textContent).toContain("Month boundaries are simpler with date-fns.");
    expect(reason?.querySelector(".ap-claim")?.textContent).toBe("Agent claim");
    expect(screen.queryByText("Input")).toBeNull();
    expect(container.textContent).not.toContain("{");
  });

  it("names no folder at the root, also when Windows writes the drive or a folder in another case", () => {
    expect(relativeCwd("/work/expense", "/work/expense/")).toBeNull();
    expect(relativeCwd("C:\\Work\\expense", "c:\\work\\expense")).toBeNull();
    expect(relativeCwd("C:/work/expense", "c:\\work\\expense")).toBeNull();
    expect(relativeCwd("C:\\work\\expense\\src", "c:\\work\\expense")).toBe("src");
    // Elsewhere two spellings are two folders.
    expect(relativeCwd("/Work/expense", "/work/expense")).toBe("/Work/expense");
  });

  it("keeps a row for a command of several lines and names its first line in the heading", () => {
    const command = "npm test\nnpm run lint";
    const { container } = mount(
      approval({
        title: { code: "approval.title.run", args: { command }, text: `Run ${command}` },
        detail: { command, cwd: "/work/expense" },
      }),
    );
    expect(container.querySelector(".ap-asks-command")?.textContent).toBe("npm test …");
    expect(screen.getByText("Command")).toBeTruthy();
    expect(container.querySelector(".ap-row code.ap-command")?.textContent).toBe(command);
    expect(container.querySelector(".ap-head .ap-cwd")).toBeNull();
    expect(container.querySelectorAll(".ap-cwd")).toHaveLength(1);
  });

  it("keeps a sign and the particle after it in one piece, in what a rule covers", () => {
    setCatalog("ko", catalog("ko"), KEYS);
    const { container } = mount(approval());
    fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "규칙 편집…" }));
    const scope = container.querySelector(".ap-rule-scope")!;
    expect(scope.textContent).toContain("2>, &>로 파일을");
    expect(scope.querySelector(".lm-keep")?.textContent).toBe("&>로");
  });

  it("keeps each option of a command in one piece, in the heading and in the row", () => {
    const kept = (box: Element) =>
      Array.from(box.querySelectorAll(".lm-keep"), (part) => part.textContent);
    const command = "npm install --save-dev typescript@6";
    const asked = (text: string) =>
      approval({
        title: { code: "approval.title.run", args: { command: text }, text: `Run ${text}` },
        detail: { command: text, cwd: "/work/expense" },
      });
    for (const language of ["en", "ko"] as const) {
      setCatalog(language, catalog(language), KEYS);
      const { container } = mount(asked(command));
      const code = container.querySelector(".ap-asks-command")!;
      expect(kept(code), language).toEqual(["--save-dev"]);
      expect(code.textContent, language).toBe(command);
      cleanup();
    }
    const { container } = mount(asked(`${command}\nnpm test -- --run`));
    expect(kept(container.querySelector(".ap-asks-command")!)).toEqual(["--save-dev"]);
    expect(kept(container.querySelector(".ap-command")!)).toEqual(["--save-dev", "--run"]);
  });

  it("names the worktree of a Run by its letter, with the path in the tooltip", () => {
    const tree = "/var/tmp/root/worktrees/cr-86087e81defe4d04/b";
    const asked = (cwd: string) => approval({ detail: { command: "pwd && rg -n limit", cwd } });
    const view = mount(asked(tree), { root: tree, worktree: "b" });
    const folder = () => view.container.querySelector<HTMLElement>(".ap-cwd");
    expect(folder()?.textContent).toBe("in worktree b");
    expect(folder()?.title).toBe(tree);
    cleanup();
    expect(
      mount(asked(`${tree}/src`), { root: tree, worktree: "b" }).container.querySelector(".ap-cwd")
        ?.textContent,
    ).toBe("in worktree b/src");
    cleanup();
    // A folder outside the worktree is written whole.
    expect(
      mount(asked("/etc"), { root: tree, worktree: "b" }).container.querySelector(".ap-cwd")
        ?.textContent,
    ).toBe("in /etc");
  });

  it("gives a long command the whole row, in both languages, and a short one the wait beside it", () => {
    const css = sheet("extension/webview/approval/approval.css");
    const command = "rg -n " + "limit ".repeat(33);
    expect(command.length).toBeGreaterThan(200);
    for (const [text, language] of [
      [command, "en"],
      [command, "ko"],
      ["npm test", "en"],
    ] as const) {
      setCatalog(language, catalog(language), KEYS);
      const { container } = mount(
        approval({
          title: { code: "approval.title.run", args: { command: text }, text: `Run ${text}` },
          detail: { command: text, cwd: "/work/expense" },
        }),
      );
      const asks = container.querySelector<HTMLElement>(".ap-asks")!;
      // The basis is the words as they are set, at most the row beside the icon: only what fits has
      // the wait beside it. Nothing guesses their width from the number of characters.
      expect(winner(css, asks, "flex-basis", 470)).toBe("auto");
      expect(winner(css, asks, "max-width", 470)).toBe("calc(100% - 28px)");
      expect(asks.getAttribute("style")).toBeNull();
      cleanup();
    }
  });

  it("never runs out of a narrow editor: the wait breaks there, and the card is as wide as the page", () => {
    const css = sheet("extension/webview/approval/approval.css");
    const { container } = mount(approval());
    const wait = container.querySelector<HTMLElement>(".ap-waiting")!;
    // 220 px is the narrowest editor VS Code gives; the wait alone is 205 px and the card's edges
    // and the page's take 63.
    expect([220, 320].map((width) => winner(css, wait, "white-space", width))).toEqual([
      "normal",
      "normal",
    ]);
    expect(winner(css, wait, "flex-shrink", 220)).toBe("1");
    // Wherever it fits it keeps its words whole.
    expect(winner(css, wait, "white-space", 321)).toBe("nowrap");
    const page = sheet("extension/webview/webview.css");
    const bottom = document.createElement("div");
    bottom.className = "session-bottom";
    document.body.append(bottom);
    expect(winner(page, bottom, "grid-template-columns", 220)).toBe("minmax(0px, 1fr)");
    bottom.remove();
  });

  it("offers no words for a command no rule answers again, and says why in one sentence", () => {
    const parts =
      "LEMON asks about this command every time: a rule covers only a single plain command.";
    const writes =
      "LEMON asks about this command every time: it writes a file, which no rule covers.";
    for (const [command, more, why] of [
      ["npm test; git status --short", {}, parts],
      ['npm test 2>&1; echo "EXIT=$?"', {}, parts],
      ["cd web && npm test && npm run lint", {}, parts],
      ["npm test 2>&1 | tail", {}, parts],
      ["cat a.txt > b.txt", { writes: true }, writes],
    ] as const) {
      const item = approval({
        title: { code: "approval.title.run", args: { command }, text: `Run ${command}` },
        detail: { command, cwd: "/work/expense", words: null, ...more },
      });
      const { sent } = mount(item);
      expect(screen.queryByRole("button", { name: /Always allow/ }), command).toBeNull();
      const choices = screen.getByRole("button", { name: "More choices" });
      expect(choices.textContent).toBe("More choices");
      expect(document.getElementById(choices.getAttribute("aria-describedby")!)?.textContent).toBe(
        why,
      );
      fireEvent.click(choices);
      // What holds stays: no session rule, which would not answer it either.
      expect(screen.getAllByRole("menuitem").map((choice) => choice.textContent)).toEqual([
        "Edit rule…",
        "Approve once",
        "Deny and stop the turn",
      ]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Edit rule…" }));
      // The form starts empty: it names no words the host would not match.
      expect((screen.getByLabelText("Command starts with") as HTMLInputElement).value).toBe("");
      expect(
        (screen.getByRole("button", { name: "Save rule and approve" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      const scope = document.querySelector(".ap-rule-scope")?.textContent ?? "";
      expect(scope).toContain("Covers commands that start with these words.");
      expect(scope).toContain(why);
      expect(sent).toEqual([]);
      cleanup();
    }
  });

  it("takes the words from the host, also after a cd, and reads an older host's line only when it is plain", () => {
    const label = (detail: Approval["detail"]) => {
      const { container } = mount(approval({ detail: { cwd: "/work/expense", ...detail } }));
      const found = [...container.querySelectorAll(".ap-split button")].map((b) => b.textContent);
      cleanup();
      return found[0];
    };
    expect(label({ command: "cd x && npm test", words: ["npm", "test"] })).toBe(
      "Always allow npm test here",
    );
    expect(label({ command: "npm test -- -u" })).toBe("Always allow npm test here");
    expect(label({ command: "ls -la" })).toBe("Always allow ls here");
    for (const command of [
      "npm test; ls",
      "npm test | tail",
      "cat a > b",
      "cd x && npm test",
      "a $(b)",
    ])
      expect(label({ command }), command).toBe("More choices");
  });

  it("says it in Korean without a word for you", () => {
    setCatalog("ko", catalog("ko"), KEYS);
    const command = "npm test 2>&1 | tail";
    const { container } = mount(
      approval({
        title: { code: "approval.title.run", args: { command }, text: `Run ${command}` },
        detail: { command, cwd: "/work/expense", words: null },
      }),
    );
    expect(container.textContent).toContain(
      "이 명령은 매번 묻습니다. 규칙은 단순한 명령 하나에만 적용됩니다.",
    );
    expect(container.textContent).not.toContain("항상 허용");
  });

  it("finds the folder of a session's tree from the workspace's root", () => {
    expect(treeFolder("/work/a", "")).toBe("/work/a");
    expect(treeFolder("/work/a", "../root/worktrees/cr-1/b")).toBe("/work/root/worktrees/cr-1/b");
    expect(treeFolder("C:\\work\\a\\", "../wt")).toBe("C:\\work\\wt");
    expect(treeFolder("/work/a", "/elsewhere/b")).toBe("/elsewhere/b");
    expect(treeFolder(undefined, "../b")).toBeUndefined();
  });

  it("keeps the texts beside a request muted, and only the line of more requests in a row", () => {
    const css = sheet("extension/webview/approval/approval.css");
    const { container } = mount(approval(), { more: 2, onNext: () => undefined });
    for (const name of [".ap-waiting", ".ap-cwd", ".ap-more-requests"]) {
      const element = container.querySelector<HTMLElement>(name)!;
      expect(winner(css, element, "color", 1600), name).toBe("var(--ap-muted)");
      expect(winner(css, element, "margin-top", 1600) ?? "0px", name).toMatch(/^0(px)?$/);
      expect(winner(css, element, "display", 1600), name).toBe(
        name === ".ap-more-requests" ? "flex" : null,
      );
    }
  });

  it("writes the agent's claim gray with a dashed border, whoever claims it (P2-2, section 9.1)", () => {
    const { container } = mount(DESKTOP);
    const badge = container.querySelector(".ap-claim") as HTMLElement;
    expect(badge.textContent).toBe("Agent claim");
    expect(badge.getAttribute("data-tool")).toBe("codex");
    expect(badge.querySelector(".codicon-comment")).toBeTruthy();
    const css = readFileSync(
      join(process.cwd(), "extension/webview/approval/approval.css"),
      "utf8",
    );
    // The outline, not the agent's color, says it is a claim: the muted color, dashed.
    expect(css).toMatch(
      /\.ap-badge \{[^}]*border: 1px dashed currentColor;[^}]*color: var\(--ap-muted\);/,
    );
    expect(css).not.toMatch(/\.ap-claim\[data-tool/);
    expect(css).not.toMatch(/--vscode-lemon-(claudeCode|codex|cursor)/);
  });
});

describe("English and Korean", () => {
  it("switches the card to Korean without remounting", () => {
    const sent: ApprovalMessage[] = [];
    const props = {
      approval: RISKY,
      now: T0 + 65_000,
      onMessage: (m: ApprovalMessage) => sent.push(m),
    };
    const view = render(<ApprovalCard {...props} />);
    expect(screen.getByText("Waiting 1:05 · the agent is paused")).toBeTruthy();
    setCatalog("ko", catalog("ko"), KEYS);
    view.rerender(<ApprovalCard {...props} />);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "Claude Code가 git push --force 실행을 요청합니다",
    );
    expect(screen.getByText("1:05 대기 중 · 에이전트가 멈춰 있습니다")).toBeTruthy();
    expect(screen.getByRole("button", { name: "승인 Alt+A" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "거부 Alt+D" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "여기서 git push 항상 허용" })).toBeTruthy();
    expect(screen.getByText("강제 푸시")).toBeTruthy();
  });

  it("every English key of the approval catalog has its Korean text", () => {
    const en = Object.keys(catalog("en")).map((k) => k.split("#")[0]);
    const ko = new Set(Object.keys(catalog("ko")).map((k) => k.split("#")[0]));
    expect(en.filter((k) => !ko.has(k))).toEqual([]);
  });
});

describe("QuestionCard (section 10.3)", () => {
  const question: Question = {
    id: "q-0000000000000001",
    session: 7,
    episode: 3,
    question: "Which date library should the parser use?",
    options: [
      { label: "date-fns 3", value: "date-fns@3" },
      { label: "date-fns 4", value: "date-fns@4" },
    ],
    default: "date-fns@3",
    why: "The lock file pins 3.",
    key: "dates.library",
    state: "pending",
    answer: null,
    option: null,
    decision: null,
    seq: 41,
  };

  it("sends an option, a typed answer and Dismiss", () => {
    const sent: ApprovalMessage[] = [];
    render(
      <QuestionCard
        question={question}
        tool="claude-code"
        host="local"
        now={T0 + 5_000}
        asked={T0}
        onMessage={(m) => sent.push(m)}
      />,
    );
    expect(screen.getByText("Claude Code asks you")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(question.question);
    expect(screen.getByText("Waiting 0:05")).toBeTruthy();
    expect(screen.getByText("Your answer is kept as the decision: dates.library")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "date-fns 4" }));
    fireEvent.click(screen.getByRole("button", { name: "date-fns 3 (default)" }));
    const send = screen.getByRole("button", { name: "Answer" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: " dayjs " } });
    fireEvent.click(send);
    fireEvent.click(screen.getByRole("button", { name: "Let the agent decide" }));
    expect(sent).toEqual([
      { type: "answer", host: "local", question: question.id, option: 1 },
      { type: "answer", host: "local", question: question.id, option: 0 },
      { type: "answer", host: "local", question: question.id, answer: "dayjs" },
      { type: "answer", host: "local", question: question.id, dismiss: true },
    ]);
  });
});

describe("RulesList (sections 6.6 and 8.4)", () => {
  const rules: ApprovalRule[] = [
    {
      id: "r-00000000000000b2",
      workspace: "w-1",
      agent: "*",
      toolName: "Edit",
      match: { pathGlob: "src/**" },
      session: 7,
      risk: ["outside-write"],
      created: T0 + 2,
      seq: 12,
    },
    {
      id: "r-00000000000000a1",
      workspace: "w-1",
      agent: "codex",
      toolName: "command",
      match: { readOnly: true },
      session: null,
      risk: [],
      created: T0 + 1,
      seq: 11,
    },
  ];

  it("lists the rules oldest first and sends Remove and an edited rule", () => {
    const sent: ApprovalMessage[] = [];
    const { container } = render(
      <RulesList rules={rules} host="local" onMessage={(m) => sent.push(m)} />,
    );
    const rows = [...container.querySelectorAll(".ap-rule-row")].map((r) => r.textContent);
    expect(rows).toEqual([
      "Read-only commandsCodex · Every session",
      // An edit rule in words, as Always allow names it, not `Edit in src/**` (N-P2-9).
      "Edits in src/All agents · Session 7also when: writes outside the repo",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Remove the rule Read-only commands" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit the rule Edits in src/" }));
    const glob = screen.getByLabelText("Files matching");
    fireEvent.change(glob, { target: { value: "src/budget/**" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Only for this session" }));
    // The form's primary button says what it does (N3-P1-9): it saves, it does not open an edit.
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save rule" }));
    expect(sent).toEqual([
      { type: "removeRule", host: "local", rule: "r-00000000000000a1" },
      {
        type: "saveRule",
        host: "local",
        rule: { ...rules[0], match: { pathGlob: "src/budget/**" }, session: null },
      },
    ]);
  });

  it("says what a rule is when there is none", () => {
    render(<RulesList rules={[]} host="local" onMessage={() => undefined} />);
    expect(
      screen.getByText(
        "None yet. When you choose Always allow, the rule shows here and you can remove it.",
      ),
    ).toBeTruthy();
  });
});

describe("the prefill of Always allow (section 8.4)", () => {
  it("names the first word of a command, the folder of files and the tool alone otherwise", () => {
    expect(prefill(approval({ detail: { command: "ls -la" } }), null).match).toEqual({
      commandPrefix: ["ls"],
    });
    expect(
      prefill(approval({ toolName: "WebFetch", kind: "tool", detail: {} }), null).match,
    ).toEqual({
      any: true,
    });
    expect(commonFolder(["src/a/x.ts", "src/b.ts"])).toBe("src/");
    expect(commonFolder(["README.md"])).toBe("");
    expect(waited(3_725_000)).toBe("1:02:05");
  });
});

describe("a request that changes dependency manifests (section 16.1)", () => {
  const NPM = approval({
    id: "a-0000000000000009",
    risk: [
      signal("network", "warn", {
        code: "risk.network.command",
        args: { command: "npm install" },
        text: "Network command: npm install",
      }),
      signal("dependencies", "warn", {
        code: "risk.dependencies.two",
        args: { file: "package.json", other: "package-lock.json" },
        text: "Changes package.json and package-lock.json",
      }),
    ],
  });

  it("draws Network and the files it changes on the card, and its rule is made for both kinds", () => {
    const { sent, container } = mount(NPM);
    const chips = [...container.querySelectorAll(".ap-card .rk-chip")];
    expect(chips.map((c) => c.textContent)).toEqual([
      "Network",
      "Changes package.json and package-lock.json",
    ]);
    const deps = chips[1]!;
    expect(deps.className).toContain("rk-warn");
    expect(deps.querySelector(".codicon")?.className).toBe("codicon codicon-file");
    expect(deps.getAttribute("aria-label")).toBe(
      "Warning: Changes package.json and package-lock.json",
    );
    expect(screen.queryByText("No risk rule matches this request")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Always allow npm install here" }));
    expect(sent[0]).toMatchObject({
      decision: "allowAlways",
      rule: { match: { commandPrefix: ["npm", "install"] }, risk: ["network", "dependencies"] },
    });
    expect(prefill(NPM, null).risk).toEqual(["network", "dependencies"]);
  });

  it("reads Korean on the card and in the rules list", () => {
    setCatalog("ko", catalog("ko"));
    const { container } = mount(NPM);
    expect([...container.querySelectorAll(".ap-card .rk-chip")].map((c) => c.textContent)).toEqual([
      "네트워크",
      "package.json과 package-lock.json 변경",
    ]);
    cleanup();
    setCatalog("en", catalog("en"));
    const rule: ApprovalRule = {
      id: "r-00000000000000c3",
      workspace: "w-1",
      agent: "claude-code",
      toolName: "Bash",
      match: { commandPrefix: ["npm", "install"] },
      session: null,
      risk: ["network", "dependencies"],
      created: T0,
      seq: 13,
    };
    const list = render(<RulesList host="local" rules={[rule]} onMessage={() => undefined} />);
    expect(list.container.textContent).toContain("also when: network, dependency changes");
    cleanup();
    setCatalog("ko", catalog("ko"));
    const ko = render(<RulesList host="local" rules={[rule]} onMessage={() => undefined} />);
    expect(ko.container.textContent).toContain("다음 경우에도: 네트워크, 의존성 변경");
  });
});

describe("A29: what the Risk row says of a request (section 8.5)", () => {
  const deletes = (args: Record<string, string | number>, more = "one") => ({
    code: `approval.does.delete.${more}`,
    args,
    text: "Deletes src",
  });
  const command = (line: string, does?: Approval["detail"]["does"]) =>
    approval({ detail: { command: line, ...(does ? { does } : {}) } });
  const row = (item: Approval) => {
    const { container, unmount } = mount(item);
    const text = container.querySelector(".ap-said")!.textContent;
    unmount();
    return text;
  };

  it("says what a command deletes, and never that nothing is deleted", () => {
    expect(row(command("rm -r src", [deletes({ path: "src" })]))).toBe("Deletes src");
    expect(row(command("rm a b c", [deletes({ path: "a", count: 2 }, "more")]))).toBe(
      "Deletes a and 2 more",
    );
    const moved = [
      { code: "approval.does.move.one", args: { path: "a.txt" }, text: "Moves a.txt" },
      { code: "approval.does.overwrite.one", args: { path: "b.txt" }, text: "Overwrites b.txt" },
    ];
    expect(row(command("mv a.txt b.txt", moved))).toBe("Moves a.txt · Overwrites b.txt");
  });

  it("says no more than that no rule matched of a command no rule knows", () => {
    expect(row(command("./build.sh", []))).toBe("No risk rule matches this request");
    // An older host says nothing of the command: a delete is not guessed, and not denied.
    expect(row(command("rm -r src"))).toBe("No risk rule matches this request");
    expect(row(EDIT)).toBe("No risk rule matches this request");
  });

  it("says that a command only reads when the host read that", () => {
    const reads = { code: "approval.does.reads", args: {}, text: "Only reads" };
    expect(row(command("git status", [reads]))).toBe("Only reads");
  });

  it("says the same on desktop's card, and beside the chips of a risk", () => {
    const does = [deletes({ path: "src" })];
    expect(row({ ...command("rm -r src", does), host: "3F2A-9C11" })).toBe("Deletes src");
    const risky = { ...RISKY, detail: { command: "rm -r src && git push --force", does } };
    expect(row(risky)).toMatch(/Force push.*Deletes src$/);
  });

  it("describes the rule form with the same words", () => {
    mount({ ...command("rm -r src", [deletes({ path: "src" })]) });
    fireEvent.click(screen.getByRole("button", { name: "More choices" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit rule…" }));
    const form = screen.getByRole("form", { name: "Rule" });
    const said = document.getElementById(form.getAttribute("aria-describedby")!);
    expect(said?.textContent).toBe("Deletes src");
  });

  it("reads so in Korean, without a subject", () => {
    setCatalog("ko", catalog("ko"), KEYS);
    expect(row(command("rm a b c", [deletes({ path: "a", count: 2 }, "more")]))).toBe(
      "a 외 2개 삭제",
    );
    expect(row(command("./build.sh", []))).toBe("해당하는 위험 규칙 없음");
  });
});
