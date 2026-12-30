// What is typed in a file (docs/inside.md section 10): it is written through the host with the hash that
// was read, it is lost by no press but `Discard`, and it is kept while no field shows it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetDecisions, PRESS_MS, useDecisions } from "../../state/decide.ts";
import { listen } from "../../state/events.ts";
import { startData } from "../../state/data.ts";
import { useShell } from "../../state/shell.ts";
import {
  computer,
  fakeBridge,
  project,
  settle,
  state,
  type FakeBridge,
} from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { useTimeline } from "../state.ts";
import {
  askFirst,
  discard,
  edit,
  editable,
  isUnsaved,
  keepEditing,
  keyOf,
  openThere,
  save,
  spots,
  type,
  useEdits,
} from "./edits.ts";
import "./leave.ts";
import { useLocal } from "./local.ts";

let bridge: FakeBridge;
let stop = () => {};
/** Each test begins long after the last press of the one before. */
let since = 0;

const PATH = "src/a.ts";
const A = keyOf("one", PATH);
const onDisk = (text: string | null, hash: string, size = text?.length ?? 9) => ({
  ...{ path: PATH, tree: "", text, hash, size },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.advanceTimersByTime((since += 1_000_000));
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  useShell.setState(useShell.getInitialState());
  useDecisions.setState({}, true);
  useEdits.setState(useEdits.getInitialState(), true);
  useView.setState({ project: "one", mode: "pro", over: null });
  useTimeline.setState({ tab: "time", page: null, at: null, wide: false, file: null });
  stop = listen();
  bridge.host("ready");
});
afterEach(() => {
  stop();
  forgetDecisions([A], []);
  vi.useRealTimers();
});

const asked = (method: string) => bridge.asked.filter((one) => one.method === method);
const last = (method: string) => {
  const one = asked(method).at(-1);
  if (!one) throw new Error(`${method} was not asked`);
  return one;
};
const draft = () => useEdits.getState().drafts[A];

/** The field of the file is on screen, with this text read from the folder. */
async function begin(text = "one\ntwo\n", line = 1): Promise<void> {
  void edit("one", PATH, line);
  await last("journal.file").answer(onDisk(text, "h1"));
  useEdits.setState({ shown: A });
}

describe("a file", () => {
  it("can be edited as a text of 1 MiB at most", () => {
    const mib = 1024 * 1024;
    expect(editable(onDisk("a", "h"))).toBe("yes");
    expect(editable(onDisk("a", "h", mib))).toBe("yes");
    expect(editable(onDisk("a", "h", mib + 1))).toBe("large");
    // Above 2 MiB the host gives neither of both.
    expect(editable({ ...onDisk(null, "h", 3 * mib), hash: null })).toBe("large");
    expect(editable(onDisk(null, "h"))).toBe("no");
  });

  it("is read again when the editing begins, and stays the one on screen", async () => {
    await begin("one\r\ntwo\r\nthree\r\n", 3);
    expect(last("journal.file").params).toEqual({ workspace: "one", path: PATH });
    expect(draft()).toMatchObject({ was: "h1", text: "one\ntwo\nthree\n" });
    // The line that was at the top is there again, with the caret in it.
    expect(draft()?.spot).toEqual({ top: 6 + 2 * 21, caret: 8 });
    expect(useTimeline.getState().file).toBe(PATH);
    expect(useLocal.getState().copy).toEqual({ file: PATH, place: "" });
  });

  it("stays as lines when the person went on before the host answered", async () => {
    void edit("one", PATH, 1);
    useTimeline.getState().set({ file: "b.ts" });
    await last("journal.file").answer(onDisk("one", "h1"));
    expect(draft()).toBeUndefined();
  });

  it("stays as lines when it is too large by now, or cannot be read", async () => {
    void edit("one", PATH, 1);
    await last("journal.file").answer(onDisk("one", "h1", 2_000_000));
    expect(draft()).toBeUndefined();
    expect(useEdits.getState().told).toEqual({ of: A, why: "large" });
    void edit("one", PATH, 1);
    await last("journal.file").refuse("notFound", "It is gone.");
    expect(draft()).toBeUndefined();
    expect(useEdits.getState().told?.why).toMatchObject({ message: "It is gone." });
  });
});

