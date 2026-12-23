import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * What every webview build also produces (docs/extension.md sections 6.13 and 24.1): the language
 * files of scripts/build-l10n.mjs, and the codicon font of @vscode/codicons in media/codicons/,
 * which every contract 2 webview links (CSP `font-src <cspSource>`).
 */
function lemonAssets(): Plugin {
  return {
    name: "lemon-assets",
    buildStart() {
      execFileSync(process.execPath, [here("../../scripts/build-l10n.mjs")], { stdio: "inherit" });
      const from = here("../../node_modules/@vscode/codicons/dist");
      const to = here("../media/codicons");
      mkdirSync(to, { recursive: true });
      for (const name of ["codicon.css", "codicon.ttf"]) {
        copyFileSync(`${from}/${name}`, `${to}/${name}`);
      }
    },
  };
}

// One bundle for every LEMON webview (docs/extension.md section 23.1): media/webview.js and webview.css.
export default defineConfig({
  plugins: [react(), lemonAssets()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: here("../media"),
    emptyOutDir: false,
    target: "es2022",
    sourcemap: false,
    lib: {
      entry: here("./index.tsx"),
      formats: ["iife"],
      name: "LemonWebview",
      fileName: () => "webview.js",
      cssFileName: "webview",
    },
  },
});
