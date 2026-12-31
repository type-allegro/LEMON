// What the person sees when the host or its records are lost, or belong to a newer LEMON
// (docs/desktop.md sections 14.1, 14.3, 16.1 and 16.2): the real window with the real host and the hooks
// of an agent.
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runHook, startHook } from "../app/support.mjs";
import { sent } from "../app/stand-in-host.mjs";
import { scratch, serve } from "../host.mjs";
import { ends, goesOn, halts, hostOf, keepsOpen } from "../stable/system.mjs";
import { act, appEnv, dispose, launch, makeBox, result, waitFor, withApp, within } from "./app.mjs";
import { playHost } from "./played.mjs";

const STORE = "journal.sqlite";

/** The hook of a conversation in which the person typed `/lemon app`. Resolves its folder. */
async function called(box, conversation) {
  const cwd = join(realpathSync(box.dir), "project " + conversation);
  mkdirSync(cwd, { recursive: true });
  const payload = sent("claude-code", "UserPromptExpansion", { session_id: conversation, cwd });
  const { code } = await runHook(box.root, "claude-code", payload, { env: appEnv(box) });
  assert.equal(code, 0);
  return cwd;
}

/** Kills the host of the window, and waits until the next one is there. */
async function killHost(page, box) {
  const host = await hostOf(box.root);
  await page.evaluate(() => {
    window.states = [];
    window.lemonade.on((event) => event.type === "host" && window.states.push(event.host.state));
  });
  assert.ok(await ends(host), "the host ran");
  await waitFor(
    () => page.evaluate(() => window.states.join(" ") === "ready away ready"),
    "the host to go and come back",
    15_000,
  );
}

test("a request whose host was killed waits on at the next one, and both it and the one after are answered here", async () => {
  await withApp(async ({ page, box }) => {
    const cwd = await called(box, "lost-1");
    const ask = (command) =>
      startHook(
        box.root,
        "claude-code",
        sent("claude-code", "PermissionRequest", {
          ...{ session_id: "lost-1", cwd, tool_name: "Bash", tool_input: { command } },
        }),
        { env: appEnv(box) },
      );
    const asks = page.locator(".asks");
    const open = async () =>
      (await result(page, "app.state")).requests.filter(({ state }) => state === "open");
    /** The person allows the only request that can be allowed, and its hook tells the agent. */
    const allows = async (hook) => {
      await asks.getByRole("button", { name: "Allow once" }).click();
      const { code, json } = await within(hook.done, 5_000, "the answer");
      assert.equal(code, 0);
      assert.deepEqual(json.hookSpecificOutput.decision, { behavior: "allow" });
      await waitFor(async () => (await open()).length === 0, "the end of the request");
    };
    const lost = ask("npm install left-pad");
    await asks.getByText("npm install left-pad", { exact: true }).waitFor();
    const [before] = await open();
    await killHost(page, box);
    // "A hook whose host went away without letting it go looks for the next host for 20 s and waits on
    // there with the same request" (docs/inside.md section 10).
    const isBack = async () => (await open()).some(({ can }) => can.includes("allow"));
    await waitFor(isBack, "the request in the next host", 20_000);
    // A host that began just now first says of it that it waits in the terminal, until its hook is there
    // (docs/desktop.md section 7.2). From then on it stays answerable.
    await delay(1_000);
    assert.deepEqual(
      (await open()).map(({ id, can }) => [id, can.includes("allow")]),
      [[before.id, true]],
      "the same request, once",
    );
    assert.equal(lost.child.exitCode, null, "its hook waits on");
    assert.equal(await asks.getByText("Waiting in Claude Code").count(), 0);
    await allows(lost);

    const next = ask("npm test");
    await asks.getByText("npm test", { exact: true }).waitFor();
    // A second press within 0.7 s does nothing (docs/desktop.md section 7.12).
    await delay(700);
    await allows(next);
  });
});

/** A store with a WAL beside it, as a host leaves it that is killed: its three files in `folder`. */
function leavesStore(folder) {
  const from = scratch("store");
  const db = new DatabaseSync(join(from, STORE));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE one (words TEXT)");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO one VALUES ('kept in the WAL')");
  for (const end of ["", "-wal", "-shm"])
    copyFileSync(join(from, STORE + end), join(folder, STORE + end));
  db.close();
  rmSync(from, { recursive: true, force: true });
}