describe("Save", () => {
  it("sends nothing while the text is as it was read", async () => {
    await begin("one\r\ntwo\r\n");
    await save(A);
    type(A, "one\n");
    type(A, "one\ntwo\n");
    await save(A);
    expect(asked("file.write")).toHaveLength(0);
  });

  it("writes the text with the hash that was read, and ends the editing", async () => {
    await begin("one\r\ntwo\r\n");
    type(A, "one\nthree\n");
    void save(A);
    const { change, ...params } = last("file.write").params;
    expect(change).toMatch(/^[0-9a-f-]{36}$/);
    expect(params).toEqual({
      ...{ project: "one", path: PATH, text: "one\r\nthree\r\n", was: "h1" },
    });
    expect(draft()).toBeDefined();
    await last("file.write").answer({ hash: "h2", size: 12 });
    expect(draft()).toBeUndefined();
    expect(useEdits.getState().saved[A]).toMatchObject({
      ...{ before: "one\r\ntwo\r\n", text: "one\r\nthree\r\n", was: "h1", hash: "h2" },
    });
  });

  it("leaves what was typed meanwhile in the field, for the next one", async () => {
    await begin();
    type(A, "one\n");
    void save(A);
    type(A, "one\nmore\n");
    await last("file.write").answer({ hash: "h2", size: 4 });
    expect(draft()).toMatchObject({ was: "h2", first: "one\n", text: "one\nmore\n" });
    vi.advanceTimersByTime(PRESS_MS);
    void save(A);
    expect(last("file.write").params).toMatchObject({ was: "h2", text: "one\nmore\n" });
    await last("file.write").answer({ hash: "h3", size: 9 });
    // The host told of neither yet: what changed is counted from before both.
    expect(useEdits.getState().saved[A]).toMatchObject({ before: "one\ntwo\n", hash: "h3" });
  });

  it("comes a moment later when it is pressed right after another decision", async () => {
    await begin();
    type(A, "one\n");
    void save(A);
    await last("file.write").answer({ hash: "h2", size: 4 });
    await begin("one\n");
    type(A, "two\n");
    void save(A);
    await settle();
    expect(asked("file.write")).toHaveLength(1);
    vi.advanceTimersByTime(PRESS_MS);
    expect(last("file.write").params).toMatchObject({ text: "two\n" });
    expect(asked("file.write")).toHaveLength(2);
  });

  it("keeps the text when the host refuses", async () => {
    await begin();
    type(A, "mine\n");
    void save(A);
    await last("file.write").refuse("io", "There is no room.");
    expect(draft()).toMatchObject({ text: "mine\n", was: "h1" });
    expect(useDecisions.getState()[A]?.problem?.message).toBe("There is no room.");
  });
});

describe("the question", () => {
  it("comes once before what was typed is lost, and not without it", async () => {
    await begin();
    askFirst(A, () => {});
    expect(draft()).toBeUndefined();

    await begin();
    type(A, "mine\n");
    askFirst(A, () => {});
    expect(useEdits.getState().question?.of).toBe(A);
    keepEditing();
    expect(useEdits.getState()).toMatchObject({ question: null, caret: true });
    expect(draft()?.text).toBe("mine\n");

    askFirst(A, () => {});
    spots.set(A, () => ({ top: 6 + 4 * 21, caret: 0 }));
    discard();
    spots.delete(A);
    expect(draft()).toBeUndefined();
    // The lines go on where the field was.
    expect(useEdits.getState().left).toEqual({ of: A, line: 5 });
  });

  it("comes before the file is read again, which takes the new text and its hash", async () => {
    await begin();
    type(A, "mine\n");
    void save(A);
    await last("file.write").refuse("stale", "It changed.");
    askFirst(A, null);
    expect(asked("journal.file")).toHaveLength(1);
    discard();
    // Until the text is there the old one stays.
    expect(draft()?.text).toBe("mine\n");
    await last("journal.file").answer(onDisk("theirs\r\n", "h9"));
    expect(draft()).toMatchObject({ was: "h9", first: "theirs\n", text: "theirs\n", turn: 1 });
    expect(useDecisions.getState()[A]).toBeUndefined();
  });

  it("leaves the text when the file cannot be read again", async () => {
    await begin();
    type(A, "mine\n");
    askFirst(A, null);
    discard();
    await last("journal.file").refuse("io", "It cannot be read.");
    expect(draft()?.text).toBe("mine\n");
    expect(useEdits.getState().told?.why).toMatchObject({ message: "It cannot be read." });
  });

  it("is over when the text was saved instead, and the person goes where they wanted", async () => {
    await begin();
    type(A, "mine\n");
    useTimeline.getState().set({ file: "b.ts" });
    void save(A);
    await last("file.write").answer({ hash: "h2", size: 5 });
    expect(useEdits.getState().question).toBeNull();
    expect(useTimeline.getState().file).toBe("b.ts");
  });

  it("gives way to the reason when it was not saved", async () => {
    await begin();
    type(A, "mine\n");
    useTimeline.getState().set({ file: "b.ts" });
    void save(A);
    await last("file.write").refuse("stale", "It changed.");
    expect(useEdits.getState().question).toBeNull();
    expect(useTimeline.getState().file).toBe(PATH);
    expect(isUnsaved(draft())).toBe(true);
  });
});

