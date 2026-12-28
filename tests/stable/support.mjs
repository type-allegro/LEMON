// What the tests of this folder share: a window without a screen, and what it is told.
import { execFileSync } from "node:child_process";
import { renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { HostLink } from "../../desktop/host/link.ts";
import { Client, binary, cleanup, scratch, waitFor } from "../app/support.mjs";

export * from "../app/support.mjs";

// The hosts a link starts inherit this environment: no agent of this computer is started.
process.env.LEMON_EXTERNAL_PROVIDERS = "off";

/**
 * The host that a window here installs: the tested one without its names and lines of source, a quarter
 * of its size. The data folder of a window holds it twice, five plays run at the same time, and many a
 * Linux keeps the folder of temporary files in memory.
 */
export function bundled() {
  if (process.platform !== "linux") return binary;
  const small = join(dirname(binary), "lemonade-host-stripped");
  const made = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (made(small) < made(binary)) {
    // Whole at once: another test may look for it at the same moment.
    const next = `${small}.${process.pid}`;
    execFileSync("strip", ["-o", next, binary]);
    renameSync(next, small);
  }
  return small;
}

/** One request on a connection of its own. Null when no host answers or it refuses. */
export async function ask(root, method, params = {}) {
  const client = new Client(root);
  try {
    return await client.rpc(method, params);
  } catch {
    return null;
  } finally {
    await client.close();
  }
}

/** A HostError as an answer: what a person reads of it. */
export const refusal = (promise) =>
  promise.then(
    () => null,
    ({ message, coded, data }) => ({ message, code: coded?.code ?? data?.coded?.code }),
  );

/**
 * The window's side as its main process has it: the link that finds, starts and starts again the
 * host, and the news. `start` waits for the host. The test's end closes it and ends its host.
 */
export async function appWindow(t, { root, clean = cleanup(t), start = true } = {}) {
  const folder = root ?? join(clean.dir(scratch("stable")), "data");
  const states = [];
  const news = [];
  const link = new HostLink({
    root: folder,
    version: "0.0.1",
    bundled: bundled(),
    log: () => {},
    onState: (state) => states.push(state),
    onNews: (one) => void news.push(one),
  });
  link.present({ visible: true, focused: true, project: null });
  clean.host({
    async stop() {
      await link.close();
      await ask(folder, "shutdown");
      await waitFor(async () => (await ask(folder, "hello")) === null, {
        label: "the host to end",
      });
    },
  });
  if (start) await link.start();
  return { root: folder, clean, link, states, news, call: (...args) => link.call(...args) };
}
