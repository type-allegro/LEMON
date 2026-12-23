// Resolves the --vscode-* variables a VS Code webview receives, from an installed VS Code.
//
// Colors: the theme file and its include chain, then the defaults of VS Code's color registry
// (read from the workbench bundle and evaluated the way the registry does), then the colors that
// built-in extensions and LEMON's extension/package.json contribute. Fonts: the Linux defaults.
// Webviews get "--vscode-" + id with the first "." replaced by "-", value Color.toString().
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const THEMES = [
  { key: "dark", file: "2026-dark.json" },
  { key: "light", file: "2026-light.json" },
  { key: "hc", file: "hc_black.json" },
];

const KIND = { vs: "light", "vs-dark": "dark", "hc-black": "hcDark", "hc-light": "hcLight" };
export const BODY_CLASS = {
  light: "vscode-light",
  dark: "vscode-dark",
  hcDark: "vscode-high-contrast",
  hcLight: "vscode-high-contrast-light",
};

// Color, after vs/base/common/color.ts.
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
class Color {
  constructor(r, g, b, a = 1) {
    this.r = clamp(r, 0, 255) | 0;
    this.g = clamp(g, 0, 255) | 0;
    this.b = clamp(b, 0, 255) | 0;
    this.a = round(clamp(a, 0, 1), 3);
  }
  static fromHex(hex) {
    const h = hex.slice(1);
    const pair = (i) => parseInt(h.slice(i, i + 2), 16);
    const one = (i) => parseInt(h[i] + h[i], 16);
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h))
      return new Color(pair(0), pair(2), pair(4), h.length === 8 ? pair(6) / 255 : 1);
    if (/^[0-9a-f]{3}[0-9a-f]?$/i.test(h))
      return new Color(one(0), one(1), one(2), h.length === 4 ? one(3) / 255 : 1);
    return new Color(255, 0, 0);
  }
  get hsla() {
    const r = this.r / 255;
    const g = this.g / 255;
    const b = this.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    let s = 0;
    if (d > 0) {
      s = Math.min(l <= 0.5 ? d / (2 * l) : d / (2 - 2 * l), 1);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = Math.round(h * 60);
    }
    return { h: clamp(h, 0, 360) | 0, s: round(s, 3), l: round(l, 3), a: this.a };
  }
  static fromHsla(h, s, l, a) {
    h = clamp(h, 0, 360) | 0;
    s = round(clamp(s, 0, 1), 3);
    l = round(clamp(l, 0, 1), 3);
    const hue = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    let r = l;
    let g = l;
    let b = l;
    if (s !== 0) {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue(p, q, h / 360 + 1 / 3);
      g = hue(p, q, h / 360);
      b = hue(p, q, h / 360 - 1 / 3);
    }
    return new Color(Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), a);
  }
  lighten(f) {
    const c = this.hsla;
    return Color.fromHsla(c.h, c.s, c.l + c.l * f, c.a);
  }
  darken(f) {
    const c = this.hsla;
    return Color.fromHsla(c.h, c.s, c.l - c.l * f, c.a);
  }
  transparent(f) {
    return new Color(this.r, this.g, this.b, this.a * f);
  }
  mix(o, ratio = 0.5) {
    const t = clamp(ratio, 0, 1);
    const m = (x, y) => x + (y - x) * t;
    return new Color(m(this.r, o.r), m(this.g, o.g), m(this.b, o.b), m(this.a, o.a));
  }
  makeOpaque(bg) {
    if (this.a === 1 || bg.a !== 1) return this;
    const m = (x, y) => y - this.a * (y - x);
    return new Color(m(this.r, bg.r), m(this.g, bg.g), m(this.b, bg.b), 1);
  }
  luminance() {
    const c = (v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return round(0.2126 * c(this.r) + 0.7152 * c(this.g) + 0.0722 * c(this.b), 4);
  }
  toString() {
    const hex = (v) => v.toString(16).padStart(2, "0");
    if (this.a === 1) return `#${hex(this.r)}${hex(this.g)}${hex(this.b)}`;
    return `rgba(${this.r}, ${this.g}, ${this.b}, ${+this.a.toFixed(2)})`;
  }
}
Color.white = new Color(255, 255, 255);
Color.black = new Color(0, 0, 0);
Color.red = new Color(255, 0, 0);
Color.blue = new Color(0, 0, 255);
Color.green = new Color(0, 255, 0);
Color.cyan = new Color(0, 255, 255);
Color.lightgrey = new Color(211, 211, 211);
Color.transparent = new Color(0, 0, 0, 0);

