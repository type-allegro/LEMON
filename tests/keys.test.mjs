// The host's private files are private to one account (docs/remote.md, decision 1).
// Unix: mode 0600. Windows: an access list of its own, protected, with three entries.
// Every root is a fresh temporary folder, started with the real host program.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { binary, scratch, serve } from "./host.mjs";

const windows = process.platform === "win32";

/** A temporary root that goes away with the test. */
function workspace(t, name = "keys") {
  const dir = scratch(name);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs one `lemonade-host` command; the code of a pairing is never printed here. */
function host(args) {
  const result = spawnSync(binary, args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

/** A host root that holds one pairing: the file is made by `pair add`. */
function pairing(dir) {
  const other = join(dir, "other");
  const code = JSON.parse(
    host(["pair", "code", "--address", "127.0.0.1", "--port", "47123", "--root", other, "--json"]),
  ).code;
  host(["pair", "add", "--name", "laptop", "--code", code, "--root", join(dir, "host"), "--json"]);
  const folder = join(dir, "host", "peers");
  const [file] = readdirSync(folder).filter((name) => name.endsWith(".json"));
  assert.ok(file, "pair add wrote a pairing file");
  return join(folder, file);
}

/** The key files and the pairing file of a root that has been served and paired. */
function privateFiles(root, pairingFile) {
  return [
    join(root, "identity", "peer.key"),
    join(root, "local", "identity", "peer.key"),
    pairingFile,
  ];
}

/** The owner, the protection and every rule of a file, read with Get-Acl. */
function acl(paths) {
  const script =
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
    "$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name; " +
    "$out = @(foreach ($f in @($env:KEYS_FILES -split '\\|')) { $a = Get-Acl -LiteralPath $f; " +
    "@{ file = $f; owner = [string]$a.Owner; protected = [bool]$a.AreAccessRulesProtected; " +
    "rules = @($a.Access | ForEach-Object { @{ who = [string]$_.IdentityReference; " +
    "inherited = [bool]$_.IsInherited; type = [string]$_.AccessControlType; " +
    "rights = [string]$_.FileSystemRights } }) } }); " +
    "[Console]::Out.Write((ConvertTo-Json -Compress -Depth 5 @{ me = $me; files = $out }))";
  const env = { ...process.env, KEYS_FILES: paths.join("|") };
  for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
  const text = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, env },
  );
  return JSON.parse(text);
}

/** Exactly the user, SYSTEM and Administrators, each with full control, none inherited. */
function assertPrivate(read, label) {
  assert.equal(read.files.length, 3, label);
  for (const file of read.files) {
    const what = `${label}: ${file.file}`;
    assert.equal(file.protected, true, `${what} keeps no inherited entry`);
    assert.equal(
      file.owner.toLowerCase(),
      read.me.toLowerCase(),
      `${what} belongs to the current user`,
    );
    assert.deepEqual(
      file.rules.map((rule) => rule.who.toLowerCase()).sort(),
      [read.me, "NT AUTHORITY\\SYSTEM", "BUILTIN\\Administrators"]
        .map((name) => name.toLowerCase())
        .sort(),
      `${what} lists three identities`,
    );
    for (const rule of file.rules) {
      assert.equal(rule.inherited, false, `${what}: ${rule.who} is not inherited`);
      assert.equal(rule.type, "Allow", `${what}: ${rule.who}`);
      assert.match(rule.rights, /FullControl/, `${what}: ${rule.who}`);
    }
  }
}

test(
  "Windows: the key files and a pairing file have an access list of their own",
  { skip: windows ? false : "Access lists are read on Windows only; Unix checks mode 0600." },
  async (t) => {
    const dir = workspace(t);
    const root = join(dir, "host");
    const running = await serve(root);
    await running.stop();
    // `pair add` refuses while a host runs on the root.
    const files = privateFiles(root, pairing(dir));
    for (const path of files) assert.ok(existsSync(path), `${path} exists after one start`);
    assertPrivate(acl(files), "after the first start");

    // Files that exist already get the list at the next start (here: a file that lost it).
    for (const path of files.slice(0, 2)) {
      execFileSync("icacls.exe", [path, "/reset"], { windowsHide: true, stdio: "ignore" });
    }
    const reset = acl(files.slice(0, 2));
    assert.ok(
      reset.files.every((file) => file.rules.some((rule) => rule.inherited)),
      "the reset gave the key files their inherited rules back",
    );
    const again = await serve(root);
    await again.stop();
    assertPrivate(acl(files), "after the next host start");

    // The client start reads the key too: a client root made by an older build is repaired.
    execFileSync("icacls.exe", [files[0], "/reset"], { windowsHide: true, stdio: "ignore" });
    host(["identity", "--root", root]);
    assertPrivate(acl(files), "after the next client start");
  },
);

test(
  "Unix: the key files and a pairing file have mode 0600",
  { skip: windows ? "Mode bits are checked on Unix only; Windows reads access lists." : false },
  async (t) => {
    const dir = workspace(t);
    const root = join(dir, "host");
    const running = await serve(root);
    await running.stop();
    for (const path of privateFiles(root, pairing(dir))) {
      assert.equal(statSync(path).mode & 0o777, 0o600, path);
    }
  },
);
