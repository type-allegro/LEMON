"use strict";
// How the laptop's driver asks the desktop's: it leaves a numbered command in the folder the
// desktop reads (.lemon-dev/relay/files, served by the relay the workers already use) and waits for
// the answer of that number (.lemon-dev/incoming). This road is not LEMON's: it stays open while
// LEMON's own link is cut, so the laptop knows what the desktop did meanwhile.
const fs = require("node:fs");
const path = require("node:path");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Desktop {
  constructor({ files, incoming, prefix }, log) {
    Object.assign(this, { files, incoming, prefix, log });
    this.next = 0;
  }

  async ask(command, args = {}, ms = 60_000) {
    const n = (this.next += 1);
    const name = this.prefix + "-c" + n + ".json";
    const file = path.join(this.files, name);
    const answer = path.join(this.incoming, this.prefix + "-r" + n + ".json");
    fs.writeFileSync(file + ".part", JSON.stringify({ n, command, args }));
    fs.renameSync(file + ".part", file);
    const end = Date.now() + ms;
    try {
      for (;;) {
        await sleep(120);
        let reply;
        try {
          reply = JSON.parse(fs.readFileSync(answer, "utf8"));
        } catch {
          // Not there yet, or still being written.
          if (Date.now() > end)
            throw new Error(
              "The desktop did not answer " + command + " within " + ms / 1000 + " s.",
            );
          continue;
        }
        if (reply.error) throw new Error("On the desktop, " + command + ": " + reply.error);
        return reply.value;
      }
    } finally {
      // Commands and answers can hold a pairing code: neither stays.
      fs.rmSync(file, { force: true });
      fs.rmSync(answer, { force: true });
    }
  }
}

module.exports = { Desktop };
