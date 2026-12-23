#!/usr/bin/env node
// One real provider call through the real host, in a synthetic project made for it.
//   node scripts/provider-smoke.mjs --provider claude --model claude-haiku-5-5 --real-call
//   node scripts/provider-smoke.mjs --provider codex --real-call
// It uses the login the installed CLI already has and never reads or prints a credential. The
// regression role is the local stand-in, so one run is exactly one call. A counter in the evidence
// folder refuses a sixth call per provider on one operating system.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serve, scratch } from "../tests/host.mjs";

const arg = (name) => {
  const i = process.argv.indexOf("--" + name);
  return i < 0 ? null : (process.argv[i + 1] ?? "");
};
const provider = arg("provider");
const model = arg("model") || null;
const os = process.platform === "win32" ? "windows" : process.platform;
const folder = arg("evidence") || join(".lemon-dev", "evidence");
const LIMIT = 5;
if (!["claude", "codex"].includes(provider) || !process.argv.includes("--real-call")) {
  console.error("Use --provider claude|codex [--model <name>] --real-call");
  process.exit(2);
}
mkdirSync(folder, { recursive: true });
const counterFile = join(folder, "A11-calls.json");
const counter = existsSync(counterFile) ? JSON.parse(readFileSync(counterFile, "utf8")) : {};
const used = counter[os]?.[provider] ?? 0;
if (used >= LIMIT) {
  console.error("PROVIDER-SMOKE: REFUSED " + provider + " already has " + used + " calls on " + os);
  process.exit(3);
}
// Count before calling: a call that dies half way still counts.
counter[os] = { ...counter[os], [provider]: used + 1 };
writeFileSync(counterFile, JSON.stringify(counter, null, 2) + "\n");

const version = (() => {
  try {
    return execFileSync(provider, ["--version"], { encoding: "utf8", shell: os === "windows" })
      .trim()
      .split("\n")[0];
  } catch {
    return null;
  }
})();
const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const root = scratch("provider");
const server = await serve(root, undefined, { LEMON_EXTERNAL_PROVIDERS: "on" });
const call = (method, params = {}) => server.client.rpc(method, params);
const report = { criterion: "A11", os, provider, model, cli: version, commit, call: used + 1 };
let ok = false;
try {
  const created = await call("project.create", { template: "frame-lab", name: "", goal: "" });
  const project = created.blueprint.id;
  const focus = created.blueprint.nodes.find((n) => n.kind === "resolver").id;
  const { proposal } = await call("project.propose", { project, focus });
  const budget = 256 * 1024;
  const preview = (role, who) =>
    call("context.preview", {
      project,
      focus,
      role,
      provider: who,
      proposal,
      excluded: [],
      budget,
    });
  const implementation = await preview("implementation", provider);
  const regression = await preview("regression", "local");
  const started = Date.now();
  const view0 = await call("run.start", {
    project,
    command: "smoke-" + randomUUID(),
    base: created.blueprint.revision,
    proposal,
    implementation: { provider, model },
    regression: { provider: "local", model: null },
    excluded: [],
    budget,
    expect: { implementation: implementation.sha256, regression: regression.sha256 },
  });
  const run = view0.run.id;
  let view = view0;
  for (let i = 0; i < 900; i++) {
    view = await call("run.show", { project, run });
    const busy = view.attempts.some((a) => ["queued", "running", "stopping"].includes(a.state));
    if (!view.run.active && !busy) break;
    await delay(250);
  }
  const attempt = view.attempts.find((a) => a.role === "implementation");
  Object.assign(report, {
    packetSha256: implementation.sha256,
    packetBytes: Buffer.byteLength(implementation.body),
    durationMs: Date.now() - started,
    attempt: {
      state: attempt.state,
      failure: attempt.failure,
      startedAProcess: Number.isInteger(attempt.pid),
      exitCode: attempt.exitCode,
      ranMs: attempt.endedAt && attempt.startedAt ? attempt.endedAt - attempt.startedAt : null,
      reply: attempt.result?.reply ?? null,
      writes: attempt.result?.writes ?? null,
    },
    run: { state: view.run.state, passed: view.run.passed, block: view.block?.kind ?? null },
    join: view.join ? { accepted: view.join.accepted, problems: view.join.problems } : null,
    verification: view.verification
      ? {
          passed: view.verification.passed,
          checks: view.verification.checks.map((c) => [c.title, c.expected, c.observed, c.passed]),
        }
      : null,
  });
  if (view.run.state === "verified" && view.run.passed) {
    const approved = await call("run.approve", {
      project,
      run,
      command: "approve-" + randomUUID(),
    });
    const after = await call("project.open", { project, focus });
    report.approved = {
      revision: approved.change.revision,
      touched: approved.change.touched,
      checksPassed: after.evaluation.checks.filter((c) => c.passed).length,
      checks: after.evaluation.checks.length,
    };
    ok = report.approved.checksPassed === report.approved.checks;
  }
} catch (error) {
  report.error = String(error.message).slice(0, 300);
} finally {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
}
// A run that started no provider process made no call: give the count back.
const called = report.attempt?.startedAProcess === true;
if (!called) {
  counter[os][provider] = used;
  writeFileSync(counterFile, JSON.stringify(counter, null, 2) + "\n");
}
report.madeACall = called;
report.result = ok ? "PASS" : "FAIL";
const out = join(
  folder,
  "A11-" + os + "-" + provider + "-" + (called ? used + 1 : "nocall-" + Date.now()) + ".json",
);
writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
console.log(
  "PROVIDER-SMOKE: " +
    report.result +
    " " +
    provider +
    " " +
    (model ?? "default") +
    " " +
    os +
    " " +
    out,
);
process.exit(ok ? 0 : 1);
