import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { availableParallelism } from "node:os";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist/ui", target: "chrome144", sourcemap: false },
  test: {
    include: ["{ui,shared,desktop}/**/*.test.{ts,tsx}", "sdk/test/**/*.test.ts"],
    environment: "node",
    // Each browser-like test worker creates an independent DOM and runs React work on its CPU.
    // Keep tests parallel while leaving capacity for the host builds and other checks on the machine.
    maxWorkers: Math.min(4, availableParallelism()),
  },
});
