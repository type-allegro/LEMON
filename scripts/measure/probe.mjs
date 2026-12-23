// Code that runs inside the app's page. `installProbe` is sent to the page as text, so it must not
// use anything from this module. It defines window.__measure with small helpers. Times are
// DOMHighResTimeStamp values of the page, in milliseconds.
//
// "Shown" always means: after the browser painted the frame that holds the change. That is a
// requestAnimationFrame callback followed by a task posted from it, which runs after the paint.

export function installProbe() {
  if (window.__measure) return;
  const canvasSelector = ".blueprint-canvas";

  function afterPaint() {
    return new Promise((done) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => done(performance.now());
      requestAnimationFrame(() => channel.port2.postMessage(0));
    });
  }

  /** Resolve with the stamp after paint once check() is true, or reject after the limit. */
  function until(check, limit) {
    return new Promise((done, fail) => {
      let finished = false;
      const stop = (action) => {
        if (finished) return;
        finished = true;
        observer.disconnect();
        clearTimeout(timer);
        action();
      };
      const look = () => {
        if (!finished && check()) stop(() => afterPaint().then(done));
      };
      const observer = new MutationObserver(look);
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      const timer = setTimeout(
        () => stop(() => fail(new Error("Not shown within " + limit + " ms"))),
        limit,
      );
      look();
    });
  }

  /** The press that starts the action: the first matching event, in the capture phase. */
  function firstEvent(type, accept) {
    return new Promise((done) => {
      const listen = (event) => {
        if (accept && !accept(event)) return;
        window.removeEventListener(type, listen, true);
        done(event.timeStamp);
      };
      window.addEventListener(type, listen, true);
    });
  }

  const canvas = () => document.querySelector(canvasSelector);
  const nodeBox = (id) => document.querySelector('.react-flow__node[data-id="' + id + '"]');
  function scale() {
    const view = document.querySelector(".react-flow__viewport");
    return view ? new DOMMatrix(getComputedStyle(view).transform).a : null;
  }

  const frames = { times: [], running: false };

  window.__measure = {
    scale,
    settle: () => afterPaint().then(afterPaint),
    canvasRect() {
      const r = canvas().getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    },
    startFrames() {
      frames.times = [];
      frames.running = true;
      const tick = (now) => {
        if (!frames.running) return;
        frames.times.push(now);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    stopFrames() {
      frames.running = false;
      return frames.times.slice(1).map((time, i) => time - frames.times[i]);
    },
    /** Cards inside the canvas with a point on their title bar that really hits them. */
    cards() {
      const rect = canvas().getBoundingClientRect();
      const z = scale() ?? 1;
      const found = [];
      for (const card of document.querySelectorAll(".react-flow__node")) {
        const r = card.getBoundingClientRect();
        const x = r.left + r.width * 0.45;
        const y = r.top + Math.min(14 * z, r.height / 2);
        const inside =
          x > rect.left + 6 && x < rect.right - 6 && y > rect.top + 6 && y < rect.bottom - 6;
        if (!inside) continue;
        const hit = document.elementFromPoint(x, y)?.closest(".react-flow__node");
        if (hit !== card) continue;
        const title = card.getAttribute("aria-label")?.split(", ")[0] ?? "";
        found.push({
          id: card.dataset.id,
          x,
          y,
          title,
          selected: card.classList.contains("selected"),
        });
      }
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      return found.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    },
    /** How many cards are in the page and how many overlap the canvas. */
    counts() {
      const rect = canvas().getBoundingClientRect();
      let visible = 0;
      const all = document.querySelectorAll(".react-flow__node");
      for (const card of all) {
        const r = card.getBoundingClientRect();
        if (
          r.right > rect.left &&
          r.left < rect.right &&
          r.bottom > rect.top &&
          r.top < rect.bottom
        )
          visible++;
      }
      return {
        rendered: all.length,
        visible,
        cables: document.querySelectorAll(".react-flow__edge").length,
        elements: document.querySelectorAll("*").length,
      };
    },
    /** A point on the bare canvas, away from cards and cables, or null. */
    freePoint() {
      const rect = canvas().getBoundingClientRect();
      for (let y = rect.top + 12; y < rect.bottom - 12; y += 12)
        for (let x = rect.left + 12; x < rect.right - 12; x += 12)
          if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane"))
            return { x, y };
      return null;
    },
    /** Arm the click on a project row. Resolves with ms from the click to the first frame of nodes. */
    armOpen(limit = 120000) {
      const started = firstEvent("click");
      const shown = until(
        () =>
          !!document.querySelector(canvasSelector + " .react-flow__pane") &&
          !!document.querySelector(canvasSelector + " .react-flow__node"),
        limit,
      );
      window.__measure.pending = Promise.all([started, shown]).then(([from, to]) => to - from);
    },
    /** Arm the click on a card. Resolves with ms from the click to the highlight and the Inspector title. */
    armSelect(id, title, limit = 10000) {
      const started = firstEvent("click");
      const shown = until(
        () =>
          !!nodeBox(id)?.classList.contains("selected") &&
          document.querySelector(".inspector h3")?.textContent === title,
        limit,
      );
      window.__measure.pending = Promise.all([started, shown]).then(([from, to]) => to - from);
    },
    /** Arm Enter in a field. Resolves with ms from the key to the new title on the card. */
    armTitle(id, title, limit = 10000) {
      const started = firstEvent("keydown", (event) => event.key === "Enter");
      const shown = until(
        () => nodeBox(id)?.querySelector(".bc-heading strong")?.textContent === title,
        limit,
      );
      window.__measure.pending = Promise.all([started, shown]).then(([from, to]) => ({
        from,
        to,
        ms: to - from,
      }));
    },
    pending: null,
  };
}
