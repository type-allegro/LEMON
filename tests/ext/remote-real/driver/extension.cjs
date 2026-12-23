"use strict";
// The driver of one computer, installed in the run's own extensions folder beside LEMON. It is no
// test of VS Code's (--extensionTestsPath): in a test window VS Code refuses every dialog, and the
// pairing, the first start on desktop and the apply of a Run each ask in one. So the window is an
// ordinary one, and the driver closes it when the scenario is over.
const vscode = require("vscode");

exports.activate = () => {
  if (!process.env.LEMON_REMOTE_REAL_PLAN) return;
  void require("./run.cjs")
    .run()
    .finally(() => vscode.commands.executeCommand("workbench.action.quit"));
};
exports.deactivate = () => undefined;
