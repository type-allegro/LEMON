// Both screens before a conversation called (docs/desktop.md section 11.9), in a window without a
// project and in a project nobody called, over the story of the reference at its scenes `lite-before`
// and `pro-before`.
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { openHarness } from "../harness.ts";

/** What the project is that the folder window answers with. */
export const CHOSEN = "w-expense-cli";

/** `within`: the frame of the screen. `shown`: what stands there until a conversation called. */
export const SCREENS = {
  canvas: { scene: "lite-before", within: ".cv", shown: ".cv-empty" },
  timeline: { scene: "pro-before", within: ".tl", shown: ".tl-before" },
};

export const COPY = ["Copy /lemon app", "Copy $lemon app"];
export const FOLDER = "Open a folder…";
export const TASK = "New task…";

/** Only these agents are connected. */
export const connect =
  (...agents) =>
  (sample) => {
    for (const one of sample.agents) one.connected = agents.includes(one.agent) ? "yes" : "no";
  };

/** As after a new installation: the host has no project, and none was on screen. */
function withoutProject(sample) {
  Object.assign(sample.state, { projects: [], calls: [], requests: [] });
  sample.settings.project = null;
}

/** A window for each test, closed when it is over. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  /** `project: false`: a window without one. `folder`: what the folder window answers. */
  return async ({ screen, project = true, folder, change, answers, ...options }, use) => {
    const { scene, shown } = SCREENS[screen];
    let listed = [];
    const view = await harness.open({
      ...{ scene, language: "en", ...options },
      answers: { ...answers, ...(folder !== undefined && { folder }) },
      change(sample) {
        listed = sample.state.projects;
        if (!project) withoutProject(sample);
        change?.(sample);
      },
    });
    /** The host tells of the projects it has, as it does after a folder was opened. */
    const list = () => view.put({ projects: listed });
    try {
      await view.page.locator(shown).waitFor();
      await use({ ...view, list }, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

export const button = (page, name) => page.getByRole("button", { name, exact: true });
export const dialog = (page) => page.getByRole("dialog", { name: "New task" });
export const field = (page) => page.getByRole("textbox", { name: "What should change?" });

/** The project on screen, as the window keeps it. */
export const projectOf = (page) =>
  page.evaluate(async () => (await window.harness.app.view()).useView.getState().project);

/** Waits until the main process was asked for a folder, and says how often it was. */
export async function askedFor(view) {
  await view.page.waitForFunction(() =>
    window.harness.log.some((one) => one.kind === "act" && one.action.do === "folder"),
  );
  return (await view.acts("folder")).length;
}

/** Lets what was pressed do what it does: an answer of the bridge comes a moment later. */
export const rest = (page) => page.waitForTimeout(120);
