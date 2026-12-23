# The task of the final demo

`node tests/ext/demo.mjs` plays the nine steps of docs/extension.md section 26.1 with a task: a small
repository, what the agents are asked to do in it, and the names the steps wait for. A folder holds
all three. `prompts.json`, `template/` and `standins/` in this folder are the task of the rehearsal
and the example of the format.

The demo of record needs a task nobody who worked on LEMON has read. Write it into a folder outside
this repository and give it with `--task`:

    node tests/ext/demo.mjs --real --task <folder> --check     checks the folder, starts nothing
    node tests/ext/demo.mjs --real --task <folder> --out <out>

`--check` names everything that is missing or does not fit, all at once, and exits with 1. The demo
runs the same check before it starts anything. A folder inside this repository is refused. The run
keeps the task in `<out>/task/` and its hash in `result.json`, and the final report
(`build.mjs --final`) refuses a run of the rehearsal's task.

## The folder

| Path                      | What it is                                                                   | Needed with |
| ------------------------- | ---------------------------------------------------------------------------- | ----------- |
| `prompts.json`            | The words for the agents and the names the steps wait for                    | always      |
| `template/`               | The repository before anybody has worked in it, without `.git`               | always      |
| `standins/scenarios.json` | What the stand-in agents do                                                  | no `--real` |
| `standins/files/`         | The files they write, one folder for each state of the repository they reach | no `--real` |

`--real` needs the stand-ins only with `--steps`, when it leaves out step 4 or 5 and a later step
stands on their work.

## The repository

- A Node project whose check is `npm test`: `package.json` has a script `test` and no dependencies.
  No `node_modules`, no lock file. Its tests end in `.test.js` (or `.mjs`, `.ts`).
- `package.json` names the entry point in `bin` or `main`: the map starts there.
- A `README.md`. The person types a sentence at its end while Claude Code works, and Cursor adds a
  section to it later.
- One or two tests that fail and describe the task make a good story, but nothing asks for them.

## prompts.json: the words

| Field                                                  | Said to, or typed by                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `models.claude-code`, `models.codex`, `models.desktop` | The models of a `--real` run: Claude Code, Codex, and Claude Code on the second host of step 8                                                                                                                                                                                 |
| `task`                                                 | Claude Code, step 2. It must ask, in this order: for its plan with `report_step`, for one question with `ask_decision`, for `npm test`, for changes of at least two files, for `npm install <package>` on its own, for `npm test` again. Each npm command in a call of its own |
| `denyReason`                                           | The reason the person gives when they refuse the `npm install` (step 3)                                                                                                                                                                                                        |
| `steer`                                                | Claude Code in the middle of its turn (step 4): it moves the work to a new file, `names.newFile`, and runs `npm test` again                                                                                                                                                    |
| `again`                                                | Claude Code, when no `npm test` came after "Always allow": one more, on its own                                                                                                                                                                                                |
| `typed`                                                | The person into `README.md` while the agent works (step 2)                                                                                                                                                                                                                     |
| `run.title`, `run.task`                                | The Run of step 5, to both agents. It says: only your own part, run `npm test`, commit nothing                                                                                                                                                                                 |
| `run.codex`, `run.claude-code`                         | Their two parts. A file both have to change (the entry point with its usage line) gives the conflict of frame 27                                                                                                                                                               |
| `cursor`                                               | Cursor in the terminal (step 6): a section `names.cursor.heading` in `README.md`, a new file `names.cursor.newFile`, `npm test`. It is typed between double quotes: one line, without `"`, `$`, a backquote, `\` and `!`                                                       |
| `personLine`                                           | The person, one line into the section Cursor wrote (step 7)                                                                                                                                                                                                                    |
| `desktop.title`, `desktop.prompt`, `desktop.message`   | The agent on the second host of step 8. The title is the beginning of the prompt, as the session list shows it. Not used when step 8 has the frames of B06                                                                                                                     |

## prompts.json: the names the steps wait for

| Field                                      | Where it is waited for                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `names.folder`                             | The name of the folder, and of the project on the start screen (step 1)                                                                                |
| `names.firstCommit`                        | The first commit of the repository                                                                                                                     |
| `names.entry`                              | "Entry <path>" on the start screen (step 1)                                                                                                            |
| `names.answer`                             | The person's answer to the question of the task: words of one of its options. When no option has them, they are typed as an answer of the person's own |
| `names.beside`                             | A test of the template the person has open beside LEMON when the agent starts (step 2)                                                                 |
| `names.changed`                            | A file `task` leads to: Follow opens it (step 2), and Changes and Impact are shown on it (step 9)                                                      |
| `names.newFile`                            | The new file of `steer`: it must come (step 4), and Why is asked on it (step 9). Its folder is on the map                                              |
| `names.word`                               | One word of the first sentence of `task`: Changes shows it as the prompt behind the change (step 9)                                                    |
| `names.commit`, `names.run.commit`         | The person's commit messages after steps 4 and 5. Without a single quote                                                                               |
| `names.run.codex`, `names.run.claude-code` | `file` and `text`: a text that is in this file once the part of this agent is applied (step 5)                                                         |
| `names.cursor.heading`                     | The heading of the section Cursor adds to `README.md` (steps 6 and 7). It is not there before                                                          |
| `names.cursor.newFile`                     | The file Cursor adds (steps 6 and 7). It is not there before                                                                                           |

## prompts.json: the words of the report

The report is Korean, and these two go into it as they are.

| Field             | Where                                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `report.work`     | One sentence on the page of the goal: what was asked, for somebody who reads no code                                             |
| `report.question` | What the agent asked, as a clause that ends in `지`, such as `금액을 어떻게 쓸지`: the report puts `몰라 카드로 물었고` after it |

`about` is a note for the reader and is used nowhere. Any other field is refused: it would be a
misspelled one.

## standins/scenarios.json

One list of actions for each of `claude` (steps 2 to 4), `codex-run` and `claude-run` (their parts of
step 5), `claude-merge` (the file both changed), `claude-desktop` (step 8) and `cursor-agent` (step 6).
An action is one of the stand-in agent's own (docs/extension.md section 7.9; those of
`cursor-agent` are in `standins/hooks.cjs`) or one of four short forms:

| Short form                                    | What it does                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `{"plan": <text>, "items": […], "done": <n>}` | `report_step` with the plan and its first n items done. `items` only the first time |
| `{"step": <kind>, "text": …}`                 | `report_step` with another kind                                                     |
| `{"bash": <command>, "description": …}`       | Asks for the command and runs it                                                    |
| `{"write": <path>, "from": <folder>}`         | Writes `standins/files/<folder>/<path>` to that path                                |

`claude` waits for the message of step 4 with `{"expect": "steer"}` after the request of its second
`npm test`, and pauses (`sleep`) after each file for the frames.
