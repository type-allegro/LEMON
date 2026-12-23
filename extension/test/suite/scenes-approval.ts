// A pending approval the host really stores (a stand-in agent, `lemon-host mcp` called as Claude
// Code calls its permission prompt tool, ./approval.test.ts), so that `approval.list` returns it and
// the APPROVALS tree and the status bar item show it. Fixture state handed to the session window
// (`captureState`) shows a card in the page and nothing in the host: the sidebar shot beside it
// then has an empty APPROVALS view under a status item that says 1 approval (finding P1-8).
//
// Use: `const approval = new RealApproval(); await approval.start(); const done = await
// approval.raise("npm install date-fns@4"); … await done(); await approval.stop();`
import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { PendingItem, activeApprovals, activeApprovalsTree } from "../../src/approvals";
import type { LemonApi } from "../../src/extension";
import { StandInAgent } from "./approval.test";
import { hostBinary, root, until, workspace } from "./scenes";

/**
 * Fails when the APPROVALS view and the approval card of the window disagree (finding P1-8): every
 * pending approval the window shows must be a row of the view that names its command, its risk
 * and how long it waits, and the view lists no other pending request.
 */
export function assertApprovalsAgree(lemon: LemonApi): void {
  const card = (lemon.window.state.selected?.approvals ?? []).filter((a) => a.state === "pending");
  assert.ok(card.length > 0, "the window shows an approval card");
  const tree = activeApprovalsTree();
  assert.ok(tree, "the APPROVALS tree is registered");
  const nodes = tree.getChildren().flatMap((node) => (node instanceof PendingItem ? [node] : []));
  const rows = nodes.map((node) => String(node.label));
  assert.equal(
    rows.length,
    card.length,
    `the APPROVALS view lists ${rows.length} pending request(s) and the card shows ${card.length}: ${JSON.stringify(rows)}`,
  );
  for (const approval of card) {
    const what = approval.detail.command ?? approval.title.text;
    const risk = [...new Set(approval.risk.map((s) => s.kind))].map((kind) =>
      lemon.l10n.t(`approvals.kind.${kind}`),
    );
    const row = rows.find((label) => label.includes(what));
    assert.ok(
      row,
      `the APPROVALS view has no row for the card's "${what}": ${JSON.stringify(rows)}`,
    );
    // The row is the waiting time, where VS Code never cuts it, then the command; the risk is its
    // icon and the words of its tooltip (G8-EXTPOL-2 P2-10).
    const [time = "", ...asked] = row.split(" · ");
    assert.match(time, /^\d+(:\d{2}){1,2}$/, `the row "${row}" leads with how long it waits`);
    assert.ok(asked.join(" · ").startsWith(what), `the row "${row}" says "${what}" after it`);
    const node = nodes.find((n) => String(n.label) === row);
    for (const kind of risk)
      assert.ok(
        String(node?.tooltip).includes(kind),
        `the tooltip of "${row}" names the risk ${kind}`,
      );
    if (approval.risk.length > 0)
      assert.ok(
        node?.iconPath instanceof vscode.ThemeIcon,
        `the row "${row}" has the icon of its risk`,
      );
  }
}

export class RealApproval {
  private agent: StandInAgent | undefined;
  private asked = 0;

  /** Starts the stand-in on the root LEMON uses now; one started before (on another root) ends. */
  async start(): Promise<void> {
    assert.ok(hostBinary, "LEMON_TEST_HOST_BIN names the debug host");
    await this.stop();
    this.agent = new StandInAgent(hostBinary, root, workspace);
    await this.agent.initialize();
  }

  /** Asks to run `command` and waits until the extension lists the request; returns its denial. */
  async raise(command: string): Promise<() => Promise<void>> {
    const view = activeApprovals();
    assert.ok(view, "the approvals are registered");
    assert.ok(this.agent, "the stand-in agent runs: call start() first");
    // The tree still holds the request an earlier scene denied until it reads again: only a request
    // it did not have before this call is the one asked for.
    const earlier = new Set(
      view.pending.flatMap((p) => (p.kind === "approval" ? [p.approval.id] : [])),
    );
    const id = `toolu_real_approval_${++this.asked}`;
    const call = this.agent.tool(
      "request_approval",
      { tool_name: "Bash", input: { command }, tool_use_id: id },
      id,
    );
    const item = await until("the request to run the command", () => {
      void view.refresh();
      const found = view.pending.find(
        (p) =>
          p.kind === "approval" &&
          !earlier.has(p.approval.id) &&
          p.approval.detail.command === command,
      );
      return found?.kind === "approval" ? found : undefined;
    });
    return async () => {
      await view.decide(item, "deny");
      await call;
    };
  }

  async stop(): Promise<void> {
    await this.agent?.stop();
    this.agent = undefined;
  }
}
