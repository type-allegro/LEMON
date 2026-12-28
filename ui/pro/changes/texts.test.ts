import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listen } from "../../state/events.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge, settle, type FakeBridge } from "../../state/testing.ts";
import { Texts, type Asked } from "./texts.ts";

let bridge: FakeBridge;
let stop = () => {};
let texts: Texts;
let told = 0;
let leave = () => {};

beforeEach(() => {
  forgetLoaded();
  useShell.setState(useShell.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stop = listen();
  bridge.host("ready");
  texts = new Texts("p");
  told = 0;
  leave = texts.watch(() => (told += 1));
});
afterEach(() => {
  leave();
  stop();
});

const file = (path: string, version = "1"): Asked => ({
  ...{ id: path, path, version, scope: { task: "own", since: 0 } },
});
const paths = () => bridge.asked.map(({ params }) => params.path);
const answerAll = async (text = "one") => {
  for (const { params, answer } of bridge.open())
    await answer({ path: params.path, headText: text });
};
const textOf = (id: string) => texts.read().get(id)?.data?.headText;

test("a file is asked for when it is wanted, once", async () => {
  texts.take([file("a"), file("b")]);
  expect(bridge.asked).toHaveLength(0);
  texts.want("a");
  texts.want("a");
  expect(paths()).toEqual(["a"]);
  expect(texts.read().get("a")?.state).toBe("loading");
  await answerAll();
  expect(textOf("a")).toBe("one");
  texts.want("nobody has this");
  expect(paths()).toEqual(["a"]);
});

test("only a file that changed is asked for again, and keeps its text meanwhile", async () => {
  texts.take([file("a"), file("b")]);
  ["a", "b"].forEach(texts.want);
  await answerAll();
  texts.take([file("a"), file("b", "2")]);
  expect(paths()).toEqual(["a", "b", "b"]);
  expect(textOf("b")).toBe("one");
  await answerAll("two");
  expect([textOf("a"), textOf("b")]).toEqual(["one", "two"]);
});

test("an answer that says the same is no news", async () => {
  texts.take([file("a")]);
  texts.want("a");
  await answerAll();
  const before = texts.read().get("a")?.data;
  texts.take([file("a", "2")]);
  await answerAll();
  expect(texts.read().get("a")?.data).toBe(before);
});

test("a file that is no longer in the set is forgotten", async () => {
  texts.take([file("a"), file("b")]);
  ["a", "b"].forEach(texts.want);
  await answerAll();
  texts.take([file("b")]);
  expect([...texts.read().keys()]).toEqual(["b"]);
});

test("another day asks with another scope", async () => {
  texts.take([file("a")]);
  texts.want("a");
  await answerAll();
  texts.take([{ ...file("a", "2"), scope: { task: "own", since: 5 } }]);
  expect(bridge.asked.at(-1)?.params.scope).toEqual({ task: "own", since: 5 });
});

test("of many files the last ones are kept new, and all keep their text", async () => {
  const all = Array.from({ length: 100 }, (_, i) => file(`f${i}`));
  texts.take(all);
  for (const { id } of all) {
    texts.want(id);
    await answerAll();
  }
  expect(texts.read().size).toBe(100);
  // The host was away: what is kept new is asked for again.
  const before = bridge.asked.length;
  bridge.host("failed");
  bridge.host("ready");
  await settle();
  expect(bridge.asked.length - before).toBe(40);
  await answerAll("two");
  expect([textOf("f0"), textOf("f99")]).toEqual(["one", "two"]);
  // One of the others changed.
  texts.take(all.with(0, file("f0", "2")));
  await answerAll("three");
  expect(textOf("f0")).toBe("three");
  expect(told).toBeGreaterThan(0);
});

test("after the last one looked away nothing is asked any more", async () => {
  texts.take([file("a")]);
  texts.want("a");
  await answerAll();
  leave();
  bridge.host("failed");
  bridge.host("ready");
  expect(bridge.asked).toHaveLength(1);
});
