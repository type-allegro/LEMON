// Measuring where a pointer lands around the ports of the cards, with document.elementFromPoint.
// A port is the element with the class react-flow__handle; its centre is the centre of its box.

/**
 * For every port on screen, a ring of points at `radius` screen pixels around its centre: the
 * element under each point must be the port whose centre is nearest to the point, unless another
 * node lies over the spot (a card of another node is drawn over the discs of the ports of an
 * earlier one; that only happens when cards are a few pixels apart, at the smallest zooms).
 *
 * The browser asks "what is under this device pixel", not "under this point": two ports whose
 * centres are within a pixel of each other cannot be told apart, so a point whose nearest and
 * second nearest ports differ by less than `blur` pixels is not judged.
 *
 * Also, for a grid of points over every card: a point farther than `ring` pixels from every port
 * centre must not land on a port (the card keeps what is not the ring around its ports).
 */
export function measurePorts(page, { radius = 6, ring = 8, blur = 1.5, angles = 24 } = {}) {
  return page.evaluate(
    ({ radius, ring, blur, angles }) => {
      const canvas = document.querySelector(".blueprint-canvas").getBoundingClientRect();
      const ports = [...document.querySelectorAll(".react-flow__handle")].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          el,
          id: el.getAttribute("data-id"),
          node: el.closest(".react-flow__node"),
          x: r.x + r.width / 2,
          y: r.y + r.height / 2,
          width: r.width,
        };
      });
      const onScreen = (x, y) =>
        x > canvas.left + 1 && y > canvas.top + 1 && x < canvas.right - 1 && y < canvas.bottom - 1;
      const nearest = (x, y) => {
        const by = ports
          .map((p) => ({ p, d: Math.hypot(p.x - x, p.y - y) }))
          .sort((a, b) => a.d - b.d);
        return { best: by[0], second: by[1] };
      };
      let judged = 0;
      let skipped = 0;
      let covered = 0;
      const wrong = [];
      for (const p of ports) {
        if (!onScreen(p.x, p.y)) continue;
        for (let i = 0; i < angles; i += 1) {
          const a = (i / angles) * Math.PI * 2;
          const x = p.x + Math.cos(a) * radius;
          const y = p.y + Math.sin(a) * radius;
          if (!onScreen(x, y)) continue;
          const { best, second } = nearest(x, y);
          if (best.d > radius + 1e-6) continue;
          if (second && second.d - best.d < blur) {
            skipped += 1;
            continue;
          }
          const hit = document.elementFromPoint(x, y);
          const port = hit?.closest(".react-flow__handle");
          if (port === best.p.el) {
            judged += 1;
            continue;
          }
          // Something of the window over the canvas (the separator on its edge) is not the canvas.
          if (!hit?.closest(".blueprint-canvas")) {
            covered += 1;
            continue;
          }
          const over = hit?.closest(".react-flow__node");
          if (!port && over && over !== best.p.node) {
            covered += 1;
            continue;
          }
          judged += 1;
          wrong.push({
            at: [Math.round(x * 10) / 10, Math.round(y * 10) / 10],
            wanted: best.p.id,
            got: port ? port.getAttribute("data-id") : (hit?.className?.toString() ?? String(hit)),
          });
        }
      }
      let cardPoints = 0;
      const stolen = [];
      for (const node of document.querySelectorAll(".react-flow__node")) {
        const r = node.getBoundingClientRect();
        for (let fx = 0.02; fx < 1; fx += 0.05)
          for (let fy = 0.03; fy < 1; fy += 0.08) {
            const x = r.x + r.width * fx;
            const y = r.y + r.height * fy;
            if (!onScreen(x, y)) continue;
            if (nearest(x, y).best.d <= ring) continue;
            const hit = document.elementFromPoint(x, y);
            // Only the card itself counts: another node drawn over it is not what is measured.
            if (hit?.closest(".react-flow__node") !== node) continue;
            cardPoints += 1;
            if (hit.closest(".react-flow__handle"))
              stolen.push({
                at: [Math.round(x), Math.round(y)],
                port: hit.closest(".react-flow__handle").getAttribute("data-id"),
              });
          }
      }
      return {
        ports: ports.filter((p) => onScreen(p.x, p.y)).length,
        dot: Math.min(...ports.map((p) => p.width)),
        judged,
        skipped,
        covered,
        wrong,
        cardPoints,
        stolen,
      };
    },
    { radius, ring, blur, angles },
  );
}

/**
 * The promise of docs/ui.md, measured: every point within `reach` screen pixels of the centre of
 * some port answers to the port whose centre is nearest to it (where two centres are equally near
 * within `tie` pixels, either may answer), never to the pane and never to a card.
 *
 * Which points are walked:
 * - for every pair of ports whose centres are nearer than `near` pixels: the line between the two
 *   centres in steps of `step` pixels, and a ring of `ring` points `reach` pixels around each of
 *   the two centres;
 * - for every port: a grid of points one pixel apart over the square around its centre.
 *
 * The answer is document.elementFromPoint. A point is judged only when it is inside the canvas
 * and the element under it is part of the canvas (the toolbar or a panel over it is not).
 * Resolves what was seen, with every dead point in `wrong`: where it is, the port that should have
 * answered and its distance, and what answered instead.
 */
