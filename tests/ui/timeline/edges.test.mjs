// What stands at an edge of the timeline (docs/desktop.md sections 12.5 and 14.8). In a narrow window,
// what does not fit between its two edges is left out whole or stands beside them, never cut. A track
// that the lower edge of the panel cuts still says its name.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { windows } from "./window.mjs";

const inWindow = windows();

/** What stands over an edge of the tracks, or has more text than room. */
const cut = (page) =>
  page.evaluate(() => {
    const edge = document.querySelector(".timeline-rule").getBoundingClientRect();
    const isOver = ({ left, right }) => left < edge.left - 0.5 || right > edge.right + 0.5;
    const out = [];
    const time = document.querySelector(".timeline-line-time");
    if (time && isOver(time.getBoundingClientRect())) out.push(`time ${time.textContent}`);
    for (const clip of document.querySelectorAll(".timeline-clip")) {
      if (clip.textContent === "") continue;
      const words = document.createRange();
      words.selectNodeContents(clip);
      const { left, right } = words.getBoundingClientRect();
      const box = clip.getBoundingClientRect();
      if (isOver({ left, right }) || left < box.left - 0.5 || right > box.right + 0.5)
        out.push(`clip ${clip.textContent}`);
    }
    return out;
  });

describe("in a narrow window", { concurrency: 4 }, () => {
  for (const language of ["en", "ko"])
    test(`the time at the line and the words of the clips are whole, ${language}`, () =>
      inWindow({ address: "pro:ended:narrow", language }, async (view, page) => {
        const line = page.locator(".timeline-line-time");
        await line.waitFor();
        assert.deepEqual(await cut(page), []);
        await line.focus();
        let words = 0;
        // Through the whole stretch, to its left edge, and nearer and farther.
        for (const key of [
          ...Array(24).fill("ArrowLeft"),
          ...["Home", "+", "+", "-", "-", "-", "End"],
        ]) {
          await page.keyboard.press(key);
          assert.deepEqual(await cut(page), [], `after ${key}`);
          words += await page.locator(".timeline-clip:not(:empty)").count();
        }
        assert.ok(words > 0, "there are clips with words");
      }));
});

test("a track that is cut by the edge of the panel has its whole name in the part that is seen", () =>
  inWindow({ address: "pro:checks" }, async (_view, page) => {
    const tracks = await page.evaluate(() => {
      const panel = document.querySelector(".timeline-content").getBoundingClientRect();
      return [...document.querySelectorAll(".timeline-track")].map((track) => {
        const all = track.getBoundingClientRect();
        const name = track.querySelector(".timeline-name").getBoundingClientRect();
        const [top, bottom] = [Math.max(all.top, panel.top), Math.min(all.bottom, panel.bottom)];
        return {
          isCut: bottom - top < all.height - 1,
          hasRoom: bottom - top >= name.height,
          isWhole: name.top >= top - 0.5 && name.bottom <= bottom + 0.5,
        };
      });
    });
    assert.ok(
      tracks.some(({ isCut, hasRoom }) => isCut && hasRoom),
      "one of them is cut in this draft and has room for its name",
    );
    assert.deepEqual(
      tracks.filter(({ hasRoom, isWhole }) => hasRoom && !isWhole),
      [],
    );
  }));
