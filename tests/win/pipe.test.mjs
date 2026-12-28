// The host's pipe (docs/desktop.md chapter 9 and docs/extension.md section 2.3): only this user opens
// it, a client may go away at any moment, and one data folder has one host however it is spelled.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readdirSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  Client,
  ONLY_WINDOWS,
  appHost,
  binary,
  cleanup,
  ensureHost,
  environment,
  runAlone,
  scratch,
} from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

/** The pipe of a data folder. */
function pipeOf(root) {
  const real = `\\\\?\\${realpathSync.native(root)}`.toLowerCase();
  const key = createHash("sha256").update(real).digest("hex").slice(0, 32);
  return `\\\\.\\pipe\\lemonade-${key}`;
}

/** A host in a data folder with a space and Korean letters. */
async function start(t) {
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("pipe")), "내 폴더", "Data 데이터");
  mkdirSync(root, { recursive: true });
  return appHost(t, { root, clean });
}

/** Opens the pipe. Null when every place in it is taken at this moment. */
function open(pipe) {
  return new Promise((done) => {
    const socket = createConnection(pipe);
    socket.once("connect", () => done(socket));
    socket.once("error", () => done(null));
  });
}

/** FILE_ALL_ACCESS: every right a file or a pipe has. */
const ALL = 0x1f01ff;

/** What Windows says of who may do what: `get` is the PowerShell that puts the list into `$list`. */
function access(get) {
  const script = `$ErrorActionPreference = 'Stop'
${get}
$sid = [System.Security.Principal.SecurityIdentifier]
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$rules = @($list.GetAccessRules($true, $true, $sid) | ForEach-Object {
  $rights = if ($_.PSObject.Properties['PipeAccessRights']) { $_.PipeAccessRights } else { $_.FileSystemRights }
  @{ sid = $_.IdentityReference.Value; kind = [string]$_.AccessControlType; rights = [int]$rights; inherited = $_.IsInherited }
})
ConvertTo-Json -Depth 4 @{ me = $me; owner = $list.GetOwner($sid).Value; rules = $rules }`;
  const args = ["-NoProfile", "-NonInteractive", "-Command", script];
  return JSON.parse(execFileSync("powershell.exe", args, { encoding: "utf8", windowsHide: true }));
}

/** This user, SYSTEM and the administrators may do everything, and nobody else anything. */
function assertPrivate({ me, rules }) {
  const sort = (list) => [...list].sort((a, b) => (a.sid < b.sid ? -1 : 1));
  const expected = [me, "S-1-5-18", "S-1-5-32-544"].map((sid) => ({
    sid,
    kind: "Allow",
    rights: ALL,
    inherited: false,
  }));
  assert.deepEqual(sort(rules), sort(expected));
}

test("only this user, the system and administrators open it", { skip: ONLY_WINDOWS }, async (t) => {
  const { root, client } = await start(t);
  const name = pipeOf(root).slice("\\\\.\\pipe\\".length);
  assert.ok(readdirSync("\\\\.\\pipe\\").includes(name), "the pipe has the name of its folder");
  const list = access(`$pipe = [System.IO.Pipes.NamedPipeClientStream]::new('.', '${name}', 'InOut')
$pipe.Connect(5000)
$list = $pipe.GetAccessControl()`);
  assertPrivate(list);
  await client.rpc("hello");
});

test("the key of this computer has the same list", { skip: ONLY_WINDOWS }, async (t) => {
  const { root, client } = await start(t);
  await client.rpc("hello");
  const key = join(root, "identity", "peer.key");
  const list = access(`$list = [System.IO.File]::GetAccessControl('${key.replaceAll("'", "''")}')`);
  assertPrivate(list);
  assert.ok([list.me, "S-1-5-18", "S-1-5-32-544"].includes(list.owner), list.owner);
});

test("clients that go away at once do not end the host", { skip: ONLY_WINDOWS }, async (t) => {
  const { root, client, process: host } = await start(t);
  const pipe = pipeOf(root);
  // Without a word, in the middle of the greeting, and many at once.
  for (let i = 0; i < 200; i++) (await open(pipe))?.destroy();
  for (let i = 0; i < 20; i++) {
    const socket = await open(pipe);
    socket?.end("half of a greeting");
  }
  await Promise.all(
    Array.from({ length: 50 }, async () => {
      const socket = await open(pipe);
      await delay(5);
      socket?.destroy();
    }),
  );
  // Closed right after it was opened, before the host could look.
  let opened = 0;
  for (const end = Date.now() + 3_000; Date.now() < end;)
    try {
      closeSync(openSync(pipe, "r+"));
      opened += 1;
    } catch (error) {
      // Every place is taken at this moment. Without a host there is no pipe at all.
      if (error.code === "ENOENT") break;
    }
  t.diagnostic(`${opened} connections of no length`);
  assert.equal(host.exitCode, null, "the host still runs");
  await client.rpc("hello");
  const next = new Client(root);
  assert.equal((await next.rpc("hello")).host, (await client.rpc("hello")).host);
  await next.close();
});

test("a client that goes away in the middle of an answer", { skip: ONLY_WINDOWS }, async (t) => {
  const { root, client, process: host } = await start(t);
  for (const wait of [0, 1, 5, 20]) {
    const some = Array.from({ length: 8 }, () => new Client(root));
    await Promise.all(some.map((one) => one.rpc("hello")));
    const asked = some.map((one) => one.rpc("journal.wait", { after: 0, timeoutMs: 200 }));
    const over = Promise.allSettled(asked);
    await delay(wait);
    for (const one of some) one.child.kill("SIGKILL");
    await over;
  }
  assert.equal(host.exitCode, null);
  await client.rpc("hello");
});

test(
  "ten programs that ask within a second are all answered",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const { root } = await start(t);
    for (let round = 0; round < 5; round++) {
      const some = Array.from({ length: 10 }, () => new Client(root));
      const answers = await Promise.all(some.map((one) => one.rpc("hello")));
      assert.equal(new Set(answers.map(({ host }) => host)).size, 1);
      await Promise.all(some.map((one) => one.close()));
    }
  },
);

test("one folder has one host, however it is spelled", { skip: ONLY_WINDOWS }, async (t) => {
  const { root, client, process: host } = await start(t);
  const hello = await client.rpc("hello");
  const spelled = [
    root,
    root.toUpperCase(),
    root.toLowerCase(),
    root.replaceAll("\\", "/"),
    `${root}\\`,
    join(root, "..") + "\\.\\Data 데이터",
  ];
  for (const same of spelled) {
    const second = spawn(binary, ["serve", "--root", same, "--window", "on"], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: environment(null),
    });
    const [code] = await once(second, "exit");
    assert.notEqual(code, 0, same);
    const other = new Client(same);
    assert.equal((await other.rpc("hello")).started, hello.started, same);
    await other.close();
  }
  assert.equal(host.exitCode, null);
  // Many that start at the same moment leave one.
  const starts = Array.from({ length: 6 }, () =>
    runAlone(binary, ["start", "--root", root, "--window", "on"]),
  );
  const pids = (await Promise.all(starts)).map(({ stdout }) => Number(stdout.trim()));
  await delay(1500);
  const alive = pids.filter((pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  });
  assert.deepEqual(alive, []);
  assert.equal((await client.rpc("hello")).started, hello.started);
});