describe("the ways out of the field", () => {
  const { set } = useTimeline.getState();
  const { setMode, showProject } = useView.getState();
  const WAYS: Record<string, [go: () => void, isThere: () => boolean]> = {
    "another file": [() => set({ file: "b.ts" }), () => useTimeline.getState().file === "b.ts"],
    "another tab": [() => set({ tab: "flow" }), () => useTimeline.getState().tab === "flow"],
    "a view": [() => set({ page: "day" }), () => useTimeline.getState().page === "day"],
    "the large timeline": [() => set({ wide: true }), () => useTimeline.getState().wide],
    "an earlier moment": [() => set({ at: 5 }), () => useTimeline.getState().at === 5],
    "the other mode": [() => setMode("lite"), () => useView.getState().mode === "lite"],
    "another project": [() => showProject("two"), () => useView.getState().project === "two"],
  };

  for (const [name, [go, isThere]] of Object.entries(WAYS))
    it(`ask once before ${name}`, async () => {
      await begin();
      type(A, "mine\n");
      go();
      expect(isThere()).toBe(false);
      expect(useEdits.getState().question?.of).toBe(A);
      keepEditing();
      expect(isThere()).toBe(false);
      expect(draft()?.text).toBe("mine\n");
      await settle();

      go();
      discard();
      expect(isThere()).toBe(true);
      expect(draft()).toBeUndefined();
    });

  it("ask nothing where nothing was typed, and the editing is over", async () => {
    await begin();
    set({ file: "b.ts" });
    expect(useEdits.getState().question).toBeNull();
    expect(useTimeline.getState().file).toBe("b.ts");
    expect(draft()).toBeUndefined();
  });

  it("are none while the field stays on screen", async () => {
    await begin();
    type(A, "mine\n");
    set({ right: "plan", tree: "features", from: 5, file: PATH });
    setMode("pro");
    showProject("one");
    expect(useEdits.getState().question).toBeNull();
    expect(useTimeline.getState().right).toBe("plan");
  });

  it("are one where a press changes two things, and the last press counts", async () => {
    await begin();
    type(A, "mine\n");
    set({ file: "c.ts" });
    await settle();
    set({ file: "b.ts" });
    set({ tab: "flow" });
    expect(useTimeline.getState()).toMatchObject({ file: PATH, tab: "time" });
    discard();
    expect(useTimeline.getState()).toMatchObject({ file: "b.ts", tab: "flow" });
  });

  it("close the settings, for the question stands below them", async () => {
    await begin();
    type(A, "mine\n");
    useView.setState({ over: "settings" });
    setMode("lite");
    expect(useView.getState().over).toBeNull();
    expect(useEdits.getState().question?.of).toBe(A);
  });

  it("ask nothing for a field that is not on screen, and its text stays", async () => {
    await begin();
    type(A, "mine\n");
    useEdits.setState({ shown: null });
    set({ file: "b.ts" });
    expect(useEdits.getState().question).toBeNull();
    expect(draft()?.text).toBe("mine\n");
  });
});

