// What a frame with an editor waits for (docs/extension.md section 27.1, Scenes): VS Code draws the
// CodeLenses it kept of the look before until LEMON gives it new ones, so a frame right after the
// language changed showed Korean ones beside an English page (design audit 8, section 9). The wait is
// `capture` of extension/test/suite/shots.ts; this is its unit test, with a ledger written by hand.
import { expect, it } from "vitest";
import * as vscode from "vscode";
import type { LensServed } from "../../src/editor";
import { lensesInAnother } from "../../test/suite/shots";

const doc = (path: string) => ({ uri: vscode.Uri.file(path) }) as vscode.TextDocument;
const served = (...entries: [string, Partial<LensServed>][]) => ({
  byUri: new Map(
    entries.map(([path, over]) => {
      const uri = vscode.Uri.file(path).toString();
      return [uri, { seq: 1, uri, count: 2, language: "en", ...over } as LensServed];
    }),
  ),
});

it("names the editor whose lenses were last made in another language", () => {
  const ledger = served(["/w/add.ts", { language: "ko" }], ["/w/cli.ts", { language: "en" }]);
  const both = [doc("/w/cli.ts"), doc("/w/add.ts")];
  expect(lensesInAnother("en", both, ledger)).toBe("add.ts");
  expect(lensesInAnother("ko", both, ledger)).toBe("cli.ts");
});

it("asks nothing of an editor without lenses, nor of one that is not on screen", () => {
  const ledger = served(
    ["/w/add.ts", { language: "ko" }],
    ["/w/none.ts", { language: "ko", count: 0 }],
    ["/w/unnamed.ts", { language: null }],
  );
  const shown = [doc("/w/none.ts"), doc("/w/unnamed.ts"), doc("/w/never-served.ts")];
  expect(lensesInAnother("en", shown, ledger)).toBeNull();
});
