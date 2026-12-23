// The stand-in agents of a run of tests/ext/windows-install.mjs without --real (docs/extension.md
// section 7.9): a claude.cmd that gives a driven session to `lemon-host stand-in-agent` and a claude
// typed in a terminal to claude-tui.cjs. No model is called.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** cli/main.js as the task of the driven session asks for it. */
export function withMonth(source) {
  return source
    .replace(
      '  if (command === "list") return listExpenses().map(formatExpense).join("\\n");\n',
      [
        '  if (command === "list") {',
        '    const month = rest[0] === "--month" ? rest[1] : "";',
        "    const shown = listExpenses().filter((expense) => expense.date.startsWith(month));",
        '    return [...shown.map(formatExpense), `${shown.length} expenses`].join("\\n");',
        "  }",
        "",
      ].join("\n"),
    )
    .replace("| list |", "| list [--month <month>] |");
}

/** What the driven session does: the steps the prompt names, a message on the way, a stop. */
function play({ commands, main }) {
  const command = (line, description) => [
    { approve: { tool: "Bash", input: { command: line, description } } },
    { run: line },
  ];
  return {
    hooks: true,
    steps: [
      { expect: "user" },
      { text: "I'll run the tests before I change anything." },
      ...command(commands.test, "Run the tests"),
      { text: "The tests pass. Next is the ledger." },
      ...command(commands.denied, "Delete the stored expenses"),
      { text: "The data stays as it is. I'll add the option to cli/main.js." },
      { expect: "steer" },
      { text: "I'll print the number of expenses too." },
      { write: { path: "cli/main.js", text: main } },
      ...command(commands.test, "Run the tests again"),
      ...command(commands.slow, "Make the slow report"),
      { result: "Not reached: the person stops this turn." },
      { expect: "user" },
      { text: "I'll leave the slow report out." },
      ...command(commands.test, "Run the tests"),
      { result: "list takes --month and prints the number of expenses; both tests pass." },
      { expect: "user" },
    ],
  };
}

/** Writes the launcher, the play and the terminal stand-in below `dir`; returns the bin folder. */
export function writeStandIns({ dir, host, commands, main }) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const script = join(dir, "claude.json");
  const tui = join(dir, "claude-tui.cjs");
  writeFileSync(script, JSON.stringify(play({ commands, main })));
  copyFileSync(join(here, "claude-tui.cjs"), tui);
  writeFileSync(
    join(bin, "claude.cmd"),
    [
      "@echo off",
      'if "%~1"=="--version" goto version',
      'if "%~1"=="-p" goto driven',
      'if "%~1"=="auth" goto driven',
      `"${process.execPath}" "${tui}" %*`,
      "exit /b %errorlevel%",
      ":version",
      "echo 2.1.349 (Claude Code) stand-in",
      "exit /b 0",
      ":driven",
      `set "LEMON_STANDIN_SCRIPT=${script}"`,
      `set "LEMON_STANDIN_LOG=${join(dir, "standin.log")}"`,
      `"${host}" stand-in-agent --tool claude-code %*`,
      "",
    ].join("\r\n"),
  );
  return bin;
}
