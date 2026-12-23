#!/usr/bin/env node
// Measures every number of docs/extension.md section 25 on a release build and writes B24/measure.json,
// and N4 (the speed of the map's index) alone as B11/flow-speed.json.
//
//   node scripts/measure-ext.mjs [--check] [--out <file>] [--only=N1,N4,...] [--vsix <file>]
//
//   --out    where the JSON goes (default .lemon-dev/beta/evidence/B24/measure.json); flow-speed.json goes
//            beside it, or into the folder B11 next to it when its own folder is B24
//   --check  exit 1 when a target is missed (or a number could not be measured), naming it
//   --only   measure only these numbers (N1 to N6); the others are left out of the file
//   --vsix   use this release VSIX for N2 instead of building one with scripts/package-extension.mjs
//
// N1 hook cost, N2 activation, N3 event to screen, N4 flow refresh, N5 VS Code killed, N6 host killed.
// N7 and N8 are real-session evidence the coordinator records: this script lists them as
// "recorded separately" with the evidence path and never fills them in.
// N2, N3 and N5 start VS Code windows (on Linux under xvfb-run); every app and host started has
// LEMON_EXTERNAL_PROVIDERS=off, HOME and the config folders are temporary, and nothing is downloaded.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name) => {
  const eq = argv.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const ALL = ["N1", "N2", "N3", "N4", "N5", "N6"];
const only = value("--only")
  ?.split(",")
  .map((s) => s.trim().toUpperCase());
if (only?.some((id) => !ALL.includes(id))) {
  console.error(
    `--only takes numbers among ${ALL.join(", ")} (N7 and N8 are recorded separately).`,
  );
  process.exit(2);
}
const wanted = new Set(only ?? ALL);

// The display first: from here on this process has one (or is the xvfb-run copy of itself).
const { ensureDisplay, findCodeCli, findVSCode } = await import("./measure-ext/code.mjs");
const needsWindow = ["N2", "N3", "N5"].some((id) => wanted.has(id));
if (needsWindow) ensureDisplay();

// 1. The release build, before anything points HOME at a sandbox.
const env = await import("./measure-ext/env.mjs");
console.log("== release build");
env.buildRelease();
process.env.LEMON_EXTERNAL_PROVIDERS = "off";
process.env.LEMON_TEST_HOST = env.releaseHost;
env.useWorktreeTemp();

const vscode = needsWindow ? findVSCode() : undefined;
// The release VSIX of N2, built before the sandbox below (package-extension.mjs looks for cargo in HOME).
let vsixPath = null;
if (wanted.has("N2")) {
  console.log("== release VSIX");
  const { releaseVsix } = await import("./measure-ext/vsix.mjs");
  vsixPath = releaseVsix({ vsix: value("--vsix"), env: env.cargoEnvironment() });
}
const machine = env.machine(vscode, vscode ? findCodeCli(vscode) : undefined);
const cargo = env.cargoEnvironment();

// 2. The extension's compiled code and webview bundle, for the windows of N3 and N5.
if (wanted.has("N3") || wanted.has("N5")) {
  console.log("== extension build");
  const tsc = join(env.repo, "node_modules", "typescript", "bin", "tsc");
  const vite = join(env.repo, "node_modules", "vite", "bin", "vite.js");
  for (const args of [
    [tsc, "-p", join(env.repo, "extension", "tsconfig.build.json")],
    [vite, "build", "--config", join(env.repo, "extension", "webview", "vite.config.ts")],
  ]) {
    const built = spawnSync(process.execPath, args, {
      cwd: env.repo,
      stdio: "inherit",
      env: cargo,
    });
    if (built.status !== 0) {
      console.error("The extension did not build.");
      process.exit(1);
    }
  }
}

// 3. The sandbox: HOME, USERPROFILE, CODEX_HOME, CLAUDE_CONFIG_DIR and XDG_* become temporary folders.
await import("./measure-ext/prelude.mjs");
await import("../tests/ext/support/index.mjs");

