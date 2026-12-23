// @vitest-environment jsdom
// Section 14.7: while the New Run form is open the middle column alone scrolls, with the timeline
// and the form in it, each at its full height (design-audit-8 P2-18).
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sheet, winner } from "./cascadeTest";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const styles = sheet(
  "extension/webview/webview.css",
  "extension/webview/session/session.css",
  "extension/webview/session/runForm.css",
);
const shown = vi.fn();

beforeEach(() => {
  shown.mockClear();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value(this: Element, options: unknown) {
      shown(this.className, options);
    },
  });
});
afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

const box = (container: HTMLElement, selector: string) =>
  container.querySelector<HTMLElement>(selector)!;
const openForm = (view: ReturnType<typeof mountSession>) =>
  view.signal({ type: "focus", target: "newRun" });

describe("P2-18 the middle column with the New Run form open", () => {
  // The widths of the frames: the window, and editors of 420 and 220 px.
  it.each([1600, 420, 220])("has one box that scrolls, and cuts nothing, at %i px", (width) => {
    const view = mountSession(windowFixture());
    /** What scrolls up and down in the column, but for boxes of code. */
    const scrolling = () => {
      const main = box(view.container, ".session-main");
      return [main, ...main.querySelectorAll<HTMLElement>("*")]
        .filter((e) => /auto|scroll/.test(winner(styles, e, "overflow", width) ?? ""))
        .filter((e) => e.getAttribute("data-scroll") !== "both")
        .map((e) => e.className.split(" ")[0]);
    };
    expect(scrolling()).toEqual(["session-main", "session-timeline"]);
    openForm(view);
    expect(scrolling()).toEqual(["session-main"]);
    const form = box(view.container, ".session-run-form");
    expect(winner(styles, form, "max-height", width)).toBeNull();
    expect(winner(styles, form, "overflow", width)).toBeNull();
    // The timeline is as high as its rows, not squeezed to a line of them.
    const timeline = box(view.container, ".session-timeline");
    expect(winner(styles, timeline, "flex", width)).toBe("1 0 auto");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(scrolling()).toEqual(["session-main", "session-timeline"]);
  });

  it("brings the form into view as it opens, and when it is asked for again", () => {
    const view = mountSession(windowFixture());
    openForm(view);
    expect(shown.mock.calls).toEqual([["session-run-form", { block: "nearest" }]]);
    view.update(windowFixture());
    expect(shown).toHaveBeenCalledTimes(1);
    openForm(view);
    expect(shown).toHaveBeenCalledTimes(2);
  });

  it("ends a field's hint that has no room with an ellipsis, and gives it whole in the tooltip", () => {
    const view = mountSession(windowFixture());
    openForm(view);
    const fields = [
      ...box(view.container, ".session-run-form").querySelectorAll<HTMLInputElement>("input"),
    ];
    expect(fields.length).toBeGreaterThanOrEqual(4);
    for (const field of fields) {
      expect(field.placeholder).not.toBe("");
      fireEvent.change(field, { target: { value: "" } });
      expect(winner(styles, field, "text-overflow", 220)).toBe("ellipsis");
      expect(field.title).toBe(field.placeholder);
      // What the person writes is edited in the field, not cut, and needs no tooltip.
      fireEvent.change(field, { target: { value: "own words" } });
      expect(winner(styles, field, "text-overflow", 220)).toBeNull();
      expect(field.title).toBe("");
    }
  });

  it("holds the form's place while steps arrive above it", () => {
    const view = mountSession(windowFixture());
    openForm(view);
    const anchor = (selector: string) =>
      winner(styles, box(view.container, selector), "overflow-anchor", 1600);
    expect(anchor(".session-timeline")).toBe("none");
    expect(anchor(".session-bottom")).toBeNull();
  });

  it("leaves the timeline where the person had scrolled it", () => {
    const state = windowFixture();
    const view = mountSession(state);
    const timeline = box(view.container, ".session-timeline");
    const size = (scroll: number, client: number) => {
      Object.defineProperty(timeline, "scrollHeight", { configurable: true, value: scroll });
      Object.defineProperty(timeline, "clientHeight", { configurable: true, value: client });
    };
    // The timeline stands at its newest row, and the person goes up from there.
    size(1000, 300);
    timeline.scrollTop = 700;
    fireEvent.scroll(timeline);
    timeline.scrollTop = 100;
    fireEvent.scroll(timeline);
    openForm(view);
    // The box is as high as its rows now, and the browser says that its place changed.
    size(1000, 1000);
    fireEvent.scroll(timeline);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    size(1200, 300);
    const last = state.selected!.events.at(-1)!;
    act(() =>
      view.update({
        ...state,
        selected: {
          ...state.selected!,
          events: [...state.selected!.events, { ...last, id: last.id + 1, seq: last.seq + 1 }],
        },
      }),
    );
    expect(timeline.scrollTop).toBe(100);
    expect(screen.getByRole("button", { name: "↓ 1 new" })).toBeTruthy();
  });
});
