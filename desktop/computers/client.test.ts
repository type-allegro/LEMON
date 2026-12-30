// The program of one connection with real pipes: stand-in.mjs, which node runs, in the place of
// `lemonade-host client`.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Clock } from "../update/updates.ts";
import { END_MS, startClient, type Client } from "./client.ts";

const binary = fileURLToPath(new URL("stand-in.mjs", import.meta.url));
const REF = "h-66687aadf862bd77";

let box = "";
beforeEach(() => (box = mkdtempSync(join(tmpdir(), "lemonade client 연결 "))));
afterEach(() => rmSync(box, { recursive: true, force: true }));

function start(program = binary) {
  const said: { result: { words: string[]; method: string } }[] = [];
  const exits: (number | null)[] = [];
  const later: { ms: number; work: () => void }[] = [];
  let heard: () => void = () => undefined;
  const clock: Clock = {
    now: () => 0,
    later(ms, work) {
      later.push({ ms, work });
      return () => void later.pop();
    },
  };
  const client: Client = startClient({
    binary: program,
    root: box,
    ref: REF,
    clock,
    onLine(text) {
      said.push(JSON.parse(text) as (typeof said)[number]);
      heard();
    },
    onExit: (code) => exits.push(code),
  });
  const ask = async (method: string) => {
    const answer = new Promise<void>((done) => (heard = done));
    client.write(JSON.stringify({ id: "1", method }));
    await answer;
    return said.at(-1)!.result;
  };
  return { client, exits, later, ask };
}

describe("the program of a connection", () => {
  it("has its words as an array, and ends with its input", async () => {
    const { client, exits, later, ask } = start();
    const link = join(box, "hosts", `${REF}.json`);
    expect(await ask("hello")).toEqual({
      words: ["client", "--root", box, "--link", link],
      method: "hello",
    });
    client.end();
    await client.gone;
    expect(exits).toEqual([0]);
    expect(later).toEqual([]);
  });

  it("tells the code it ends with", async () => {
    const { client, exits } = start();
    client.write(JSON.stringify({ id: "1", method: "end 3" }));
    await client.gone;
    expect(exits).toEqual([3]);
  });

  it("is ended when it stays without its input", async () => {
    const { client, exits, later, ask } = start();
    await ask("stay");
    client.end();
    expect(later.map(({ ms }) => ms)).toEqual([END_MS]);
    expect(exits).toEqual([]);
    later[0]!.work();
    await client.gone;
    expect(exits).toEqual([null]);
  });

  it("is told once as ended when it does not exist", async () => {
    const missing = join(box, "lemonade-host");
    expect(existsSync(missing)).toBe(false);
    const { client, exits } = start(missing);
    client.write("{}");
    await client.gone;
    await new Promise((done) => setTimeout(done, 20));
    expect(exits).toEqual([null]);
  });
});
