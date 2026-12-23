// Layout checks for the real window: regions inside, apart, and no text cut without a tooltip.
import assert from "node:assert/strict";

const overlap = (a, b) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
const inside = (box, [width, height]) =>
  box.x >= -0.5 &&
  box.y >= -0.5 &&
  box.x + box.width <= width + 0.5 &&
  box.y + box.height <= height + 0.5;

/** The regions that must be on screen: [name, selector]. */
export const regions = [
  ["title bar", "header.titlebar"],
  ["toolbar", ".toolbar"],
  ["canvas", ".canvas-pane .blueprint-canvas"],
  ["Tests panel", "section[aria-label='Bottom panel']"],
  ["status bar", "footer.statusbar"],
];

/** Boxes of the regions, each inside the window, none over another. Returns them by name. */
export async function assertRegions(page, label, extra = []) {
  const size = await page.evaluate(() => [innerWidth, innerHeight]);
  const boxes = {};
  for (const [name, selector] of [...regions, ...extra]) {
    const box = await page.locator(selector).first().boundingBox();
    assert.ok(
      box && box.width > 20 && box.height > 10,
      label + ": " + name + " is not on screen " + JSON.stringify(box),
    );
    assert.ok(
      inside(box, size),
      label + ": " + name + " is outside the window " + JSON.stringify([box, size]),
    );
    boxes[name] = box;
  }
  const names = Object.keys(boxes);
  for (const [i, a] of names.entries())
    for (const b of names.slice(i + 1))
      assert.ok(!overlap(boxes[a], boxes[b]), label + ": " + a + " overlaps " + b);
  const page_ = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.scrollHeight,
    innerWidth,
    innerHeight,
  ]);
  assert.ok(
    page_[0] <= page_[2] && page_[1] <= page_[3],
    label + ": the page scrolls " + JSON.stringify(page_),
  );
  return boxes;
}

/** Direct children of a row: inside the row and not over each other. */
export async function assertRow(page, label, selector) {
  const row = await page.locator(selector).first().boundingBox();
  const kids = await page.locator(selector + " > *").evaluateAll((els) =>
    els
      .map((el) => ({
        name: el.getAttribute("aria-label") || el.className || el.tagName,
        ...el.getBoundingClientRect().toJSON(),
      }))
      .filter((k) => k.width > 0 && k.height > 0 && !String(k.name).includes("spacer")),
  );
  for (const kid of kids) {
    assert.ok(
      kid.x >= row.x - 1 && kid.x + kid.width <= row.x + row.width + 1,
      label + ": " + kid.name + " leaves " + selector + " " + JSON.stringify([kid, row]),
    );
    assert.ok(
      kid.y >= row.y - 1 && kid.y + kid.height <= row.y + row.height + 1,
      label + ": " + kid.name + " leaves the row of " + selector,
    );
  }
  for (const [i, a] of kids.entries())
    for (const b of kids.slice(i + 1))
      assert.ok(!overlap(a, b), label + ": " + a.name + " overlaps " + b.name + " in " + selector);
  return kids.length;
}

/**
 * Text that is cut off: an element with its own text whose content is wider (or taller) than its
 * box and that clips it. It must end in an ellipsis (or a line clamp) and carry a tooltip.
 * Resolves the elements that break this.
 */
export function cutText(page) {
  return page.evaluate(() => {
    const bad = [];
    const hasTip = (el) => {
      for (let e = el, depth = 0; e && depth < 4; e = e.parentElement, depth += 1)
        if (e.getAttribute("title") || e.getAttribute("aria-label")) return true;
      return false;
    };
    for (const el of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (el.closest("svg, .visually-hidden, .react-flow__minimap")) continue;
      if (!el.getBoundingClientRect().width) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const clipsX = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const clipsY = cs.overflowY === "hidden" || cs.overflowY === "clip";
      const wide = clipsX && el.scrollWidth > el.clientWidth + 1;
      const tall = clipsY && el.scrollHeight > el.clientHeight + 1;
      if (!wide && !tall) continue;
      const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== "none";
      const ellipsis = cs.textOverflow === "ellipsis" || clamp;
      if (!ellipsis || !hasTip(el))
        bad.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className).slice(0, 40),
          text: el.textContent.trim().slice(0, 40),
          ellipsis,
          tip: hasTip(el),
          wide,
          tall,
        });
    }
    return bad;
  });
}

/** Where the window may scroll: the three boxes that hold the shell. */
const scrollers = () =>
  [document.getElementById("root"), document.body, document.documentElement].map((el) => ({
    name: el === document.body ? "body" : el === document.documentElement ? "html" : "#root",
    left: el.scrollLeft,
    top: el.scrollTop,
    width: [el.scrollWidth, el.clientWidth],
    height: [el.scrollHeight, el.clientHeight],
  }));

