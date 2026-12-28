// @vitest-environment jsdom
// What the time of something says that goes on, that went on then, and that is over.
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { Elapsed } from "./Time.tsx";

const MINUTE = 60_000;
const textOf = (since: number, more: { at?: number; until?: number }) => {
  const { container, unmount } = render(<Elapsed since={since} {...more} />);
  const { textContent } = container;
  unmount();
  return textContent;
};

it("counts on, or up to the earlier time at which it is looked at, and says how long it took", () => {
  setLanguage("en");
  const now = Date.now();
  expect(textOf(now - 5000, {})).toBe("now");
  expect(textOf(now - 90 * MINUTE, {})).toBe("1 h 30 min");
  // An hour ago it had begun this moment, and is not over since.
  const at = now - 60 * MINUTE;
  expect(textOf(at - 5000, { at })).toBe("now");
  expect(textOf(at - 3 * MINUTE, { at })).toBe("3 min");
  expect(textOf(at - 5000, { until: at })).toBe("under 1 min");
});
