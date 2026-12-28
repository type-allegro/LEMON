// The pair subcommands of lemonade-host (docs/remote.md, section 2), run as the real binary.
// Every root is a fresh temporary folder (inside the user profile on Windows). The
// environment of this process is never changed: a child gets its own environment.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { binary, identity, scratch, serve } from "./host.mjs";

const FINGERPRINT = "[0-9A-F]{4}(?:-[0-9A-F]{4}){3}";
const REF = "[ch]-[0-9a-f]{16}";
const SENTENCE = {
  incomplete: "The pairing code is incomplete. Copy all of it again.",
  typo: "The pairing code has a typo. Copy it again.",
  notACode: "This is not a LEMON pairing code.",
  otherVersion: "This pairing code comes from a different LEMON version.",
  own: "This is this device's own code. Paste the code shown on the other device.",
  foreign:
    "This host code was made for a different device. Make a new code here and paste it on the host again.",
  clientCode: "This is a client code. Paste it on the host.",
  hostCode: "This is a host code. Paste it on the client.",
  badAddress: "Choose a private, loopback or tailnet address and a port from 1024.",
  badLabel: "Use a name of 1 to 64 bytes without control characters.",
  labelIsRef: "That name looks like a device ID. Choose another name.",
  duplicate: "A paired device already has that name. Choose another name or use --replace.",
  clientLimit: "This host already has 4 paired clients. Remove one first.",
  hostLimit: "This client already has 8 paired hosts. Remove one first.",
  notFound: "No paired device has that name.",
  ambiguous: "A paired client and a paired host have that name. Use its ID.",
  running: "Stop the LEMON host first.",
  files: "LEMON could not read or write its pairing files.",
  noRoot: "LEMON could not find its data folder. Give one with --root.",
  relativeRoot: "Give --root as an absolute folder path.",
};

// ---------------------------------------------------------------- helpers

const outputs = []; // every result of every command, scanned at the end
const privateKeys = new Set(); // hex of every private key a root held

function run(args, env) {
  const result = spawnSync(binary, args, { encoding: "utf8", windowsHide: true, env });
  assert.equal(result.error, undefined);
  const root = args.includes("--root") ? args[args.indexOf("--root") + 1] : undefined;
  if (root && existsSync(join(root, "identity", "peer.key"))) {
    privateKeys.add(
      readFileSync(join(root, "identity", "peer.key"))
        .subarray(0, 32)
        .toString("hex"),
    );
  }
  const done = { status: result.status, out: result.stdout, err: result.stderr, args };
  outputs.push(done);
  return done;
}

/** A command with --root. */
const pair = (root, ...args) => run(["pair", ...args, "--root", root]);

/** The single JSON line of a successful `--json` command. */
function ok(root, ...args) {
  const result = pair(root, ...args, "--json");
  assert.equal(result.status, 0, result.out + result.err);
  assert.equal(result.err, "");
  assert.match(result.out, /^[^\n]+\n$/, "exactly one line");
  return JSON.parse(result.out);
}

/** A successful text command: stdout only. */
function okText(root, ...args) {
  const result = pair(root, ...args);
  assert.equal(result.status, 0, result.out + result.err);
  assert.equal(result.err, "");
  return result.out;
}

/** A refusal without --json: exit 1, the sentence on stderr, nothing on stdout. */
function refuses(result, sentence) {
  assert.equal(result.status, 1, result.out + result.err);
  assert.equal(result.out, "");
  assert.equal(result.err, sentence + "\n");
}

/** The same refusal with --json: one line on stdout, nothing on stderr. */
function refusesJson(root, args, sentence) {
  const result = pair(root, ...args, "--json");
  assert.equal(result.status, 1, result.out + result.err);
  assert.equal(result.err, "");
  assert.equal(result.out, JSON.stringify({ error: sentence }) + "\n");
}

const digits = (publicKeyHex) =>
  createHash("sha256").update(Buffer.from(publicKeyHex, "hex")).digest("hex").slice(0, 16);
const fingerprintOf = (publicKeyHex) => digits(publicKeyHex).toUpperCase().match(/.{4}/g).join("-");
const refOf = (role, publicKeyHex) => `${role}-${digits(publicKeyHex)}`;

/** Every file under a folder, relative and sorted. */
function tree(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true })
    .map((name) => name.replaceAll("\\", "/"))
    .sort();
}

