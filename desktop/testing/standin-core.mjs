// The program of the stand-in for "lemon-host", for the unit tests of desktop/hosts.cts only. It
// runs as a child process (standin.mjs) or inside the test process (fakes.ts): the same code, with
// the process's own standard streams, exit and timers behind `io`. Most tests need no operating
// system process, and a process start costs seconds on a busy machine.
// It speaks the line protocol of docs/protocol.md and the commands of docs/remote.md section 2:
// one request line in, one reply line out, strictly in order. What it does is chosen by a plan,
// the JSON in the STANDIN_PLAN environment variable. It writes only inside the folder of --root.
//
// Plan fields (all optional):
//   key           the host key it shows in hello and identity (64 hex digits)
//   exit          client: exit with this code at once, after writing stderr
//   exitAfterMs   client: exit with exitCode after this many milliseconds
//   exitCode      the code for exitAfterMs, and for exitAfterHello
//   exitAfterHello client: exit with exitCode right after answering hello
//   stderr        text written to stderr first
//   silent        client: read requests but never answer
//   protocol, methods, helloError, clockOffsetMs   change what hello says
//   dropReply     client: apply the first project.edit, then exit 6 without answering
//   ignoreStdin   client: keep running when stdin closes (only SIGKILL ends it)
//   identityExit  identity: exit code
//   pair          pair: { exit, stderr, key, name }
import { appendFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";

/**
 * Runs the stand-in once.
 * io.argv      the arguments after the program
 * io.plan      the plan object
 * io.input     a Readable with what the manager writes to stdin
 * io.out(text, done?) / io.err(text, done?)   write to stdout / stderr
 * io.exit(code)  end the program
 * io.setTimeout / io.setInterval  timers that stop when the program ends
 */
export function run(io) {
  const { argv, plan } = io;
  const KEY = plan.key ?? "11".repeat(32);
  const flag = (name) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const root = flag("--root");
  const started = Date.now();

  function exit(code) {
    if (plan.stderr) io.err(plan.stderr, () => io.exit(code));
    else io.exit(code);
  }
  function note(file, value) {
    if (root) appendFileSync(join(root, file), JSON.stringify(value) + "\n");
  }

  const command = argv[0];
  if (command === "identity") {
    if ((plan.identityExit ?? 0) !== 0) exit(plan.identityExit);
    else io.out(KEY + "\n", () => exit(0));
  } else if (command === "pair") {
    pair();
  } else if (command === "client") {
    client();
  } else {
    exit(1);
  }

  function pair() {
    const sub = argv[1];
    const spec = plan.pair ?? {};
    note("standin-pair.jsonl", argv);
    if ((spec.exit ?? 0) !== 0) {
      if (spec.stderr) io.err(spec.stderr + "\n");
      io.exit(spec.exit);
      return;
    }
    if (sub === "code") {
      io.out(
        JSON.stringify({ code: "lemonc1" + "ab".repeat(42), fingerprint: "AAAA-BBBB-CCCC-DDDD" }) +
          "\n",
      );
    } else if (sub === "add") {
      const key = spec.key ?? "22".repeat(32);
      const ref =
        "h-" + createHash("sha256").update(Buffer.from(key, "hex")).digest("hex").slice(0, 16);
      mkdirSync(join(root, "hosts"), { recursive: true });
      const profile = {
        name: flag("--name"),
        client: "127.0.0.1",
        host: "127.0.0.1",
        port: 47100,
        peerKey: key,
      };
      writeFileSync(join(root, "hosts", ref + ".json"), JSON.stringify(profile));
      io.out(
        JSON.stringify({
          kind: "host",
          label: flag("--name"),
          ref,
          fingerprint: "EEEE-FFFF-0000-1111",
        }) + "\n",
      );
    } else if (sub === "remove") {
      try {
        unlinkSync(join(root, "hosts", flag("--name") + ".json"));
      } catch {
        // Already gone.
      }
      io.out(JSON.stringify({ removed: flag("--name") }) + "\n");
    }
    io.exit(0);
  }

  function client() {
    if (plan.stderr) io.err(plan.stderr);
    if (plan.exit !== undefined) return exit(plan.exit);
    if (plan.exitAfterMs !== undefined)
      io.setTimeout(() => io.exit(plan.exitCode ?? 6), plan.exitAfterMs);
    const stateFile = join(root, "standin-state.json");
    const load = () => {
      try {
        return JSON.parse(readFileSync(stateFile, "utf8"));
      } catch {
        return { revision: 0, changes: {} };
      }
    };
    const send = (id, result) => io.out(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
    const fail = (id, kind, message) =>
      io.out(
        JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message, data: { kind } } }) +
          "\n",
      );
    const rl = createInterface({ input: io.input });
    rl.on("line", (line) => {
      note("standin-log.jsonl", line);
      if (plan.silent) return;
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        return;
      }
      const { id, method, params } = request;
      if (method === "hello") {
        if (plan.helloError) return fail(id, "unsupported", plan.helloError);
        send(id, {
          protocol: plan.protocol ?? 1,
          host: KEY,
          remote: argv.includes("--link"),
          os: "linux",
          version: "0.0.0-standin",
          time: Date.now() + (plan.clockOffsetMs ?? 0),
          started,
          methods: plan.methods ?? [
            "hello",
            "host.status",
            "project.list",
            "project.edit",
            "run.start",
            "run.assign",
            "run.list",
            "shutdown",
          ],
        });
        if (plan.exitAfterHello) io.setTimeout(() => io.exit(plan.exitCode ?? 6), 20);
      } else if (method === "project.list") {
        if (!params.hold) send(id, { projects: [] });
      } else if (method === "project.edit") {
        const state = load();
        const known = state.changes[params.change];
        if (known) return send(id, known);
        if (params.base !== state.revision)
          return fail(id, "stale", "The project changed. Reload it.");
        state.revision += 1;
        const result = { revision: state.revision, change: { id: params.change } };
        state.changes[params.change] = result;
        writeFileSync(stateFile, JSON.stringify(state));
        if (plan.dropReply) return io.exit(6);
        send(id, result);
      } else if (method === "run.start" || method === "run.assign") {
        send(id, { run: params.command });
      } else {
        fail(id, "unsupported", "Unsupported command");
      }
    });
    rl.on("close", () => {
      if (plan.ignoreStdin) io.setInterval(() => undefined, 1000);
      else io.exit(0);
    });
  }
}
