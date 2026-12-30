// The states of applying that are measured and drawn, on the canvas and in the timeline.
import type { OpenOptions, View } from "../harness.ts";
import { applied, detailOf, having, PREVIEW, previewsOf, SCREENS, type Screen } from "./open.ts";

interface State extends OpenOptions {
  before?: (view: View, screen: Screen) => Promise<unknown>;
}

/** Turns the second feature off, and the third one when `more` is said. */
async function part(view: View, screen: Screen, more = false): Promise<void> {
  const { page } = view;
  const boxes = page.getByRole("checkbox");
  if (screen === SCREENS.timeline) await page.locator(".tl-apply-answers > button").nth(1).click();
  await view.answer(PREVIEW, (await previewsOf(view))([]));
  await boxes.nth(1).click();
  if (more) await boxes.nth(2).click();
  await page.waitForTimeout(100);
}

async function done(view: View): Promise<void> {
  const { files } = await detailOf(view.page);
  const now = await view.page.evaluate(() => Date.now());
  await applied(
    view,
    files.map(({ path }) => path),
    now,
  );
  await view.page.waitForTimeout(100);
}

const NARROW = { size: { width: 480, height: 900 } };
const blocked = {
  ...{ code: "", args: {} },
  text: "main changed since the copy was made.",
};

export const STATES: Record<string, State> = {
  "all of it": {},
  "a part": { before: (view, screen) => part(view, screen, true) },
  "nothing chosen": {
    async before(view, screen) {
      await part(view, screen);
      for (const box of await view.page
        .getByRole("checkbox", { checked: true })
        .all()
        .then((all) => all.reverse()))
        await box.click();
    },
  },
  "the folder changed": having({ changed: true, blocked }),
  "a shared file": having({ shared: ["README.md", "src/io/csv.mjs"] }),
  "in the folder": { before: done },
  away: {
    before: async (view) => {
      await view.send({ type: "host", host: { state: "away" } });
      await view.page.waitForTimeout(100);
    },
  },
  "a small window": { size: { width: 1024, height: 700 } },
  "a low window": { size: { width: 1280, height: 560 } },
  "a narrow window": NARROW,
  "a part in a narrow window": { ...NARROW, before: (view, screen) => part(view, screen) },
  "in the folder, narrow": { ...NARROW, before: done },
};
