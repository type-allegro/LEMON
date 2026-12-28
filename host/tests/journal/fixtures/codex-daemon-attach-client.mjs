import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawn } from "node:child_process";
const [repo, out, tuiLog, outside] = process.argv.slice(2);
const log = fs.createWriteStream(out);
const t0 = Date.now();
const L = (o) => log.write(JSON.stringify({ t: Date.now() - t0, ...o }) + "\n");
const sock = process.env.HOME + "/.codex/app-server-control/app-server-control.sock";
const tui = spawn(
  "script",
  [
    "-q",
    "-f",
    "-c",
    "codex -s workspace-write -a on-request 'Run this exact shell command and wait for it: for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do echo tick $i; sleep 1; done. Then run: touch " +
      outside +
      " (this path is outside the sandbox, so ask for approval). Then say done.'",
    tuiLog,
  ],
  {
    cwd: repo,
    stdio: ["pipe", "ignore", "ignore"],
    env: { ...process.env, COLUMNS: "120", LINES: "40", TERM: "xterm-256color" },
  },
);
function wsConnect() {
  return new Promise((resolve, reject) => {
    const s = net.connect({ path: sock });
    const key = crypto.randomBytes(16).toString("base64");
    let buf = Buffer.alloc(0),
      open = false;
    const handlers = [];
    s.on("connect", () =>
      s.write(
        "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " +
          key +
          "\r\nSec-WebSocket-Version: 13\r\n\r\n",
      ),
    );
    s.on("error", (e) => {
      L({ wsError: String(e) });
      reject(e);
    });
    s.on("close", () => L({ wsClosed: true }));
    const send = (text) => {
      const p = Buffer.from(text);
      const mask = crypto.randomBytes(4);
      let h;
      if (p.length < 126) h = Buffer.from([0x81, 0x80 | p.length]);
      else if (p.length < 65536) {
        h = Buffer.alloc(4);
        h[0] = 0x81;
        h[1] = 0x80 | 126;
        h.writeUInt16BE(p.length, 2);
      } else {
        h = Buffer.alloc(10);
        h[0] = 0x81;
        h[1] = 0x80 | 127;
        h.writeBigUInt64BE(BigInt(p.length), 2);
      }
      const m = Buffer.alloc(p.length);
      for (let i = 0; i < p.length; i++) m[i] = p[i] ^ mask[i % 4];
      s.write(Buffer.concat([h, mask, m]));
    };
    s.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) {
        const i = buf.indexOf("\r\n\r\n");
        if (i < 0) return;
        const head = buf.slice(0, i).toString();
        L({ handshake: head.split("\r\n")[0] });
        buf = buf.slice(i + 4);
        if (!head.startsWith("HTTP/1.1 101")) {
          reject(new Error(head));
          return;
        }
        open = true;
        resolve({ send, on: (f) => handlers.push(f) });
      }
      while (buf.length >= 2) {
        const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f,
          off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        const payload = buf.slice(off, off + len);
        buf = buf.slice(off + len);
        if (op === 1) handlers.forEach((f) => f(payload.toString()));
        else if (op === 9) {
          const mask = crypto.randomBytes(4);
          s.write(
            Buffer.concat([
              Buffer.from([0x8a, 0x80 | payload.length]),
              mask,
              Buffer.from(payload.map((b, i) => b ^ mask[i % 4])),
            ]),
          );
        } else if (op === 8) L({ closeFrame: payload.toString("hex") });
      }
    });
  });
}
const main = async () => {
  await new Promise((r) => setTimeout(r, 12000));
  const ws = await wsConnect();
  let id = 1;
  const pend = new Map();
  const req = (method, params) =>
    new Promise((res) => {
      const i = id++;
      pend.set(i, res);
      const m = { jsonrpc: "2.0", id: i, method, params };
      L({ dir: "out", msg: m });
      ws.send(JSON.stringify(m));
      setTimeout(() => res({ timeout: method }), 15000);
    });
  ws.on((text) => {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      L({ raw: text.slice(0, 300) });
      return;
    }
    L({ dir: "in", msg: m });
    if (m.id != null && pend.has(m.id) && (m.result !== undefined || m.error)) {
      pend.get(m.id)(m);
      pend.delete(m.id);
    } else if (m.method && m.id != null) {
      const r = { jsonrpc: "2.0", id: m.id, result: { decision: "accept" } };
      L({ dir: "out", msg: r, note: "LEMON answers this approval" });
      ws.send(JSON.stringify(r));
    }
  });
  await req("initialize", { clientInfo: { name: "lemon-attach-probe", version: "0.0.1" } });
  ws.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }));
  const loaded = await req("thread/loaded/list", {});
  L({ loaded: loaded?.result ?? loaded });
  const data = loaded?.result?.data ?? [];
  const tid = data.length
    ? typeof data[data.length - 1] === "string"
      ? data[data.length - 1]
      : data[data.length - 1].id
    : null;
  if (tid) await req("thread/resume", { threadId: tid });
  await new Promise((r) => setTimeout(r, 50000));
  tui.kill("SIGTERM");
  setTimeout(() => {
    log.end();
    process.exit(0);
  }, 1500);
};
main().catch((e) => {
  L({ fatal: String(e) });
  tui.kill();
  setTimeout(() => process.exit(4), 500);
});
setTimeout(() => {
  L({ timeout: true });
  tui.kill();
  process.exit(2);
}, 150000);
