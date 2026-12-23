// The driver is a development extension only so that VS Code runs its `run.cjs` as the tests of
// the window (tests/ext/evidence.mjs). It contributes nothing and does nothing when it activates.
exports.activate = () => undefined;
exports.deactivate = () => undefined;
