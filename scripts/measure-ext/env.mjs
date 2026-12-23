// Shared helpers of scripts/measure-ext.mjs and of the kill runners (docs/extension.md section 25).
// Everything a measurement or a kill check creates lives under <repository>/target/lemon-measure, so
// a temporary file never leaves the worktree; the sandbox home folders of tests/ext/support are the
// one exception (they must lie outside the real home folder, and are removed when the process ends).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { cpus, arch, platform, release, totalmem, userInfo, version as osVersion } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const exe = process.platform === "win32" ? ".exe" : "";
export const releaseHost = join(repo, "target", "release", "lemon-host" + exe);
export const tempBase = join(repo, "target", "lemon-measure");
/** The home folder of this machine's user; only cargo and rustup are looked for there. */
export const realHome = userInfo().homedir;

/** Makes `scratch()` of tests/host.mjs create its folders inside the worktree. */
export function useWorktreeTemp() {
  mkdirSync(tempBase, { recursive: true });
  process.env.LEMON_TEST_TEMP ||= tempBase;
  return tempBase;
}

/** The environment cargo needs once HOME points at a sandbox. */
export function cargoEnvironment() {
  const env = {
    ...process.env,
    CARGO_HOME: process.env.CARGO_HOME ?? join(realHome, ".cargo"),
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(realHome, ".rustup"),
  };
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = join(realHome, ".cargo", "bin") + delimiter + (env[key] ?? "");
  return env;
}

/** `cargo build --release --locked -p lemon-host`: quick when the build is up to date. */
export function buildRelease() {
  const built = spawnSync("cargo", ["build", "--release", "--locked", "-p", "lemon-host"], {
    cwd: repo,
    env: cargoEnvironment(),
    stdio: "inherit",
  });
  if (built.status !== 0) throw new Error("cargo build --release -p lemon-host failed");
  if (!existsSync(releaseHost)) throw new Error(`No release host at ${releaseHost}`);
  return releaseHost;
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Calls `probe` until it returns something other than undefined, null or false. */
export async function waitFor(
  probe,
  { timeout = 20_000, interval = 50, label = "a condition" } = {},
) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > end) throw new Error(`Timed out after ${timeout} ms waiting for ${label}`);
    await sleep(interval);
  }
}

/** Nearest-rank percentile of numbers: the smallest value with at least p percent at or below it. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

const round = (n) => Math.round(n * 100) / 100;
export function summary(values) {
  if (values.length === 0) return { n: 0 };
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    n: values.length,
    min: round(Math.min(...values)),
    p50: round(percentile(values, 50)),
    p95: round(percentile(values, 95)),
    max: round(Math.max(...values)),
    mean: round(sum / values.length),
  };
}
export { round };

function cpuModel() {
  const first = cpus()[0];
  return first ? first.model.trim() : "unknown";
}

/** The machine, the OS, the tools and the build the numbers were measured on. */
export function machine(vscodePath, cliPath) {
  const git = (...args) => {
    try {
      return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  };
  let vscode = null;
  if (vscodePath) {
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const out = execFileSync(cliPath ?? vscodePath, ["--version"], {
        encoding: "utf8",
        env,
        timeout: 20_000,
        shell: process.platform === "win32",
      });
      vscode = out.split("\n")[0]?.trim() || null;
    } catch {
      vscode = null;
    }
  }
  const host = existsSync(releaseHost) ? statSync(releaseHost) : null;
  return {
    cpu: cpuModel(),
    cores: cpus().length,
    memoryGiB: Math.round((totalmem() / 2 ** 30) * 10) / 10,
    os: platform(),
    osRelease: release(),
    osVersion: osVersion(),
    arch: arch(),
    node: process.version,
    vscode,
    vscodeBinary: vscodePath ?? null,
    buildProfile: "release",
    hostBinary: host ? { path: "target/release/lemon-host" + exe, bytes: host.size } : null,
    head: git("rev-parse", "HEAD"),
    extensionVersion: JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8"))
      .version,
  };
}
