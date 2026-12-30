import { beforeEach, describe, expect, it } from "vitest";
import type { Call } from "../../../shared/app.ts";
import { setLanguage } from "../../l10n/index.ts";
import type { Place } from "../../state/far.ts";
import { call } from "../../state/testing.ts";
import { goesOnText } from "./Turn.tsx";

const gone = (change: Partial<Call> = {}): Call =>
  call("a", { state: "ended", ended: { at: 5, how: "closed" }, ...change });
const never = (one: Call): Call => ({ ...one, reach: { ...one.reach, send: "never" } });
const NAS: Place = { computer: "h-1", name: "nas", project: "one", away: null };

beforeEach(() => setLanguage("en"));

describe("how a conversation that ended goes on", () => {
  it("is taken up by LEMON where a message reaches it", () => {
    expect(goesOnText(gone(), null, false)).toMatch(/LEMON can go on with the chat/);
    expect(goesOnText(gone(), null, true)).toMatch(/LEMON can go on with the chat/);
  });

  it("is called from a new one where the conversations of its project do not connect by themselves", () => {
    expect(goesOnText(never(gone()), null, false)).toMatch(
      /^The timeline is still here\. Call LEMON/,
    );
    expect(goesOnText(gone({ session: null }), null, false)).toMatch(/Call LEMON from a new chat/);
  });

  it("needs no call where they do: a new one in the folder is followed", () => {
    const said = goesOnText(never(gone()), null, true);
    expect(said).toMatch(/A new chat in the same folder connects by itself/);
    expect(said).not.toMatch(/Call LEMON/);
  });

  it("is on its computer for one of a paired computer, whatever this project does", () => {
    expect(goesOnText(never(gone()), NAS, true)).toMatch(/from a new chat on nas/);
    const away = { ...NAS, away: 1 };
    expect(goesOnText(never(gone()), away, true)).not.toMatch(/new chat/);
  });
});
