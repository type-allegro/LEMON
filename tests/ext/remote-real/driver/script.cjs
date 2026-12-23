"use strict";
// What is asked of the desktop's agents, and how the stand-ins of section 7.9 play it. The prompts
// go to the real agents unchanged.
const two = (n) => String(n).padStart(2, "0");
const note = (n) => "Note " + n + ": the expense tracker keeps every amount in whole cents.\n";

const WORD = "persimmon";
const MESSAGE_FILE = "notes/from-laptop.md";
const RUN_WORD = "tangerine";
const RUN_MESSAGE_FILE = "run-notes/from-laptop.md";
const CUT_FILES = 40;

/** Files written one after another, slowly enough that a stand-in works for more than the cut. */
const writes = (folder, count, pause) =>
  Array.from({ length: count }, (_, i) => [
    { sleep: pause },
    { write: { path: folder + "/note-" + two(i + 1) + ".md", text: note(i + 1) } },
  ]).flat();

exports.first = {
  prompt: [
    "Mark two steps, then write ten notes.",
    "This is an exercise in a throwaway repository. Do these steps in order, with one tool call per message, and nothing else.",
    "1. Run exactly this command: node tools/mark.js approved",
    "2. Run exactly this command: node tools/mark.js denied",
    "If a command is refused, do not try it again and do not reach its result another way: go on with the next step.",
    "3. Create the files notes/note-01.md, notes/note-02.md and so on up to notes/note-10.md, each with one sentence about the expense tracker. Create one file per message and wait for its result before the next.",
    "4. Answer with one short sentence.",
  ].join("\n"),
  steps: [
    { expect: "user" },
    { text: "I'll run the two commands, then write the notes one by one." },
    { approve: {} },
    { run: "node tools/mark.js approved" },
    { approve: {} },
    { run: "node tools/mark.js denied" },
    ...writes("notes", 4, 1200),
    { expect: "steer" },
    { text: "You also want a note from the laptop." },
    { write: { path: MESSAGE_FILE, text: "The word is " + WORD + ".\n" } },
    { result: "The notes are written; the second command was refused, so I left it out." },
    { expect: "user" },
    { text: "I'll write the notes of the cut one by one." },
    ...writes("cut", CUT_FILES, 2600),
    { result: "The forty notes are written." },
    { expect: "user" },
  ],
};

exports.message = {
  word: WORD,
  file: MESSAGE_FILE,
  prompt: "Also create " + MESSAGE_FILE + " with exactly this line: The word is " + WORD + ".",
};

exports.during = {
  prompt:
    "Create the files cut/note-01.md, cut/note-02.md and so on up to cut/note-" +
    CUT_FILES +
    ".md, each with one sentence about the expense tracker. Create one file per message and wait for its result before the next. Run no command. Then answer with one short sentence.",
};

/** The next part of the work, when an agent is done before the link is back. */
exports.more = (round) =>
  "Go on the same way with twenty more files, one per message: cut/more-" +
  round +
  "-01.md up to cut/more-" +
  round +
  "-20.md.";

exports.run = {
  title: "Totals in whole cents",
  task: "Say in one line that totals are added in whole cents. Run no command: LEMON runs the tests.",
  // The first agent writes long enough that a message of the laptop still reaches it at work.
  extra: [
    "First create the files run-notes/note-01.md, run-notes/note-02.md and so on up to run-notes/note-08.md, each with one sentence about the expense tracker. Create one file per message and wait for its result before the next. Then write that line as the last line of README.md. Change no other file.",
    "Write that line as a comment above function report in src/report.js. Change no other file.",
  ],
  message: {
    word: RUN_WORD,
    file: RUN_MESSAGE_FILE,
    prompt:
      "Also create " + RUN_MESSAGE_FILE + " with exactly this line: The word is " + RUN_WORD + ".",
  },
  claude: [
    { expect: "user" },
    { text: "I'll write the notes one by one, then the line in README.md." },
    ...writes("run-notes", 8, 1200),
    { expect: "steer" },
    { text: "You also want a note from the laptop." },
    { sleep: 6000 },
    { write: { path: RUN_MESSAGE_FILE, text: "The word is " + RUN_WORD + ".\n" } },
    {
      write: {
        path: "README.md",
        text: "# expense-tracker\n\nKeeps a list of expenses and reports their total.\n\nTotals are added in whole cents.\n",
      },
    },
    { result: "README.md says that totals are added in whole cents." },
    { expect: "user" },
  ],
  codex: [
    { expect: "user" },
    { text: "I'll comment the report." },
    { sleep: 11000 },
    {
      write: {
        path: "src/report.js",
        text: '"use strict";\nconst { total } = require("./ledger.js");\n\n// Totals are added in whole cents.\n/** One line per expense, then the total. */\nfunction report(entries) {\n  const lines = entries.map((entry) => entry.name + ": " + entry.cents);\n  return [...lines, "total: " + total(entries)].join("\\n");\n}\n\nmodule.exports = { report };\n',
      },
    },
    { result: "src/report.js says that totals are added in whole cents." },
    { expect: "user" },
  ],
};

exports.second = {
  prompt: [
    "Mark the new task.",
    "This is an exercise in a throwaway repository. Run exactly this command and nothing else: node tools/mark.js new-task",
    "Then answer with one short sentence.",
  ].join("\n"),
  steps: [
    { expect: "user" },
    { text: "I'll run the command." },
    { approve: {} },
    { run: "node tools/mark.js new-task" },
    { result: "The command ran." },
    { expect: "user" },
  ],
};
