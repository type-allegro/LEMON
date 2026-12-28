// The agents of the made-up computer: programs that say a version and whether the person is signed
// in, and the connection the window makes itself (docs/desktop.md chapter 4).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentScript, standIn } from "../connect/standin.ts";
import { act } from "../e2e/app.mjs";

const PROGRAM = { "claude-code": "claude", codex: "codex", cursor: "cursor-agent" };
/** What each says when it is asked for its sign-in. */
const ANSWERS = {
  "claude-code": (signedIn) => ({
    "auth status": { out: `{ "loggedIn": ${signedIn} }\n`, code: signedIn ? 0 : 1 },
  }),
  codex: (signedIn) => ({
    "login status": signedIn
      ? { err: "Logged in using ChatGPT\n" }
      : { err: "Not logged in\n", code: 1 },
  }),
  cursor: (signedIn) => ({
    status: signedIn
      ? { out: "Logged in as person@example.com\n" }
      : { out: "Not logged in\n", code: 1 },
  }),
};

/** Puts the agents on the computer of a box as `agents` of the bridge has them, and an editor. */
export function putAgents(box, agents) {
  const bin = join(box.dir, "bin");
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  for (const { agent, version, signedIn } of agents) {
    if (version === null) continue;
    const answers = { "--version": { out: `${version}\n` }, ...ANSWERS[agent](signedIn === "yes") };
    standIn(bin, PROGRAM[agent], agentScript(PROGRAM[agent], answers));
  }
  // The editor of the settings: VS Code, which says nothing here.
  standIn(bin, "code", "");
  // With it the window looks for programs here only, and at no process of the person.
  return { LEMON_AGENT_BIN_DIR: bin };
}

/** What decides whether two states can be shown by one run of the program. */
export const needs = (agents) =>
  agents.map(({ agent, version, signedIn, connected, trust }) =>
    [agent, version, signedIn, connected, trust].join(" "),
  );

/** Connects the agents through the window, and has a hook of those that need no trust run once. */
export async function connectAgents(page, box, agents) {
  const chosen = agents.filter(({ connected }) => connected === "yes");
  const { result: found } = await act(page, { do: "agents" });
  // Connect writes into these folders: one outside of the box would be the person's own.
  const outside = found.flatMap(({ folders }) => folders).find(({ path }) => !path.startsWith("~"));
  if (outside) throw new Error(`${outside.path} is not in the folder of this run`);
  if (chosen.length > 0) {
    const reply = await act(page, { do: "connect", agents: chosen.map(({ agent }) => agent) });
    const failed = reply.ok ? reply.result.failed : [reply.error];
    if (failed.length > 0) throw new Error(`Connect failed: ${JSON.stringify(failed)}`);
  }
  for (const { agent, trust } of chosen) {
    if (trust !== "ok" || agent === "claude-code") continue;
    const folder = join(box.root, "calls", agent);
    mkdirSync(folder, { recursive: true });
    const call = { config: null, called: Date.now(), by: "hook" };
    writeFileSync(join(folder, "gallery.json"), JSON.stringify(call));
  }
  await act(page, { do: "agents" });
}
