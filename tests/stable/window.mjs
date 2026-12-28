// The process of the window in a play (play.mjs): the link of the main process, which finds, starts and
// starts again the host and holds the lease, and a person who answers the requests they are told to.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostLink } from "../../desktop/host/link.ts";

const [binary, root, name, version] = process.argv.slice(2);
const link = new HostLink({
  root,
  version,
  bundled: binary,
  log: (line) => process.connected && process.send({ line: `${name}: ${line}` }),
  onState: (state) => process.connected && process.send({ state }),
  onNews: () => {},
});

let clicks = 0;
/** The requests that somebody else answered, or that nobody has to answer any more. */
const left = new Set();

const wants = {
  /** Until the host is there. */
  async starts() {
    link.present({ visible: true, focused: true, project: null });
    await link.start();
    // The main process writes it at each start (docs/desktop.md section 5.6). The program is one that
    // ends at once: the play opens its windows itself.
    const app = {
      v: 1,
      program: process.execPath,
      args: ["-e", ""],
      version,
      at: Date.now(),
    };
    writeFileSync(join(root, "app.json"), JSON.stringify(app));
  },
  /** The person presses "Start again". */
  again: () => link.start(),
  shows: ({ project }) => link.present({ visible: true, focused: true, project }),
  asks: ({ method, params }) => link.call(method, params),
  /**
   * The person answers the request that says `text`, with one click: what is sent again after the host
   * went is the same change. Answers the host's word, null when somebody else ended the request.
   */
  async answers({ key, text, method = "approval.decide", ...answer }) {
    let click = null;
    while (!left.delete(key)) {
      try {
        const { requests } = await link.call("app.state", {});
        const card = requests.find(
          (one) => one.state === "open" && JSON.stringify(one).includes(text),
        );
        if (card) click ??= { id: card.id, change: `${name}-click-${(clicks += 1)}` };
        if (click) {
          const of = method === "approval.decide" ? { approval: click.id } : { question: click.id };
          return await link.call(method, { ...of, ...answer, change: click.change });
        }
      } catch (error) {
        // A host that is gone comes back. One that refuses the click says that the request is over.
        if (error.answered) click = null;
      }
      await delay(15);
    }
    return null;
  },
  /** Until the request that says `text` is shown. False when nobody has to answer it any more. */
  async sees({ key, text }) {
    while (!left.delete(key)) {
      const { requests } = await link.call("app.state", {}).catch(() => ({ requests: [] }));
      if (requests.some((one) => JSON.stringify(one).includes(text))) return true;
      await delay(15);
    }
    return false;
  },
  leaves: ({ key }) => void left.add(key),
  closes: () => link.close(),
};

process.on("message", async ({ id, what, args }) => {
  try {
    process.send({ id, value: await wants[what](args ?? {}) });
  } catch (error) {
    if (process.connected) process.send({ id, error: String(error?.message ?? error) });
  }
});
process.once("disconnect", () => process.exit(0));
