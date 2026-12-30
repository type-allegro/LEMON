// @vitest-environment jsdom
// The label that names the paired computer of a thing, and the place of a thing by its key.
import { cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { startData, useData } from "../state/data.ts";
import { listen } from "../state/events.ts";
import type { Place } from "../state/far.ts";
import { useShell } from "../state/shell.ts";
import { call, computer, fakeBridge, project, settings, state } from "../state/testing.ts";
import { useView } from "../state/view.ts";
import { isAway, useConnected, useFrom, usePlace, useWho, Where } from "./index.ts";
import { asks, openPaired, there, type Paired } from "./testing.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const NAS = computer("nas", 1);
const place = (change: Partial<Place> = {}): Place => ({
  ...{ computer: NAS.ref, name: "nas", project: "far-one", away: null },
  ...change,
});

beforeEach(() => setLanguage("en"));
afterEach(cleanup);

describe("the label of a paired computer", () => {
  it("is nothing for a thing of this computer", () => {
    const { container } = render(<Where place={null} />);
    expect(container.innerHTML).toBe("");
  });

  it("names the computer, and says where the thing is", () => {
    const { container } = render(<Where place={place()} className="mine" />);
    const label = container.querySelector(".where")!;
    expect(label.textContent).toBe("nas");
    expect(label.className).toBe("where mine");
    expect(label.getAttribute("data-tip")).toBe("On nas");
    expect(label.hasAttribute("title")).toBe(false);
    expect(label.hasAttribute("data-away")).toBe(false);
  });

  it("says since when a computer that is away was not read", () => {
    const { container } = render(<Where place={place({ away: NOW })} />);
    const label = container.querySelector(".where")!;
    expect(label.textContent).toBe("nas");
    expect(label.hasAttribute("data-away")).toBe(true);
    expect(label.getAttribute("data-tip")).toBe(
      "nas is not connected now. This is what it had at 14:31.",
    );
    setLanguage("ko");
    const korean = render(<Where place={place({ away: NOW })} />).container;
    expect(korean.querySelector(".where")!.getAttribute("data-tip")).toBe(
      "nas가 지금 연결되어 있지 않습니다. 14:31에 읽은 내용입니다.",
    );
  });
});

describe("the place of a thing", () => {
  let stops: (() => void)[] = [];
  /** The main process says whether the computer is connected. */
  let tell: (away: boolean) => void;
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW });
    useShell.setState(useShell.getInitialState(), true);
    useView.setState(useView.getInitialState(), true);
    const bridge = fakeBridge();
    window.lemonade = bridge;
    stops = [startData(), listen()];
    const repo = "a".repeat(40);
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    bridge.host("ready");
    await bridge
      .open()[0]!
      .answer(state(5, { projects: [project("one", { repo })], calls: [call("codex/1")] }));
    const self = { computer: "h-00000000000000ff", name: "laptop" };
    bridge.send({ type: "computers", computers: [NAS], offer: null, self });
    bridge.send({ type: "farNews", computer: NAS.ref, seq: 7 });
    const theirs = state(7, {
      projects: [project("far-one", { repo })],
      calls: [call("codex/2", { project: "far-one", session: 3 })],
    });
    await bridge.open()[0]!.answer(theirs);
    await bridge.open()[0]?.answer(theirs);
    tell = (away) =>
      bridge.send({
        ...{ type: "computers", offer: null, self },
        computers: [away ? { ...NAS, state: "away" } : NAS],
      });
  });
  afterEach(() => {
    stops.forEach((stop) => stop());
    vi.useRealTimers();
  });

  it("is found by its key, and follows its computer as that goes away and comes back", () => {
    const [own, far] = useData.getState().calls;
    expect(renderHook(() => usePlace(own!.id)).result.current).toBeNull();
    const at = renderHook(() => usePlace(far!.session));
    expect(at.result.current).toEqual(place());
    expect(isAway(at.result.current)).toBe(false);
    tell(true);
    at.rerender();
    expect(at.result.current).toEqual(place({ away: NOW }));
    expect(isAway(at.result.current)).toBe(true);
    expect(isAway(null)).toBe(false);
    tell(false);
    at.rerender();
    expect(at.result.current).toEqual(place());
  });
});

describe("what the screens ask of several things", () => {
  let window: Paired;
  afterEach(() => window.stop());

  it("leaves those of a computer that is away out of a number, and nothing of this one", async () => {
    window = await openPaired({
      own: { requests: [asks("mine")] },
      far: { requests: [asks("theirs", { project: "far-one" })] },
    });
    const all = useData.getState().requests;
    const at = renderHook(() => useConnected(all));
    expect(at.result.current).toBe(all);
    await window.leave();
    at.rerender();
    expect(at.result.current.map(({ id }) => id)).toEqual(["mine"]);
    await window.leave(false);
    at.rerender();
    expect(at.result.current).toBe(all);
  });

  it("names an agent once for each computer it works on", async () => {
    window = await openPaired({ far: { calls: [call("codex/2", { project: "far-one" })] } });
    const calls = ["codex/1", "codex/3", there("codex/2"), "claude-code/4"];
    const { result } = renderHook(() => useWho({ calls, agents: ["codex", "claude-code"] }));
    expect(result.current.map(({ agent, place }) => [agent, place?.name ?? null])).toEqual([
      ["codex", null],
      ["claude-code", null],
      ["codex", "nas"],
    ]);
  });

  it("names the project of a request that only the other computer has", async () => {
    const other = (id: string, name: string, above: string | null) => project(id, { name, above });
    window = await openPaired({
      own: { projects: [project("one", { repo: "a".repeat(40) }), project("two")] },
      far: {
        projects: [other("p", "photos", null), other("q", "site", "work")],
        requests: ["p", "q", "gone"].map((id) => asks(`r-${id}`, { project: id })),
      },
    });
    const from = (id: string) => {
      const request = useData.getState().requests.find((one) => one.id === there(id))!;
      const { name, isThere } = renderHook(() => useFrom(request)).result.current;
      return [name, isThere];
    };
    expect(from("r-p")).toEqual(["photos on nas", true]);
    expect(from("r-q")).toEqual(["work/site on nas", true]);
    // It was taken off the list there: the computer is all that is known.
    expect(from("r-gone")).toEqual(["On nas", true]);
    setLanguage("ko");
    expect(from("r-p")).toEqual(["nas의 photos", true]);
    setLanguage("en");
    const own = renderHook(() => useFrom(asks("x", { project: "two" }))).result.current;
    expect(own).toMatchObject({ name: "two", isThere: false, place: null });
  });
});
