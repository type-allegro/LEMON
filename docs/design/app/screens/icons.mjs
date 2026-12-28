// node docs/design/app/screens/icons.mjs : writes icons.js from the Lucide package of this repository (ISC License).
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../../../../", import.meta.url);
const dir = new URL("node_modules/lucide-react/dist/esm/icons/", root);
const version = JSON.parse(readFileSync(new URL("node_modules/lucide-react/package.json", root), "utf8")).version;
const names = { menu: "menu", search: "search", branch: "git-branch", pleft: "panel-left", pbottom: "panel-bottom", pright: "panel-right", gear: "settings", min: "minus", max: "square", x: "x", plus: "plus", down: "chevron-down", right: "chevron-right", up: "chevron-up", folder: "folder", file: "file", code: "file-code", play: "play", pause: "pause", back: "skip-back", next: "skip-forward", fit: "maximize", undo: "undo-2", check: "check", globe: "globe", filter: "list-filter", more: "ellipsis", open: "external-link", lock: "lock", merge: "git-merge", map: "map", diff: "file-diff", ledger: "scale", activity: "activity", flask: "flask-conical", reach: "radar", hand: "hand", arrow: "mouse-pointer-2", split: "columns-2", terminal: "terminal", pack: "package", clock: "clock", copy: "copy", tune: "sliders-horizontal", history: "history", warn: "triangle-alert", enter: "corner-down-left", eye: "eye", pencil: "pencil", gauge: "gauge", laptop: "laptop", swap: "arrow-left-right", into: "arrow-right", target: "crosshair", ask: "circle-question-mark", stop: "square", send: "arrow-up", grip: "grip-vertical", radio: "circle", radioon: "circle-dot", key: "keyboard", branch2: "git-pull-request", refresh: "refresh-cw", plug: "plug", disk: "hard-drive", info: "info" };
const out = {};
for (const [k, n] of Object.entries(names)) {
  let src = readFileSync(new URL(n + ".mjs", dir), "utf8");
  const other = src.match(/from\s*['"]\.\/([\w-]+)\.(?:mjs|js)['"]/);
  if (other && !/\[\s*\[/.test(src)) src = readFileSync(new URL(other[1] + ".mjs", dir), "utf8");
  const start = src.search(/\[\s*\[/);
  if (start < 0) throw new Error("no node in " + n);
  let d = 0, e = start;
  for (; e < src.length; e++) { if (src[e] === "[") d++; if (src[e] === "]" && --d === 0) break; }
  const node = Function("return " + src.slice(start, e + 1))();
  out[k] = node.map(([t, a]) => { const { key, ...r } = a; return "<" + t + Object.entries(r).map(([x, y]) => " " + x + '="' + y + '"').join("") + "/>"; }).join("");
}
writeFileSync(new URL("icons.js", import.meta.url), "// Lucide " + version + ", ISC License. https://lucide.dev\nwindow.ICONS = " + JSON.stringify(out, null, 1) + ";\n");
console.log(Object.keys(out).length + " icons, Lucide " + version);
