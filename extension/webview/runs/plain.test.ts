// Plain words of the Run tab's one-line texts (docs/extension.md section 14.7).
import { describe, expect, it } from "vitest";
import { firstLine, firstLines, plainWords } from "./plain";

const TREE = "/var/tmp/root/worktrees/cr-1/a";

describe("plainWords", () => {
  it("names a file by its place in the worktree, not by a link to its whole path", () => {
    expect(
      plainWords(
        `Changed [README.md](${TREE}/README.md) and [src/ledger.js](${TREE}/src/ledger.js:12).`,
        TREE,
      ),
    ).toBe("Changed README.md and src/ledger.js.");
    expect(plainWords(`Wrote ${TREE}/src/a.txt in ${TREE}.`, TREE)).toBe("Wrote src/a.txt in …/a.");
    expect(plainWords(`${TREE}bc/x.txt stays`, TREE)).toBe(`${TREE}bc/x.txt stays`);
  });

  it("reads a worktree of Windows with either separator", () => {
    const tree = "C:\\lemon\\worktrees\\cr-1\\b";
    expect(plainWords("Edited C:\\lemon\\worktrees\\cr-1\\b\\src\\a.ts", tree)).toBe(
      "Edited src\\a.ts",
    );
    expect(plainWords("Edited C:/lemon/worktrees/cr-1/b/src/a.ts", tree)).toBe("Edited src/a.ts");
  });

  it("drops the marks of code, bold, headings, lists and fences", () => {
    expect(plainWords("## Done\n\n- **Added** `limits.ts`\n- *Ran* `npm test`")).toBe(
      "Done Added limits.ts Ran npm test",
    );
    expect(plainWords("```sh\nnpm test\n```")).toBe("npm test");
  });

  it("leaves words that only look like Markdown", () => {
    for (const text of [
      "src/**/*.ts and test/**/*.ts",
      "a * b * c",
      "__init__.py and my_file_name",
      "array[0](x y)",
      "2 > 1",
    ])
      expect(plainWords(text)).toBe(text);
  });
});

describe("firstLine", () => {
  it("cuts a script at its first line, with an ellipsis", () => {
    expect(firstLine("cat > src/filter.js <<'EOF'\nconst a = 1;\nEOF")).toBe(
      "cat > src/filter.js <<'EOF' …",
    );
    expect(firstLine("\n  npm test\n")).toBe("npm test");
    expect(firstLine("")).toBe("");
  });

  it("cuts the texts of a host sentence and keeps its numbers", () => {
    expect(
      firstLines({
        code: "now.waitingApproval",
        args: { command: "a\nb", count: 2 },
        text: "Waiting for approval: a\nb",
      }),
    ).toEqual({
      code: "now.waitingApproval",
      args: { command: "a …", count: 2 },
      text: "Waiting for approval: a …",
    });
  });
});