test("records that cannot be read are kept, the window says where, and new ones begin", async () => {
  const box = makeBox();
  leavesStore(box.root);
  const damaged = "These are no records.\n".repeat(500);
  writeFileSync(join(box.root, STORE), damaged, { mode: 0o600 });
  const wal = readFileSync(join(box.root, STORE + "-wal"));
  assert.ok(wal.includes("kept in the WAL"));
  // As a backup reads it, on Windows: then nobody can remove or change this file.
  const held = await keepsOpen(join(box.root, STORE + "-shm"));
  try {
    const first = await launch(box, { ready: false });
    const line = (page) => page.locator(".ui-notice", { hasText: "could not read its records" });
    await line(first.page).waitFor();
    const kept = readdirSync(box.root).filter((name) =>
      /^journal\.sqlite\.damaged-\d+$/.test(name),
    );
    assert.equal(kept.length, 1);
    assert.equal(readFileSync(join(box.root, kept[0]), "utf8"), damaged);
    assert.ok(readFileSync(join(box.root, kept[0] + "-wal")).equals(wal), "with its WAL");
    await line(first.page).getByText(join(box.root, kept[0])).waitFor();
    await held.stop();
    // The new records take what comes.
    const cwd = await called(box, "lost-2");
    const isThere = async () =>
      (await result(first.page, "app.state")).projects.some((project) => project.root === cwd);
    await waitFor(isThere, "the project of the call");
    await line(first.page).getByRole("button").last().click();
    await line(first.page).waitFor({ state: "detached" });
    await first.close();
    // It is said once.
    const next = await launch(box);
    await next.page.getByText("project lost-2").first().waitFor();
    assert.equal(await line(next.page).count(), 0);
    await next.close();
  } finally {
    await held.stop();
    await dispose(box);
  }
});

test("a window that meets a newer LEMON says so and touches neither its program nor its records", async () => {
  const box = makeBox();
  const bin = join(box.root, "bin");
  // Newer than this window can speak with. It lies where an install puts it.
  const newer = { version: "9.0.0", app: 2 };
  const host = playHost(bin, { now: newer, next: newer });
  writeFileSync(join(bin, "version"), "9.0.0\n");
  leavesStore(box.root);
  const files = [host.program, join(bin, "version")];
  for (const end of ["", "-wal", "-shm"]) files.push(join(box.root, STORE + end));
  const bytes = () => files.map((file) => readFileSync(file));
  const before = bytes();
  const about = async (options, which) => {
    const { page, close } = await launch(box, { ready: false, ...options });
    const card = page.locator(".versions-card");
    await card.getByRole("heading", { name: "Install the newer LEMON" }).waitFor();
    await card.getByText("9.0.0", { exact: true }).waitFor();
    await close();
    for (const [n, now] of bytes().entries())
      assert.ok(now.equals(before[n]), `${files[n]}, a newer one that ${which}`);
  };
  try {
    // The program of the window reaches the played host only when it is a played one too.
    await about({ env: { LEMONADE_HOST_BIN: host.program } }, "runs");
    host.write(null);
    await about({}, "is only installed");
  } finally {
    host.write(null);
    await dispose(box);
  }
});

test("a host that stands still is named, with what the list of the system's programs calls it", async () => {
  const box = makeBox();
  const { process: child, client } = await serve(box.root, undefined, appEnv(box));
  let host = null;
  try {
    host = await hostOf(box.root);
    await client.close();
    assert.ok(await halts(host));
    const { page, close } = await launch(box, { ready: false });
    const name = process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host serve";
    const notice = page.locator(".ui-notice");
    // The window asks it for twenty seconds before it says so.
    const says = (text) => notice.getByText(text).waitFor({ timeout: 45_000 });
    await says("LEMON’s background program did not start.");
    await says(`End its process, ${name}, and start again.`);
    const korean = await act(page, { do: "settings", change: { language: "ko" } });
    assert.ok(korean.ok, JSON.stringify(korean));
    await says("LEMON 호스트가 시작되지 않았습니다.");
    await says(`${name} 프로세스를 종료하고 다시 시작하세요.`);
    // The person does what it says.
    assert.ok(await ends(host));
    await notice.getByRole("button", { name: "다시 시작" }).click();
    await page.locator('.window[data-host="ready"]').waitFor({ timeout: 30_000 });
    await close();
  } finally {
    // Whatever failed, the host that was started here ends: the tests would wait for it for ever.
    if (host !== null) await goesOn(host);
    child.kill("SIGKILL");
    await dispose(box);
  }
});
