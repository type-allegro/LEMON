// @vitest-environment jsdom
// What the width of a window does to its pages (docs/extension.md sections 6.2, 6.4 and 6.13;
// design audit 8, P2-8, P2-20, P2-23, P2-24): a scroll bar lays nothing out anew, the key hints
// give way in the narrowest window, and no control stands alone in a row after a break.
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sheet, winner } from "./cascadeTest";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const styles = sheet("extension/webview/webview.css");

afterEach(() => vi.restoreAllMocks());

describe("P2-8: the rail keeps the room of its scroll bar", () => {
  const rail = () => document.querySelector<HTMLElement>(".session-context")!;

  it("whether the bar shows or not, and counts it as its padding", () => {
    mountSession(windowFixture());
    expect(winner(styles, rail(), "scrollbar-gutter", 1600)).toBe("stable");
    expect(winner(styles, rail(), "padding-inline-end", 1600)).toBe(
      "max(4px, calc(14px - var(--session-scrollbar, 0px)))",
    );
  });

  it("knows the width of this computer's scroll bars, none where they lie over the page", () => {
    const given = () =>
      document
        .querySelector<HTMLElement>(".session-window")!
        .style.getPropertyValue("--session-scrollbar");
    // A box that scrolls has 15 px less for its content on Linux and Windows.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
    const inner = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(85);
    const windows = mountSession(windowFixture());
    expect(given()).toBe("15px");
    windows.unmount();
    inner.mockReturnValue(100);
    mountSession(windowFixture());
    expect(given()).toBe("0px");
    // The box that was measured is gone.
    expect(document.querySelector("[data-scrollbar-probe]")).toBeNull();
  });
});

describe("P2-23: the narrowest window", () => {
  it("has no line of key hints below 420 px, and has it from there on", () => {
    mountSession(windowFixture());
    const keys = document.querySelector(".session-keys")!;
    for (const width of [220, 320, 420])
      expect(winner(styles, keys, "display", width)).toBe("none");
    for (const width of [421, 760, 1600])
      expect(winner(styles, keys, "display", width)).toBe("flex");
  });
});

describe("a path of WHERE that is longer than its row", () => {
  it("breaks after a folder, never inside a name; a shorter one goes to the next row whole", () => {
    const page = mountSession(windowFixture());
    const paths = () => [...document.querySelectorAll(".session-where > .lm-path")];
    expect(paths().map((path) => path.textContent)).toEqual([
      "src/commands/add.ts",
      "src/budget/limits.ts",
    ]);
    for (const path of paths()) {
      const breaks = [...path.querySelectorAll("code > wbr")];
      expect(breaks.map((at) => at.previousSibling!.textContent)).toEqual(["/", "/"]);
      // A box of its own: the row breaks before it as long as it fits in one.
      expect(winner(styles, path, "display", 220)).toBe("inline-block");
      expect(winner(styles, path, "max-width", 220)).toBe("100%");
      expect(winner(styles, path, "baseline-source", 220)).toBe("first");
    }
    // The particle of Korean goes with the path, outside its code.
    page.language("ko");
    expect(paths().map((path) => path.textContent)).toEqual([
      "src/commands/add.ts가",
      "src/budget/limits.ts를",
    ]);
    expect(paths().map((path) => path.querySelector("code")!.textContent)).toEqual([
      "src/commands/add.ts",
      "src/budget/limits.ts",
    ]);
  });
});

describe("P2-23: a card longer than the narrowest window", () => {
  const card = sheet("extension/webview/approval/approval.css");

  it("keeps Approve and Deny in sight at the bottom of the page, over what is below them", () => {
    mountSession(windowFixture());
    const actions = document.querySelector(".ap-card .ap-actions")!;
    expect(actions.querySelector(".ap-primary")?.textContent).toContain("Approve");
    for (const width of [220, 420]) {
      expect(winner(card, actions, "position", width)).toBe("sticky");
      expect(winner(card, actions, "bottom", width)).toMatch(/^0(px)?$/);
      expect(winner(card, actions, "background", width)).toBe("var(--ap-raised)");
    }
    expect(winner(card, actions, "position", 421)).toBe("relative");
  });

  it("scrolls in one box, the page: nothing between the two holds the buttons back", () => {
    mountSession(windowFixture());
    const all = sheet("extension/webview/webview.css", "extension/webview/approval/approval.css");
    let box = document.querySelector(".ap-card .ap-actions")!.parentElement!;
    for (; !box.matches(".session-main"); box = box.parentElement!)
      expect(winner(all, box, "overflow", 220) ?? "visible", box.className).toBe("visible");
    expect(winner(all, box, "overflow", 220)).toBe("auto");
  });
});

describe("P2-24: no button stands alone in a row after a break", () => {
  /** The groups a row breaks between, each as the names of its controls. */
  const groups = (row: Element) =>
    Array.from(row.querySelectorAll(".lm-together"), (group) =>
      Array.from(group.children, (control) =>
        (
          control.getAttribute("aria-label") ??
          (control.querySelector("summary, select[aria-label]") ?? control).textContent!
        )
          .replace(/(?:Alt|Ctrl)\+.*/, "")
          .trim(),
      ),
    );
  const at = (selector: string) => document.querySelector(selector)!;

  it("keeps a group in one piece while it fits, with the row's own gaps", () => {
    mountSession(windowFixture());
    const group = at(".lm-together");
    expect(winner(styles, group, "display", 1600)).toBe("inline-flex");
    expect(winner(styles, group, "flex-wrap", 1600)).toBe("wrap");
    for (const property of ["gap", "align-items", "justify-content"])
      expect(winner(styles, group, property, 1600)).toBe("inherit");
  });

  it("in the header: Stop goes with the icon and Context, or Pause does when there is no Stop", () => {
    const live = mountSession(windowFixture(), { keys: { move: "Alt+Shift+M" } });
    expect(groups(at(".session-live-controls"))).toEqual([
      ["Follow files", "Pause"],
      ["Stop", "Open session window in a new window", "Context"],
    ]);
    live.unmount();
    const state = windowFixture();
    // A copy: the fixtures share the session.
    state.selected!.session = { ...state.selected!.session, state: "ended", process: null };
    mountSession(state, { keys: { move: "Alt+Shift+M" } });
    expect(groups(at(".session-live-controls"))).toEqual([
      ["Follow files"],
      ["Resume session", "Open session window in a new window", "Context"],
    ]);
  });

  it("in the timeline: Confirm with Change…, Diff with Revert this edit", () => {
    mountSession(windowFixture());
    expect(groups(at(".session-inline:has(.session-assumption)"))).toEqual([
      ["Confirm", "Change…"],
    ]);
    expect(groups(at(".session-diff-head"))).toEqual([["Open"], ["Diff", "Revert this edit"]]);
  });

  it("in the composer: Send with Tools, and Tools with the other choices of a new task", () => {
    mountSession(windowFixture());
    expect(groups(at(".session-composer-controls"))).toEqual([["Tools: 4 · 2 ask", "Send"]]);
    cleanup();
    const state = windowFixture("empty");
    const alone = mountSession(state);
    expect(groups(at(".session-composer-controls")).at(-1)).toEqual([
      "Where the task runs",
      "Tools: 4 · 2 ask",
    ]);
    alone.unmount();
    state.hosts = [...state.hosts, { ...state.hosts[0]!, id: "desktop", label: "desktop" }];
    mountSession(state);
    expect(groups(at(".session-composer-controls")).at(-1)).toEqual(["Tools: 4 · 2 ask", "Host"]);
  });
});
