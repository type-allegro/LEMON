// When the window stops asking for a Run that may never begin (docs/desktop.md section 12.10).
import { beforeEach, expect, it, vi } from "vitest";
import { useData } from "../../state/data.ts";
import { closeProblem, useProblem } from "../../state/problem.ts";
import { fakeBridge, settle, type FakeBridge } from "../../state/testing.ts";
import { tellUnbegun } from "./begun.ts";

let bridge: FakeBridge;
let giveBack: ReturnType<typeof vi.fn<() => void>>;

const notice = { code: "run.attempt.startFailed", args: {}, text: "Codex could not start." };
const run = (state: string) => ({ runs: [{ id: "r", state, notice }] });
/** News of the host, with a change of a Run or without one. */
const news = (change: { runs?: number } = {}) => {
  useData.setState({ seq: useData.getState().seq + 1, ...change });
  return settle();
};
const next = () => bridge.open()[0]!;

beforeEach(() => {
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  useData.setState(useData.getInitialState(), true);
  closeProblem();
  giveBack = vi.fn<() => void>();
  tellUnbegun("w", "r", giveBack);
});

it("asks again with each change of a Run until it is over", async () => {
  await next().answer(run("queued"));
  await news();
  expect(bridge.open()).toEqual([]);
  await news({ runs: 1 });
  expect(next().params).toEqual({ workspace: "w", run: "r", limit: 1 });
  await next().answer(run("cancelled"));
  expect(giveBack).toHaveBeenCalledOnce();
  expect(useProblem.getState().problem?.message).toBe("Codex could not start.");
  await news({ runs: 2 });
  expect(bridge.open()).toEqual([]);
});

it("asks again with the first news of a host that was away", async () => {
  await next().refuse("internal", "The host is away.");
  await news();
  await next().answer(run("cancelled"));
  expect(giveBack).toHaveBeenCalledOnce();
});

it("asks no more for a Run that ended in another way, or that is gone", async () => {
  for (const answer of [run("approved"), run("rejected"), run("superseded"), { runs: [] }]) {
    await next().answer(answer);
    await news({ runs: useData.getState().runs + 1 });
    expect(bridge.open(), JSON.stringify(answer)).toEqual([]);
    tellUnbegun("w", "r", giveBack);
  }
  await next().refuse("notFound", "There is no such project.");
  await news({ runs: useData.getState().runs + 1 });
  expect(bridge.open()).toEqual([]);
  expect(giveBack).not.toHaveBeenCalled();
});
