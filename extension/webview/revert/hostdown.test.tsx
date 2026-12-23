// @vitest-environment jsdom
// The Revert tab with this computer's LEMON host not answering (docs/extension.md sections 6.10
// and 13.5, G8-HOSTDOWN-1): the preview stays under the host notice, as not current, and Revert is
// off (also by Ctrl+Enter) until the host answers, which rechecks the base again.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { RevertState } from "../../src/shared/messages";
import { HOST_LOST_AT, downReach, pageApi, signals, tabStops, useCatalog } from "../hostNoticeTest";
import { RevertPage } from "./RevertPage";

afterEach(cleanup);

function state(): RevertState {
  return {
    now: HOST_LOST_AT + 60_000,
    host: "local",
    workspace: "ws-1",
    stage: "rechecked",
    recheckedAt: HOST_LOST_AT - 5_000,
    result: null,
    selected: "src/commands/add.ts",
    preview: {
      id: "rp-0001",
      digest: "sha256-digest-ok",
      target: { kind: "episode", episode: 14 },
      title: {
        code: "revert.title.episode",
        args: { number: 14, title: "Add monthly budget limits" },
        text: "Revert episode #14: Add monthly budget limits",
      },
      ok: true,
      refusal: null,
      pause: null,
      files: [
        {
          path: "src/commands/add.ts",
          tree: "",
          action: "restore",
          why: {
            code: "revert.why.edited",
            args: { count: 1, restored: 0 },
            text: "removes 1 line",
          },
          current: { sha256: "b", text: "const a = 1;\ncheckLimit();\n" },
          result: { text: "const a = 1;\n" },
          conflict: null,
        },
      ],
      also: [],
      ways: [],
    },
  };
}

it("keeps the preview under the notice and Revert off, by click and by Ctrl+Enter", () => {
  useCatalog();
  const api = pageApi();
  const bus = signals();
  const view = render(
    <RevertPage
      state={{ ...state(), reach: downReach() }}
      api={api}
      language="en"
      subscribe={bus.subscribe}
    />,
  );
  const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
  expect(within(notice).getByText(/may be out of date/)).toBeTruthy();
  const revert = screen.getByRole("button", { name: /^Revert 1 file/ });
  expect(revert).toHaveProperty("disabled", true);
  fireEvent.click(revert);
  bus.send({ type: "key", command: "revert" });
  fireEvent.keyDown(revert, { key: "Enter", ctrlKey: true });
  expect(api.posted.filter((m) => m.type === "revertApply")).toEqual([]);
  expect(tabStops(view.container)[0]?.textContent).toBe("Start LEMON host");
});

it("without a reach Revert is on", () => {
  useCatalog();
  render(
    <RevertPage state={state()} api={pageApi()} language="en" subscribe={signals().subscribe} />,
  );
  expect(screen.getByRole("button", { name: /^Revert 1 file/ })).toHaveProperty("disabled", false);
});
