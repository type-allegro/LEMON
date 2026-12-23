// @vitest-environment jsdom
// Section 6.4: the timeline keeps its newest row in view until the person scrolls away from the
// bottom; then "↓ n new" counts the rows that arrived and jumps back.
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const tops = new WeakMap<Element, number>();
let height = 1000;
const VIEW = 300;
let view = VIEW;
const originals = {
  top: Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop"),
  height: Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight"),
  client: Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight"),
};

beforeEach(() => {
  height = 1000;
  view = VIEW;
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) {
      return tops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      tops.set(this, value);
    },
  });
  Object.defineProperty(Element.prototype, "scrollHeight", {
    configurable: true,
    get: () => height,
  });
  Object.defineProperty(Element.prototype, "clientHeight", {
    configurable: true,
    get: () => view,
  });
});

afterEach(() => {
  for (const [name, original] of [
    ["scrollTop", originals.top],
    ["scrollHeight", originals.height],
    ["clientHeight", originals.client],
  ] as const) {
    if (original) Object.defineProperty(Element.prototype, name, original);
  }
});

const timeline = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(".session-timeline")!;

/** The state with `count` more events at the end of the selected session. */
function withRows(state: SessionWindowState, count: number): SessionWindowState {
  const selected = state.selected!;
  const last = selected.events.at(-1)!;
  const events = [...selected.events];
  for (let i = 1; i <= count; i += 1)
    events.push({ ...last, id: last.id + i, seq: last.seq + i, at: last.at + i });
  return { ...state, selected: { ...selected, events } };
}

const scrollTo = (box: HTMLElement, top: number) => {
  tops.set(box, top);
  fireEvent.scroll(box);
};

it("a session opened starts at its newest row", () => {
  const { container } = mountSession(windowFixture());
  expect(timeline(container).scrollTop).toBe(1000);
});

it("a row that arrives while the timeline follows is brought into view", () => {
  const state = windowFixture();
  const { container, update } = mountSession(state);
  height = 1200;
  update(withRows(state, 1));
  expect(timeline(container).scrollTop).toBe(1200);
  expect(container.querySelector(".session-timeline-new")).toBeNull();
});

it("scrolling up holds the position and counts the new rows at the bottom edge", () => {
  const state = windowFixture();
  const { container, update } = mountSession(state);
  scrollTo(timeline(container), 100);
  height = 1300;
  update(withRows(state, 2));
  expect(timeline(container).scrollTop).toBe(100);
  expect(screen.getByRole("button", { name: "↓ 2 new" })).toBeTruthy();
  height = 1400;
  update(withRows(state, 3));
  expect(timeline(container).scrollTop).toBe(100);
  expect(screen.getByRole("button", { name: "↓ 3 new" })).toBeTruthy();
});

it("the new button jumps back to the bottom and the timeline follows again", () => {
  const state = windowFixture();
  const { container, update } = mountSession(state);
  scrollTo(timeline(container), 100);
  height = 1300;
  update(withRows(state, 2));
  fireEvent.click(screen.getByRole("button", { name: "↓ 2 new" }));
  expect(timeline(container).scrollTop).toBe(1300);
  expect(container.querySelector(".session-timeline-new")).toBeNull();
  height = 1400;
  update(withRows(state, 3));
  expect(timeline(container).scrollTop).toBe(1400);
});

it("scrolling back to the bottom by hand resumes following", () => {
  const state = windowFixture();
  const { container, update } = mountSession(state);
  scrollTo(timeline(container), 100);
  height = 1300;
  update(withRows(state, 1));
  expect(container.querySelector(".session-timeline-new")).toBeTruthy();
  scrollTo(timeline(container), 1300 - VIEW);
  expect(container.querySelector(".session-timeline-new")).toBeNull();
  height = 1400;
  update(withRows(state, 2));
  expect(timeline(container).scrollTop).toBe(1400);
});

it("the button is labelled in Korean", () => {
  const state = windowFixture();
  const { container, update, language } = mountSession(state);
  scrollTo(timeline(container), 100);
  update(withRows(state, 2));
  act(() => language("ko"));
  expect(container.querySelector(".session-timeline-new")?.textContent).toBe("↓ 새 항목 2개");
});

