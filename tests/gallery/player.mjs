// The host the gallery plays: the program of `host.mjs` runs this. It answers the window as the
// made-up bridge of the screen tests does (tests/ui/bridge.ts), so both show the same day, and takes
// the place of `lemonade-host` (docs/desktop.md sections 3.2 and 9). What it says stands in a file
// that the tool writes.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { buildOf } from "../../desktop/host/install.ts";
import { installBridge } from "../ui/bridge.ts";
import { madeHost } from "../ui/pro/host.ts";
import { addressOf, shownAt } from "../ui/sample.ts";

/** How often a process looks whether the tool wrote something. */
const LOOK_MS = 20;
/** The codes of `client` and `serve` when there is no host, or already one. */
const NO_HOST = 5;
const GONE = 1;

/** The state stands beside the data folder, so one program plays every host. */
export const stateFile = (root) => `${root}.played.json`;

export const readState = (file) => JSON.parse(readFileSync(file, "utf8"));
export function writeState(file, state) {
  const mine = `${file}.${process.pid}`;
  writeFileSync(mine, JSON.stringify(state));
  renameSync(mine, file);
}

/** As the host refuses: the sentence, and its code for the language of the person. */
const refusal = ({ kind, message, code, args = {} }) =>
  Object.assign(new Error(message), {
    answer: { kind, ...(code && { coded: { code, args, text: message } }) },
  });

/**
 * Answers a method from the day the state tells. The bridge of the tests lives in a page and finds
 * its window there; here the window is only what it hangs itself on.
 */
export function answerer({ address, language, sample, answers, happened, told }) {
  const where = addressOf(address);
  const made = where.mode === "pro" ? madeHost(shownAt(where), language) : null;
  for (const { events, seq } of happened) made?.add(events, seq);
  const page = {
    /** Lite has no made host. What a step of the table told the page of its events is said here. */
    madeHost: async (method, params) => {
      if (told && method === "app.events")
        return {
          result: { events: told.filter(({ kind }) => params.kinds.includes(kind)), more: false },
        };
      return made?.answer(method, params) ?? null;
    },
  };
  globalThis.window = page;
  installBridge({ sample, host: { state: "ready" }, language, dark: false, answers });
  return async (method, params) => {
    const reply = await page.lemonade.call(method, params);
    if (reply.ok) return reply.result;
    throw refusal(reply.error);
  };
}

function serve(file) {
  const state = readState(file);
  // One that runs is not started twice, and one that is lost for good does not come up again.
  if (state.runs || !state.starts) process.exit(GONE);
  writeState(file, { ...state, runs: true });
  setInterval(() => readState(file).runs || process.exit(0), LOOK_MS);
}

function speak(file) {
  if (!readState(file).runs) process.exit(NO_HOST);
  let known = null;
  /** The day is made anew when the tool wrote another one. */
  const day = (state) => {
    if (known?.seq !== state.seq) known = { seq: state.seq, answer: answerer(state) };
    return known.answer;
  };
  const say = (reply) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...reply }) + "\n");

  const own = {
    hello: ({ host }) => ({ protocol: 1, build: buildOf(process.argv[1]), ...host }),
    "app.attach": ({ host }) => ({ version: host.version, app: host.app }),
    "app.beat": () => ({}),
    "app.stop": ({ sample }) => ({ stopped: sample.state.running ?? 0 }),
    shutdown: (state) => (state.stays || writeState(file, { ...state, runs: false }), {}),
  };
  const wait = async ({ after, timeoutMs }) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const { runs, seq } = readState(file);
      if (!runs) process.exit(GONE);
      if (seq > after) return { seq, changed: ["*"] };
      if (Date.now() >= end) return { seq, changed: [] };
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
  };

  createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, method, params } = JSON.parse(line);
    try {
      if (method === "journal.wait") return say({ id, result: await wait(params) });
      const state = readState(file);
      if (!state.runs) process.exit(GONE);
      const answer = own[method]?.(state) ?? (await day(state)(method, params));
      say({ id, result: answer });
    } catch (error) {
      const data = error.answer ?? { kind: "internal" };
      say({ id, error: { code: -32000, message: error.message, data } });
    }
  });
  // The window that is gone leaves nobody behind.
  process.stdin.on("end", () => process.exit(0));
}

/** The words of `lemonade-host`: `serve`, `client` and `why`, each with `--root <folder>`. */
export function play([command, ...rest]) {
  const file = stateFile(rest[rest.indexOf("--root") + 1]);
  if (command === "why") {
    const { why } = readState(file);
    if (why) process.stdout.write(`${JSON.stringify(why)}\n`);
  } else if (command === "serve") serve(file);
  else speak(file);
}
