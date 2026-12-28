// The computer of the stories of scenes.mjs: the program with the real host, the hooks run as the
// agents run them, conversations told by their transcripts (tests/app/day.mjs), and stand-ins for the
// agents that work (docs/extension.md section 7.9). No model and no network.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start as startDay } from "../app/day.mjs";
import { sent } from "../app/stand-in-host.mjs";
import { git, runHook, scratch, startHook, waitFor } from "../app/support.mjs";
import { act, dispose, hostIs, hostProcesses, launch, makeBox } from "../e2e/app.mjs";
import { standInAgents } from "../ext/support/standin.mjs";
import { sizeOf } from "../ui/harness.ts";
import { addressOf } from "../ui/sample.ts";
import { putAgents } from "./agents.mjs";
import { DAY, seeds, SETUP } from "./scenes.mjs";
import { letGo, resize, settled } from "./view.mjs";
import { DATA, measured, prepare } from "./window.mjs";

/** The agents of a person who has all three and is signed in. */
const AGENTS = [
  { agent: "claude-code", version: "2.1.358", signedIn: "yes" },
  { agent: "codex", version: "0.180.0", signedIn: "yes" },
  { agent: "cursor", version: "3.35.4", signedIn: "yes" },
];
/** How a hook names its conversation. */
const idOf = (agent) => (agent === "cursor" ? "conversation_id" : "session_id");

/** What every story can do with its window and with the hooks of the agents. */
async function storyOf(running, box, cwd) {
  const env = { HOME: box.person, CODEX_HOME: undefined, CLAUDE_CONFIG_DIR: undefined };
  const payload = (agent, conversation, event, change, about) =>
    sent(agent, event, { cwd, [idOf(agent)]: conversation, ...change }, about);
  return {
    ...running,
    box,
    problems: await prepare(running.page),
    /** Hooks that wait for the answer of the window. */
    waits: [],
    async set(change) {
      const reply = await act(running.page, { do: "settings", change });
      if (!reply.ok) throw new Error(reply.error.message);
    },
    async hook(agent, ...what) {
      const done = await runHook(box.root, agent, payload(agent, ...what), { env });
      if (done.code !== 0) throw new Error(`The hook of ${agent} failed: ${done.stderr}`);
    },
    /** A hook that asks. Its process waits as the agent's does. */
    begin(agent, ...what) {
      this.waits.push(startHook(box.root, agent, payload(agent, ...what), { env }));
    },
    leave() {
      for (const { child } of this.waits.splice(0)) child.kill("SIGKILL");
    },
  };
}

async function startSetup() {
  const box = makeBox({ dataName: DATA, settings: null });
  const cwd = join(box.dir, "expense-cli");
  mkdirSync(cwd);
  const running = await launch(box, { env: putAgents(box, AGENTS) });
  return Object.assign(await storyOf(running, box, cwd), {
    async close() {
      await running.close();
      await dispose(box);
    },
  });
}

async function startWork() {
  const agents = standInAgents();
  // The agent of the work that is started in the app: it says what it does and goes on.
  agents.scenario("claude", [
    { expect: "user" },
    { writing: ["I read the list first. ", "Then I add the option."], ms: 200 },
    { sleep: 600_000 },
    { result: "Done." },
  ]);
  const ends = [];
  const work = await startDay({ after: (end) => void ends.push(end) }, seeds(), {
    env: agents.env,
  });
  const { root, home, project, client, repo } = work;
  const box = Object.assign(makeBox({ settings: null }), { root, home, person: home });
  mkdirSync(join(root, "app"), { recursive: true });
  const settings = { setup: true, mode: "lite", project };
  writeFileSync(join(root, "app", "settings.json"), JSON.stringify(settings));
  const running = await launch(box, { env: agents.env });
  const program = join(root, "bin", "lemonade-host");
  const places = [agents.dir];
  const requests = async () =>
    (await client.rpc("app.state")).requests.filter(({ state }) => state === "open");

  return Object.assign(await storyOf(running, box, repo), {
    work,
    /** An agent asks. Gives the request the window shows. */
    async asks(...what) {
      this.begin(...what);
      const [request] = await waitFor(
        async () => {
          const open = await requests();
          return open.length > 0 && open;
        },
        { label: "the request" },
      );
      return request.id;
    },
    /** Nobody waits any more, so that the next request stands alone. */
    async quiet() {
      this.leave();
      await waitFor(async () => (await requests()).length === 0, { label: "no request" });
    },
    /** Runs the checks of a file to their end. */
    async checks(path) {
      await client.rpc("check.run", { project, path, change: "gallery-check" });
      const over = async () => {
        const { events } = await client.rpc("app.events", { project, kinds: ["check"] });
        return events.some(({ until }) => until !== null);
      };
      await waitFor(over, { timeout: 60_000, label: "the checks" });
    },
    /** A folder of its own that the person opens. */
    async opens(name, fill) {
      const place = join(scratch("place"), name);
      mkdirSync(place);
      places.push(join(place, ".."));
      await fill(place, (...words) => git(place, ...words));
      const change = `open-${name}`;
      const opened = await client.rpc("app.open", { root: place, change });
      await this.set({ project: opened.project });
    },
    /** Ends the host at once. The system starts none until `revive`. */
    async kill() {
      chmodSync(program, 0o644);
      for (const { pid } of hostProcesses(box, "serve")) process.kill(pid, "SIGKILL");
      await hostIs(running.page, "away");
    },
    revive: () => chmodSync(program, 0o755),
    /** The host stands still until `release`, so that what it is doing stays on the screen. */
    hold() {
      for (const { pid } of hostProcesses(box, "serve")) process.kill(pid, "SIGSTOP");
    },
    release() {
      for (const { pid } of hostProcesses(box, "serve")) process.kill(pid, "SIGCONT");
    },
    async close() {
      this.release();
      this.leave();
      await running.close();
      for (const end of ends) await end();
      await dispose(box);
      for (const place of places) rmSync(place, { recursive: true, force: true });
    },
  });
}

const STORIES = [
  { start: startSetup, scenes: SETUP },
  { start: startWork, scenes: DAY },
];

/**
 * Goes through the stories as far as the scenes `names` need it. `take` gets each picture as it is
 * made. A story ends where a scene cannot be reached, and `failed` is told of it.
 */
export async function takeReal({ names, languages, themes, lab }, take, failed) {
  for (const { start, scenes } of STORIES) {
    const last = scenes.findLastIndex(({ name }) => names.includes(name));
    if (last < 0) continue;
    let story = null;
    let scene = scenes[0];
    try {
      story = await start();
      const { page, problems } = story;
      for (scene of scenes.slice(0, last + 1)) {
        const { name, draft, lasts, held } = scene;
        await resize(story, sizeOf(draft));
        await scene.reach(story);
        if (held) story.hold();
        await letGo(page);
        if (!names.includes(name)) {
          if (held) story.release();
          continue;
        }
        // The drafts say `By mode` where the brightness is that of the mode.
        const own = addressOf(draft).mode === "pro" ? "dark" : "light";
        for (const language of languages)
          for (const theme of themes) {
            await story.set({ language, brightness: theme === own ? "mode" : theme });
            const png = await settled(page);
            const found = await measured(page, lab);
            take({ name, language, theme, png, found, problems: problems.splice(0) });
          }
        if (lasts !== undefined && !(await page.locator(lasts).first().isVisible()))
          throw new Error("The state was over before its last picture");
        if (held) story.release();
      }
    } catch (error) {
      const png = await story?.page.screenshot().catch(() => null);
      failed({ name: scene.name, message: error.message, png });
    } finally {
      await story?.close();
    }
  }
}
