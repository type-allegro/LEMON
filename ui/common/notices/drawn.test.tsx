// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md section 9.4).
import { act, cleanup, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useData } from "../../state/data.ts";
import { useShell } from "../../state/shell.ts";
import {
  call,
  fakeBridge,
  newer,
  plan,
  project,
  request,
  settings,
  step,
} from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { Notices } from "./index.tsx";

const drawn = vi.fn();
beforeEach(() => {
  drawn.mockClear();
  window.lemonade = fakeBridge();
  useShell.setState({
    host: { state: "ready", version: "1" },
    settings: settings(),
    agents: [],
    update: { state: "none" },
  });
  useView.setState({ project: "one" });
  useData.setState({
    state: "ready",
    projects: [project("one")],
    calls: [call("a"), call("b")],
    requests: [request("r")],
    plans: { one: plan("p", [step("s")]) },
  });
  render(
    <Profiler id="notices" onRender={drawn}>
      <Notices />
    </Profiler>,
  );
  drawn.mockClear();
});
afterEach(cleanup);

it("draws nothing again when a step, a request or another conversation changes", () => {
  act(() => useData.setState({ plans: { one: plan("p", [step("s", { state: "done" })]) } }));
  act(() => useData.setState({ requests: [request("r"), request("q")] }));
  act(() => useData.setState({ calls: [call("a"), call("b", { state: "waiting" })] }));
  expect(drawn).toHaveBeenCalledTimes(0);
});

it("draws one line once when a conversation ends", () => {
  const ended = call("b", { state: "ended", ended: { at: 5, how: "closed" }, resume: "codex go" });
  act(() => useData.setState({ calls: [call("a"), ended] }));
  expect(drawn).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Codex’s conversation has ended")).toBeTruthy();
  act(() => useData.setState({ calls: [call("a", { state: "waiting" }), ended] }));
  expect(drawn).toHaveBeenCalledTimes(1);
});

it("draws nothing for a newer version while another line stands there", () => {
  const ended = call("b", { state: "ended", ended: { at: 5, how: "closed" }, resume: "codex go" });
  act(() => useData.setState({ calls: [call("a"), ended] }));
  drawn.mockClear();
  act(() => useShell.setState({ update: newer.found("2.0.0") }));
  act(() => useShell.setState({ update: newer.working("2.0.0", "getting", 1, 9) }));
  act(() => useData.setState({ running: 1 }));
  expect(drawn).toHaveBeenCalledTimes(0);
  act(() => useData.setState({ calls: [call("a")] }));
  expect(screen.getByText("Downloading LEMON 2.0.0")).toBeTruthy();
});
