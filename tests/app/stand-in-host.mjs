// A host that plays a script, for the tests of the programs that ask one (docs/desktop.md chapters 5
// and 7). It listens at the real place of a data folder, does the real handshake of
// docs/protocol.md, answers what a test tells it, late, never or not at all, and notes what it heard.
//
// It is a process of its own, so that a test can pause it or kill it. `standInHost` starts
// it and is all a test needs.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
} from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { suspend } from "../win/processes.mjs";

const WINDOWS = process.platform === "win32";

/**
 * What the stand-in does with a request, by its method: one step for every request, or a list whose
 * steps are used one after the other and whose last one stays.
 *
 * - `{ result }` or `{ error: { kind, message } }` answers, `after` milliseconds later when given;
 * - `{ never: true }` says nothing and keeps the connection;
 * - `{ close: true }` ends the connection;
 * - `{ raw: "text" }` answers with these bytes instead of an envelope;
 * - `{ garbage: n }` writes n bytes that are no frame, below 32,000 the begin of one.
 *
 * `{ deaf: true }` as the whole script takes connections and never says a word.
 */
export const HELLO = { protocol: 1, host: "0.0.0", remote: false, app: 1, methods: [] };

/**
 * Starts a stand-in host for the data folder `root` and ends it with the test. `heard` holds what it
 * saw, in order: `{ event: "open" | "request" | "close", conn, at, method?, params? }`.
 */
export async function standInHost(t, root, script = {}) {
  const child = fork(fileURLToPath(import.meta.url), [root], { stdio: "inherit" });
  const heard = [];
  child.on("message", (message) => {
    if (message.event !== "ready") heard.push(message);
  });
  const gone = once(child, "exit");
  const kill = async () => {
    child.kill("SIGKILL");
    await gone;
  };
  let folder = root;
  t.after(async () => {
    await kill();
    // The socket of a long path is in a folder of its own outside of the root.
    if (folder.startsWith("/tmp/lemonade-")) rmSync(folder, { recursive: true, force: true });
  });
  child.send(script);
  await new Promise((resolve, reject) => {
    child.on("message", (message) => message.event === "ready" && resolve());
    child.once("exit", () => reject(new Error("The stand-in host ended")));
  });
  folder = dirname(placeOf(root));
  return {
    root,
    heard,
    kill,
    /** The params of every request of `method` so far. */
    asked: (method) => heard.filter((h) => h.method === method).map((h) => h.params),
    /** Lets it stand still, and go on. Windows has no signals for that. */
    pause: async () => void (WINDOWS ? await suspend(child.pid) : child.kill("SIGSTOP")),
    goOn: async () => void (WINDOWS ? await suspend(child.pid, "resume") : child.kill("SIGCONT")),
    /** Waits until something was heard that `matches`, 10 s at most. */
    async hears(matches, what = "the stand-in host to hear it") {
      const end = Date.now() + 10_000;
      for (;;) {
        const found = heard.find(matches);
        if (found) return found;
        if (Date.now() > end) throw new Error("Timed out waiting for " + what);
        await delay(5);
      }
    },
  };
}

/**
 * What the agents really send (`payloads/`), by agent: a list of `{ event, about, payload }`. The
 * transcript is an absolute path of this system, as an agent sends it.
 */
export const PAYLOADS = Object.fromEntries(
  ["claude-code", "codex", "cursor"].map((agent) => {
    const samples = JSON.parse(
      readFileSync(new URL(`./payloads/${agent}.json`, import.meta.url), "utf8"),
    );
    if (process.platform === "win32")
      for (const { payload } of samples)
        if (payload.transcript_path?.startsWith("/"))
          payload.transcript_path = "C:" + payload.transcript_path.replaceAll("/", "\\");
    return [agent, samples];
  }),
);

/** The sample of `event` whose `about` begins with `about`, with the members of `change` over it. */
export function sent(agent, event, change = {}, about = "") {
  const found = PAYLOADS[agent].find((s) => s.event === event && s.about.startsWith(about));
  if (!found) throw new Error(`No sample of ${agent} ${event} ${about}`);
  return { ...structuredClone(found.payload), ...change };
}

// ---- the keys of a data folder ----------------------------------------------------------------

