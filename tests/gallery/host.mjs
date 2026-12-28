// The program that stands in the place of `lemonade-host` while the window shows the day of the
// drafts, and the hand of the tool on what it says (player.mjs).
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PREVIEW } from "../ui/asks/table.ts";
import { addressOf, sampleOf } from "../ui/sample.ts";
import { readState, stateFile, writeState } from "./player.mjs";

const PLAYER = pathToFileURL(join(import.meta.dirname, "player.mjs")).href;

/** Writes the program to `path`. The window puts a copy of it into every data folder (3.3). */
export function writePlayer(path) {
  mkdirSync(dirname(path), { recursive: true });
  const script = `import(${JSON.stringify(PLAYER)}).then(({ play }) => play(process.argv.slice(2)));\n`;
  writeFileSync(path, `#!${process.execPath}\n${script}`);
  chmodSync(path, 0o755);
  return path;
}

/**
 * What the harness of the screen tests gives a page for a line of the table: the sample of its draft
 * with what the line changes, and the answers it brings (tests/ui/harness.ts).
 */
export function dayOf({ draft, address = draft, open = {} }, language, theme) {
  const where = addressOf(address);
  const sample = sampleOf(where, language);
  sample.settings.brightness = theme;
  Object.assign(sample.settings, open.settings);
  open.change?.(sample);
  return { sample, answers: { ...(where.mode !== "pro" && PREVIEW), ...open.answers } };
}

/** The played host of the data folder `root`. */
export function hostOf(root, version) {
  const file = stateFile(root);
  const read = () => readState(file);
  let seq = existsSync(file) ? read().seq : 0;
  const write = (state) => {
    seq += 1;
    // What the host knows, it knows up to this change.
    state.sample.state.seq = seq;
    writeState(file, { ...state, seq });
  };
  const own = { version, app: 1, started: 1 };
  return {
    read,
    /**
     * Tells the day of a line. For a window that has no host to work with: `why` none starts, or
     * another version, which has work or `stays` when it is asked to end.
     */
    tell(address, language, { sample, answers }, { why = null, stays = null, ...host } = {}) {
      if (stays === false) sample.state.running = 1;
      write({
        ...{ runs: why === null, starts: why === null, why, stays, host: { ...own, ...host } },
        ...{ address, language, sample, answers, happened: [], told: null },
      });
    },
    /** Changes the state, as an event in the host does. */
    put(change = {}, plans = {}, more = {}) {
      const { sample, ...state } = read();
      const next = {
        ...sample,
        state: { ...sample.state, ...change },
        plans: { ...sample.plans, ...plans },
      };
      write({ ...state, ...more, sample: next });
    },
    happen(events) {
      const { happened } = read();
      this.put({}, {}, { happened: [...happened, { events, seq: seq + 1 }] });
    },
    /** The host ends, and none can be started. */
    kill: () => writeState(file, { ...read(), runs: false, starts: false }),
  };
}
