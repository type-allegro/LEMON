import assert from "node:assert/strict";
import { test } from "node:test";

test("a name stays as it is", () => {
  assert.equal("lunch".trim(), "lunch");
});
