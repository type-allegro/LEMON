import { expect, test } from "vitest";

test("a name stays as it is", () => {
  expect("lunch".trim()).toBe("lunch");
});