// A folder of a paired computer (docs/canvas-timeline.md section 15.3): its project has the key that
// names the computer, and so does everything that is asked of it.
describe("a file of a paired computer", () => {
  const NAS = computer("nas", 1);
  const FOLDER = `far-one@${NAS.ref}`;
  const THERE = keyOf(FOLDER, PATH);
  const there = () => useEdits.getState().drafts[THERE];
  const { set } = useTimeline.getState();
  const copy = () => useLocal.getState().copy;
  const computers = (state: "connected" | "away") =>
    bridge.send({
      ...{ type: "computers", computers: [{ ...NAS, state }], offer: null },
      self: { computer: "h-00000000000000ff", name: "laptop" },
    });
  /** Its host tells of a change, and is read. */
  async function news(seq: number): Promise<void> {
    bridge.send({ type: "farNews", computer: NAS.ref, seq });
    const isThere = (one: { method: string; computer: string | null }) =>
      one.method === "app.state" && one.computer === NAS.ref;
    for (let one; (one = bridge.open().find(isThere));)
      await one.answer(state(seq, { projects: [project("far-one")] }));
  }
  let stopData = () => {};

  beforeEach(async () => {
    useLocal.setState({ copy: null });
    // What names a thing of that computer goes there by the way the lists are read (ui/state/route.ts).
    stopData = startData();
    computers("connected");
    await news(7);
  });
  afterEach(() => {
    stopData();
    forgetDecisions([THERE], []);
  });

  /** Its field is on screen, with a text read there. */
  async function beginThere(): Promise<void> {
    openThere(FOLDER, PATH);
    void edit(FOLDER, PATH, 1);
    await last("journal.file").answer(onDisk("one\ntwo\n", "h1"));
    useEdits.setState({ shown: THERE });
  }

  it("is on screen until another file is opened, which is one of this computer", () => {
    useTimeline.setState({ tab: "flow", wide: true, file: "b.ts" });
    openThere(FOLDER, PATH);
    expect(useTimeline.getState()).toMatchObject({ tab: "time", wide: false, file: PATH });
    expect(copy()).toEqual({ file: PATH, place: FOLDER });
    // Where the line stands or what is beside the file does not change which file it is.
    set({ right: "plan" });
    set({ at: 5 });
    expect(copy()?.place).toBe(FOLDER);
    set({ file: PATH });
    expect(copy()).toBeNull();
    expect(useTimeline.getState().file).toBe(PATH);
  });

  it("is read there for its field, and written there over what was read", async () => {
    await beginThere();
    expect(last("journal.file")).toMatchObject({
      ...{ computer: NAS.ref, params: { workspace: "far-one", path: PATH } },
    });
    expect(there()).toMatchObject({ project: FOLDER, text: "one\ntwo\n" });
    type(THERE, "mine\n");
    void save(THERE);
    expect(last("file.write")).toMatchObject({
      computer: NAS.ref,
      params: { project: "far-one", path: PATH, text: "mine\n", was: "h1" },
    });
    await last("file.write").answer({ hash: "h2", episode: 3 });
    expect(asked("file.write")).toHaveLength(1);
    expect(isUnsaved(there())).toBe(false);
    // The file of the same path here has no saved text of it.
    expect(useEdits.getState().saved[A]).toBeUndefined();
  });

  it("is what was saved until that computer tells of a change, and not this one", async () => {
    await beginThere();
    type(THERE, "mine\n");
    await news(8);
    void save(THERE);
    await last("file.write").answer({ hash: "h2", episode: 3 });
    const saved = useEdits.getState().saved[THERE];
    expect(saved).toMatchObject({ changed: 8, before: "one\ntwo\n", text: "mine\n" });
  });

  it("keeps the text when it is not connected, and can be saved when it is back", async () => {
    await beginThere();
    type(THERE, "mine\n");
    computers("away");
    void save(THERE);
    await settle();
    expect(there()?.text).toBe("mine\n");
    expect(isUnsaved(there())).toBe(true);
    computers("connected");
    vi.advanceTimersByTime(PRESS_MS * 2);
    void save(THERE);
    await last("file.write").answer({ hash: "h2", episode: 3 });
    expect(isUnsaved(there())).toBe(false);
  });

  it("is asked about before the one of the same path here takes its place", async () => {
    await beginThere();
    type(THERE, "mine\n");
    set({ file: PATH });
    expect(useEdits.getState().question?.of).toBe(THERE);
    expect(copy()?.place).toBe(FOLDER);
    keepEditing();
    expect(there()?.text).toBe("mine\n");
    await settle();
    set({ file: PATH });
    discard();
    expect(copy()).toBeNull();
    expect(there()).toBeUndefined();
  });

  it("asks about the text of the one here before it opens", async () => {
    await begin();
    type(A, "mine\n");
    openThere(FOLDER, PATH);
    expect(useEdits.getState().question?.of).toBe(A);
    expect(copy()?.place).toBe("");
    discard();
    expect(copy()).toEqual({ file: PATH, place: FOLDER });
  });
});
