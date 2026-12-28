import { expect, it } from "vitest";
import { numberOf, toFront } from "./front.ts";

it("names the window by the number in its handle", () => {
  expect(numberOf(Buffer.from([0x0a, 0x2a, 0xf2, 0x0a, 0, 0, 0, 0]))).toBe("183642634");
  expect(numberOf(Buffer.from([0x0a, 0x2a, 0xf2, 0x0a]))).toBe("183642634");
});

it("is not in front when the host cannot be asked", async () => {
  expect(await toFront("/nowhere/lemonade-host", Buffer.alloc(8))).toBe(false);
});
