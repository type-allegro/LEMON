// What the person chose in the workbench, and what each action of it changes at once.
import { beforeEach, expect, it, vi } from "vitest";
import { fakeBridge } from "../state/testing.ts";
import { useView } from "../state/view.ts";
import * as pro from "./state.ts";
import { usePro } from "./state.ts";

beforeEach(() => {
  vi.stubGlobal("window", { lemonade: fakeBridge() });
  usePro.setState(usePro.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
});
const now = () => usePro.getState();

it("a click on a file shows its properties, its menu only marks it", () => {
  pro.markFile("a.ts");
  expect(now()).toMatchObject({ selected: { kind: "file", path: "a.ts" }, side: "requests" });
  pro.selectFile("b.ts");
  expect(now()).toMatchObject({ selected: { kind: "file", path: "b.ts" }, side: "properties" });
  pro.selectNothing();
  expect(now()).toMatchObject({ selected: null, side: "properties" });
});

it("the changes of a task come forward with its track chosen", () => {
  pro.openHistory("a.ts");
  expect(now()).toMatchObject({ tab: "changes", front: "centre", history: "a.ts" });
  pro.openChanges("step:csv", "b.ts");
  expect(now()).toMatchObject({
    tab: "changes",
    history: null,
    side: "properties",
    selected: { kind: "task", key: "step:csv", path: "b.ts" },
  });
  pro.openChanges("step:csv", undefined, { run: "r1", letter: "b" });
  expect(now().selected).toMatchObject({ key: "step:csv", run: "r1", letter: "b" });
});

it("the history of a file closes to the changes of the day", () => {
  pro.openHistory("a.ts");
  pro.closeHistory();
  expect(now()).toMatchObject({
    ...{ tab: "changes", history: null, selected: { kind: "file", path: "a.ts" } },
  });
});

it("the comparison is offered behind the open tab and closes back to the map", () => {
  const compared = { run: "r1", path: "a.ts" };
  pro.offerCompare(compared);
  expect(now()).toMatchObject({ tab: "map", compared });
  pro.openCompare(compared);
  expect(now()).toMatchObject({ tab: "compare", front: "centre" });
  pro.closeCompare();
  expect(now()).toMatchObject({ tab: "map", compared: null });
  // Closing it from another tab leaves that tab.
  pro.offerCompare(compared);
  pro.chooseTab("decisions");
  pro.closeCompare();
  expect(now().tab).toBe("decisions");
});

it("the reach of a file is shown on the map", () => {
  pro.chooseTab("changes");
  pro.showReach("a.ts");
  expect(now()).toMatchObject({ tab: "map", selected: { kind: "file", path: "a.ts" } });
  expect([...now().layers].sort()).toEqual(["activity", "changes", "reach"]);
  pro.setLayer("activity", false);
  expect([...now().layers].sort()).toEqual(["changes", "reach"]);
});

it("the playhead runs only from an earlier time, and stands where it was put", () => {
  pro.play(true);
  expect(now().playing).toBe(false);
  pro.showAt(1000);
  pro.play(true);
  expect(now()).toMatchObject({ at: 1000, playing: true });
  pro.showAt(500);
  expect(now()).toMatchObject({ at: 500, playing: false });
});

it("a dialog takes the place of the finder", () => {
  pro.setFinding(true);
  pro.openDialog({ kind: "task", file: "a.ts" });
  expect(now()).toMatchObject({ finding: false, dialog: { kind: "task", file: "a.ts" } });
  pro.closeDialog();
  expect(now().dialog).toBeNull();
});

it("another project begins with everything as at first, except the layers", () => {
  useView.getState().showProject("one");
  pro.setLayer("reach", true);
  pro.selectFile("a.ts");
  pro.showAt(1000);
  pro.chooseTab("changes");
  useView.getState().showProject("two");
  expect(now()).toMatchObject({ tab: "map", side: "requests", selected: null, at: null });
  expect(now().layers.has("reach")).toBe(true);
});
