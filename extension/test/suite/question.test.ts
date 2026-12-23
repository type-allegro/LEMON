// The VS Code suite of questions of ask_decision (docs/extension.md section 10.7: M17).
// Runs in the real-host suite against the debug `lemon-host`; the stand-in agent calls
// `ask_decision` through `lemon-host mcp` and writes the answer it receives to a file.
import * as assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { activeApprovals, handleApprovalMessage } from "../../src/approvals";
import type { LemonApi } from "../../src/extension";
import { StandInAgent } from "./approval.test";

export const suite = "real";

type Test = [string, () => Promise<void>];

const root = process.env.LEMON_TEST_ROOT ?? "";
const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const tests: Test[] = [
  [
    "M17: a stand-in agent asks with ask_decision; the answer given in the window reaches it and it writes it to a file",
    async () => {
      const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
      assert.ok(ext);
      if (!ext.isActive) await ext.activate();
      const view = activeApprovals();
      assert.ok(view, "the approvals of this window");
      const agent = new StandInAgent(hostBinary, root, workspace);
      try {
        await agent.initialize();
        const asked = agent.tool(
          "ask_decision",
          {
            question: "Which date library should the parser use?",
            options: [
              { label: "date-fns 3", value: "date-fns@3" },
              { label: "date-fns 4", value: "date-fns@4" },
            ],
            default: "date-fns@3",
          },
          "toolu_m17",
        );
        const end = Date.now() + 20_000;
        let id: string | undefined;
        while (id === undefined) {
          await view.refresh();
          const item = view.pending.find(
            (p) => p.kind === "question" && p.question.question.startsWith("Which date library"),
          );
          if (item?.kind === "question") id = item.question.id;
          else if (Date.now() > end) throw new Error("Timed out waiting for the question.");
          else await sleep(100);
        }
        // The window's question card sends this message (section 23.3).
        assert.equal(
          await handleApprovalMessage({ type: "answer", host: "local", question: id, option: 1 }),
          true,
        );
        const answer = await asked;
        assert.equal(answer.answered, true);
        const file = join(workspace, "m17-answer.txt");
        writeFileSync(file, String(answer.answer));
        assert.equal(readFileSync(file, "utf8"), "date-fns@4");
      } finally {
        await agent.stop();
      }
    },
  ],
];
