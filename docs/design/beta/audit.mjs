// The audit of the beta mockups (docs/design/beta/render.mjs) and of the shipped screens
// (docs/extension.md sections 6.10 and 6.14 W15). It runs inside a page: render.mjs passes it to
// Playwright's page.evaluate for each mockup, and the LEMON webview runs it on its own document
// when an e2e test asks (extension/webview/audit). It reads only the page it runs in.
//
// Findings: text contrast against WCAG AA (4.5:1, 3:1 for large text), text that is cut off
// without an ellipsis, a bordered box whose content spills out of it, a list or a page that scrolls
// sideways, and text that overlaps other text. Returns { texts, findings, ellipsis }. Text that is visually hidden for a screen reader
// (the sr-only pattern) is not shown, so it is not audited: the element or an ancestor is clipped
// to nothing by `clip: rect(0, 0, 0, 0)` (absolutely positioned) or `clip-path: inset(50%)`, or
// is a box of at most 1x1 px that hides its overflow. Only that geometry decides, no class name.
// Text over text compares the part of each line its clipping ancestors show (an ellipsized title
// beside a badge does not overlap it) and that no sticky or fixed element with an opaque background
// is painted over (a row scrolled under a sticky heading does not overlap the heading): probes at
// the line's center, 1 px inside its top and bottom edges, find such a cover, which is not the
// text's element, inside it or its ancestor. A translucent cover hides nothing, and neither does an
// opaque box in the flow (a chip or label that lands on another text is still an overlap). A cut-off
// line is still reported as clipped.
// `data-scroll` marks a region that scrolls. The mark excuses only what that box itself scrolls
// away, on the axis it scrolls: a text that a box inside the region cuts off, or a box around it,
// is a finding. A text that ends in an ellipsis or a line clamp says itself that it goes on, when the
// box that cuts it draws them: a box around it that cuts the rest, or the ellipsis itself, is one.
// `data-scroll` alone stands for a list or a page, which scrolls up and down and never sideways;
// only a box of code lines or a graph may do both, and says so by `data-scroll="both"`. The canvas of
// a graph hides its overflow and draws its own bars, each marked with its axis (`data-axis="x"`): it
// scrolls along an axis while that bar is there, and a text it cuts off without one is a finding. A region that
// can be scrolled sideways without it is a finding (kind `sideways`), with the widest child that
// makes it so (`by`). `overflow-y: auto` lets a box scroll sideways as well.
export function auditPage() {
  const parse = (s) => {
    let m = /rgba?\(([^)]+)\)/.exec(s);
    if (m) {
      const p = m[1]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      return [p[0], p[1], p[2], p[3] ?? 1];
    }
    m = /color\(srgb ([^)]+)\)/.exec(s);
    if (m) {
      const p = m[1]
        .split(/[\s/]+/)
        .filter(Boolean)
        .map(Number);
      return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
    }
    return null;
  };
  const over = (top, under) => {
    const a = top[3];
    return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
  };
  const lum = (c) => {
    const f = (v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const background = (el) => {
    const chain = [];
    for (let e = el; e; e = e.parentElement) chain.push(e);
    let color = [255, 255, 255, 1];
    for (const e of chain.reverse()) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c[3] > 0) color = over(c, color);
    }
    return color;
  };
  const describe = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement)
      parts.unshift(
        e.tagName.toLowerCase() +
          (e.className && typeof e.className === "string"
            ? "." + e.className.trim().split(/\s+/).join(".")
            : ""),
      );
    return parts.join(" > ");
  };
  const zeroClip = (s) => {
    if (s.position !== "absolute" && s.position !== "fixed") return false;
    const m = /^rect\(([^)]*)\)$/.exec((s.clip || "").trim());
    const sides = m ? m[1].split(/[\s,]+/).filter(Boolean) : [];
    return sides.length === 4 && sides.every((v) => parseFloat(v) === 0);
  };
  const halfInset = (s) => {
    const m = /^inset\(\s*([\d.]+)%\s*\)$/.exec((s.clipPath || "").trim());
    return m !== null && parseFloat(m[1]) >= 50;
  };
  const hidesOverflow = (s) =>
    (s.overflowX || s.overflow || "visible") !== "visible" &&
    (s.overflowY || s.overflow || "visible") !== "visible";
  const visuallyHidden = (el) => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (zeroClip(s) || halfInset(s)) return true;
      if (hidesOverflow(s)) {
        const box = e.getBoundingClientRect();
        if (box.width <= 1 && box.height <= 1) return true;
      }
    }
    return false;
  };
  // The part of a line its clipping ancestors show, per axis: what they cut off is not on screen.
  // Then the part no opaque sticky or fixed element is painted over, at the line's top and bottom edges.
  const visiblePart = (el, r) => {
    let { left, top, right, bottom } = r;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      const x = (s.overflowX || s.overflow || "visible") !== "visible";
      const y = (s.overflowY || s.overflow || "visible") !== "visible";
      if (!x && !y) continue;
      const box = e.getBoundingClientRect();
      if (x) [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
      if (y) [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
    }
    // Whether an element or one of its ancestors below the one that holds the text stays put while
    // the rest scrolls under it: only such a layer covers text by design.
    const pinned = (e) => {
      for (let a = e; a && !a.contains(el); a = a.parentElement) {
        const p = getComputedStyle(a).position;
        if (p === "sticky" || p === "fixed") return true;
      }
      return false;
    };
    // The box of a pinned element with an opaque background (alpha 1) painted over the point: the
    // hit element or one of its ancestors below the one that holds the text.
    const cover = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
      for (let e = hit; e && !e.contains(el); e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (!c || c[3] < 1 || !pinned(e)) continue;
        const box = e.getBoundingClientRect();
        if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) return box;
      }
      return null;
    };
    if (right - left > 0.5 && bottom - top > 2) {
      const x = (left + right) / 2;
      const over = cover(x, top + 1);
      const under = cover(x, bottom - 1);
      if (over) top = Math.max(top, over.bottom);
      if (under) bottom = Math.min(bottom, under.top);
    }
    const width = right - left;
    const height = bottom - top;
    return width > 0.5 && height > 0.5 ? { left, top, right, bottom, width, height } : null;
  };
  const scrolls = (overflow) => overflow === "auto" || overflow === "scroll";
  // The next box around an element that can cut it off: none for one that is fixed or a layer over
  // the page (an open popover), and for an absolute one the box it is placed in.
  const clipper = (el) => {
    const { position } = getComputedStyle(el);
    if (position === "fixed" || (el.popover && el.matches(":popover-open"))) return null;
    return position === "absolute" ? el.offsetParent : el.parentElement;
  };
  // Whether the box that cuts a text ends it in an ellipsis. A box does so for its own lines alone:
  // not for a block inside it, and a flex or grid row has no lines, only boxes.
  const endsInDots = (box, s, el) => {
    if (s.textOverflow !== "ellipsis" || /flex|grid/.test(s.display)) return false;
    for (let e = el; e && e !== box; e = e.parentElement) {
      const { display } = getComputedStyle(e);
      if (!display.startsWith("inline") && display !== "contents") return false;
    }
    return true;
  };
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue.trim()) continue;
    const el = node.parentElement;
    if (!el || el.closest("[hidden], script, style, [data-audit-skip]")) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== "visible" || style.display === "none") continue;
    if (visuallyHidden(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rects.length) continue;
    // Visible where the topmost element at the center of a line is this element or inside it.
    const shown = rects.filter((r) => {
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
      const top = document.elementFromPoint(x, y);
      return top && (top === el || el.contains(top) || top.contains(el));
    });
    if (!shown.length) continue;
    const seen = shown.map((r) => visiblePart(el, r)).filter(Boolean);
    if (!seen.length) continue;
    texts.push({ node, el, style, rects: seen, all: rects });
  }
  const findings = [];
  const ellipsis = [];
  for (const t of texts) {
    const text = t.node.nodeValue.trim().slice(0, 60);
    const disabled = t.el.closest("[disabled], [aria-disabled='true']");
    // Contrast
    if (!disabled) {
      const svg = t.el instanceof SVGElement;
      const fg = parse(svg ? t.style.fill : t.style.color);
      const bg = background(t.el);
      if (fg) {
        const c = ratio(over(fg, bg), bg);
        const size = parseFloat(t.style.fontSize);
        const bold = parseInt(t.style.fontWeight, 10) >= 700;
        const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
        if (c < need)
          findings.push({ kind: "contrast", ratio: +c.toFixed(2), need, text, at: describe(t.el) });
      }
    }
    // Cut off: a line that leaves a box which hides overflow, at every box around the text in turn;
    // what one box shows, the next may cut. A region that scrolls (data-scroll) cuts nothing off
    // along the axis it scrolls.
    let lines = t.all;
    let dots = false;
    for (let e = t.el; e && e !== document.body && lines.length; e = clipper(e)) {
      const s = getComputedStyle(e);
      const hidesX = s.overflowX !== "visible";
      const hidesY = s.overflowY !== "visible";
      if (!hidesX && !hidesY) continue;
      const box = e.getBoundingClientRect();
      const x = hidesX && lines.some((r) => r.right > box.right + 1 || r.left < box.left - 1);
      const y = hidesY && lines.some((r) => r.bottom > box.bottom + 1 || r.top < box.top - 1);
      if (x || y) {
        const clamped = !x && (s.getPropertyValue("-webkit-line-clamp") || "none") !== "none";
        const drawsBar = (axis) => e.querySelector(`:scope > [data-axis="${axis}"]`) !== null;
        const region =
          e.hasAttribute("data-scroll") &&
          (!x || scrolls(s.overflowX) || drawsBar("x")) &&
          (!y || scrolls(s.overflowY) || drawsBar("y"));
        if (clamped || endsInDots(e, s, t.el)) dots = true;
        else if (!region) {
          findings.push({ kind: "clipped", text, at: describe(t.el) });
          dots = false;
          break;
        }
      }
      lines = lines
        .map((r) => ({
          left: hidesX ? Math.max(r.left, box.left) : r.left,
          top: hidesY ? Math.max(r.top, box.top) : r.top,
          right: hidesX ? Math.min(r.right, box.right) : r.right,
          bottom: hidesY ? Math.min(r.bottom, box.bottom) : r.bottom,
        }))
        .filter((r) => r.right - r.left > 0.5 && r.bottom - r.top > 0.5);
    }
    if (dots) ellipsis.push(text);
  }
  // A list or a page that scrolls sideways, with the widest child in it: the deepest one that ends
  // furthest to the right and that no box between them cuts or scrolls.
  const widest = (region) => {
    let found = null;
    let right = -Infinity;
    for (const el of region.querySelectorAll("*")) {
      if (getComputedStyle(el).position === "fixed") continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.right < right - 0.5) continue;
      if (box.right < right + 0.5 && !found?.contains(el)) continue;
      let shown = true;
      for (let e = el.parentElement; e && e !== region && shown; e = e.parentElement)
        shown = getComputedStyle(e).overflowX === "visible";
      if (shown) [found, right] = [el, box.right];
    }
    return found;
  };
  const page = document.scrollingElement;
  for (const el of document.querySelectorAll("*")) {
    if (el.closest("[hidden], svg, script, style, [data-audit-skip]")) continue;
    if (el.getAttribute("data-scroll") === "both") continue;
    const { overflowX } = getComputedStyle(el);
    if (el === page ? overflowX === "hidden" || overflowX === "clip" : !scrolls(overflowX))
      continue;
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    const child = widest(el);
    findings.push({
      kind: "sideways",
      text: ((child ?? el).textContent || "").trim().slice(0, 60),
      at: describe(el) || el.tagName.toLowerCase(),
      by: child ? describe(child) : "",
    });
  }
  // A bordered box whose content spills out of it.
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("[hidden], svg, script, style, [data-audit-skip]")) continue;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.display === "contents" || s.display === "inline") continue;
    const bordered = ["Top", "Right", "Bottom", "Left"].some(
      (side) =>
        parseFloat(s["border" + side + "Width"]) > 0 && s["border" + side + "Style"] !== "none",
    );
    if (!bordered) continue;
    // A closed select whose choice ends in an ellipsis is cut and says so; its list has it whole.
    if (el.tagName === "SELECT" && s.textOverflow === "ellipsis") continue;
    const wide = s.overflowX === "visible" && el.scrollWidth > el.clientWidth + 2;
    const tall = s.overflowY === "visible" && el.scrollHeight > el.clientHeight + 2;
    if (wide || tall)
      findings.push({
        kind: "overflow",
        text: (el.textContent || "").trim().slice(0, 50),
        at: describe(el),
      });
  }
  // Text over text, by the parts of the lines that show (visiblePart)
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i];
      const b = texts[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      for (const r of a.rects)
        for (const q of b.rects) {
          const w = Math.min(r.right, q.right) - Math.max(r.left, q.left);
          const h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
          if (w > 2 && h > 3 && w * h > 0.15 * Math.min(r.width * r.height, q.width * q.height))
            findings.push({
              kind: "overlap",
              text:
                a.node.nodeValue.trim().slice(0, 40) + " / " + b.node.nodeValue.trim().slice(0, 40),
              at: describe(a.el),
            });
        }
    }
  return { texts: texts.length, findings, ellipsis: ellipsis.length };
}