const NUMBERS = {
  N1: {
    name: "hook cost",
    target: "p95 under 50 ms, 200 runs per payload",
    limit: 50,
    unit: "ms",
    measure: async () => {
      const { measureHooks } = await import("./measure-ext/hook.mjs");
      return measureHooks();
    },
    show: (r) => `worst p95 ${r.value} ms of ${r.payloads.length} payloads`,
  },
  N2: {
    name: "activation",
    target: "under 300 ms, 10 activations, maximum",
    limit: 300,
    unit: "ms",
    measure: async () => {
      const { measureActivation } = await import("./measure-ext/activation.mjs");
      return measureActivation({ vscode, vsix: vsixPath });
    },
    show: (r) => `maximum ${r.value} ms of ${r.runs} activations`,
  },
  N3: {
    name: "event to screen",
    target:
      "every sample under 2000 ms; a file found after a command under 3500 ms, 10 of them at least",
    limit: 2000,
    unit: "ms",
    measure: async () => {
      if (!vscode) throw new Error("VS Code is not installed here (set LEMON_VSCODE).");
      const { measureLatency } = await import("./measure-ext/latency.mjs");
      return measureLatency({ vscode });
    },
    show: (r) =>
      `worst of ${r.sampleCount} samples ${r.value} ms; ` +
      (r.foundAfterCommand.count > 0
        ? `worst of ${r.foundAfterCommand.count} found after a command ${r.foundAfterCommand.value} ms`
        : "no sample") +
      (r.foundAfterCommand.count < r.foundAfterCommand.needed
        ? ` (${r.foundAfterCommand.needed} files found after a command are needed)`
        : ""),
  },
  N4: {
    name: "flow refresh",
    target: "under 2000 ms for 1, 10, 100 changed files in 10 000; cold index under 15 s",
    limit: 2000,
    unit: "ms",
    measure: async () => {
      const { measureFlow } = await import("./measure-ext/flow.mjs");
      return measureFlow();
    },
    show: (r) => `worst refresh ${r.value} ms, cold index ${r.cold.ms} ms`,
  },
  N5: {
    name: "no event lost when VS Code is killed",
    target: "0 lost",
    limit: 0,
    unit: "events lost",
    measure: async () => {
      if (!vscode) throw new Error("VS Code is not installed here (set LEMON_VSCODE).");
      const { killVscode } = await import("./measure-ext/kill-vscode.mjs");
      const r = await killVscode({ vscode });
      return { ...r, value: r.saves.lost + r.hookEvents.lost };
    },
    show: (r) =>
      `${r.value} lost (${r.saves.acknowledged} saves acknowledged, ${r.hookEvents.expected} hook events)`,
  },
  N6: {
    name: "no event lost when the host is killed",
    target: "0 lost, 0 duplicated",
    limit: 0,
    unit: "events lost or duplicated",
    measure: async () => {
      const { killHost } = await import("./measure-ext/kill-host.mjs");
      const runs = [];
      // The host stopped with 500 files pending, then killed while it ingests them.
      for (const mode of process.platform === "win32"
        ? ["burst", "midway"]
        : ["frozen", "midway"]) {
        runs.push(await killHost(null, { mode }));
      }
      const bad = runs.reduce(
        (n, r) =>
          n +
          r.hookEvents.lost +
          r.hookEvents.duplicated +
          r.transcript.lost +
          r.transcript.duplicated,
        0,
      );
      return { runs, value: bad, pass: runs.every((r) => r.pass) };
    },
    show: (r) => `${r.value} lost or duplicated in ${r.runs.length} kills`,
  },
};

const results = {};
for (const id of ALL) {
  if (!wanted.has(id)) continue;
  const spec = NUMBERS[id];
  console.log(`\n== ${id} ${spec.name}`);
  const started = Date.now();
  const entry = { id, name: spec.name, target: spec.target, limit: spec.limit, unit: spec.unit };
  try {
    const result = await spec.measure();
    Object.assign(entry, { status: result.pass ? "pass" : "miss", ...result });
    console.log(`   ${entry.status}: ${spec.show(result)}`);
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    Object.assign(entry, { status: "error", pass: false, error: message });
    console.log(`   error: ${message.split("\n")[0]}`);
  }
  entry.durationMs = Date.now() - started;
  results[id] = entry;
}

const evidence = ".lemon-dev/beta/evidence/B24";
const recordedSeparately = {
  N7: {
    id: "N7",
    name: "three tools on one timeline",
    target: "real sessions",
    status: "recorded separately",
    evidence: [`${evidence}/three-tools.json`, `${evidence}/three-tools.png`],
    note: "A real Claude Code, Codex and Cursor session in one workspace, recorded by the coordinator (S19). This script does not measure it.",
  },
  N8: {
    id: "N8",
    name: "Claude Code real session",
    target: "real session",
    status: "recorded separately",
    evidence: [`${evidence}/claude.md`],
    note: "A real interactive and a real driven Claude Code session, recorded by the coordinator (S19). This script does not measure it.",
  },
};

const missed = Object.values(results).filter((r) => r.status !== "pass");
const document = {
  schema: 1,
  contract: "docs/extension.md section 25",
  generatedAt: new Date().toISOString(),
  command: "node scripts/measure-ext.mjs " + argv.join(" "),
  machine,
  measured: Object.keys(results),
  // Of every number: a run with --only says nothing about those it left out.
  allTargetsMet: ALL.every((id) => results[id]?.status === "pass"),
  numbers: { ...results, ...(only ? {} : recordedSeparately) },
};
const out = resolve(env.repo, value("--out") ?? join(evidence, "measure.json"));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(document, null, 2) + "\n");
console.log(`\nWrote ${isAbsolute(out) ? out : resolve(out)}`);
if (results.N4) {
  const folder = dirname(out);
  const flow = join(
    basename(folder) === "B24" ? join(dirname(folder), "B11") : folder,
    "flow-speed.json",
  );
  const { schema, contract, generatedAt, command } = document;
  mkdirSync(dirname(flow), { recursive: true });
  writeFileSync(
    flow,
    JSON.stringify(
      { schema, contract, generatedAt, command, machine, numbers: { N4: results.N4 } },
      null,
      2,
    ) + "\n",
  );
  console.log(`Wrote ${flow}`);
}

console.log("\nLEMON measure (docs/extension.md section 25)");
for (const r of Object.values(results)) {
  console.log(`  ${r.id}  ${r.status.padEnd(5)}  ${r.name} (target: ${r.target})`);
}
if (!only)
  for (const r of Object.values(recordedSeparately))
    console.log(`  ${r.id}  recorded separately  ${r.name}: ${r.evidence.join(", ")}`);

if (flag("--check") && missed.length > 0) {
  for (const r of missed) {
    console.error(
      `MISSED ${r.id} ${r.name}: ${r.status === "error" ? "could not be measured" : "target " + r.target}`,
    );
  }
  process.exit(1);
}
process.exit(0);