function files(root) {
  return tree(root)
    .map((name) => ({ name, path: join(root, name) }))
    .filter((entry) => statSync(entry.path).isFile());
}

function readProfile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function workspace(t, name = "pair") {
  const dir = scratch(name);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A client root and the code it shows. */
function clientWithCode(dir, name, port) {
  const root = join(dir, name);
  const made = ok(
    root,
    "code",
    "--address",
    "127.0.0.1",
    ...(port ? ["--port", String(port)] : []),
  );
  return { root, ...made };
}

/** Pairs a client with a host root, both halves. Returns the two entries. */
function pairBoth(client, hostRoot, hostLabel, clientLabel) {
  const onHost = ok(hostRoot, "add", "--name", clientLabel, "--code", client.code);
  const onClient = ok(
    client.root,
    "add",
    "--name",
    hostLabel,
    "--expect",
    "host",
    "--code",
    onHost.code,
  );
  return { onHost, onClient };
}

function flip(code) {
  const at = Math.floor(code.length / 2);
  return code.slice(0, at) + (code[at] === "0" ? "1" : "0") + code.slice(at + 1);
}

// ---------------------------------------------------------------- R1

test("pairing codes pair two roots without moving a private key", async (t) => {
  const dir = workspace(t);
  const clientRoot = join(dir, "laptop");
  const hostRoot = join(dir, "desktop");

  // (1) The client shows its code.
  const made = ok(clientRoot, "code", "--address", "127.0.0.1", "--port", "47123");
  const clientKey = identity(clientRoot);
  assert.match(made.code, /^lemonc1[0-9a-f]{84}$/);
  assert.equal(made.fingerprint, fingerprintOf(clientKey));
  assert.deepEqual([made.address, made.port], ["127.0.0.1", 47123]);

  // (2) The host pastes it and gets a code for the client.
  const onHost = ok(hostRoot, "add", "--name", "laptop", "--code", made.code);
  const hostKey = identity(hostRoot);
  assert.equal(onHost.role, "client");
  assert.equal(onHost.ref, refOf("c", clientKey));
  assert.equal(onHost.fingerprint, made.fingerprint, "the host shows the client's fingerprint");
  assert.match(onHost.code, /^lemonh1[0-9a-f]{100}$/);

  // (3) The client pastes that.
  const onClient = ok(
    clientRoot,
    "add",
    "--name",
    "desktop",
    "--expect",
    "host",
    "--code",
    onHost.code,
  );
  assert.equal(onClient.role, "host");
  assert.equal(onClient.ref, refOf("h", hostKey));
  assert.equal(onClient.fingerprint, fingerprintOf(hostKey));
  assert.equal(
    onClient.fingerprint,
    ok(hostRoot, "list").self.fingerprint,
    "the fingerprint printed on the client is the host's own self line",
  );
  assert.equal(ok(clientRoot, "list").self.fingerprint, made.fingerprint);

  // Each side holds the other's public key and nothing else secret.
  assert.deepEqual(tree(join(hostRoot, "peers")), [`${onHost.ref}.json`]);
  assert.deepEqual(tree(join(clientRoot, "hosts")), [`${onClient.ref}.json`]);
  assert.deepEqual(readProfile(join(hostRoot, "peers", `${onHost.ref}.json`)), {
    name: "laptop",
    client: "127.0.0.1",
    host: "127.0.0.1",
    port: 47123,
    peerKey: clientKey,
  });
  assert.deepEqual(readProfile(join(clientRoot, "hosts", `${onClient.ref}.json`)), {
    name: "desktop",
    client: "127.0.0.1",
    host: "127.0.0.1",
    port: 47123,
    peerKey: hostKey,
  });

  for (const [root, own, other] of [
    [clientRoot, clientKey, hostKey],
    [hostRoot, hostKey, clientKey],
  ]) {
    const secret = readFileSync(join(root, "identity", "peer.key"));
    assert.equal(secret.length, 64);
    assert.equal(secret.subarray(32).toString("hex"), own);
    const privateBytes = secret.subarray(0, 32);
    assert.notEqual(privateBytes.toString("hex"), other);
    for (const file of files(root)) {
      if (file.name.startsWith("identity/")) continue;
      const bytes = readFileSync(file.path);
      const text = bytes.toString("latin1").toLowerCase();
      assert.ok(!bytes.includes(privateBytes), `${file.name} holds private key bytes`);
      assert.ok(
        !text.includes(privateBytes.toString("hex")),
        `${file.name} holds a private key in hex`,
      );
    }
  }
  for (const result of outputs) {
    for (const secret of privateKeys) {
      assert.ok(
        !(result.out + result.err).toLowerCase().includes(secret),
        "a command printed a private key",
      );
    }
  }
});

// ---------------------------------------------------------------- R2

test("wrong pastes store nothing", async (t) => {
  const dir = workspace(t);
  const a = clientWithCode(dir, "client-a");
  const c = clientWithCode(dir, "client-c");
  const hostRoot = join(dir, "host-b");
  const otherHost = join(dir, "host-d");
  const hostCodeForC = ok(hostRoot, "add", "--name", "C", "--code", c.code).code;
  const hostCodeForA = ok(otherHost, "add", "--name", "A", "--code", a.code).code;

  const snapshot = (root) => ({ list: ok(root, "list"), tree: tree(root) });
  const cases = [
    // [root, args after "add --name X", sentence]
    [hostRoot, ["--code", a.code.slice(0, -2)], SENTENCE.incomplete],
    [hostRoot, ["--code", "lemonc1"], SENTENCE.incomplete],
    [hostRoot, ["--code", flip(a.code)], SENTENCE.typo],
    [hostRoot, ["--code", "lemonx1" + a.code.slice(7)], SENTENCE.notACode],
    [hostRoot, ["--code", "hello world"], SENTENCE.notACode],
    [hostRoot, ["--code", "lemonc2" + a.code.slice(7)], SENTENCE.otherVersion],
    // wrong role: a client code with --expect host, and a host code with --expect client
    [hostRoot, ["--expect", "host", "--code", a.code], SENTENCE.clientCode],
    [a.root, ["--expect", "client", "--code", hostCodeForA], SENTENCE.hostCode],
    // own code: a client's own code, and a host's own host code
    [a.root, ["--code", a.code], SENTENCE.own],
    [hostRoot, ["--code", hostCodeForC], SENTENCE.own],
    // foreign: a host code that was made for client C, pasted on client A
    [a.root, ["--expect", "host", "--code", hostCodeForC], SENTENCE.foreign],
  ];
  for (const [root, args, sentence] of cases) {
    const before = snapshot(root);
    refuses(pair(root, "add", "--name", "X", ...args), sentence);
    refusesJson(root, ["add", "--name", "X", ...args], sentence);
    assert.deepEqual(snapshot(root), before, `${sentence} changed ${root}`);
  }
  // The code can be spaced and dashed as people copy it; this one is fine.
  const spaced = a.code.replace(/(.{8})/g, "$1 - ").toUpperCase();
  assert.equal(
    ok(otherHost, "add", "--name", "A", "--code", spaced).ref,
    refOf("c", identity(a.root)),
  );
});

// ---------------------------------------------------------------- forms

test("text and JSON forms of the five commands", async (t) => {
  const dir = workspace(t);
  const clientRoot = join(dir, "client");
  const hostRoot = join(dir, "host");

  // pair code
  const codeText = okText(clientRoot, "code", "--address", "127.0.0.1");
  const clientFp = fingerprintOf(identity(clientRoot));
  assert.match(codeText, new RegExp(`^(lemonc1[0-9a-f]{84})\\nfingerprint ${clientFp}\\n$`));
  const code = codeText.split("\n")[0];
  const codeJson = ok(clientRoot, "code", "--address", "127.0.0.1");
  assert.deepEqual(codeJson, { code, fingerprint: clientFp, address: "127.0.0.1", port: 47100 });
  assert.deepEqual(ok(clientRoot, "code", "--address", "10.1.2.3", "--port", "50000").port, 50000);

  // pair add, a client code
  const addText = okText(hostRoot, "add", "--name", "Laptop", "--code", code);
  const clientRef = refOf("c", identity(clientRoot));
  assert.match(
    addText,
    new RegExp(
      `^paired client Laptop ${clientRef} fingerprint ${clientFp}\\npaste on the client: (lemonh1[0-9a-f]{100})\\n$`,
    ),
  );
  const reply = addText.split("paste on the client: ")[1].trim();
  const addJson = ok(hostRoot, "add", "--name", "Laptop", "--code", code);
  assert.deepEqual(addJson, {
    role: "client",
    label: "Laptop",
    ref: clientRef,
    fingerprint: clientFp,
    code: reply,
  });

  // pair add, a host code: no "code" key and one line of text
  const hostRef = refOf("h", identity(hostRoot));
  const hostFp = fingerprintOf(identity(hostRoot));
  assert.equal(
    okText(clientRoot, "add", "--name", "Desk", "--expect", "host", "--code", reply),
    `paired host Desk ${hostRef} fingerprint ${hostFp}\n`,
  );
  assert.deepEqual(ok(clientRoot, "add", "--name", "Desk", "--expect", "host", "--code", reply), {
    role: "host",
    label: "Desk",
    ref: hostRef,
    fingerprint: hostFp,
  });

  // pair list, on both sides
  assert.equal(
    okText(hostRoot, "list"),
    `self ${hostFp}\nclient Laptop ${clientRef} 127.0.0.1:47100\n`,
  );
  assert.deepEqual(ok(hostRoot, "list"), {
    self: { fingerprint: hostFp },
    clients: [
      { label: "Laptop", ref: clientRef, fingerprint: clientFp, address: "127.0.0.1", port: 47100 },
    ],
    hosts: [],
  });
  assert.equal(okText(clientRoot, "list"), `self ${clientFp}\nhost Desk ${hostRef} 127.0.0.1\n`);
  assert.deepEqual(ok(clientRoot, "list"), {
    self: { fingerprint: clientFp },
    clients: [],
    hosts: [
      { label: "Desk", ref: hostRef, fingerprint: hostFp, address: "127.0.0.1", port: 47100 },
    ],
  });

  // pair add --address overrides the host's own address, which must be allowed
  const second = clientWithCode(dir, "second");
  const overridden = ok(
    join(dir, "other-host"),
    "add",
    "--name",
    "S",
    "--code",
    second.code,
    "--address",
    "10.9.8.7",
  );
  assert.equal(
    readProfile(join(dir, "other-host", "peers", `${overridden.ref}.json`)).host,
    "10.9.8.7",
  );
  refuses(
    pair(
      join(dir, "other-host"),
      "add",
      "--name",
      "T",
      "--code",
      second.code,
      "--address",
      "8.8.8.8",
    ),
    SENTENCE.badAddress,
  );

  // pair remove
  assert.equal(okText(hostRoot, "remove", "--name", "laptop"), `removed Laptop ${clientRef}\n`);
  assert.deepEqual(ok(hostRoot, "list").clients, []);
  ok(hostRoot, "add", "--name", "Laptop", "--code", code);
  assert.deepEqual(ok(hostRoot, "remove", "--name", "LAPTOP"), {
    removed: clientRef,
    label: "Laptop",
  });
  refuses(pair(hostRoot, "remove", "--name", "Laptop"), SENTENCE.notFound);
  refusesJson(hostRoot, ["remove", "--name", "Laptop"], SENTENCE.notFound);

  // pair rotate
  const rotatedText = okText(hostRoot, "rotate");
  assert.match(rotatedText, new RegExp(`^fingerprint ${FINGERPRINT}\\n$`));
  const rotated = ok(hostRoot, "rotate");
  assert.deepEqual(Object.keys(rotated), ["fingerprint"]);
  assert.match(rotated.fingerprint, new RegExp(`^${FINGERPRINT}$`));
  assert.equal(ok(hostRoot, "list").self.fingerprint, rotated.fingerprint);
});

// ---------------------------------------------------------------- labels, duplicates, limits

test("a duplicate label is refused unless --replace is given", async (t) => {
  const dir = workspace(t);
  const hostRoot = join(dir, "host");
  const one = clientWithCode(dir, "one");
  const two = clientWithCode(dir, "two");
  const first = ok(hostRoot, "add", "--name", "Lap", "--code", one.code);
  const before = ok(hostRoot, "list");

  refuses(pair(hostRoot, "add", "--name", "lap", "--code", two.code), SENTENCE.duplicate);
  refusesJson(hostRoot, ["add", "--name", "LAP", "--code", two.code], SENTENCE.duplicate);
  assert.deepEqual(ok(hostRoot, "list"), before);

  const replaced = ok(hostRoot, "add", "--name", "lap", "--code", two.code, "--replace");
  assert.notEqual(replaced.ref, first.ref);
  const after = ok(hostRoot, "list");
  assert.deepEqual(
    after.clients.map((c) => [c.label, c.ref]),
    [["lap", replaced.ref]],
  );
  assert.deepEqual(tree(join(hostRoot, "peers")), [`${replaced.ref}.json`]);

  // The same device again, with the same name, is an update and not a duplicate.
  assert.equal(ok(hostRoot, "add", "--name", "lap", "--code", two.code).ref, replaced.ref);
  assert.equal(ok(hostRoot, "list").clients.length, 1);
});

test("a host takes 4 clients and a client takes 8 hosts", async (t) => {
  const dir = workspace(t);
  const hostRoot = join(dir, "host");
  const clients = [1, 2, 3, 4, 5].map((n) => clientWithCode(dir, `client-${n}`));
  for (const [n, client] of clients.slice(0, 4).entries()) {
    ok(hostRoot, "add", "--name", `client ${n + 1}`, "--code", client.code);
  }
  const full = ok(hostRoot, "list");
  assert.equal(full.clients.length, 4);
  refuses(
    pair(hostRoot, "add", "--name", "fifth", "--code", clients[4].code),
    SENTENCE.clientLimit,
  );
  refusesJson(
    hostRoot,
    ["add", "--name", "fifth", "--code", clients[4].code],
    SENTENCE.clientLimit,
  );
  assert.deepEqual(ok(hostRoot, "list"), full);
  // A pairing that already exists is only updated, and a removal frees a place.
  ok(hostRoot, "add", "--name", "client 1", "--code", clients[0].code);
  ok(hostRoot, "remove", "--name", "client 2");
  assert.equal(ok(hostRoot, "add", "--name", "fifth", "--code", clients[4].code).role, "client");
  assert.equal(ok(hostRoot, "list").clients.length, 4);

  const client = clientWithCode(dir, "traveller");
  const replies = Array.from(
    { length: 9 },
    (_, n) => ok(join(dir, `host-${n + 1}`), "add", "--name", "me", "--code", client.code).code,
  );
  for (const [n, reply] of replies.slice(0, 8).entries()) {
    ok(client.root, "add", "--name", `host ${n + 1}`, "--expect", "host", "--code", reply);
  }
  const eight = ok(client.root, "list");
  assert.equal(eight.hosts.length, 8);
  refuses(
    pair(client.root, "add", "--name", "ninth", "--expect", "host", "--code", replies[8]),
    SENTENCE.hostLimit,
  );
  assert.deepEqual(ok(client.root, "list"), eight);
});

test("remove takes a label or a ref, and says when a name is shared", async (t) => {
  const dir = workspace(t);
  const hostRoot = join(dir, "host");
  const one = clientWithCode(dir, "one");
  const two = clientWithCode(dir, "two");
  const first = ok(hostRoot, "add", "--name", "Lap Top", "--code", one.code);
  const second = ok(hostRoot, "add", "--name", "Phone", "--code", two.code);

  assert.deepEqual(ok(hostRoot, "remove", "--name", "lap top"), {
    removed: first.ref,
    label: "Lap Top",
  });
  assert.deepEqual(tree(join(hostRoot, "peers")), [`${second.ref}.json`]);
  assert.deepEqual(ok(hostRoot, "remove", "--name", second.ref), {
    removed: second.ref,
    label: "Phone",
  });
  assert.deepEqual(tree(join(hostRoot, "peers")), []);
  refuses(pair(hostRoot, "remove", "--name", second.ref), SENTENCE.notFound);
  refuses(pair(join(dir, "never-created"), "remove", "--name", "x"), SENTENCE.notFound);
  assert.equal(existsSync(join(dir, "never-created")), false);

  // One root can be a host (peers/) and a client (hosts/) and use a name on both sides.
  const shared = join(dir, "both");
  const peer = ok(shared, "add", "--name", "Dup", "--code", one.code);
  const sharedCode = ok(shared, "code", "--address", "127.0.0.1").code;
  const hostReply = ok(join(dir, "remote"), "add", "--name", "shared", "--code", sharedCode).code;
  const host = ok(shared, "add", "--name", "dup", "--expect", "host", "--code", hostReply);
  refuses(pair(shared, "remove", "--name", "DUP"), SENTENCE.ambiguous);
  assert.equal(ok(shared, "list").clients.length + ok(shared, "list").hosts.length, 2);
  assert.equal(ok(shared, "remove", "--name", host.ref).removed, host.ref);
  assert.equal(ok(shared, "remove", "--name", "Dup").removed, peer.ref);
});

test("a label is data: quotes, spaces, other scripts and path-like names survive", async (t) => {
  const dir = workspace(t);
  const client = clientWithCode(dir, "client");
  const labels = [
    'He said "hi"',
    "a  b   c",
    "Büro 💻 日本語",
    "'single' & <angle> %PATH% $HOME",
    "../x",
    "..\\..\\x",
    "semi;colon|pipe`tick",
    "日".repeat(21), // 63 bytes
  ];
  for (const [n, label] of labels.entries()) {
    const hostRoot = join(dir, `host-${n}`);
    const added = ok(hostRoot, "add", "--name", label, "--code", client.code);
    assert.equal(added.label, label);
    assert.deepEqual(
      tree(join(hostRoot, "peers")),
      [`${added.ref}.json`],
      "the file is named by ref",
    );
    assert.equal(readProfile(join(hostRoot, "peers", `${added.ref}.json`)).name, label);
    assert.equal(ok(hostRoot, "list").clients[0].label, label);
    assert.equal(
      okText(hostRoot, "list").split("\n")[1],
      `client ${label} ${added.ref} 127.0.0.1:47100`,
    );
    assert.deepEqual(ok(hostRoot, "remove", "--name", label), { removed: added.ref, label });
  }
  const hostRoot = join(dir, "padded");
  assert.equal(ok(hostRoot, "add", "--name", "  padded  ", "--code", client.code).label, "padded");

  const refused = join(dir, "refused");
  for (const [label, sentence] of [
    ["", SENTENCE.badLabel],
    ["   ", SENTENCE.badLabel],
    ["tab\there", SENTENCE.badLabel],
    ["line\nbreak", SENTENCE.badLabel],
    ["日".repeat(22), SENTENCE.badLabel], // 66 bytes
    ["x".repeat(65), SENTENCE.badLabel],
    ["c-0123456789abcdef", SENTENCE.labelIsRef],
  ]) {
    refuses(pair(refused, "add", "--name", label, "--code", client.code), sentence);
  }
  assert.deepEqual(ok(refused, "list").clients, []);
});

// ---------------------------------------------------------------- rotate

test("rotate is refused while the host serves and accepted after it stops", async (t) => {
  const dir = workspace(t);
  const root = join(dir, "host");
  const client = clientWithCode(dir, "client");
  ok(root, "add", "--name", "Lap", "--code", client.code);
  const before = ok(root, "list");
  const keyBefore = identity(root);

  const running = await serve(root);
  try {
    refuses(pair(root, "rotate"), SENTENCE.running);
    refusesJson(root, ["rotate"], SENTENCE.running);
    assert.equal(identity(root), keyBefore);
    assert.equal(running.hello.host, keyBefore);
  } finally {
    await running.stop();
  }

  const rotated = ok(root, "rotate");
  assert.notEqual(rotated.fingerprint, before.self.fingerprint);
  assert.notEqual(identity(root), keyBefore);
  assert.equal(rotated.fingerprint, fingerprintOf(identity(root)));
  const after = ok(root, "list");
  assert.equal(after.self.fingerprint, rotated.fingerprint);
  assert.deepEqual(after.clients, before.clients, "rotating does not unpair; peers pair again");
  // The private half of the old key is gone from the identity file.
  assert.equal(
    readFileSync(join(root, "identity", "peer.key"))
      .subarray(32)
      .toString("hex"),
    identity(root),
  );
});

// ---------------------------------------------------------------- default root

function cleanEnvironment(extra) {
  const env = {};
  const drop = new Set(["lemonade_root", "localappdata", "xdg_data_home", "home"]);
  for (const [key, value] of Object.entries(process.env)) {
    if (!drop.has(key.toLowerCase())) env[key] = value;
  }
  return { ...env, ...extra };
}

test("without --root the data folder of the app is used", async (t) => {
  const dir = workspace(t, "default");
  const client = clientWithCode(dir, "client");
  const listIn = (extra) => run(["pair", "list", "--json"], cleanEnvironment(extra));
  const key = (root) => join(root, "identity", "peer.key");
  // The folder of the system for a person's programs, by the variable that moves it.
  const [variable, below] =
    process.platform === "win32"
      ? ["LOCALAPPDATA", "lemonade"]
      : process.platform === "darwin"
        ? ["HOME", join("Library", "Application Support", "lemonade")]
        : ["XDG_DATA_HOME", "lemonade"];

  // LEMONADE_ROOT wins, and names the folder itself.
  const data = join(dir, "data");
  const unused = join(dir, "unused");
  const named = listIn({ LEMONADE_ROOT: data, [variable]: unused });
  assert.equal(named.status, 0, named.err);
  assert.ok(existsSync(key(data)));
  assert.equal(existsSync(unused), false);
  assert.equal(JSON.parse(named.out).self.fingerprint, fingerprintOf(identity(data)));

  // The example of the contract: no --root at all.
  const typed = run(
    ["pair", "add", "--name", "L", "--code", client.code, "--json"],
    cleanEnvironment({ LEMONADE_ROOT: data }),
  );
  assert.equal(typed.status, 0, typed.err);
  const ref = JSON.parse(typed.out).ref;
  assert.ok(existsSync(join(data, "peers", ref + ".json")));
  assert.deepEqual(
    ok(data, "list").clients.map((c) => c.ref),
    [ref],
  );

  // An empty LEMONADE_ROOT names nothing, and the variables of the two older programs are not read.
  const perUser = join(dir, "per-user");
  const older = { LEMON_ROOT: join(dir, "older"), LEMON_DATA_DIR: join(dir, "older") };
  const own = listIn({ LEMONADE_ROOT: "", [variable]: perUser, ...older });
  assert.equal(own.status, 0, own.err);
  assert.ok(existsSync(key(join(perUser, below))));
  assert.equal(existsSync(join(dir, "older")), false);
  assert.equal(JSON.parse(own.out).self.fingerprint, fingerprintOf(identity(join(perUser, below))));

  // A relative one is refused, and nothing is made.
  refuses(
    run(["pair", "list"], cleanEnvironment({ LEMONADE_ROOT: "relative-data", [variable]: unused })),
    SENTENCE.relativeRoot,
  );
  assert.equal(existsSync("relative-data"), false);
  assert.equal(existsSync(unused), false);

  if (variable === "XDG_DATA_HOME") {
    // With no XDG_DATA_HOME the folder is ~/.local/share/lemonade.
    const home = join(dir, "home");
    mkdirSync(home);
    const result = listIn({ HOME: home });
    assert.equal(result.status, 0, result.err);
    assert.ok(existsSync(key(join(home, ".local", "share", "lemonade"))));
  }

  // Nothing to go on: one sentence, nothing created.
  const lost = run(["pair", "list"], cleanEnvironment({}));
  refuses(lost, SENTENCE.noRoot);
  const lostJson = run(["pair", "list", "--json"], cleanEnvironment({}));
  assert.equal(lostJson.out, JSON.stringify({ error: SENTENCE.noRoot }) + "\n");
  assert.equal(lostJson.status, 1);

  // --root overrides the environment.
  const explicit = join(dir, "explicit");
  const result = run(
    ["pair", "list", "--json", "--root", explicit],
    cleanEnvironment({ LEMONADE_ROOT: data }),
  );
  assert.equal(result.status, 0, result.err);
  assert.ok(existsSync(key(explicit)));
});

// ---------------------------------------------------------------- arguments and errors

test("a bad argument is refused with one sentence and exit code 1", async (t) => {
  const dir = workspace(t);
  const root = join(dir, "never");
  const client = clientWithCode(dir, "client");
  const cases = [
    [["pair"], "Use pair code, add, list, remove or rotate."],
    [["pair", "bogus"], "Use pair code, add, list, remove or rotate."],
    [["pair", "list", "--root", root, "--nope"], "Unknown option --nope."],
    [["pair", "list", "--root", root, "extra"], "Unexpected argument."],
    [["pair", "list", "--root", root, "--status=1"], "Unknown option."],
    [["pair", "add", "--root", root, "--name"], "Option --name needs a value."],
    [["pair", "add", "--root", root, "--name", "--code", "x"], "Option --name needs a value."],
    [["pair", "list", "--root", root, "--root", root], "Option --root is given twice."],
    [
      ["pair", "add", "--root", root, "--name", "a", "--name", "b", "--code", "x"],
      "Option --name is given twice.",
    ],
    [["pair", "add", "--root", root, "--name", "a"], "Option --code is required."],
    [["pair", "add", "--root", root, "--code", client.code], "Option --name is required."],
    [["pair", "code", "--root", root], "Option --address is required."],
    [["pair", "remove", "--root", root], "Option --name is required."],
    [
      ["pair", "add", "--root", root, "--name", "a", "--code", client.code, "--expect", "both"],
      "Option --expect takes host or client.",
    ],
    [
      [
        "pair",
        "add",
        "--root",
        root,
        "--name",
        "a",
        "--code",
        client.code,
        "--replace",
        "--replace",
      ],
      "Option --replace is given twice.",
    ],
    [["pair", "code", "--root", root, "--address", "nope"], SENTENCE.badAddress],
    [["pair", "code", "--root", root, "--address", "8.8.8.8"], SENTENCE.badAddress],
    [
      ["pair", "code", "--root", root, "--address", "127.0.0.1", "--port", "80"],
      SENTENCE.badAddress,
    ],
    [
      ["pair", "code", "--root", root, "--address", "127.0.0.1", "--port", "70000"],
      SENTENCE.badAddress,
    ],
    [
      ["pair", "code", "--root", root, "--address", "127.0.0.1", "--port", "x"],
      SENTENCE.badAddress,
    ],
    [["pair", "list", "--root", "relative/root"], "Give --root as an absolute folder path."],
  ];
  for (const [args, sentence] of cases) {
    const text = run(args);
    refuses(text, sentence);
    const asJson = run([...args, "--json"]);
    assert.equal(asJson.status, 1);
    assert.equal(asJson.err, "");
    assert.equal(asJson.out, JSON.stringify({ error: sentence }) + "\n");
  }
  const twice = run(["pair", "list", "--root", root, "--json", "--json"]);
  assert.equal(twice.status, 1);
  assert.equal(twice.out, JSON.stringify({ error: "Option --json is given twice." }) + "\n");
  assert.equal(existsSync(root), false, "a refused argument creates nothing");

  // The old commands are untouched.
  const version = execFileSync(binary, ["--version"], { encoding: "utf8" });
  assert.match(version, /^LEMON host \S+ \/ protocol 1\r?\n$/);
  assert.match(identity(join(dir, "plain")), /^[0-9a-f]{64}$/);
});

test("a file error is one sentence without a path", async (t) => {
  const dir = workspace(t);
  const root = join(dir, "broken");
  const client = clientWithCode(dir, "client");
  ok(root, "list");
  writeFileSync(join(root, "peers"), "not a folder");
  const result = pair(root, "list");
  refuses(result, SENTENCE.files);
  refuses(pair(root, "add", "--name", "x", "--code", client.code), SENTENCE.files);
  refusesJson(root, ["list"], SENTENCE.files);
  assert.ok(!(result.out + result.err).includes(dir));
  // A root that is a plain file is refused too, still without a path.
  const plain = join(dir, "plain-file");
  writeFileSync(plain, "x");
  const onFile = pair(plain, "list");
  assert.equal(onFile.status, 1);
  assert.equal(onFile.out, "");
  assert.equal(onFile.err.trim().split("\n").length, 1);
  assert.ok(!onFile.err.includes(dir));
});

// Last: no command of this file printed a path or a key.
test("no output contains a file system path or a private key", () => {
  assert.ok(outputs.length > 100);
  const places = [
    tmpdir(),
    homedir(),
    process.env.LEMON_TEST_TEMP,
    "AppData",
    "peer.key",
    "identity",
    ".json",
    "owner.lock",
  ]
    .filter(Boolean)
    .flatMap((place) => [place, place.replaceAll("\\", "/")])
    .map((place) => place.toLowerCase());
  assert.ok(privateKeys.size >= 5);
  for (const result of outputs) {
    const text = (result.out + result.err).toLowerCase();
    for (const place of places) {
      assert.ok(!text.includes(place), `${result.args.slice(0, 2).join(" ")} printed ${place}`);
    }
    for (const secret of privateKeys)
      assert.ok(!text.includes(secret), "a command printed a private key");
  }
});
