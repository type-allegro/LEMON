import { expect, it } from "vitest";
import { askWhy, sentenceIn } from "./why.ts";

const said = { code: "start.failed.full", args: { folder: "/x" }, text: "The disk is full: /x" };

it("reads the one sentence of the host", () => {
  expect(sentenceIn(JSON.stringify(said) + "\n")).toEqual(said);
});

it("takes nothing else for a sentence", () => {
  for (const output of [
    "",
    "Unknown host command",
    "null",
    "[]",
    '{"code":3,"args":{},"text":"a"}',
  ])
    expect(sentenceIn(output), output).toBeNull();
});

it("a program that cannot be asked has said nothing", async () => {
  const spec = { command: "/nowhere/lemonade-host", args: ["why"], env: {} };
  expect(await askWhy(spec)).toBeNull();
});
