#!/usr/bin/env node
// Builds the platform VSIX of the LEMON extension (docs/extension.md section 24.1).
//   node scripts/package-extension.mjs [--target <t>] [--check]
// --target defaults to this machine. Only the native target can be built here. The last lines are
// "VSIX <path>" and "sha256 <hex>". Every build also writes .lemon-dev/beta/vsix.json (section 24.1).
// --check installs the VSIX into a temporary extensions folder of the installed VS Code and lists it
// (LEMON_VSCODE_CLI, else `code` on PATH, else the code.cmd of the per-user install on Windows).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { readmeBases } from "./check-listing.mjs";
import { readmeForVsce } from "./packed-readme.mjs";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const native = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
const target = arg("--target") ?? native;
const known = [
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
];
if (!known.includes(target)) fail("Unknown target " + target + ". Use one of: " + known.join(", "));
if (target !== native)
  fail("Target " + target + " must be built on that system. This machine is " + native + ".");

const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");

function fail(message) {
  console.error("package-extension: " + message);
  process.exit(1);
}
function run(command, cwd = ".") {
  console.log("\n== " + command);
  const r = spawnSync(command, { shell: true, stdio: "inherit", env, cwd });
  if (r.status !== 0) fail(command + " exited " + r.status);
}

/**
 * The command that runs the installed VS Code from a shell: LEMON_VSCODE_CLI, else `code` when it
 * is on PATH, else on Windows the code.cmd of the per-user install.
 */
function codeCommand() {
  if (process.env.LEMON_VSCODE_CLI) return `"${process.env.LEMON_VSCODE_CLI}"`;
  const probe = process.platform === "win32" ? "where code.cmd" : "command -v code";
  if (spawnSync(probe, { shell: true, stdio: "ignore", env }).status === 0) return "code";
  const local = process.env.LOCALAPPDATA;
  if (process.platform === "win32" && local) {
    const cmd = join(local, "Programs", "Microsoft VS Code", "bin", "code.cmd");
    if (existsSync(cmd)) return `"${cmd}"`;
  }
  return "code";
}

const exe = process.platform === "win32" ? ".exe" : "";
const manifest = JSON.parse(readFileSync("extension/package.json", "utf8"));
run("cargo build --release --locked -p lemon-host");
rmSync("extension/bin", { recursive: true, force: true });
mkdirSync(join("extension", "bin", target), { recursive: true });
const bin = join("extension", "bin", target, "lemon-host" + exe);
copyFileSync(join(process.env.CARGO_TARGET_DIR ?? "target", "release", "lemon-host" + exe), bin);
if (!exe) chmodSync(bin, 0o755);
// The four l10n files and the merged webview catalogs are build products (section 24.1).
run("node scripts/build-l10n.mjs");
run("npx tsc -p extension/tsconfig.build.json");
run("npx vite build --config extension/webview/vite.config.ts");
run("node scripts/notices.mjs --extension extension/THIRD-PARTY-NOTICES.txt");
mkdirSync("out", { recursive: true });
const vsix = join("out", "lemon-vscode-" + manifest.version + "-" + target + ".vsix");
rmSync(vsix, { force: true });
// The person's repository URL (section 24.2) lets vsce rewrite the README's relative image links to
// it. Until it is set, the VSIX carries a README without those pictures: nothing could show them.
if (manifest.repository && !readmeBases(manifest))
  fail("The repository of extension/package.json is not an https URL of GitHub or GitLab.");
const readme = readmeForVsce("extension", manifest);
process.on("exit", readme.done);
run(
  "npx vsce package --target " +
    target +
    " --no-dependencies" +
    (!manifest.license || manifest.license === "UNLICENSED" ? " --skip-license" : "") +
    " " +
    readme.args.join(" ") +
    " --out " +
    JSON.stringify(join("..", vsix)),
  "extension",
);
const sha = createHash("sha256").update(readFileSync(vsix)).digest("hex");
{
  // Section 24.1: { commit, files: [{ path, sha256, ... }] }; each entry also names its target, size
  // and version. A build of another target at the same commit keeps its entry.
  const file = join(".lemon-dev", "beta", "vsix.json");
  const head = spawnSync("git rev-parse HEAD", {
    shell: true,
    encoding: "utf8",
    env,
  }).stdout.trim();
  let files = [];
  try {
    const old = JSON.parse(readFileSync(file, "utf8"));
    if (old.commit === head) files = old.files.filter((f) => f.path !== vsix.replaceAll("\\", "/"));
  } catch {
    // No record yet.
  }
  files.push({
    path: vsix.replaceAll("\\", "/"),
    sha256: sha,
    target,
    size: statSync(vsix).size,
    version: manifest.version,
  });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ commit: head, files }, null, 2) + "\n");
}
if (readme.note) console.log("\n" + readme.note);
console.log("\nVSIX " + vsix + "\nsha256 " + sha);

if (process.argv.includes("--check")) {
  const code = codeCommand();
  const dir = mkdtempSync(join(tmpdir(), "lemon-vsix-"));
  try {
    run(
      code +
        " --extensions-dir " +
        JSON.stringify(dir) +
        " --install-extension " +
        JSON.stringify(vsix) +
        " --force",
    );
    const list = spawnSync(
      code + " --extensions-dir " + JSON.stringify(dir) + " --list-extensions --show-versions",
      {
        shell: true,
        encoding: "utf8",
        env,
      },
    );
    const line = (list.stdout ?? "")
      .split("\n")
      .find((l) => l.startsWith(manifest.publisher + "." + manifest.name + "@"));
    if (!line)
      fail(
        "the installed VS Code does not list the extension: " +
          (list.stdout ?? "") +
          (list.stderr ?? ""),
      );
    console.log("installed: " + line.trim());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
