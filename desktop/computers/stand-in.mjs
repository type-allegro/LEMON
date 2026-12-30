// Stands in for `lemonade-host client` in client.test.ts, as a program with real pipes. It answers
// each request with its own words and what was asked. `end <code>` as a method ends it with that code,
// and `stay` leaves it there when its input closes.
import { createInterface } from "node:readline";

let stays = false;
const say = (id, result) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method } = JSON.parse(line);
    const [word, code] = method.split(" ");
    if (word === "end") process.exit(Number(code));
    if (word === "stay") stays = true;
    say(id, { words: process.argv.slice(2), method });
  })
  .on("close", () => {
    if (stays) setInterval(() => undefined, 1_000);
    else process.exit(0);
  });
