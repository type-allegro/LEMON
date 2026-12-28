// N4 / F21, flow refresh (docs/extension.md sections 12.5, 12.10 and 25): a generated workspace of
// 10 000 source files is indexed by a release host; 1, 10 and 100 changed files are refreshed and
// `flow.graph` is called, each under 2000 ms; the cold index takes under 15 s. The generator is the
// one of host/tests/flow/incremental.rs (F19, F21), written again here.
import "./prelude.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratch, serve, removeTree } from "../../tests/ext/support/index.mjs";
import { round } from "./env.mjs";

export const N4_REFRESH_TARGET_MS = 2000;
export const N4_COLD_TARGET_MS = 15_000;
export const CHANGE_COUNTS = [1, 10, 100];

const MODULES = 198;
const PER_MODULE = 50;

function put(root, path, text) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

/** The text of `src/m<k>/f<j>.ts`, the same as `source()` of host/tests/flow/incremental.rs. */
export function source(k, j, extra) {
  const u = j % 50;
  const pad = (n) => String(n).padStart(3, "0");
  const prev =
    k > 0 ? `import { v as prev } from "../m${pad(k - 1)}/f${pad(j)}";\n` : "const prev = 0;\n";
  return `import { u${u} } from "@lib/u${u}";\n${prev}${extra}\nexport const v = u${u}() + prev;\n\nexport function f${k}_${j}() {\n  return v;\n}\n`;
}

/** 10 000 source files: lib/ and lib2/ of 50 each, src/main.ts and 198 modules of 50 files but the last. */
export function generateWorkspace(root) {
  let n = 0;
  put(root, "package.json", '{"name": "gen", "bin": {"gen": "src/main.ts"}}');
  put(
    root,
    "tsconfig.json",
    '{"compilerOptions": {"baseUrl": ".", "paths": {"@lib/*": ["lib/*"]}}}',
  );
  for (let u = 0; u < 50; u++) {
    put(root, `lib/u${u}.ts`, `export function u${u}() {\n  return ${u};\n}\n`);
    put(root, `lib2/u${u}.ts`, `export function u${u}() {\n  return -${u};\n}\n`);
    n += 2;
  }
  put(root, "src/main.ts", 'import { v } from "./m197/f000";\n\nconsole.log(v);\n');
  n += 1;
  for (let k = 0; k < MODULES; k++) {
    const count = k === MODULES - 1 ? PER_MODULE - 1 : PER_MODULE;
    for (let j = 0; j < count; j++) {
      put(
        root,
        `src/m${String(k).padStart(3, "0")}/f${String(j).padStart(3, "0")}.ts`,
        source(k, j, ""),
      );
      n += 1;
    }
  }
  return n;
}

const now = () => performance.now();

export async function measureFlow() {
  const dir = scratch("flow-10k");
  const workspace = join(dir, "gen");
  const root = join(dir, "root");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let host;
  try {
    const files = generateWorkspace(workspace);
    if (files !== 10_000) throw new Error(`The generator made ${files} files, not 10 000`);
    // A real project is a git repository; the host lists its files with git.
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], {
      cwd: workspace,
      stdio: "ignore",
    });
    host = await serve(root);
    const { client } = host;
    const opened = await client.rpc("journal.open", { root: workspace });
    const params = { workspace: opened.id, folder: workspace };

    // Cold index.
    const coldStart = now();
    const cold = await client.rpc("flow.refresh", params);
    let status = await client.rpc("flow.status", params);
    while (status.indexing) {
      await new Promise((done) => setTimeout(done, 20));
      status = await client.rpc("flow.status", params);
    }
    const coldMs = now() - coldStart;
    if (status.files !== 10_000) throw new Error(`The index holds ${status.files} files`);
    const first = await client.rpc("flow.graph", { ...params, level: "module" });

    const rounds = [];
    let revision = status.revision;
    let round_ = 0;
    for (const count of CHANGE_COUNTS) {
      round_ += 1;
      // Edit `count` files of different modules, each in a way that changes its text.
      for (let i = 0; i < count; i++) {
        const k = 20 + i;
        put(
          workspace,
          `src/m${String(k).padStart(3, "0")}/f003.ts`,
          source(k, 3, `// round ${round_}, ${"x".repeat(round_)}\n`),
        );
      }
      const started = now();
      const refreshed = await client.rpc("flow.refresh", params);
      const refreshMs = now() - started;
      const graph = await client.rpc("flow.graph", { ...params, level: "module" });
      const graphMs = now() - started - refreshMs;
      // The map asks for the top level first and the files when the person opens a module: the
      // number counts both, from the change to the last answer.
      const fileGraphStart = now();
      const fileGraph = await client.rpc("flow.graph", { ...params, level: "file" });
      const fileGraphMs = now() - fileGraphStart;
      const totalMs = now() - started;
      if (refreshed.changed !== count) {
        throw new Error(`flow.refresh saw ${refreshed.changed} changed files, not ${count}`);
      }
      if (!(graph.revision > revision)) {
        throw new Error(
          `flow.graph did not show the new revision (${graph.revision} after ${revision})`,
        );
      }
      revision = graph.revision;
      rounds.push({
        changedFiles: count,
        refreshMs: round(refreshMs),
        hostRefreshMs: refreshed.ms,
        graphMs: round(graphMs),
        totalMs: round(totalMs),
        fileGraphMs: round(fileGraphMs),
        revision: graph.revision,
        nodes: graph.nodes.length,
        fileNodes: fileGraph.nodes.length,
        pass: totalMs < N4_REFRESH_TARGET_MS,
      });
    }
    return {
      files,
      cold: {
        ms: round(coldMs),
        refreshCallMs: cold.ms,
        revision: first.revision,
        nodes: first.nodes.length,
        pass: coldMs < N4_COLD_TARGET_MS,
      },
      rounds,
      value: Math.max(...rounds.map((r) => r.totalMs)),
      pass: coldMs < N4_COLD_TARGET_MS && rounds.every((r) => r.pass),
    };
  } finally {
    await host?.stop().catch(() => undefined);
    removeTree(dir);
  }
}
