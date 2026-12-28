const { monthOf, total } = require("../src/total");

test("adds the amounts", () => {
  expect(total([2, 3])).toBe(5);
});

describe("months", () => {
  test("keeps the month of a date", () => {
    expect(monthOf("2025-12-25")).toBe("2025-12");
  });
  test("reads a short date", () => {
    expect(monthOf("25-12")).toBe("2025-12");
  });
});
