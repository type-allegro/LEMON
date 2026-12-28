// Starts everything the window's main process starts in the background, from a process without a
// console as Electron's is. `consoles.test.mjs` runs it and says where. It prints what each start gave.
import { join } from "node:path";
import { ask } from "../../desktop/agents/run.ts";
import { HostClient, hostCommand } from "../../desktop/host/client.ts";
import { startServe } from "../../desktop/host/serve.ts";
import { licensesOf } from "../../desktop/life/licenses.ts";
import { Editors } from "../../desktop/open/editors.ts";

const [binary, root, bin] = process.argv.slice(2);
const { env, platform } = process;
const done = {};

// An agent that is asked something, as a program and as the `.cmd` file of npm.
const git = { env, platform, limit: 20_000 };
done.program = (await ask({ ...git, program: "git.exe", args: ["--version"] }))?.code;
done.script = (await ask({ ...git, program: join(bin, "claude.cmd"), args: ["--version"] }))?.code;
// One that does not answer is ended with what it started.
const slow = { ...git, limit: 300, program: join(bin, "slow.cmd") };
done.slow = await ask({ ...slow, args: [] });

const served = await startServe(hostCommand(binary, ["serve", "--root", root, "--window", "on"]));
const client = new HostClient({ binary, root });
done.hello = typeof (await client.call("hello", {})).version;
await client.call("shutdown", {}).catch(() => undefined);
await client.close();
done.served = typeof served.runs();

const editors = new Editors({ env: { ...env, PATH: bin }, home: root, platform, usual: [] });
done.editors = (await editors.list()).map(({ id }) => id);
for (const { id } of await editors.list()) await editors.open(id, join(root, "a b.ts"), 3);
const appPath = join(import.meta.dirname, "..", "..");
const licenses = { packaged: false, execPath: process.execPath, appPath };
done.licenses = (await licensesOf(licenses)).length > 0;
process.stdout.write(JSON.stringify(done));
