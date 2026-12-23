// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ProjectState } from "../../contract";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureStates } from "../testing";
import { Tests } from "./Tests";

afterEach(() => cleanup());

const longNode = "Frame matcher with a very long name that no narrow panel can show in full";
const longCheck = "Every original of the long-named group keeps its own group and no other";

/** The frame-lab project with long names on the node a check belongs to and on the checks. */
function seeded(): ProjectState {
  const seed = structuredClone(fixtureStates["frame-lab"]);
  const first = seed.evaluation.checks[0]!;
  const node = seed.blueprint.nodes.find((n) => n.id === first.node)!;
  node.title = longNode;
  seed.evaluation.checks.forEach((check, at) => (check.title = at === 0 ? longCheck : check.title));
  return seed;
}

async function mount() {
  const seed = seeded();
  const host = createFakeHost({ [seed.blueprint.id]: seed });
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  render(
    <AppProvider store={store} commands={createCommands(store)}>
      <Tests />
    </AppProvider>,
  );
  await act(async () => {
    await store.getState().connect();
    await store.getState().openProject(seed.blueprint.id);
  });
  return { seed, store };
}

/** The title that a person gets by hovering the element or anything around it, or null. */
function tooltipOf(element: Element, root: Element): string | null {
  for (let at: Element | null = element; at && at !== root.parentElement; at = at.parentElement) {
    const title = at.getAttribute("title");
    if (title) return title;
  }
  return null;
}

describe("Tests panel: cut text has a tooltip", () => {
  it("gives the node link next to a check title the node's full title as tooltip", async () => {
    await mount();
    // Show the check whose node has the long title.
    fireEvent.click(screen.getByRole("button", { name: new RegExp(longCheck) }));
    const detail = screen.getByRole("region", { name: longCheck });
    const link = within(detail).getByRole("button", { name: longNode });
    expect(link.getAttribute("title")).toBe(longNode);
  });

  it("gives every element that is cut with an ellipsis its full text as tooltip", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(longCheck) }));
    const panel = document.querySelector(".tests")!;
    // .clip is the class that cuts a line with an ellipsis (ui/app/app.css).
    const cut = [...panel.querySelectorAll(".clip")];
    expect(cut.length).toBeGreaterThanOrEqual(3);
    const missing = cut
      .filter((element) => tooltipOf(element, panel) !== element.textContent)
      .map((element) => element.textContent);
    expect(missing).toEqual([]);
  });
});
