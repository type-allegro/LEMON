import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { inherited } from "./person.mjs";

test("a variable of the open VS Code that moves an agent's settings is named", () => {
  const env = { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: "/a", LEMON_EXTERNAL_PROVIDERS: "off" };
  const child = spawn("sleep", ["30"], { env });
  try {
    assert.deepEqual(inherited(child.pid, { PATH: "/b" }), [
      "CLAUDE_CONFIG_DIR",
      "LEMON_EXTERNAL_PROVIDERS",
    ]);
    // A window that is given its own value uses that one.
    assert.deepEqual(inherited(child.pid, env), []);
  } finally {
    child.kill();
  }
});
