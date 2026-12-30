// Opens the timeline at a scene of the reference's story with one of its tabs: the harness opens a
// scene, and the tab is chosen in the title bar as a person does it.
import type { Harness, OpenOptions, Size, View } from "../harness.ts";
import type { Language } from "../drafts.ts";

export type TabName = "changes" | "rules";

const LABELS: Record<TabName, Record<Language, string>> = {
  changes: { en: "Changes", ko: "변경" },
  rules: { en: "Saved answers", ko: "저장한 답" },
};

const WIDE: Size = { width: 1440, height: 900 };

export interface TabOptions extends OpenOptions {
  scene: string;
  tab: TabName;
}

/** Waits until the page asks for nothing more: a part of it asks once another one is there. */
export async function settled({ page, log }: View): Promise<void> {
  let [asked, before] = [(await log()).length, -1];
  while (asked !== before) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    [asked, before] = [(await log()).length, asked];
  }
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}

export async function openTab(
  harness: Harness,
  { tab, size = WIDE, ...options }: TabOptions,
): Promise<View> {
  const view = await harness.open({ ...options, size: WIDE });
  const name = LABELS[tab][options.language ?? "en"];
  await view.page.locator(".tl-tabs").getByText(name, { exact: true }).click();
  // In a small window the title bar has no room for the tabs, or they stand at the lower edge, which
  // another part of the screen draws.
  await view.page.setViewportSize(size);
  await settled(view);
  return view;
}

/** What the person chose in the timeline (ui/timeline/state.ts), after `change` if there is one. */
export const chosen = ({ page }: View, change: object = {}): Promise<Record<string, unknown>> =>
  page.evaluate(async (change) => {
    const { useTimeline } = await window.harness.app!.timeline();
    useTimeline.getState().set(change);
    return JSON.parse(JSON.stringify(useTimeline.getState())) as Record<string, unknown>;
  }, change);

/** The tab as it was at this moment. */
export async function lookAt(view: View, at: number): Promise<void> {
  await chosen(view, { at });
  await settled(view);
}

/** The host goes away. The window keeps what it knows. */
export async function goAway(view: View): Promise<void> {
  await view.send({ type: "host", host: { state: "away" } });
  await view.page.locator(".tl-view-away").waitFor();
}
