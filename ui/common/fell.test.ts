import { expect, it } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { fell } from "./fell.ts";

it("says what the value was and why it fell, and leaves out a reason that nobody gave", () => {
  expect(fell({ value: 54, reason: "the plan grew", at: 1 })).toBe("Was 54%, the plan grew");
  expect(fell({ value: 54, reason: "", at: 1 })).toBe("Was 54%");
  setLanguage("ko");
  // The reason is a text of the agent: it stands behind a colon as it is.
  expect(fell({ value: 79, reason: "계획이 늘어남", at: 1 })).toBe("79%에서 내려감: 계획이 늘어남");
  expect(fell({ value: 54, reason: "", at: 1 })).toBe("54%에서 내려감");
  setLanguage("en");
});
