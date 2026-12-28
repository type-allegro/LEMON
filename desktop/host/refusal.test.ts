import { afterEach, describe, expect, it } from "vitest";
import { HostError } from "./client.ts";
import { codeOf, refusalText, sayRefusalsWith } from "./refusal.ts";
import { RemoteError } from "../../tests/ext/remote/link.ts";

afterEach(() => sayRefusalsWith(null));

const coded = { code: "file.refused.none", args: { path: "src/a.ts" }, text: "not used" };

describe("refusalText", () => {
  it("is the host's English sentence until the app sets a language", () => {
    expect(refusalText({ kind: "not_found", coded }, "There is no file at src/a.ts.")).toBe(
      "There is no file at src/a.ts.",
    );
  });

  it("says a coded refusal in the chosen language, with the host's sentence as its fallback", () => {
    sayRefusalsWith(({ code, args, text }) =>
      code === "file.refused.none"
        ? `이 위치에 파일이 없습니다: ${String((args as { path: string }).path)}`
        : text,
    );
    expect(refusalText({ coded }, "There is no file at src/a.ts.")).toBe(
      "이 위치에 파일이 없습니다: src/a.ts",
    );
    const other = { ...coded, code: "newer.refused.thing" };
    expect(refusalText({ coded: other }, "A newer host says this.")).toBe(
      "A newer host says this.",
    );
  });

  it("leaves a refusal without a code, or with one that is not one, as the host wrote it", () => {
    sayRefusalsWith(() => "wrong");
    expect(refusalText({ kind: "stale" }, "Not current.")).toBe("Not current.");
    expect(refusalText({ coded: "file.refused.none" }, "Not current.")).toBe("Not current.");
    expect(refusalText({ coded: { code: 4, args: {} } }, "Not current.")).toBe("Not current.");
  });
});

describe("codeOf", () => {
  it("is the code of a refusal of either computer's host, null without one", () => {
    const { code } = coded;
    expect(codeOf(new HostError("not_found", "There is no file.", true, code))).toBe(code);
    expect(codeOf(new RemoteError("not_found", "There is no file.", { coded }, true))).toBe(code);
    expect(codeOf(new HostError("internal", "The connection closed."))).toBeNull();
    expect(codeOf(new RemoteError("away", "desktop dropped"))).toBeNull();
    expect(codeOf(undefined)).toBeNull();
  });
});