describe("N4-P1-1: a change of size with no new row keeps the newest row in view", () => {
  /** A ResizeObserver the test drives: `resize()` reports a change of every watched element. */
  class Observer {
    static all = new Set<Observer>();
    readonly watched = new Set<Element>();
    constructor(private readonly callback: ResizeObserverCallback) {
      Observer.all.add(this);
    }
    observe(target: Element) {
      this.watched.add(target);
    }
    unobserve(target: Element) {
      this.watched.delete(target);
    }
    disconnect() {
      this.watched.clear();
      Observer.all.delete(this);
    }
  }
  const resize = (element: Element) => {
    for (const observer of Observer.all)
      if (observer.watched.has(element))
        act(() =>
          observer["callback"](
            [{ target: element } as ResizeObserverEntry],
            observer as unknown as ResizeObserver,
          ),
        );
  };
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Observer);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Observer.all.clear();
  });

  it("brings the newest row back when the box gets shorter or its rows taller", () => {
    const { container } = mountSession(windowFixture());
    const box = timeline(container);
    expect(box.scrollTop).toBe(1000);
    // A card grows under the timeline: the same rows, a taller scroll height in a shorter box.
    height = 1180;
    resize(box);
    expect(box.scrollTop).toBe(1180);
    // A narrower box wraps the diff again: an episode's rows get taller, no row is added.
    const episode = box.querySelector(".session-episode")!;
    height = 1260;
    resize(episode);
    expect(box.scrollTop).toBe(1260);
    expect(container.querySelector(".session-timeline-new")).toBeNull();
  });

  it("follows on when the event of its own way to the bottom comes after the change", () => {
    const { container } = mountSession(windowFixture());
    const box = timeline(container);
    // A card took room, the observer has not seen it yet, and the browser now tells of the way to
    // the bottom of before: the box did not move, so nobody scrolled.
    height = 1500;
    fireEvent.scroll(box);
    resize(box);
    expect(box.scrollTop).toBe(1500);
    // The person does: one line up is enough.
    scrollTo(box, 1100);
    height = 1600;
    resize(box);
    expect(box.scrollTop).toBe(1100);
  });

  it("watches the box and each row group in it, also a group that comes later", () => {
    const state = windowFixture();
    const { container, update } = mountSession(state);
    const box = timeline(container);
    const observer = [...Observer.all][0]!;
    expect(observer.watched.has(box)).toBe(true);
    for (const child of Array.from(box.children)) expect(observer.watched.has(child)).toBe(true);
    // The person scrolls up and back down: the "new" button comes and goes.
    scrollTo(box, 100);
    update(withRows(state, 1));
    const button = box.querySelector(".session-timeline-new")!;
    expect(observer.watched.has(button)).toBe(true);
    scrollTo(box, height - VIEW);
    expect(observer.watched.has(button)).toBe(false);
  });

  it("does not take the scroll event of its own move for the person's when sizes changed since", () => {
    // A browser reports a move in the next frame, before the sizes that changed in between: the
    // rows got taller (their diff came), then a card made the box shorter.
    const state = windowFixture();
    const { container, update } = mountSession(state);
    const box = timeline(container);
    height = 1180;
    scrollTo(box, 1000 - VIEW);
    resize(box.querySelector(".session-episode")!);
    expect(box.scrollTop).toBe(1180);
    view = 200;
    scrollTo(box, 1180 - VIEW);
    resize(box);
    expect(box.scrollTop).toBe(1180);
    height = 1300;
    update(withRows(state, 1));
    expect(box.scrollTop).toBe(1300);
    expect(container.querySelector(".session-timeline-new")).toBeNull();
    // The person's own scroll holds, also after they came back to a bottom that had moved.
    scrollTo(box, 100);
    height = 1400;
    resize(box);
    expect(box.scrollTop).toBe(100);
    scrollTo(box, 1400 - view);
    scrollTo(box, 900);
    height = 1500;
    resize(box);
    expect(box.scrollTop).toBe(900);
  });

  it("holds the position once the person has scrolled away", () => {
    const { container } = mountSession(windowFixture());
    const box = timeline(container);
    scrollTo(box, 100);
    height = 1300;
    resize(box);
    resize(box.querySelector(".session-episode")!);
    expect(box.scrollTop).toBe(100);
    // Back at the bottom by hand, a change of size follows again.
    scrollTo(box, 1300 - VIEW);
    height = 1400;
    resize(box);
    expect(box.scrollTop).toBe(1400);
  });
});
