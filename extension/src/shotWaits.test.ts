// What the screenshots of the VS Code suites wait for (docs/extension.md sections 5.5 and 6.13): the
// CodeLenses of the confidence shots in the language the shot names, and each visible LEMON tree
// serving its root in the language of the sidebar shots. The waits are exported by the suites; this
// is their unit test, with a ledger and trees written by hand.
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { painted } from "../test/suite/confidence.test";
import { treesAsked, untilTreesServed } from "../test/suite/window.test";
import type { LensServed } from "./editor";
import type { TreeServed } from "./tree";

const doc = { uri: vscode.Uri.file("/w/a.ts"), version: 4 } as vscode.TextDocument;
const key = doc.uri.toString();

const serve = (seq: number, language: LensServed["language"], over: Partial<LensServed> = {}) =>
  ({ seq, uri: key, version: 4, blameVersion: 4, count: 3, language, ...over }) as LensServed;

function ledger(...served: LensServed[]) {
  const byUri = new Map<string, LensServed>();
  for (const s of served) byUri.set(key, s);
  return { byUri };
}

/** The wait of the suite with its settle time off and a short limit, so a refusal is quick. */
const quick = (served: ReturnType<typeof ledger>) => ({ served, settleMs: 0, timeoutMs: 450 });

describe("the confidence shot waits for lenses in the language it shows", () => {
  it("does not take English lenses served after the switch for the Korean ones", async () => {
    // The shot asked for Korean at seq 7; a background change served English lenses after that.
    const served = ledger(serve(8, "en"));
    await expect(painted(doc, 7, "ko", quick(served))).rejects.toThrow(/ko/);
    // The Korean lenses arrive later: that satisfies the wait.
    const waiting = painted(doc, 7, "ko", { ...quick(served), timeoutMs: 5000 });
    setTimeout(() => served.byUri.set(key, serve(9, "ko")), 200);
    await waiting;
  });

  it("waits for English first, and a Korean serve of an earlier seq is no English one", async () => {
    const served = ledger(serve(4, "ko"));
    await expect(painted(doc, 3, "en", quick(served))).rejects.toThrow(/en/);
    served.byUri.set(key, serve(5, "en"));
    await painted(doc, 3, "en", quick(served));
  });

  it("still needs a serve after the request, for this text and its blame, with a lens in it", async () => {
    for (const stale of [
      serve(7, "ko"),
      serve(8, "ko", { version: 3 }),
      serve(8, "ko", { blameVersion: 3 }),
      serve(8, "ko", { blameVersion: null }),
      serve(8, "ko", { count: 0 }),
    ]) {
      await expect(painted(doc, 7, "ko", quick(ledger(stale)))).rejects.toThrow(
        /Last served: .*version 4/,
      );
    }
    await painted(doc, 7, "ko", quick(ledger(serve(8, "ko"))));
  });
});

describe("the sidebar shot waits for every visible tree to serve its root in its language", () => {
  const tree = (seq: number, language: "en" | "ko") => ({
    served: { seq, language } as TreeServed | undefined,
  });

  it("refuses while one tree still shows the old language, then takes the new serve", async () => {
    const trees = { sessions: tree(5, "en"), decisions: tree(3, "en") };
    const asked = treesAsked(trees);
    expect(asked).toEqual({ sessions: 5, decisions: 3 });
    // The Sessions tree repainted in Korean; the Decisions tree has not been asked yet.
    trees.sessions.served = { seq: 6, language: "ko" };
    await expect(untilTreesServed(trees, asked, "ko", 450)).rejects.toThrow(/decisions/);
    const waiting = untilTreesServed(trees, asked, "ko", 5000);
    setTimeout(() => (trees.decisions.served = { seq: 4, language: "ko" }), 200);
    await waiting;
  });

  it("does not count a root served before the switch, nor one in the other language", async () => {
    // The shot before this one left both trees in Korean; the next shot is English.
    const trees = { sessions: tree(9, "ko"), decisions: tree(8, "ko") };
    const asked = treesAsked(trees);
    await expect(untilTreesServed(trees, asked, "en", 450)).rejects.toThrow(/sessions/);
    // Served after the switch, but still in the old language: no.
    trees.sessions.served = { seq: 10, language: "ko" };
    trees.decisions.served = { seq: 9, language: "en" };
    await expect(untilTreesServed(trees, asked, "en", 450)).rejects.toThrow(/sessions/);
    trees.sessions.served = { seq: 11, language: "en" };
    await untilTreesServed(trees, asked, "en", 450);
  });

  it("does not count a tree that never served its root", async () => {
    const trees = { sessions: { served: undefined as TreeServed | undefined } };
    const asked = treesAsked(trees);
    expect(asked).toEqual({ sessions: 0 });
    await expect(untilTreesServed(trees, asked, "ko", 450)).rejects.toThrow(/sessions/);
  });

  it("has nothing to wait for when no tree is visible", async () => {
    await untilTreesServed({}, {}, "ko", 450);
  });
});