export function measureNear(
  page,
  { reach = 6, near = 13, step = 0.25, ring = 16, tie = 0.5, grid = true } = {},
) {
  return page.evaluate(
    ({ reach, near, step, ring, tie, grid }) => {
      const canvas = document.querySelector(".blueprint-canvas").getBoundingClientRect();
      const name = (el) =>
        el.closest(".react-flow__node").getAttribute("data-id").slice(0, 12) +
        "/" +
        el.getAttribute("data-handleid") +
        "/" +
        el.getAttribute("data-handlepos");
      const ports = [...document.querySelectorAll(".react-flow__handle")].map((el) => {
        const r = el.getBoundingClientRect();
        return { el, id: name(el), x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      const out = {
        ports: ports.length,
        pairs: [],
        judged: 0,
        covered: 0,
        wrong: [],
        zoom: Number(
          /scale\(([\d.e-]+)\)/.exec(
            document.querySelector(".react-flow__viewport").style.transform,
          )[1],
        ),
        canvas: [Math.round(canvas.width), Math.round(canvas.height)],
      };
      const seen = new Set();
      const judge = (x, y, tag) => {
        if (x <= canvas.left || y <= canvas.top || x >= canvas.right || y >= canvas.bottom) return;
        let best = Infinity;
        for (const p of ports) best = Math.min(best, Math.hypot(p.x - x, p.y - y));
        if (best > reach + 1e-9) return;
        const key = x.toFixed(3) + "," + y.toFixed(3);
        if (seen.has(key)) return;
        seen.add(key);
        const hit = document.elementFromPoint(x, y);
        if (!hit?.closest(".blueprint-canvas")) {
          out.covered += 1;
          return;
        }
        out.judged += 1;
        const port = hit.closest(".react-flow__handle");
        const found = port ? ports.find((p) => p.el === port) : null;
        const d = found ? Math.hypot(found.x - x, found.y - y) : Infinity;
        if (found && d <= best + tie) return;
        const nearest = ports.reduce((a, p) =>
          Math.hypot(p.x - x, p.y - y) < Math.hypot(a.x - x, a.y - y) ? p : a,
        );
        const node = hit.closest(".react-flow__node");
        out.wrong.push({
          tag,
          at: [Math.round(x * 100) / 100, Math.round(y * 100) / 100],
          wanted: nearest.id,
          d: Math.round(best * 100) / 100,
          got: found
            ? "port " + found.id + " at " + Math.round(d * 100) / 100
            : node
              ? "card " + node.getAttribute("data-id").slice(0, 12)
              : hit.classList.contains("react-flow__pane")
                ? "pane"
                : hit.tagName + "." + String(hit.getAttribute("class")).slice(0, 30),
        });
      };
      for (let i = 0; i < ports.length; i += 1)
        for (let j = i + 1; j < ports.length; j += 1) {
          const a = ports[i];
          const b = ports[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d >= near) continue;
          out.pairs.push({ a: a.id, b: b.id, d: Math.round(d * 100) / 100 });
          const n = Math.max(1, Math.ceil(d / step));
          for (let k = 0; k <= n; k += 1)
            judge(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n, "line");
          for (const p of [a, b])
            for (let k = 0; k < ring; k += 1) {
              const t = (k / ring) * Math.PI * 2;
              judge(p.x + reach * Math.cos(t), p.y + reach * Math.sin(t), "ring");
            }
        }
      if (grid)
        for (const p of ports)
          for (let dx = -reach; dx <= reach; dx += 1)
            for (let dy = -reach; dy <= reach; dy += 1)
              judge(Math.round(p.x) + dx + 0.5, Math.round(p.y) + dy + 0.5, "grid");
      return out;
    },
    { reach, near, step, ring, tie, grid },
  );
}

/** Every port of the canvas on screen: its node, its name, its kind and the centre of its box. */
export function portCentres(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll(".react-flow__handle")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        node: el.getAttribute("data-nodeid"),
        port: el.getAttribute("data-handleid"),
        type: el.classList.contains("source") ? "source" : "target",
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
      };
    }),
  );
}

/** What document.elementFromPoint answers at a point: the port (node and name), the pane or a card. */
export function answerAt(page, x, y) {
  return page.evaluate(
    ([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      const port = hit?.closest(".react-flow__handle");
      if (port)
        return {
          port: port.getAttribute("data-nodeid") + "/" + port.getAttribute("data-handleid"),
        };
      const node = hit?.closest(".react-flow__node");
      if (node) return { card: node.getAttribute("data-id") };
      return { other: hit?.className?.toString() ?? String(hit) };
    },
    [x, y],
  );
}
