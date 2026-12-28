import { describe, expect, it } from "vitest";
import { setLanguage } from "../l10n/index.ts";
import { duration, lasted } from "./now.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

describe("how long something", () => {
  it("takes, as long as it goes on", () => {
    setLanguage("en");
    expect(duration(20 * SECOND)).toBe("now");
    expect(duration(MINUTE)).toBe("1 min");
    expect(duration(65 * MINUTE)).toBe("1 h 5 min");
  });

  it("took, when it is over: not now", () => {
    setLanguage("en");
    expect(lasted(20 * SECOND)).toBe("under 1 min");
    expect(lasted(65 * MINUTE)).toBe("1 h 5 min");
    setLanguage("ko");
    expect(lasted(20 * SECOND)).toBe("1분 미만");
    expect(lasted(MINUTE)).toBe("1분");
  });
});