/** #root, body and html are exactly as wide and as tall as the window, and not scrolled. */
export async function assertShellFits(page, label) {
  for (const box of await page.evaluate(scrollers)) {
    assert.equal(box.width[0], box.width[1], label + ": " + box.name + " is wider than the window");
    assert.equal(box.height[0], box.height[1], label + ": " + box.name + " is taller than it");
    assert.deepEqual([box.left, box.top], [0, 0], label + ": " + box.name + " is scrolled");
  }
}

/**
 * Every control in the header of a panel lies inside the window, inside its panel and inside the
 * header itself, so the pointer can reach it. Resolves how many controls it looked at, by header.
 */
export async function assertHeadersHold(page, label) {
  const found = await page.evaluate(() => {
    const headers = {
      "right panel": [".panel-right > .panel-head, .panel-right > .tabs", ".panel-right"],
      "bottom panel": [".panel-bottom > .panel-head, .panel-bottom > .tabs", ".panel-bottom"],
      "left panel": [".sidebar", ".sidebar"],
      "center tabs": [".tabstrip", ".center"],
      "code view": [".code-head", ".code-pane"],
      toolbar: [".toolbar", ".center"],
    };
    const [width, height] = [innerWidth, innerHeight];
    const out = [];
    for (const [name, [head, panel]] of Object.entries(headers)) {
      const header = document.querySelector(head);
      if (!header) continue;
      const hb = header.getBoundingClientRect();
      const pb = document.querySelector(panel).getBoundingClientRect();
      for (const el of header.querySelectorAll("button, [role=tab], a, input, select")) {
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        out.push({
          header: name,
          control: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24),
          inWindow:
            b.x >= -0.5 && b.y >= -0.5 && b.right <= width + 0.5 && b.bottom <= height + 0.5,
          inPanel: b.x >= pb.x - 0.5 && b.right <= pb.right + 0.5,
          inHeader: b.x >= hb.x - 0.5 && b.right <= hb.right + 0.5,
          box: [b.x, b.right].map(Math.round),
        });
      }
    }
    return out;
  });
  for (const c of found)
    assert.ok(
      c.inWindow && c.inPanel && c.inHeader,
      label + ": " + c.header + ": " + c.control + " is out of place " + JSON.stringify(c),
    );
  const count = {};
  for (const c of found) count[c.header] = (count[c.header] ?? 0) + 1;
  return count;
}

/**
 * Tab from the top of the window through every stop once, and come back to the first. The window
 * never scrolls on the way. Resolves the number of stops.
 */
export async function tabAround(page, label) {
  await page.evaluate(() => document.activeElement?.blur());
  let first = null;
  for (let stop = 0; stop < 150; stop += 1) {
    await page.keyboard.press("Tab");
    const now = await page.evaluate(() => {
      const el = document.activeElement;
      return {
        who: el
          ? (el.getAttribute("aria-label") || el.textContent.trim().slice(0, 20)) + "/" + el.tagName
          : "",
        at: [document.getElementById("root"), document.body, document.documentElement].map((e) => [
          e.scrollLeft,
          e.scrollTop,
        ]),
      };
    });
    assert.deepEqual(
      now.at,
      [
        [0, 0],
        [0, 0],
        [0, 0],
      ],
      label + ": Tab to " + now.who + " scrolled the shell",
    );
    if (first === null) first = now.who;
    else if (now.who === first) return stop;
  }
  assert.fail(label + ": Tab never came round to the first stop");
}

/**
 * Words that sit in a badge are never broken or shortened: one line box, and no clipping. Looks at
 * every badge inside `scope` and resolves how many it saw.
 */
export async function assertBadgesWhole(page, scope, label) {
  const seen = await page.evaluate((scope) => {
    const selector = [
      ".review-badge",
      ".review-kind",
      ".review-default",
      ".review-flag",
      ".review-via",
      ".source",
      ".inspect-badge",
      ".state",
      ".runs-tag",
    ].join(", ");
    const out = [];
    for (const el of document.querySelector(scope)?.querySelectorAll(selector) ?? []) {
      if (!el.getBoundingClientRect().width) continue;
      const tops = new Set();
      for (const node of el.childNodes) {
        if (node.nodeType !== 3 || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.width) tops.add(Math.round(rect.top / 4));
      }
      out.push({
        text: el.textContent.trim(),
        lines: tops.size,
        cut: el.scrollWidth > el.clientWidth + 1,
      });
    }
    return out;
  }, scope);
  for (const badge of seen) {
    assert.equal(
      badge.lines,
      1,
      label + ": the badge " + JSON.stringify(badge.text) + " is broken",
    );
    assert.equal(badge.cut, false, label + ": the badge " + JSON.stringify(badge.text) + " is cut");
  }
  return seen.length;
}
