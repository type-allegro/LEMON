// Work that is begun in Pro (docs/desktop.md sections 12.8 and 12.10), from its first word to its
// undoing: the real window with the real host, and stand-ins that play the agents.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { git, makeRepo, removeTree } from "../ext/support/index.mjs";
import { standInAgents } from "../ext/support/standin.mjs";
import { Client } from "../host.mjs";
import { act, dispose, hostProcesses, launch, makeBox, result, waitFor } from "./app.mjs";

const OLD = "export const price = (cents) => String(cents / 100);\n";
const NEW = "export const price = (cents) => (cents / 100).toFixed(2);\n";
const FILES = {
  "package.json":
    JSON.stringify({ name: "prices", type: "module", scripts: { test: "node --test" } }) + "\n",
  "src/price.mjs": OLD,
  "test/price.test.mjs": `import assert from "node:assert/strict";
import { test } from "node:test";
import { price } from "../src/price.mjs";
test("a part of a unit", () => assert.equal(price(1234), "12.34"));
`,
};

/** A window in Pro on a project with a commit, and stand-ins for both agents. */
async function begun() {
  const box = makeBox();
  const agents = standInAgents();
  const { dir, repo } = makeRepo(FILES);
  const over = async () => {
    await dispose(box);
    for (const folder of [agents.dir, dir]) removeTree(folder);
  };
  try {
    const gitconfig = join(dir, "gitconfig");
    writeFileSync(gitconfig, "");
    const env = { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
    const { page, close } = await launch(box, { env });
    const connected = await act(page, { do: "connect", agents: ["claude-code", "codex"] });
    assert.ok(connected.ok && connected.result.failed.length === 0, JSON.stringify(connected));
    const client = new Client(box.root);
    const { project } = await client.rpc("app.open", { root: repo, change: "open-1" });
    await client.close();
    assert.ok((await act(page, { do: "settings", change: { project, mode: "pro" } })).ok);
    const work = page.locator(".start-work");
    /** Closes LEMON as a person does and opens it again. Resolves the new page. */
    const again = async () => {
      await close();
      const host = new Client(box.root);
      await host.rpc("shutdown");
      await host.close();
      await waitFor(() => hostProcesses(box, "serve", "").length === 0, "the end of the host");
      return (await launch(box, { env })).page;
    };
    return { ...{ box, agents, repo, page, project, work, again, over }, read: readerOf(repo) };
  } catch (error) {
    await over();
    throw error;
  }
}
/** The engine numbers its instructions and Runs. Nobody can find such a number in the window. */
const NUMBER = /#\d/;
/** A decision right behind another one is taken for the second press of a double click. */
const calm = () => delay(750);
/** What is written there, without the ends of its lines. */
const wordsOf = async (place) => (await place.innerText()).replace(/\s+/g, " ");
const readerOf = (repo) => (path) => readFileSync(join(repo, path), "utf8");

/** Gives a task as a person does: the menu of the project, the words, the agent and the place. */
async function give(page, { task, agent, place }) {
  await page.locator(".ui-title [aria-haspopup=menu]").first().click();
  await page.getByRole("menuitem", { name: /^New task/ }).click();
  const box = page.getByRole("dialog", { name: "New task" });
  await box.getByRole("textbox").fill(task);
  await box.locator("button[aria-haspopup=menu]").click();
  await page.locator("[role=menu] [role^=menuitem]").filter({ hasText: agent }).first().click();
  await box.getByText(place, { exact: true }).click();
  await box.getByRole("button", { name: "Start", exact: true }).click();
  await box.waitFor({ state: "detached" });
}

test("a task in a copy is checked again on a newer folder, applied once and taken back", async () => {
  const { page, project, work, repo, read, agents, over } = await begun();
  try {
    const tool = (name, args) => ({ mcp: { tool: name, arguments: args } });
    const steps = [{ id: "decimals", name: "Two decimals", size: 1 }];
    const plan = { title: "Prices", features: [{ name: "Prices", steps }] };
    agents.scenario("codex", [
      { expect: "user" },
      tool("set_plan", plan),
      tool("report_progress", { changes: [{ op: "start", step: "decimals" }] }),
      // What an agent says and what it does come on two ways: a pause keeps their order.
      { sleep: 700 },
      { write: { path: "src/price.mjs", text: NEW } },
      { sleep: 700 },
      { result: "Every price has two decimals." },
    ]);
    await give(page, { task: "Give every price two decimals", agent: "Codex", place: "A copy" });
    await work.getByText("Finished, not applied yet").waitFor({ timeout: 60_000 });
    assert.match(await wordsOf(work), /Codex, in the copy give-every-price-codex Show changes/);
    assert.equal(read("src/price.mjs"), OLD, "nothing comes into the folder by itself");

    // The person goes on in the folder, so what was checked is no longer what would be applied.
    writeFileSync(join(repo, "NOTES.md"), "Written meanwhile.\n");
    git(repo, "add", "NOTES.md");
    git(repo, "commit", "-q", "-m", "Notes");
    await work.getByRole("button", { name: "Check and apply" }).click();
    const box = page.getByRole("dialog");
    const apply = box.getByRole("button", { name: "Apply 1 file" });
    await box.getByRole("button", { name: "Check again" }).click();
    await apply.waitFor({ timeout: 60_000 });
    await waitFor(() => apply.isEnabled(), "the result on the newer folder", 60_000);
    assert.match(await box.innerText(), /src\/price\.mjs/);
    // The work is the same one behind the dialog: its words, its name and its newer copy.
    const said = await wordsOf(work);
    for (const words of ["Give every price two decimals", "in the copy give-every-price-codex-2"])
      assert.ok(said.includes(words), said);
    assert.equal(await page.locator(".asks article[data-request]").count(), 0);

    await calm();
    await apply.dblclick();
    await box.waitFor({ state: "detached", timeout: 60_000 });
    await work.getByText(/^Applied/).waitFor({ timeout: 30_000 });
    assert.equal(read("src/price.mjs"), NEW);
    // On Windows a copy that a program still has open goes with one of the next sweeps.
    const copies = () => git(repo, "worktree", "list").trim().split("\n").length - 1;
    await waitFor(() => copies() === 0, "no copy is left", 30_000);
    const applied = async () => {
      const { events } = await result(page, "app.events", { project, limit: 200 });
      return events.filter(({ kind }) => kind === "merge");
    };
    const merges = await waitFor(
      async () => (await applied()).length > 0 && applied(),
      "the merge",
    );

    await work.getByRole("button", { name: "Show changes" }).click();
    await page.getByRole("button", { name: /^Undo/ }).last().click();
    const undo = box.getByRole("button", { name: "Undo 1 file" });
    await undo.waitFor();
    assert.doesNotMatch(await wordsOf(page.locator("body")), NUMBER);
    await calm();
    await undo.click();
    await box.waitFor({ state: "detached", timeout: 60_000 });
    await waitFor(() => read("src/price.mjs") === OLD, "the file as it was");
    assert.equal(read("NOTES.md"), "Written meanwhile.\n");
    assert.deepEqual(await applied(), merges, "it was applied once");
    await page.getByRole("tab", { name: "Events" }).click();
    await page.getByText("Undid src/price.mjs").waitFor();
    assert.doesNotMatch(await wordsOf(page.locator("body")), NUMBER);
  } finally {
    await over();
  }
});

test("a task in this folder takes a message, and stops when the person says so", async () => {
  const { page, work, repo, read, agents, over } = await begun();
  try {
    agents.scenario("claude", [
      { expect: "user" },
      { write: { path: "one.txt", text: "1\n" } },
      { expect: "steer" },
      { write: { path: "two.txt", text: "2\n" } },
      { sleep: 120_000 },
      { write: { path: "three.txt", text: "3\n" } },
      { result: "Three files." },
    ]);
    const task = { task: "Write three files", agent: "Claude Code", place: "This folder" };
    await give(page, task);
    await waitFor(
      async () => (await wordsOf(work)).includes("Claude Code, in this folder"),
      "work",
    );
    await waitFor(() => existsSync(join(repo, "one.txt")), "the first file");
    await calm();
    const field = page.getByRole("textbox", { name: "Message to Claude Code" });
    await field.fill("Go on with the second one");
    await field.press("Enter");
    await waitFor(() => existsSync(join(repo, "two.txt")), "the second file", 20_000);
    const message = work.getByRole("listitem").filter({ hasText: "Go on with the second one" });
    await message.locator("time").waitFor();
    assert.equal(await work.getByText("Sending…").count(), 0);
    await calm();
    await work.getByRole("button", { name: "Stop", exact: true }).click();
    await work.getByText("Stopped", { exact: true }).waitFor({ timeout: 30_000 });
    assert.deepEqual([read("one.txt"), read("two.txt")], ["1\n", "2\n"], "what it did stays");
    const [agent] = agents.agentPids();
    await waitFor(() => !isAlive(agent), "the end of the agent");
    assert.ok(!existsSync(join(repo, "three.txt")));
  } finally {
    await over();
  }
});

test("a task that was finished in this folder stays so when its agent's program or LEMON has ended since", async () => {
  const { box, project, page, work, agents, again, over } = await begun();
  const client = new Client(box.root);
  try {
    const one = { write: { path: "one.txt", text: "1\n" } };
    agents.scenario("claude", [{ expect: "user" }, one, { result: "One file." }]);
    await give(page, { task: "Write one file", agent: "Claude Code", place: "This folder" });
    const finished = (panel) => panel.getByText("Finished", { exact: true });
    await finished(work).waitFor({ timeout: 20_000 });
    // Its program goes away while it waits for the next message.
    const [agent] = agents.agentPids();
    process.kill(agent, "SIGKILL");
    const isOver = async () => (await client.rpc("app.state", { project })).calls[0].ended !== null;
    await waitFor(isOver, "the end of the conversation");
    await delay(500);
    assert.ok(await finished(work).isVisible());
    await client.close();
    const next = await again();
    await next.locator(".timeline-head").filter({ hasText: "Write one file" }).click();
    await finished(next.locator(".start-work")).waitFor();
  } finally {
    await client.close();
    await over();
  }
});

test("a message that the agent never read stands in the field again, for the next conversation", async () => {
  const { page, work, agents, over } = await begun();
  try {
    // Its program ends before it reads anything: the host has written the message by then.
    const ends = [{ sleep: 1_500 }, { exit: 3 }];
    agents.scenario("claude", ends);
    await give(page, { task: "Write one file", agent: "Claude Code", place: "A copy" });
    const failed = work.getByText(/^Failed/);
    await failed.waitFor({ timeout: 20_000 });
    agents.scenario("claude", ends);
    const field = page.getByRole("textbox", { name: "Message to Claude Code" });
    const words = "One line is enough";
    await field.fill(words);
    await field.press("Enter");
    const message = work.getByRole("listitem").filter({ hasText: words });
    await message.getByText("Claude Code did not get this message").waitFor({ timeout: 20_000 });
    assert.equal(await field.inputValue(), words);
    await failed.waitFor();

    agents.scenario("claude", [
      { expect: "user" },
      { text: "One line or two?" },
      { expect: "steer" },
      { write: { path: "one.txt", text: "1\n" } },
      { text: "One file with one line." },
      { result: "One file." },
    ]);
    await calm();
    await work.getByRole("button", { name: "Try again", exact: true }).click();
    await work.getByText("One line or two?").waitFor({ timeout: 20_000 });
    assert.equal(await field.inputValue(), words, "it is still the person's");
    await calm();
    await field.press("Enter");
    await work.getByText("One file with one line.").waitFor({ timeout: 20_000 });
    await work.getByText("Finished, not applied yet").waitFor({ timeout: 30_000 });
    assert.equal(await field.inputValue(), "");
    assert.equal(await work.getByRole("listitem").filter({ hasText: words }).count(), 1);
    assert.equal(await work.getByText("did not get this message").count(), 0);

    // In Lite the result waits for the person at the last words that its agent got.
    await page.getByRole("radio", { name: "Lite" }).click();
    const waits = page.locator(".lite-block.lite-waiting");
    await waits.waitFor();
    assert.match(await wordsOf(waits), /^One line is enough .*Asks to apply to main Waiting/);
  } finally {
    await over();
  }
});

function isAlive(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
