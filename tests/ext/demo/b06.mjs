// Step 8 with the real desktop: the frames of the run of record of B06, which tests/ext/remote-real.mjs
// took on the two computers. The demo itself never touches desktop.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The frames of step 8, and the pictures of B06 each can be: the first one that is there. */
const FRAMES = {
  "34-remote-watch": ["remote-connected-dark"],
  "35-remote-approve": ["remote-approved-dark", "remote-connected-light"],
  "36-remote-message": ["remote-message-dark"],
  "36b-remote-away": ["remote-reconnecting-dark"],
  "37-remote-back": ["remote-back-dark"],
};

/**
 * The run of B06 in `folder`: `{folder, commit, real, started, ended, vsix, frames}`, or
 * `{refused}` with every reason why its frames cannot stand in this demo. They must be of the same
 * commit and of the same VSIX, and of real agents when the demo's are.
 */
export function framesOfDesktop(folder, { commit, sha256, real }) {
  const record = join(folder, "run.json");
  if (!existsSync(record)) return { refused: [`there is no run.json in ${folder}`] };
  const run = JSON.parse(readFileSync(record, "utf8"));
  const refused = [];
  if (run.commit !== commit)
    refused.push(`they are of commit ${run.commit ?? "unknown"}, this demo is of ${commit}`);
  if (run.vsix?.laptop?.sha256 !== sha256)
    refused.push(
      `they are of the VSIX ${run.vsix?.laptop?.sha256 ?? "unknown"}, this demo installs ${sha256}`,
    );
  if (real && run.real !== true) refused.push("they are of stand-in agents");
  if (!run.started || !run.ended) refused.push("run.json does not say when they were taken");
  const frames = {};
  for (const [id, names] of Object.entries(FRAMES)) {
    const path = names.map((name) => join(folder, `${name}.png`)).find((file) => existsSync(file));
    if (path) frames[id] = path;
    else refused.push(`${names[0]}.png is missing`);
  }
  return refused.length ? { refused } : { ...run, folder, frames };
}
