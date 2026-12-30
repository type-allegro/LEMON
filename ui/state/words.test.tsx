// @vitest-environment jsdom
// The whole text of messages is asked for once, and the line of the event stands until it is there.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startData } from "./data.ts";
import { listen } from "./events.ts";
import { keyOf, placeAt } from "./far.ts";
import { useShell } from "./shell.ts";
import { forgetLoaded } from "./loaded.ts";
import { computer, fakeBridge, type FakeBridge } from "./testing.ts";
import { useWords } from "./words.ts";

let bridge: FakeBridge;
const host = (state: "ready" | "stopped") =>
  act(() => useShell.setState({ host: { state, version: "1" } } as never));

beforeEach(() => {
  forgetLoaded();
  bridge = fakeBridge();
  window.lemonade = bridge;
  host("ready");
});
afterEach(cleanup);

function Shown({ project, events }: { project: string; events: number[] }) {
  const texts = useWords(project, events);
  return <p>{events.map((id) => texts.get(id) ?? "line").join(" ")}</p>;
}
const show = (project: string, events: number[]) => <Shown project={project} events={events} />;
const shown = () => screen.getByRole("paragraph").textContent;
const asked = () => bridge.asked.map(({ params }) => params);
const answer = (words: { event: number; text: string }[]) =>
  act(() => bridge.open()[0]!.answer({ words }));

it("asks for each message once, and for new ones alone", async () => {
  const view = render(show("one", [1, 2]));
  expect(shown()).toBe("line line");
  // One that is no message is left out of the answer, and its line stays.
  await answer([{ event: 1, text: "first" }]);
  expect(shown()).toBe("first line");
  view.rerender(show("one", [1, 2, 3]));
  await answer([{ event: 3, text: "third" }]);
  expect(shown()).toBe("first line third");
  view.unmount();
  render(show("one", [1, 2, 3]));
  expect(shown()).toBe("first line third");
  expect(asked()).toEqual([
    { project: "one", events: [1, 2] },
    { project: "one", events: [3] },
  ]);
});

it("asks for 100 at a time, the newest first", () => {
  const events = Array.from({ length: 250 }, (_, i) => i + 1);
  render(show("one", events));
  expect(asked().map(({ events }) => events)).toEqual([
    events.slice(150),
    events.slice(50, 150),
    events.slice(0, 50),
  ]);
});

it("leaves the line when no answer comes, and asks again when the host is back", async () => {
  render(show("one", [1]));
  await act(() => bridge.open()[0]!.refuse("internal", "The records could not be read."));
  expect(shown()).toBe("line");
  expect(bridge.asked).toHaveLength(1);
  host("stopped");
  expect(bridge.asked).toHaveLength(1);
  host("ready");
  await answer([{ event: 1, text: "first" }]);
  expect(shown()).toBe("first");
});

it("keeps nothing of another project, and nothing of records that were emptied", async () => {
  const view = render(show("one", [1]));
  const late = bridge.open()[0]!;
  view.rerender(show("two", [1]));
  await act(() => late.answer({ words: [{ event: 1, text: "of one" }] }));
  expect(shown()).toBe("line");
  await answer([{ event: 1, text: "of two" }]);
  expect(shown()).toBe("of two");
  act(() => forgetLoaded());
  expect(shown()).toBe("line");
});

describe("the words of paired computers", () => {
  const NAS = computer("nas", 1);
  const STUDIO = computer("studio", 2);
  const key = ({ ref }: typeof NAS, id: number, project = "far-one") =>
    keyOf(placeAt(ref, project), id);
  const connect = (...computers: (typeof NAS)[]) =>
    act(() =>
      bridge.send({
        ...{ type: "computers", computers, offer: null },
        self: { computer: "h-00000000000000ff", name: "laptop" },
      }),
    );
  /** What the hosts are asked for words, each with its own IDs. */
  const asksFor = () =>
    bridge.asked
      .filter(({ method }) => method === "app.words")
      .map(({ computer: ref, params }) => [ref, params["project"], params["events"]]);
  const say = (ref: string | null, words: { event: number; text: string }[]) =>
    act(() =>
      bridge
        .open()
        .find((one) => one.method === "app.words" && one.computer === ref)!
        .answer({ words }),
    );

  let stops: (() => void)[] = [];
  beforeEach(() => {
    stops = [startData(), listen()];
    connect(NAS, STUDIO);
  });
  afterEach(() => stops.forEach((stop) => stop()));

  it("come from the host of each, with the IDs it knows, in a question of its own", async () => {
    render(show("one", [1, key(NAS, 1), key(STUDIO, 1), key(NAS, 2), key(NAS, 2, "far-two")]));
    expect(asksFor()).toEqual([
      [null, "one", [1]],
      [NAS.ref, "far-one", [1, 2]],
      [STUDIO.ref, "far-one", [1]],
    ]);
    await say(STUDIO.ref, [{ event: 1, text: "studio" }]);
    await say(NAS.ref, [{ event: 2, text: "nas" }]);
    // One question at a time goes to a computer.
    expect(asksFor()[3]).toEqual([NAS.ref, "far-two", [2]]);
    await say(NAS.ref, [{ event: 2, text: "other" }]);
    await say(null, [{ event: 1, text: "here" }]);
    expect(shown()).toBe("here line studio nas other");
  });

  it("stay while it is away, and what is missing is asked for when it is back", async () => {
    const view = render(show("one", [key(NAS, 1)]));
    await say(NAS.ref, [{ event: 1, text: "first" }]);
    connect({ ...NAS, state: "away" }, STUDIO);
    view.rerender(show("one", [key(NAS, 1), key(NAS, 2), 3]));
    expect(shown()).toBe("first line line");
    expect(asksFor().slice(1)).toEqual([[null, "one", [3]]]);
    connect(NAS, STUDIO);
    expect(asksFor().slice(2)).toEqual([[NAS.ref, "far-one", [2]]]);
    await say(NAS.ref, [{ event: 2, text: "second" }]);
    expect(shown()).toBe("first second line");
  });

  it("are asked for while the host of this computer is not there", () => {
    host("stopped");
    render(show("one", [1, key(NAS, 1)]));
    expect(asksFor()).toEqual([[NAS.ref, "far-one", [1]]]);
  });
});
