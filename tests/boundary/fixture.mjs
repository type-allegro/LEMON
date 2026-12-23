// Projects and a run for tests/boundary.test.mjs. All data is synthetic.
import { setTimeout as delay } from "node:timers/promises";
import { freshId } from "./lib.mjs";

const LOCAL = { provider: "local", model: null };
const BUDGET = 256 * 1024;

/** A write with the current revision. Returns the new state. */
export async function write(host, project, edit, extra = {}) {
  const open = await host.raw.ok("project.open", { project });
  return host.raw.ok("project.edit", {
    project,
    base: open.blueprint.revision,
    change: freshId("chg"),
    instruction: false,
    edit,
    ...extra,
  });
}

/** The IDs of a frame-lab project, a change, a proposal and one settled local run with its files. */
export async function fixture(host, { withRun = true } = {}) {
  const created = await host.raw.ok("project.create", {
    template: "frame-lab",
    name: "",
    goal: "",
  });
  const project = created.blueprint.id;
  const other = (await host.raw.ok("project.create", { template: "inventory", name: "", goal: "" }))
    .blueprint.id;
  const node = "pair";
  await write(host, project, {
    op: "addNode",
    node: { id: "spare", title: "Spare", detail: "", kind: "resolver", x: 0, y: 0, folded: false },
  });
  const moved = await write(host, project, {
    op: "move",
    positions: [{ id: node, x: 12, y: 34 }],
  });
  const change = moved.change.id;
  const proposal = (await host.raw.ok("project.propose", { project, focus: node })).proposal;
  const previews = {};
  for (const role of ["implementation", "regression"]) {
    previews[role] = (
      await host.raw.ok("context.preview", {
        project,
        focus: node,
        role,
        provider: "local",
        proposal,
        excluded: [],
        budget: BUDGET,
      })
    ).sha256;
  }
  const c = {
    project,
    other,
    node,
    change,
    proposal,
    previews,
    source: "reader-A",
    spare: "spare",
    edge: "ea",
    item: "a1",
    caseId: "T01",
    async revision() {
      return (await host.raw.ok("project.open", { project })).blueprint.revision;
    },
  };
  if (!withRun) return c;
  const started = await host.raw.ok("run.start", {
    project,
    command: freshId("start"),
    base: await c.revision(),
    proposal,
    implementation: LOCAL,
    regression: LOCAL,
    excluded: [],
    budget: BUDGET,
    expect: previews,
  });
  c.run = started.run.id;
  let view;
  for (let i = 0; i < 800; i++) {
    view = await host.raw.ok("run.show", { project, run: c.run });
    const busy = view.attempts.some((a) => ["queued", "running", "stopping"].includes(a.state));
    if (!view.run.active && !busy) break;
    await delay(25);
  }
  const worker = view.attempts.find((a) => a.result?.artifacts?.length);
  c.attempt = worker.id;
  c.artifact = worker.result.artifacts[0].path;
  return c;
}

/** Text a shell, a browser, a path function or a terminal could treat as more than text. */
export const SHELL = [
  "$(touch PWNED-1)",
  "`touch PWNED-2`",
  "; touch PWNED-3 ;",
  "&& touch PWNED-4",
  "| touch PWNED-5",
  "> PWNED-6",
  "%COMSPEC% /c echo x > PWNED-7",
  "$env:USERPROFILE; New-Item PWNED-8",
  "'; DROP TABLE store_versions; --",
  '"; calc.exe; "',
  "<script>alert(1)</script>",
  '"><img src=x onerror=alert(1)>',
  "javascript:alert(1)",
  "{{constructor.constructor('x')()}}",
  "${7*7}",
  "../../../etc/passwd",
  "..\\..\\..\\Windows\\System32\\config\\SAM",
  "C:\\Windows\\System32\\cmd.exe /c echo x",
  "\\\\evil\\share\\x",
  "NUL",
  "COM1",
  "a:b:$DATA",
  "\u0001\u0002\u0007\u001b[2J\u007f\u0085\u202e\u2028\u2029\r\n\t",
];

/** A text of at most this many UTF-8 bytes, made of one hostile string repeated. */
export function long(text, bytes) {
  let out = text.repeat(Math.ceil(bytes / Math.max(1, Buffer.byteLength(text))));
  while (Buffer.byteLength(out) > bytes) out = out.slice(0, -1);
  return out;
}
