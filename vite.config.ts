import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { availableParallelism } from "node:os";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist/ui", target: "es2023", sourcemap: false },
  test: {
    include: [
      "ui/**/*.test.{ts,tsx}",
      "desktop/**/*.test.ts",
      "extension/**/*.test.{ts,tsx}",
      "sdk/test/**/*.test.ts",
    ],
    // extension/test/suite holds the suites that run inside VS Code (tests/ext/vscode.mjs).
    exclude: ["**/node_modules/**", "extension/out/**", "extension/test/**"],
    environment: "node",
    // Each browser-like test worker creates an independent DOM and runs React work on its CPU.
    // Keep tests parallel while leaving capacity for the host builds and other checks on the machine.
    maxWorkers: Math.min(4, availableParallelism()),
    // The extension imports "vscode", which exists only inside VS Code (docs/extension.md section 27.1).
    alias: { vscode: fileURLToPath(new URL("./extension/test/vscode.ts", import.meta.url)) },
  },
});
