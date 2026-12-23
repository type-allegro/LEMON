// A stand-in for "lemon-host", for the unit tests of desktop/hosts.cts only.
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
import { run } from "./standin-core.mjs";

// Pending output is written first: a pipe may take a write asynchronously.
function exit(code) {
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}
run({
  argv: process.argv.slice(2),
  plan: JSON.parse(process.env.STANDIN_PLAN ?? "{}"),
  input: process.stdin,
  out: (text, done) => process.stdout.write(text, done),
  err: (text, done) => process.stderr.write(text, done),
  exit,
  setTimeout: (run, ms) => setTimeout(run, ms),
  setInterval: (run, ms) => setInterval(run, ms),
});
