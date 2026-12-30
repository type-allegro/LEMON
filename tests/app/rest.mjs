// A project in a window with a result of two agents, for the tests of what a partial approval leaves
// out (docs/inside.md section 5). Synthetic data only: the stand-in agents write the files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { standInAgents } from "../ext/support/standin.mjs";
import { appHost, attachWindow, cleanup, makeRepo, runIs, waitFor } from "./support.mjs";

/** What the two agents write: the first in `dist` as well, and a file that is no text. */
const WORK = {
  claude: [
    { write: { path: "src/list.txt", text: "one\n2\nthree\n" } },
    { write: { path: "dist/app.js", text: "built();\n" } },
    { run: "printf 'a\\000b\\377' > dist/app.bin" },
  ],
  codex: [{ write: { path: "src/dates.txt", text: "2026\n" } }],
};
export const FILES = ["dist/app.bin", "dist/app.js", "src/dates.txt", "src/list.txt"];

/** The project, its window and the verified result. Without `verify` the project has no checks. */
export async function start(t, { verify = "" } = {}) {
  const clean = cleanup(t);
  const agents = standInAgents();
  clean.dir(agents.dir);
  const { dir, repo } = makeRepo({ "src/list.txt": "one\ntwo\n", "notes.md": "# Notes\n" });
  clean.dir(dir);
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  for (const [name, steps] of Object.entries(WORK))
    agents.scenario(name, [{ expect: "user" }, ...steps, { result: "Done." }]);
  const host = await appHost(t, { env, clean });
  const project = (await host.client.rpc("journal.open", { root: repo })).id;
  const window = await attachWindow(t, host.root, { project });
  const at = { ...host, agents, env, repo, project, window };

  at.path = (name) => join(repo, name);
  at.has = (name) => existsSync(at.path(name));
  at.show = (run) => at.client.rpc("coderun.show", { run });
  at.runs = async () => (await at.client.rpc("coderun.list", { workspace: project })).runs;
  at.reached = (run, state) => runIs(at.client, run, state);
  /** The request of a result on the screen, once `is` holds of it. */
  at.request = (run, is = () => true) =>
    waitFor(
      async () => {
        const { requests } = await at.client.rpc("app.state", { project });
        return requests.find((one) => one.detail.run === run && one.state === "open" && is(one));
      },
      { timeout: 30_000, label: "the request" },
    );
  /** Applies `files` of a result, or all of it, as the window does. */
  at.apply = async (run, files, command = `apply-${run}`) => {
    const { digest } = await at.client.rpc("coderun.preview", { run, files });
    return at.client.rpc("coderun.approve", { run, files, digest, command });
  };
  /** The Run of what was left out of an applied one. */
  at.restOf = async (run) => {
    const { state, successor } = await at.show(run);
    assert.equal(state, "approved");
    assert.ok(successor, "a Run of the rest");
    return successor;
  };
  /** The worktrees of the project beside its folder. */
  at.copies = () => readdirSync(join(host.root, "worktrees"));
  /** Every file of a commit is in the folder, byte for byte. */
  at.holds = (commit) => {
    const git = (...args) =>
      execFileSync("git", args, { cwd: repo, env: { ...process.env, ...env } });
    const names = git("ls-tree", "-r", "-z", "--name-only", commit).toString().split("\0");
    for (const name of names.filter(Boolean))
      assert.deepEqual(readFileSync(at.path(name)), git("show", `${commit}:${name}`), name);
  };

  const { id } = await at.client.rpc("coderun.start", {
    ...{ workspace: project, title: "Import dates", task: "Import the dates.", command: "start" },
    ...{ agents: [{ tool: "claude-code" }, { tool: "codex" }], verify },
  });
  at.run = await at.reached(id, "verified");
  assert.deepEqual(
    at.run.merge.changes.map(({ path }) => path),
    FILES,
  );
  at.began = agents.agentPids().length;
  return at;
}
