// The release VSIX of this machine, built by scripts/package-extension.mjs (cargo build --release,
// tsc, vite, vsce package). It is built before the sandbox of tests/ext/support is in place.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./env.mjs";

/** Builds the release VSIX unless `vsix` names one; returns its path. */
export function releaseVsix({ vsix, env }) {
  if (vsix) return vsix;
  const built = spawnSync(process.execPath, [join(repo, "scripts", "package-extension.mjs")], {
    cwd: repo,
    env,
    stdio: "inherit",
  });
  if (built.status !== 0) throw new Error("scripts/package-extension.mjs failed");
  const version = JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8")).version;
  const target = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
  const path = join(repo, "out", `lemon-vscode-${version}-${target}.vsix`);
  if (!existsSync(path)) throw new Error(`The VSIX ${path} was not built`);
  return path;
}