const PRIVATE = Buffer.from("302e020100300506032b656e04220420", "hex");
const PUBLIC = Buffer.from("302a300506032b656e032100", "hex");
const privateKey = (raw) =>
  createPrivateKey({ key: Buffer.concat([PRIVATE, raw]), format: "der", type: "pkcs8" });
const publicKey = (raw) =>
  createPublicKey({ key: Buffer.concat([PUBLIC, raw]), format: "der", type: "spki" });

function freshPair() {
  const pair = generateKeyPairSync("x25519");
  return {
    secret: pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(PRIVATE.length),
    open: pair.publicKey.export({ format: "der", type: "spki" }).subarray(PUBLIC.length),
  };
}

function privateFolder(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

/** `<folder>/identity/peer.key`, made as the host makes it when it is not there. */
function identityOf(folder) {
  privateFolder(folder);
  privateFolder(join(folder, "identity"));
  const file = join(folder, "identity", "peer.key");
  if (!existsSync(file)) {
    const { secret, open } = freshPair();
    writeFileSync(file, Buffer.concat([secret, open]), { mode: 0o600 });
  }
  const bytes = readFileSync(file);
  return { secret: bytes.subarray(0, 32), open: bytes.subarray(32) };
}

// ---- Noise_KK_25519_ChaChaPoly_BLAKE2s, the side that is called -------------------------------

const hash = (...parts) => {
  const all = createHash("blake2s256");
  for (const part of parts) all.update(part);
  return all.digest();
};
const mac = (key, ...parts) => {
  const all = createHmac("blake2s256", key);
  for (const part of parts) all.update(part);
  return all.digest();
};
const EMPTY = Buffer.alloc(0);
const TAG = 16;

function derive(chain, input) {
  const secret = mac(chain, input);
  const first = mac(secret, Buffer.from([1]));
  return [first, mac(secret, first, Buffer.from([2]))];
}

/** One direction of the channel: a key and how many messages it has carried. */
class Cipher {
  constructor(key) {
    this.key = key;
    this.count = 0n;
  }
  nonce() {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64LE(this.count++, 4);
    return nonce;
  }
  seal(plain, about = EMPTY) {
    const cipher = createCipheriv("chacha20-poly1305", this.key, this.nonce(), {
      authTagLength: TAG,
    });
    cipher.setAAD(about, { plaintextLength: plain.length });
    return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  }
  open(sealed, about = EMPTY) {
    const decipher = createDecipheriv("chacha20-poly1305", this.key, this.nonce(), {
      authTagLength: TAG,
    });
    const length = sealed.length - TAG;
    decipher.setAAD(about, { plaintextLength: length });
    decipher.setAuthTag(sealed.subarray(length));
    return Buffer.concat([decipher.update(sealed.subarray(0, length)), decipher.final()]);
  }
}

/** Answers the first message of a client. Returns the reply and the two ciphers. */
function answerHandshake(message, host, client) {
  let transcript = hash(Buffer.from("Noise_KK_25519_ChaChaPoly_BLAKE2s"));
  let chain = transcript;
  let cipher;
  const note = (bytes) => (transcript = hash(transcript, bytes));
  const mix = (secret, open) => {
    const shared = diffieHellman({ privateKey: privateKey(secret), publicKey: publicKey(open) });
    const [next, key] = derive(chain, shared);
    chain = next;
    cipher = new Cipher(key);
  };
  note(Buffer.from("LEMON RPC / v1"));
  note(client.open);
  note(host.open);
  const theirs = message.subarray(0, 32);
  note(theirs);
  mix(host.secret, theirs);
  mix(host.secret, client.open);
  cipher.open(message.subarray(32), transcript);
  note(message.subarray(32));
  const mine = freshPair();
  note(mine.open);
  mix(mine.secret, theirs);
  mix(mine.secret, client.open);
  const tag = cipher.seal(EMPTY, transcript);
  const [receive, send] = derive(chain, EMPTY);
  return {
    reply: Buffer.concat([mine.open, tag]),
    receive: new Cipher(receive),
    send: new Cipher(send),
  };
}

// ---- the process ------------------------------------------------------------------------------

const CHUNK = 60_000;
const frame = (bytes) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

/**
 * Where the host of a data folder listens: `socket_path` and `pipe_name` of host/src/transport.rs. A
 * folder with a long path, as the temporary folder of a Mac has one, has its socket elsewhere.
 */
export function placeOf(root) {
  const key = (path) => createHash("sha256").update(path).digest("hex").slice(0, 32);
  if (process.platform === "win32") {
    const real = "\\\\?\\" + realpathSync.native(root);
    return "\\\\.\\pipe\\lemonade-" + key(real.toLowerCase());
  }
  const path = join(root, "host.sock");
  if (Buffer.byteLength(path) < 100) return path;
  return join("/tmp", "lemonade-" + key(realpathSync(root)), "host.sock");
}

/** Reads exactly as many bytes as asked for from a socket, null when it ends before. */
function reader(socket) {
  let held = EMPTY;
  let wake = () => {};
  let ended = false;
  socket.on("data", (data) => ((held = Buffer.concat([held, data])), wake()));
  socket.on("close", () => ((ended = true), wake()));
  return async (length) => {
    while (held.length < length) {
      if (ended) return null;
      await new Promise((resolve) => (wake = resolve));
    }
    const taken = held.subarray(0, length);
    held = held.subarray(length);
    return taken;
  };
}

function play(root, script) {
  const host = identityOf(root);
  const client = identityOf(join(root, "local"));
  const used = new Map();
  const step = (method) => {
    const steps = [
      script[method] ?? (method === "hello" ? { result: HELLO } : unsupported(method)),
    ];
    const list = steps.flat();
    const at = used.get(method) ?? 0;
    used.set(method, at + 1);
    return list[Math.min(at, list.length - 1)];
  };
  const tell = (event) => process.send({ at: Date.now(), ...event });
  let conns = 0;

  const serve = async (socket, conn) => {
    const read = reader(socket);
    const message = async () => {
      const length = await read(2);
      return length && read(length.readUInt16BE());
    };
    if (script.deaf) return;
    const first = await message();
    if (!first) return;
    const { reply, receive, send } = answerHandshake(first, host, client);
    socket.write(frame(reply));
    const say = (bytes) => {
      for (let at = 0; at < bytes.length; at += CHUNK) {
        const last = at + CHUNK >= bytes.length ? 1 : 0;
        const part = Buffer.concat([Buffer.from([last]), bytes.subarray(at, at + CHUNK)]);
        socket.write(frame(send.seal(part)));
      }
    };
    for (;;) {
      const parts = [];
      for (;;) {
        const sealed = await message();
        if (!sealed) return;
        const plain = receive.open(sealed);
        parts.push(plain.subarray(1));
        if (plain[0] === 1) break;
      }
      const text = Buffer.concat(parts).toString("utf8");
      if (text === "LEMON keepalive") {
        say(Buffer.from("LEMON connected"));
        continue;
      }
      const request = JSON.parse(text);
      tell({ event: "request", conn, method: request.method, params: request.params });
      const does = step(request.method);
      if (does.after) await delay(does.after);
      if (does.never) continue;
      if (does.close) return void socket.destroy();
      if (does.garbage) return void socket.write(Buffer.alloc(does.garbage, 0x7e));
      if (does.raw !== undefined) {
        say(Buffer.from(does.raw));
        continue;
      }
      const { kind, message: sentence } = does.error ?? {};
      const said = does.error
        ? { error: { code: -32000, message: sentence, data: { kind } } }
        : { result: does.result };
      say(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...said })));
    }
  };

  const place = placeOf(root);
  if (process.platform !== "win32") {
    privateFolder(dirname(place));
    rmSync(place, { force: true });
  }
  createServer((socket) => {
    const conn = ++conns;
    tell({ event: "open", conn });
    socket.on("error", () => {});
    socket.on("close", () => tell({ event: "close", conn }));
    void serve(socket, conn);
  }).listen(place, () => tell({ event: "ready" }));
}

const unsupported = (method) => ({
  error: { kind: "unsupported", message: "This host does not support " + method + " yet." },
});

if (process.send && process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on("disconnect", () => process.exit());
  process.once("message", (script) => play(process.argv[2], script));
}
