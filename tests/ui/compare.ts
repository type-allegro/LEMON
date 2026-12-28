// One line of the table: the draft and the app as pictures of the same size, and what differs.
import type { Page } from "playwright";
import type { Harness, Theme, View } from "./harness.ts";
import { sizeOf } from "./harness.ts";
import type { Language } from "./sample.ts";
import type { Shot } from "./table.ts";

export interface Compared {
  /** PNG: the draft at the left, the app at the right. */
  beside: Buffer;
  /** PNG: grey where both are the same, red where they differ. */
  difference: Buffer;
  /** The part of the pixels that differ, 0 to 1. */
  share: number;
  sizes: string;
}

/** Differences of one colour value up to this are how a letter is smoothed, not another colour. */
const NEAR = 24;

async function picture(page: Page, piece: string | undefined): Promise<Buffer> {
  if (piece === undefined) return page.screenshot();
  const found = page.locator(piece).first();
  const box = await found.boundingBox();
  if (!box) throw new Error(`Nothing on the page is ${piece}`);
  // Whole pixels, so a piece that begins between two is not smoothed another way.
  const x = Math.round(box.x);
  const y = Math.round(box.y);
  const width = Math.max(1, Math.round(box.x + box.width) - x);
  const height = Math.max(1, Math.round(box.y + box.height) - y);
  return page.screenshot({ clip: { x, y, width, height } });
}

/** Runs in a page of its own. */
async function put({ left, right, near }: { left: string; right: string; near: number }) {
  const load = async (png: string) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    return image;
  };
  const canvas = (width: number, height: number) => {
    const element = Object.assign(document.createElement("canvas"), { width, height });
    const context = element.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No canvas");
    return { element, context };
  };
  const [draft, app] = [await load(left), await load(right)];
  const width = Math.max(draft.width, app.width);
  const height = Math.max(draft.height, app.height);
  const pixels = (image: HTMLImageElement) => {
    const { context } = canvas(width, height);
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, width, height);
  };
  const [a, b] = [pixels(draft), pixels(app)];
  const difference = canvas(width, height);
  const shown = difference.context.createImageData(width, height);
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let far = 0;
    for (let k = 0; k < 4; k++)
      far = Math.max(far, Math.abs((a.data[i + k] ?? 0) - (b.data[i + k] ?? 0)));
    const differs = far > near;
    if (differs) count += 1;
    const grey = 200 + ((a.data[i] ?? 0) + (a.data[i + 1] ?? 0) + (a.data[i + 2] ?? 0)) / 16;
    shown.data.set(differs ? [214, 40, 40, 255] : [grey, grey, grey, 255], i);
  }
  difference.context.putImageData(shown, 0, 0);

  const gap = 16;
  // Small pieces stand one above the other, where a difference of place is seen at once.
  const flat = width > 5 * height;
  const beside = canvas(flat ? width : 2 * width + gap, flat ? 2 * height + gap : height);
  beside.context.fillStyle = "#7a7a7a";
  beside.context.fillRect(0, 0, beside.element.width, beside.element.height);
  beside.context.drawImage(draft, 0, 0);
  beside.context.drawImage(app, flat ? 0 : width + gap, flat ? height + gap : 0);
  const png = (element: HTMLCanvasElement) => element.toDataURL("image/png").split(",")[1] ?? "";
  return {
    beside: png(beside.element),
    difference: png(difference.element),
    share: count / (width * height),
    sizes: `${draft.width}x${draft.height} ${app.width}x${app.height}`,
  };
}

/** The app as a line of the table shows it. */
export async function openShot(
  harness: Harness,
  { draft, address = draft, size = sizeOf(draft), part, open, before }: Shot,
  language: Language,
  theme: Theme,
): Promise<View> {
  const view = await harness.open({ address, part, size, language, theme, ...open });
  try {
    await before?.(view);
  } catch (error) {
    await view.close();
    throw error;
  }
  return view;
}

export async function compare(
  harness: Harness,
  shot: Shot,
  language: Language,
  theme: Theme,
): Promise<Compared> {
  const size = shot.size ?? sizeOf(shot.draft);
  let draft: Page | undefined;
  let view: View | undefined;
  let lab: Page | undefined;
  try {
    draft = await harness.openDraft(shot.draft, { size, language, theme });
    const left = await picture(draft, shot.piece);
    view = await openShot(harness, shot, language, theme);
    const right = await picture(view.page, shot.of);
    lab = await (await harness.browser.newContext()).newPage();
    const made = await lab.evaluate(put, {
      left: left.toString("base64"),
      right: right.toString("base64"),
      near: NEAR,
    });
    return {
      ...made,
      beside: Buffer.from(made.beside, "base64"),
      difference: Buffer.from(made.difference, "base64"),
    };
  } finally {
    await Promise.all([draft?.context().close(), view?.close(), lab?.context().close()]);
  }
}
