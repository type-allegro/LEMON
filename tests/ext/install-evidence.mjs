#!/usr/bin/env node
// The installation and listing evidence of docs/extension.md section 0, from the release VSIX of
// out/ (node scripts/package-extension.mjs builds it; nothing is built, published or sent here):
//
//   node tests/ext/install-evidence.mjs --out <folder> [--only=linux,macos,listing] [--vsix <file>]
//
//   <folder>/B25/linux-install.md  installed into a temporary profile, opened, uninstalled, with frames
//   <folder>/B11/first-run.png     the window of that first run, with LEMON's side bar open
//   <folder>/B25/macos.md          what this machine proves for macOS, and what waits for a Mac
//   <folder>/B26/listing.md        the vsce and check-listing output, the listing's parts, Open VSX
//
//   --out    default .lemon-dev/beta/evidence
//   --only   write only these files
//   --vsix   another VSIX than the one of this machine's target in out/
//
// Exit 0 when every check of every file holds. It needs an installed VS Code, xvfb-run, xdotool and
// ImageMagick; its folders are temporary, and it ends only processes it started.
import { join, relative, resolve } from "node:path";
import { onOwnDisplay, options, releaseVsix, repo } from "./install-evidence/editor.mjs";

const PARTS = ["linux", "macos", "listing"];
const { value } = options(process.argv.slice(2));
const parts = (value("only") ?? PARTS.join(",")).split(",").map((p) => p.trim());
const unknown = parts.filter((p) => !PARTS.includes(p));
if (unknown.length > 0) {
  console.error("Unknown part " + unknown.join(", ") + ". Parts: " + PARTS.join(", ") + ".");
  process.exit(2);
}
if (process.platform !== "linux") {
  console.error("This command makes the evidence of the Linux laptop. Run it on Linux.");
  process.exit(2);
}
await onOwnDisplay("LEMON_INSTALL_XVFB");

const out = resolve(value("out") ?? join(repo, ".lemon-dev", "beta", "evidence"));
const log = (line) => console.log("   " + line);
let failed = 0;
try {
  const vsix = releaseVsix(value("vsix"));
  console.log("VSIX " + vsix.name + " " + vsix.sha + " of " + (vsix.built ?? "an unknown commit"));
  for (const part of parts) {
    console.log("\n== " + part);
    const started = Date.now();
    try {
      const make = {
        linux: async () => (await import("./install-evidence/linux.mjs")).linuxInstall,
        macos: async () => (await import("./install-evidence/macos.mjs")).macosState,
        listing: async () => (await import("./install-evidence/listing.mjs")).listing,
      }[part];
      const result = await (await make())({ vsix, out, log });
      for (const file of result.files) console.log("   wrote " + relative(repo, join(out, file)));
      if (!result.ok) failed += 1;
      console.log(
        "== " +
          part +
          ": " +
          (result.ok ? "passed" : "FAILED") +
          " in " +
          Math.round((Date.now() - started) / 1000) +
          " s",
      );
    } catch (error) {
      failed += 1;
      console.log("== " + part + ": FAILED: " + (error?.stack ?? error));
    }
  }
} catch (error) {
  failed += 1;
  console.error(error instanceof Error ? error.message : String(error));
}
console.log(
  failed === 0 ? "Install evidence passed." : "Install evidence: " + failed + " failure(s).",
);
process.exit(failed === 0 ? 0 : 1);
