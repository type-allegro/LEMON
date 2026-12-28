// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md 17): one file that changes, an agent that comes,
// and events that say nothing new about the files.
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent, ChangedPath } from "../../../shared/app.ts";
import { setLanguage } from "../../l10n/index.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge, settle } from "../../state/testing.ts";
import { useChanges, useCode, useRecorded } from "../data/index.ts";
import { graphOf } from "../map/calc/graph.fixture.ts";
import { build } from "../timeline/calc/index.ts";
import { NOON, made, madeCall } from "../timeline/calc/madeEvents.ts";
import { Files } from "./index.tsx";
import { showAt, usePro } from "../state.ts";
import { useKept } from "./open.ts";
import type { Row as Drawn } from "./Row.tsx";

/** The rows that were drawn. The part inside `memo` tells it, so without `memo` nothing works. */
const drawn = vi.hoisted(() => ({ rows: [] as string[], trees: 0 }));
/** The tree draws its copies each time it is drawn itself. */
vi.mock("./Copies.tsx", () => ({
  Copies: () => {
    drawn.trees++;
    return null;
  },
}));
vi.mock("./Row.tsx", async (original) => {
  const { Row } = await original<{ Row: typeof Drawn }>();
  const { type: Inside } = Row;
  const Told = (props: ComponentProps<typeof Drawn>) => {
    drawn.rows.push(props.name);
    return <Inside {...props} />;
  };
  return { Row: { ...Row, type: Told } };
});

const FILES = Array.from({ length: 12 }, (_, i) => `src/file${i}.ts`);
const graph = graphOf({ files: FILES, uses: FILES.slice(1).map((path) => [FILES[0]!, path]) });
const changed = (path: string): ChangedPath => ({ path, status: "modified", added: 1, removed: 0 });
const CALLS = [madeCall("codex/a", { state: "working" })];
const by = { call: "codex/a", actor: "codex" } as const;

const events = (...all: AppEvent[]) => useRecorded.setState({ model: build(all, null, CALLS) });

async function drawnBy(happen: () => void): Promise<string[]> {
  drawn.rows = [];
  await act(async () => {
    happen();
    await settle();
  });
  return drawn.rows;
}

beforeEach(async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  setLanguage("en");
  const bridge = fakeBridge();
  window.lemonade = bridge;
  useKept.setState({}, true);
  useShell.setState({ host: { state: "ready", version: "1.0.0" } });
  useRecorded.setState({ project: "p", state: "ready", model: build([], null, CALLS) });
  useCode.setState({ project: "p", graph });
  useChanges.setState({ project: "p", since: NOON, until: null, files: [], state: "ready" });
  render(<Files />);
  await act(async () => {
    await settle();
    for (const asked of bridge.open()) await asked.answer({ runs: [] });
  });
});
afterEach(() => {
  cleanup();
  useRecorded.setState(useRecorded.getInitialState(), true);
  useCode.setState(useCode.getInitialState(), true);
  useChanges.setState(useChanges.getInitialState(), true);
  usePro.setState(usePro.getInitialState(), true);
  forgetLoaded();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("a file that changed is drawn, and no other row", async () => {
  expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(13);
  const files = [changed(FILES[3]!)];
  expect(await drawnBy(() => useChanges.setState({ files }))).toEqual(["file3.ts"]);
  const more = [...files.map((file) => ({ ...file })), changed(FILES[4]!)];
  expect(await drawnBy(() => useChanges.setState({ files: more }))).toEqual(["file4.ts"]);
});

it("an agent that goes to another file draws the two", async () => {
  const [first, second] = [
    made(1, "read", NOON + 1, { ...by, files: [FILES[1]!] }),
    made(2, "read", NOON + 2, { ...by, files: [FILES[2]!] }),
  ];
  expect(await drawnBy(() => events(first))).toEqual(["file1.ts"]);
  expect(await drawnBy(() => events(first, second))).toEqual(["file1.ts", "file2.ts"]);
});

it("events and answers that say the same draw nothing", async () => {
  const at = made(1, "read", NOON + 1, { ...by, files: [FILES[1]!] });
  await drawnBy(() => events(at));
  expect(await drawnBy(() => events(at, made(2, "message", NOON + 2, by)))).toEqual([]);
  // The graph comes anew with each check.
  expect(await drawnBy(() => useCode.setState({ graph: structuredClone(graph) }))).toEqual([]);
});

it("a folder that closes draws only itself", async () => {
  const folder = document.querySelector<HTMLElement>('[role="treeitem"]')!;
  expect(await drawnBy(() => folder.click())).toEqual(["src"]);
});

it("another moment draws the tree only when its files or their agents are others", async () => {
  const person = { call: null, prompt: null, actor: "person" } as const;
  const [early, late] = [FILES[1]!, FILES[2]!];
  await drawnBy(() =>
    events(
      made(1, "read", NOON + 10, { ...by, files: [early], until: NOON + 50 }),
      made(2, "edit", NOON + 90, { ...person, files: [late], created: [late] }),
    ),
  );
  expect(await drawnBy(() => showAt(NOON + 20))).toEqual(["file1.ts"]);
  const rows = document.querySelectorAll('[role="treeitem"]').length;
  drawn.trees = 0;
  expect(await drawnBy(() => showAt(NOON + 30))).toEqual([]);
  expect(await drawnBy(() => showAt(NOON + 40))).toEqual([]);
  expect(drawn.trees).toBe(0);
  // Then the file is there.
  await drawnBy(() => showAt(NOON + 95));
  expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(rows + 1);
});
