// The window as a process of its own that can be killed: it attaches to the host and beats once per
// second, as the main process of the app does. `node window.mjs <data folder>`.
import { Client } from "../host.mjs";

const client = new Client(process.argv[2]);
await client.rpc("app.attach", { pid: process.pid, version: "0.0.0", visible: true });
const beat = () => client.rpc("app.beat", { visible: true, focused: false, project: null });
await beat();
setInterval(() => void beat().catch(() => process.exit(1)), 1000);
console.log("attached");