/** End of the argument that starts at `i`: the next "," or ")" at depth 0, outside strings. */
function argumentEnd(src, i) {
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === "\\") i++;
    } else if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") {
      if (depth === 0) return i;
      depth--;
    } else if (ch === "," && depth === 0) return i;
  }
  throw new Error("unterminated argument");
}

/** The color registry of the workbench bundle: id -> defaults (ColorDefaults or a ColorValue). */
function readRegistry(app) {
  const src = readFileSync(join(app, "out/vs/workbench/workbench.desktop.main.js"), "utf8");
  const reg = /function ([\w$]+)\(s,o,e,t,i\)\{return [\w$]+\.registerColor\(s,o,e,t,i\)\}/.exec(
    src,
  );
  if (!reg) throw new Error("registerColor wrapper not found in the workbench bundle");
  const name = reg[1].replace(/\$/g, "\\$");
  const helpers = {};
  // Color transforms: function X(s,o){return{op:2,value:s,factor:o}} and friends.
  for (const m of src.matchAll(/function ([\w$]+)\(([^)]*)\)\{return\{op:\d+,[^{}]*\}\}/g))
    helpers[m[1]] = (0, eval)("(" + m[0] + ")");
  const colorClass = /([\w$]+)=class [\w$]+\{static fromHex\(/.exec(src);
  const rgbaClass = /([\w$]+)=class\{constructor\(o,e,t,i=1\)\{this\._rgbaBrand/.exec(src);
  if (!colorClass || !rgbaClass) throw new Error("Color classes not found in the workbench bundle");
  helpers[colorClass[1]] = new Proxy(
    function (rgba) {
      return rgba;
    },
    { get: (target, key) => Color[key] },
  );
  helpers[rgbaClass[1]] = function (r, g, b, a) {
    return new Color(r, g, b, a);
  };
  const vars = {};
  const specs = [];
  for (const m of src.matchAll(new RegExp("(?:([\\w$]+)=)?\\b" + name + '\\("([^"]+)",', "g"))) {
    const start = m.index + m[0].length;
    const end = argumentEnd(src, start);
    if (m[1]) vars[m[1]] = m[2];
    specs.push([m[2], src.slice(start, end)]);
  }
  const scope = new Proxy(
    {},
    {
      has: () => true,
      get(_, key) {
        if (key === Symbol.unscopables) return undefined;
        if (key in helpers) return helpers[key];
        if (key in vars) return vars[key];
        if (key === "undefined") return undefined;
        throw new ReferenceError(String(key));
      },
    },
  );
  const registry = new Map();
  for (const [id, spec] of specs) {
    try {
      registry.set(id, new Function("scope", `with (scope) { return (${spec}); }`)(scope));
    } catch {
      // A default that reads something other than colors and transforms; VS Code would know it.
    }
  }
  return registry;
}

function parseValue(value) {
  if (typeof value !== "string") return null;
  return value.startsWith("#") ? Color.fromHex(value) : value;
}

/** Colors contributed through package.json: built-in extensions and LEMON's own. */
function addContributed(registry, packageFile) {
  const pkg = JSON.parse(readFileSync(packageFile, "utf8"));
  for (const c of pkg.contributes?.colors ?? []) {
    const d = c.defaults ?? {};
    registry.set(c.id, {
      light: parseValue(d.light),
      dark: parseValue(d.dark),
      hcDark: parseValue(d.highContrast),
      hcLight: parseValue(d.highContrastLight ?? d.light),
    });
  }
}

function loadTheme(file) {
  const json = JSON.parse(readFileSync(file, "utf8"));
  const base = json.include ? loadTheme(resolve(dirname(file), json.include)) : {};
  return { ...base, ...json.colors };
}

function resolveTheme(registry, kind, colors) {
  const theme = new Map();
  for (const [id, value] of Object.entries(colors))
    if (typeof value === "string" && value.startsWith("#")) theme.set(id, Color.fromHex(value));
  const cache = new Map();
  const busy = new Set();
  const getColor = (id) => {
    if (theme.has(id)) return theme.get(id);
    if (cache.has(id)) return cache.get(id);
    if (busy.has(id) || !registry.has(id)) return undefined;
    busy.add(id);
    let d = registry.get(id);
    const perTheme =
      d && typeof d === "object" && !(d instanceof Color) && !("op" in d) && kind in d;
    if (perTheme) d = d[kind];
    const color = value(d);
    busy.delete(id);
    cache.set(id, color);
    return color;
  };
  const value = (v) => {
    if (v === null || v === undefined) return undefined;
    if (typeof v === "string") return v.startsWith("#") ? Color.fromHex(v) : getColor(v);
    if (v instanceof Color) return v;
    return transform(v);
  };
  const transform = (s) => {
    switch (s.op) {
      case 0:
        return value(s.value)?.darken(s.factor);
      case 1:
        return value(s.value)?.lighten(s.factor);
      case 2:
        return value(s.value)?.transparent(s.factor);
      case 8: {
        const c = value(s.value);
        return c && new Color(c.r, c.g, c.b, s.opacity);
      }
      case 7:
        return (value(s.color) ?? Color.transparent).mix(
          value(s.with) ?? Color.transparent,
          s.ratio,
        );
      case 3: {
        const bg = value(s.background);
        return bg ? value(s.value)?.makeOpaque(bg) : value(s.value);
      }
      case 4:
        for (const x of s.values) {
          const c = value(x);
          if (c) return c;
        }
        return undefined;
      case 6:
        return value(theme.has(s.if) ? s.then : s.else);
      case 5: {
        const c = value(s.value);
        if (!c) return undefined;
        const bg = value(s.background);
        if (!bg) return c.transparent(s.factor * s.transparency);
        const lc = c.luminance();
        const lb = bg.luminance();
        const f = s.factor || 0.5;
        if (lc < lb) {
          const lighter = lc > lb ? c : c.lighten((f * (lb - lc)) / lb);
          return lighter.transparent(s.transparency);
        }
        const darker = lc < lb ? c : c.darken((f * (lc - lb)) / lc);
        return darker.transparent(s.transparency);
      }
      default:
        return undefined;
    }
  };
  const vars = {};
  for (const id of [...new Set([...registry.keys(), ...theme.keys()])]) {
    const c = getColor(id);
    if (c) vars["--vscode-" + id.replace(".", "-")] = c.toString();
  }
  return vars;
}

/** Linux font variables of a webview with default settings. */
const FONTS = {
  "--vscode-font-family": 'system-ui, "Ubuntu", "Droid Sans", sans-serif',
  "--vscode-font-weight": "normal",
  "--vscode-font-size": "13px",
  "--vscode-editor-font-family": '"Droid Sans Mono", "monospace", monospace',
  "--vscode-editor-font-weight": "normal",
  "--vscode-editor-font-size": "14px",
};

export function findVSCode() {
  const candidates = [
    process.env.LEMON_VSCODE_APP,
    "/usr/share/code/resources/app",
    "/opt/visual-studio-code/resources/app",
    "/snap/code/current/usr/share/code/resources/app",
  ].filter(Boolean);
  const app = candidates.find((p) => existsSync(join(p, "extensions/theme-defaults/themes")));
  if (!app) throw new Error("No VS Code found. Set LEMON_VSCODE_APP to its resources/app folder.");
  return app;
}

/** { key, name, kind, bodyClass, vars } for dark, light and high contrast. */
export function resolveThemes(app, lemonPackage) {
  const registry = readRegistry(app);
  for (const dir of readdirSync(join(app, "extensions"))) {
    const pkg = join(app, "extensions", dir, "package.json");
    if (existsSync(pkg)) addContributed(registry, pkg);
  }
  addContributed(registry, lemonPackage);
  const defaults = join(app, "extensions/theme-defaults");
  const contributed = JSON.parse(readFileSync(join(defaults, "package.json"), "utf8")).contributes
    .themes;
  const version = JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version;
  return THEMES.map(({ key, file }) => {
    const entry = contributed.find((t) => t.path === "./themes/" + file);
    const kind = KIND[entry.uiTheme];
    const path = join(defaults, "themes", file);
    const name = JSON.parse(readFileSync(path, "utf8")).name;
    const vars = { ...FONTS, ...resolveTheme(registry, kind, loadTheme(path)) };
    return { key, file, name, kind, bodyClass: BODY_CLASS[kind], vars, version };
  });
}
