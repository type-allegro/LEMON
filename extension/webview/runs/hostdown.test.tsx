// @vitest-environment jsdom
// The Run tab with this computer's LEMON host not answering (docs/extension.md sections 6.10 and
// 14.7, G8-HOSTDOWN-1): the Run it loaded stays under the host notice, as not current, and
// Approve and apply, Reject and Revert are off until the host answers.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { downReach, pageApi, signals, tabStops, useCatalog } from "../hostNoticeTest";
import { verifiedState } from "./fixtures";
import { NewRunForm } from "./NewRunForm";
import { RunPage } from "./RunPage";

afterEach(cleanup);

it("keeps the Run under the notice with Approve and apply off, and Alt+A does nothing", () => {
  useCatalog();
  const api = pageApi();
  const bus = signals();
  const view = render(
    <RunPage
      state={{ ...verifiedState(), reach: downReach() }}
      api={api}
      language="en"
      subscribe={bus.subscribe}
    />,
  );
  const notice = screen.getByRole("status", { name: "The LEMON host is not running." });
  expect(within(notice).getByText(/may be out of date/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Approve and apply/ })).toHaveProperty(
    "disabled",
    true,
  );
  bus.send({ type: "key", command: "approve" });
  expect(api.posted.filter((m) => m.type !== "rendered")).toEqual([]);
  expect(tabStops(view.container)[0]?.textContent).toBe("Start LEMON host");
});

it("without a reach Approve and apply is on", () => {
  useCatalog();
  render(
    <RunPage
      state={verifiedState()}
      api={pageApi()}
      language="en"
      subscribe={signals().subscribe}
    />,
  );
  expect(screen.queryByRole("status", { name: "The LEMON host is not running." })).toBeNull();
  expect(screen.getByRole("button", { name: /^Approve and apply/ })).toHaveProperty(
    "disabled",
    false,
  );
});

it("the New Run form's Start is off on this computer while its host does not answer, and says why", () => {
  useCatalog();
  const api = pageApi();
  render(
    <NewRunForm
      hosts={[
        {
          id: "local",
          label: "This computer",
          folders: [{ workspace: "ws-1", label: "expense-cli", verify: "" }],
          folder: "ws-1",
          down: true,
        },
      ]}
      post={api.postMessage}
      task="Fix the CSV dates."
    />,
  );
  const start = screen.getByRole("button", { name: "Start" });
  expect(start).toHaveProperty("disabled", true);
  expect(
    screen.getByText("Start is off until the LEMON host answers; what you wrote stays here."),
  ).toBeTruthy();
  expect(screen.queryByText(/^Desktop does not answer/)).toBeNull();
});
