// node docs/design/app/screens/check.mjs [mode:view,…]   contrast measured on the rendered pixels, small type, text outside its box, covered, cut or overlapping text
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../../package.json", import.meta.url));
const { chromium } = require("playwright");
const MORE = ["lost", "stopped", "ended", "cleared", "trust", "versions", "settings", "settings&page=agents", "settings&page=rules", "settings&page=data", "settings&page=about", "closing", "deny", "always", "question", "several", "text", "cursor", "terminal", "long", "small&narrow=1", "ended&narrow=1", "settings&narrow=1", "settings&page=agents&narrow=1"];
const ALL = ["run", "ask", "pick", "plan", "apply", "grow", "open", "far", "free", "start", "done", "small", "at&m=850", "projects", ...MORE].map((v) => "lite:" + v).concat(["events", "work", "names", "checks", "nogit", "empty", "reading", "branch", ...MORE].map((v) => "pro:" + v), "pro:ask", "pro:small", "pro:first", "pro:calm", "pro:pmenu", "pro:task", ...["mode", "mode&pick=pro", "mode&pick=pro&theme=light", "agents", "agents&pick=pro", "agents&state=mixed", "agents&pick=pro&state=mixed", "agents&state=files"].map((v) => "setup:" + v));
const views = process.argv[2] ? process.argv[2].split(",") : ALL;
const OVER = { task: ".dlg", pmenu: ".menu", settings: ".dlg", closing: ".dlg", nogit: ".dlg", projects: ".menu", always: ".menu", branch: ".menu" }; // a window or menu on top: only what is in it is measured
const b = await chromium.launch();
const lab = await (await b.newContext()).newPage();
let n = 0, seen = 0; const cuts = new Set(); const low = { text: 99, icon: 99, quiet: 99 }, small = {};
const say = (...a) => { n++; console.log(...a); };
for (const lang of ["ko", "en"]) for (const theme of ["dark", "light"]) for (const both of views) {
  const [mode, view] = both.split(":"), top0 = OVER[view.split("&")[0]];
  const [w, h] = mode === "setup" ? [1120, 700] : /small|narrow/.test(view) ? [480, 900] : [1440, 900];
  const c = await b.newContext({ viewport: { width: w, height: h } });
  const p = await c.newPage();
  p.on("pageerror", (e) => say("ERROR", view, e.message));
  await p.goto(new URL("index.html?mode=" + mode + "&view=" + view + "&lang=" + lang + (mode === "setup" && theme === "light" ? "" : "&theme=" + theme), import.meta.url).href);
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(80);
  const at = both + "/" + lang + "/" + theme;
  const marks = await p.evaluate(({ over, veil }) => {
    for (const s of document.querySelectorAll("svg, .ptr, .ahead")) s.style.pointerEvents = "none";
    const out = [], alpha = (e) => { let a = 1; for (; e && e.nodeType === 1; e = e.parentElement) a *= +getComputedStyle(e).opacity; return a; };
    const rgba = (s) => { const m = s.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] === undefined ? 1 : m[3]]; };
    const top = (e, x, y) => { const t = document.elementFromPoint(x, y); return !t || t === e || e.contains(t) || t.contains(e); };
    // The part of the window in which a text can be seen: a list that scrolls shows only some of its rows.
    const seenIn = (e) => { const v = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 }; for (; e && e !== document.body; e = e.parentElement) { const s = getComputedStyle(e); if (s.overflowX === "visible" || s.display === "inline") continue; const b = e.getBoundingClientRect(); v.left = Math.max(v.left, b.left); v.top = Math.max(v.top, b.top); v.right = Math.min(v.right, b.right); v.bottom = Math.min(v.bottom, b.bottom); } return v; };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t; (t = walk.nextNode());) {
      const e = t.parentElement;
      if (!t.data.trim() || /^(SCRIPT|STYLE)$/.test(e.tagName)) continue;
      if (veil && !e.closest(over)) continue;
      if (e.closest(".mwin") || (document.querySelector(".coach") && !e.closest(".coach"))) continue; // a picture of the window, and what lies under a hint
      const r = document.createRange(); r.selectNodeContents(t);
      const cs = getComputedStyle(e);
      const box = e.closest(".s-name,.s-th > span,.s-tr > *,.s-dock header,.lock,.s-h h1,.s-row,.pl li,.s-files > div,.s-note,.s-box footer,.s-box,.coach,.step,.more2,.why2,.far,.two li,.say,.nx,.from,.quest,.side,.plan h2,.btn,.seg > span,.tog,.tabs > span,.fn,.clip,.r,.box,.track > .h,.tree li,.menu p,.pal p,.tbl td,.tbl th,.rq,.cmd,.cmp > div > *,.pick2 > div,.agents p,.held,.obj,.grp li,.sheet .ln,.diffs .ln,.mini,.pkg,.sheet,.node,.dlg,.pal,.find,.ph,.status,.title,.pane,.time") || document.body;
      const k = box.getBoundingClientRect(), v = seenIn(e), may = cs.webkitLineClamp !== "none" || cs.textOverflow === "ellipsis" || e.closest(".tree ul,.evs,.talk,.text,.tracks");
      for (const q of r.getClientRects()) if (q.width > 1 && q.height > 1) {
        // what an ellipsis cut away is not on the screen
        const cut = Math.min(q.right, k.right, v.right), y = (q.top + q.bottom) / 2;
        if (cut - q.left < 4 || y < v.top || y > v.bottom) { if (!may) out.push({ kind: "away", s: t.data.trim().slice(0, 40), x: 0, y: 0, w: 1, h: 1, c: [0, 0, 0, 1], a: 1, quiet: true, box: box.className || box.tagName }); continue; }
        out.push({ kind: "text", s: t.data.trim().slice(0, 40), x: q.x, y: q.y, w: Math.max(1, cut - q.x), h: q.height, size: parseFloat(cs.fontSize), c: rgba(cs.color), a: alpha(e), quiet: !!e.closest(".dim,.gone,.ghost,.late"), roads: 0,
          over: cs.textOverflow === "ellipsis" || e.closest(".sheet .ln") || may ? 0 : Math.max(k.left - q.left, q.right - k.right, k.top - q.top, q.bottom - k.bottom), box: box.className || box.tagName, hid: !e.closest(".headline") && !(top(e, q.left + 2, y) && top(e, (q.left + cut) / 2, y) && top(e, cut - 2, y)) });
      }
    }
    for (const e of document.querySelectorAll("svg")) { const q = e.getBoundingClientRect(); if (q.width < 5 || q.width > 20 || e.matches(".mark,.ptr,.mwin *") || (document.querySelector(".coach") && !e.closest(".coach")) || (veil && !e.closest(over))) continue;
      if (e.getAttribute("stroke") === "currentColor") out.push({ kind: "icon", s: (e.parentElement.textContent.trim().slice(0, 24) || e.parentElement.className), x: q.x, y: q.y, w: q.width, h: q.height, c: rgba(getComputedStyle(e).color), a: alpha(e), quiet: !!e.closest(".dim,.gone,.ghost,.late") }); }
    return out;
  }, { over: top0 || "body", veil: !!top0 });
  await p.addStyleTag({ content: "*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-decoration:none!important} img{visibility:hidden!important}" });
  const png = (await p.screenshot()).toString("base64");
  await lab.setContent("<canvas></canvas>");
  const res = await lab.evaluate(async ({ png, marks }) => {
    const im = new Image(); im.src = "data:image/png;base64," + png; await im.decode();
    const cv = document.querySelector("canvas"); cv.width = im.width; cv.height = im.height;
    const g = cv.getContext("2d"); g.drawImage(im, 0, 0);
    const lum = (c) => { const f = c.map((v) => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
    return marks.map((m) => {
      const x = Math.max(0, Math.floor(m.x)), y = Math.max(0, Math.floor(m.y)), w = Math.max(1, Math.min(im.width - x, Math.ceil(m.w))), h = Math.max(1, Math.min(im.height - y, Math.ceil(m.h)));
      const d = g.getImageData(x, y, w, h).data, all = [], al = m.c[3] * m.a;
      for (let i = 0; i < d.length; i += 4) { const bg = [d[i], d[i + 1], d[i + 2]], fg = m.c.slice(0, 3).map((v, k) => v * al + bg[k] * (1 - al)); const p = lum(bg), q = lum(fg); all.push((Math.max(p, q) + .05) / (Math.min(p, q) + .05)); }
      all.sort((p, q) => p - q);
      return all[Math.floor(all.length * .08)];
    });
  }, { png, marks });
  const texts = [];
  marks.forEach((m, i) => {
    if (m.kind === "away") return say("AWAY", at, JSON.stringify(m.s), m.box);
    seen++;
    const need = m.quiet ? 0 : m.kind === "icon" ? 3 : 4.5, cls = m.quiet ? "quiet" : m.kind;
    if (!m.hid) low[cls] = Math.min(low[cls], res[i]);
    if (res[i] < need && !m.hid) say("CONTRAST", at, res[i].toFixed(2), "<", need, m.kind, JSON.stringify(m.s));
    if (m.kind === "text") {
      small[m.size] = (small[m.size] || 0) + 1;
      if (m.size < 11) say("SMALL", at, m.size, JSON.stringify(m.s), m.box);
      if (m.over > .8) say("OUTSIDE", at, m.over.toFixed(1), JSON.stringify(m.s), m.box);
      if (m.hid && !top0) say("COVERED", at, JSON.stringify(m.s), m.box);
      if (m.x < -1 || m.y < -1 || m.x + m.w > w + 1 || m.y + m.h > h + 1) say("OFFSCREEN", at, JSON.stringify(m.s), m.box);
      if (!m.hid) texts.push(m);
    }
  });
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const p1 = texts[i], q1 = texts[j], ox = Math.min(p1.x + p1.w, q1.x + q1.w) - Math.max(p1.x, q1.x), oy = Math.min(p1.y + p1.h, q1.y + q1.h) - Math.max(p1.y, q1.y);
    if (ox > 1 && oy > 5 && p1.s !== q1.s) say("OVERLAP", at, JSON.stringify(p1.s), JSON.stringify(q1.s));
  }
  const clip = await p.evaluate(({ over, veil }) => [...document.querySelectorAll(".app *")].filter((e) => (!veil || e.closest(over)) && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).overflowX !== "visible" && getComputedStyle(e).display !== "inline").map((e) => [getComputedStyle(e).textOverflow === "ellipsis", (e.className || e.tagName) + ": " + e.textContent.trim().slice(0, 40)]), { over: top0 || "body", veil: !!top0 });
  for (const [dots, s] of clip) if (!dots) say("CUT", at, s); else if (!/long/.test(view)) cuts.add(both + " " + lang + " " + s);
  await c.close();
}
await b.close();
console.log(seen + " texts and icons measured in " + views.length * 4 + " screens, " + n + " findings");
console.log("lowest contrast: text " + low.text.toFixed(2) + ", icons " + low.icon.toFixed(2) + ", dimmed on purpose " + low.quiet.toFixed(2));
console.log("type sizes: " + Object.keys(small).sort((a, z) => a - z).map((s) => s + "px×" + small[s]).join(" "));
console.log("cut with an ellipsis, without the screens that show it: " + cuts.size);
for (const s of [...cuts].sort()) console.log("  " + s);
