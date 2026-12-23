// Development only. Serves the canvas harness from Vite on 127.0.0.1 and opens it in a
// headless Chromium that can reach nothing else.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
import { build, createServer, preview } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, "../../..");
const host = "127.0.0.1";

/** The development server: unminified, with React's development checks. */
export async function serveDev() {
  const server = await createServer({
    root: here,
    configFile: false,
    plugins: [react()],
    cacheDir: join(repo, "node_modules/.vite-canvas-dev"),
    logLevel: "warn",
    optimizeDeps: { entries: [join(here, "index.html")] },
    server: { host, port: 0, strictPort: false, hmr: false, fs: { allow: [repo] } },
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url || !new URL(url).hostname.startsWith(host)) {
    await server.close();
    throw new Error("The harness server did not bind to " + host);
  }
  return { url, close: () => server.close(), mode: "development server" };
}

/** A production build of the harness, for numbers that mean something. */
export async function serveProduction() {
  const outDir = join(repo, "dist/canvas-dev");
  await build({
    root: here,
    configFile: false,
    plugins: [react()],
    base: "./",
    logLevel: "warn",
    build: { outDir, emptyOutDir: true, target: "es2023", sourcemap: false },
  });
  const server = await preview({
    root: here,
    configFile: false,
    logLevel: "warn",
    build: { outDir },
    preview: { host, port: 0, strictPort: false },
  });
  const url = server.resolvedUrls?.local[0];
  if (!url || !new URL(url).hostname.startsWith(host)) {
    await new Promise((done) => server.httpServer.close(done));
    throw new Error("The harness server did not bind to " + host);
  }
  return {
    url,
    mode: "production build",
    close: () => new Promise((done) => server.httpServer.close(done)),
  };
}

function cacheRoots() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== "0")
    return [process.env.PLAYWRIGHT_BROWSERS_PATH];
  return [
    join(homedir(), ".cache/ms-playwright"),
    join(homedir(), "Library/Caches/ms-playwright"),
    join(process.env.LOCALAPPDATA ?? "", "ms-playwright"),
  ];
}

/**
 * The browser Playwright asks for, else the newest Chromium already on this machine.
 * It never downloads anything: a missing browser is reported, not installed.
 */
export function chromiumPath() {
  if (process.env.LEMON_CHROMIUM) return process.env.LEMON_CHROMIUM;
  const wanted = chromium.executablePath();
  if (wanted && existsSync(wanted)) return wanted;
  const inside = [
    "chrome-headless-shell-linux64/chrome-headless-shell",
    "chrome-headless-shell-mac-arm64/chrome-headless-shell",
    "chrome-headless-shell-mac-x64/chrome-headless-shell",
    "chrome-headless-shell-win64/chrome-headless-shell.exe",
  ];
  for (const root of cacheRoots()) {
    if (!existsSync(root)) continue;
    const shells = readdirSync(root)
      .filter((d) => d.startsWith("chromium_headless_shell-"))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const dir of shells)
      for (const rel of inside) if (existsSync(join(root, dir, rel))) return join(root, dir, rel);
  }
  throw new Error(
    "No Chromium is installed for Playwright (looked for " +
      wanted +
      "). Install it yourself with 'npx playwright install chromium', or set LEMON_CHROMIUM.",
  );
}

/** Opens one page. Any request that is not to the harness server is refused and reported. */
export async function openPage(url, { viewport = { width: 1280, height: 800 } } = {}) {
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport, colorScheme: "dark" });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(m.type() + ": " + m.text());
  });
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  const origin = new URL(url).origin;
  await page.route("**/*", (route) => {
    const target = route.request().url();
    if (target.startsWith(origin) || target.startsWith("data:") || target.startsWith("blob:"))
      return route.continue();
    problems.push("blocked request: " + target);
    return route.abort();
  });
  return { browser, page, problems, version: browser.version() };
}
