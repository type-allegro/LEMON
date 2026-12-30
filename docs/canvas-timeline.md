# LEMON desktop app: the canvas and the timeline

Lite and Pro each have two screens for the same project. Lite shows it as a **canvas** or as a
**map**, Pro as a **timeline** or as a **workbench**. `docs/desktop.md` describes the map and the
workbench in its chapters 11 and 12, and it stays the contract of everything below the screens:
calling, requests, the plan, the protocol. This document describes the canvas and the timeline: what
they show and where each value comes from.

## 1. The reference

`docs/design/canvas-timeline/` is what the person who owns the product gave on 2026-12-29. Its
README says how to open it.

- `demo/` is a page that can be clicked through, one address for each scene.
- `SPEC.md` says the same in words, in Korean, with every measure.
- `copy.csv` has every text of the screens in Korean and in English.

Three rules decide between the reference and the app:

1. How a screen looks and moves is as in the reference: places, sizes, colours, fonts, motion and
   wording. Where `SPEC.md` and the demo differ, the demo is right.
2. What is known and where it comes from is as in this document and in `docs/desktop.md`. A value
   the host does not have is not drawn, and nothing that looks like a value takes its place.
3. The story of the reference (the project `expense-cli`, its fifteen steps, its day) is data for
   tests. No behaviour branches on its names, IDs or counts. What the demo wrote down by hand for
   that story, such as the columns of its four features or the preview of one step, comes out of a
   rule that holds for every plan.

Not taken from the reference: its menu for the mode, its first setup, its settings and its
notifications. The title bar with its switch, the first setup, the settings and the notices stay as
`docs/desktop.md` says (chapters 10, 13 and 14). The terminals, the bar of scenes and the reader of
the spec belong to the demo alone.

## 2. The setting

`AppSettings.screens` says what each mode shows: `{ lite: "canvas" | "map", pro: "timeline" |
"workbench" }`. A new installation and a settings file without the member show the canvas and the
timeline. `Settings > General` has one choice for each mode, below the mode itself. The switch of
the mode, the keys of the window and what the person typed (10.4) are the same for all four screens.

In the timeline the title bar has four tabs in its middle: the timeline, the flow of the code, the
changes, and the answers that were settled. The finder and the buttons of the panels belong to the
workbench and are not there.

Esc closes one thing at a time (SPEC.md chapter 13): what a card or a part opened last, then a view
that lies over the screen, then in the timeline the earlier moment that is looked at, and then the
large timeline. A text field hears it for itself.

## 3. The steps

Both screens draw a step of the plan (8.2) in one of six ways. The host decides the state; the
window adds only who waits and who has left.

| Shown as       | When                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| to do          | `todo`                                                                                                                                                                    |
| being done     | `doing`, and a conversation that reported work on it is still there                                                                                                       |
| waiting for me | an open request names the step, and its agent does not go on without the answer (7.4). The oldest such request is the one of the step. Yellow means this and nothing else |
| stopped        | `doing`, and every conversation that reported work on it has ended (5.9)                                                                                                  |
| done           | `done`                                                                                                                                                                    |
| dropped        | `dropped`, with its reason                                                                                                                                                |

- How far a step is, the percentage of the plan and that of a feature are the host's (`part`,
  `Plan.percent`, `Feature.percent`, 8.4). The window never works them out again, so every screen
  says the same number. They are marked as an estimate.
- A percentage that fell because the plan grew is shown with the one before it, from
  `Percent.was`, as long as the host says it.
- A step that was added is marked as new, and a dropped one stays where it was, for as long as
  `SPEC.md` chapter 5 says, counted from `reason.at`.
- The line below the name of a step that is being done is `now`, the agent's own words.

## 4. The end

`PlanStep.minutes` is the time the agent expects a step to take. It is optional where a step is
given: in `set_plan`, in `add` and in `split` (8.5). The window works out the end of the plan
from it, the same way in both screens:

1. The expected minutes of a step are its `minutes`. A step without them takes `size × pace`,
   where the pace is the median of the worked minutes for each unit of size of the steps of this plan
   that are done. A plan that has neither says nothing about its end.
2. The worked minutes of a step run from `started` to `ended`, or to now, without the time a
   request held it (the events of the kind `wait`).
3. A step that is done ended when it did. One that is being done ends at `started` + expected +
   waited, and not before now. One that waits goes on a minute from now and takes what is left of its
   expected minutes. A stopped step has no end, and then the plan has none either.
4. A step that has not begun starts when all steps it comes after have ended and its conversation is
   free. Its conversation is the one that works on its feature; a feature that nobody began goes to
   the conversation that is free first. A conversation does one step at a time, and the steps take
   their turn in the order of the plan. Where no conversation is there, the steps follow each other.
5. The end of the plan is the latest of these. It is told to the minute and always as an estimate.
   When every step is done, it is the time the last one ended.

The timeline also says **why the end moved**. It works out the end as above for the moments since
the plan began, 15 s apart, from the times the plan keeps (`started`, `ended`, `reason.at`,
`plan.changes`) and from the waits. A move of less than 0.45 minutes is not listed, and moves less
than half a minute apart are one. Each has one cause: a step began late, a step took longer than
expected, the plan changed, a request waited for the person, a step stopped, work went faster, a
change was undone.

What a denial would cost is not known: a request of a hook names no other way (7.1). The line that
would say it says that no estimate was given, as `SPEC.md` chapter 15 has it.

## 5. The requests

The cards are those of the reference. What they do is chapter 7, unchanged: who may answer where,
the first answer counts, a denial carries its reason, a rule is made only by `Always`.

| Request (7)                                        | Card of the reference                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `tool`                                             | allow                                                                                                              |
| `tool` with a risk of the severity `danger` (16.1) | a command that cannot be undone: denying is the strong button, there is no `Always`, and Alt A does nothing        |
| `question`                                         | the reference draws none. It is a card of the same parts with the choices of the question, as chapter 7.4 has them |
| `plan`                                             | the plan                                                                                                           |
| `apply`                                            | apply to main                                                                                                      |
| `conflict`                                         | choose between two answers, with the comparison of 7.14                                                            |

New with these screens, from `SPEC.md` chapters 5 and 9: the requests that wait are numbered from
the oldest, and the number stands on the card, on the step and on the clip. For 0.42 s after a
request appeared or moved to another place, no button and no key answers it. The cards and marks
that go away by themselves do so after the times of chapter 5.

## 6. What happened

The timeline draws what `app.events` tells, one row for each conversation, grouped by feature, by
agent or by file.

- A clip is what one conversation did on one step without a pause. Its pattern says what was done:
  bars as high as the lines that changed for `edit`, dots for `read`, short lines for `plan`,
  even bars for `check` (red where `ok` is false), low bars for `run`.
- A wait is a clip of its own: hatched when it is over, yellow while its request is open.
- Right of now the clips are the expected ones of section 4, drawn as an estimate.
- The three rows below say when files were saved, when checks ran and what was decided: the events
  of the kinds `edit`, `check` and `decision`.

An **earlier moment** is shown from the same answers with `until` (9.1). The state of each step
then follows from its times, the percentage from `plan.changes`. How far an unfinished step was at
that moment is not kept, and is not shown. Going back to that moment undoes the changes of the files
since then (`revert.preview` and `revert.apply` with `since`, 12.7); it does not change the
plan. `New branch from here` writes the same files to a new branch instead and leaves the folder as it
is (`branch.at`, `docs/inside.md` section 8).

## 7. Work in copies

Two answers side by side and applying to main exist for work that was started in the app, which
runs in copies (7.14, 12.9). A conversation that was called works in the person's own folder: it has
nothing to apply, and its plan ends when its last step is done.

The host lists what was changed in a copy with the folder too, as a file of another tree
(`ChangeFile.tree`). The timeline shows such a file where its work has it: in the copy of its agent
while the work is apart, and in the folder once it is applied.

## 8. What goes wrong

A host that is away (14.1) leaves the last state without colour, and nothing can be answered in the
window. A conversation that ended leaves its steps stopped (section 3). Both are never yellow.

Each is said once. The canvas says in every view of its own since when nothing came, with the way
to start the host again, so the line of 14.1 does not stand above it while the host is away; the
timeline keeps that line. Both screens have a card for a conversation that ended with a step open,
and the line of chapter 14 about that end stands above neither.

## 9. What the reference shows and the app does not

| In the reference                                                                                      | Why not                                                                                                                                                                                      | Instead                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The times of functions in the flow of the code                                                        | the host measures no run                                                                                                                                                                     | the tab shows the code map of 12.3                                                                                                                                                            |
| A request after the same check failed three times                                                     | no agent waits for an answer then                                                                                                                                                            | nothing                                                                                                                                                                                       |
| When a conversation at its usage limit is free again, if its agent gives no time that can be read     | LEMON knows this time only from the record of the agent (`Call.limit`, `docs/inside.md` section 10) and does not guess at it: a notification at a wrong time would be worse than none at all | the sentence of the agent alone. The step and the conversation say `Usage limit reached` either way, and with a time there is `Tell me` (sections 12 and 13)                                  |
| A new branch of work from an earlier moment                                                           | the reference makes a folder of it; the host makes a branch, and a copy when work starts there                                                                                               | `New branch from here`, and `Start a task here` at that branch (section 6)                                                                                                                    |
| What a denial would cost                                                                              | section 4                                                                                                                                                                                    | no estimate was given                                                                                                                                                                         |
| The calendar in the comparison and the bars of a measurement                                          | drawn by hand for the story                                                                                                                                                                  | what every step can have: the lines it changed last, the count of its last check and what failed in it, its last command (section 12)                                                         |
| The output of a command, open in its step                                                             | the host keeps no output: it reads the end of it from the record of the conversation when the person asks (`docs/inside.md` section 10)                                                      | `Output` beside each command of the step, on its card, in the tab `Step` and on its page. Cursor's record has no output                                                                       |
| `대화에 붙이기`, which types into the terminal of the conversation                                    | LEMON cannot type into another program's terminal, and words on the clipboard would end outside the window (`docs/inside.md` section 1)                                                      | the field of the conversation sends the words itself: `Message` on the pill of the canvas, the tab `Conversation` on the timeline (`docs/inside.md` section 3)                                |
| Going to the terminal of the conversation                                                             | LEMON cannot bring the terminal of another program to the front                                                                                                                              | `Go on here` for a conversation that ended: LEMON goes on with it in the window (`docs/inside.md` section 3)                                                                                  |
| What undoing a change does to the behaviour of the program, and the checks that run again after it    | the host measures no run, and an undo starts no check                                                                                                                                        | what `revert.preview` tells: the files and what happens to each, the conversations it pauses, what else it does, and a refusal with the ways on; beside it the newest check of the set (12.7) |
| A rule that allows, written with `추가` on the tab of the saved answers                               | on the tab `추가` writes a decision of the person                                                                                                                                            | the settings add a rule by hand, a command or a path with its scope (`docs/inside.md` section 6); the tab lists it as one that `Always` made                                                  |
| Whether a change kept a decision                                                                      | nothing checks it                                                                                                                                                                            | a decision shows when it was written and when it was confirmed, and where it comes from. One that was retired and is brought back is written again, as a decision of the person               |
| The file squares of a command that cannot be undone                                                   | the host does not say which files git knows                                                                                                                                                  | the command with its risk                                                                                                                                                                     |
| The number of a terminal (`터미널 1`), `터미널 열기` and `터미널에서 답하기`                          | LEMON does not know the terminals of another program                                                                                                                                         | the agent and the title of the conversation; a request is answered in the window                                                                                                              |
| The paragraph that says why a plan changed                                                            | the host has a reason for each step that came or went                                                                                                                                        | the reasons of the steps                                                                                                                                                                      |
| Decisions on the board that nobody wrote down, and a stretch that cannot be rewound                   | the row has the decisions of the journal, and every moment can be looked at                                                                                                                  | the events of the kind `decision`                                                                                                                                                             |
| At 200 % the time a step ended, and its code right above its result                                   | the block shows the file of the step's last edit                                                                                                                                             | the time of that edit; the tasks of the step stand between the code and the result, and the lines to steps of other features are drawn as at 100 %                                            |
| Short names of the features in the heads of a narrow timeline (`예산`, `CSV`)                         | the host has the whole name alone                                                                                                                                                            | the whole name, cut where its column ends                                                                                                                                                     |
| In the views of applying, the version before below main and a row for what the person changed by hand | the host tells the commits of main and the files of the copies                                                                                                                               | the commits of main                                                                                                                                                                           |

## 10. The code

| Folder         | What                                                                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui/scene/`    | What both screens draw of a project at a moment, worked out of what the host said: the steps of section 3, the end of section 4, the numbered requests, the clips of section 6. Pure functions, and the hooks that feed them |
| `ui/kit/`      | What both screens share to draw it: the colours of `SPEC.md` chapter 6 as variables, the marks of the states, small parts                                                                                                    |
| `ui/cards/`    | The request cards of section 5, on the behaviour of `ui/common/asks/`                                                                                                                                                        |
| `ui/canvas/`   | The canvas of Lite                                                                                                                                                                                                           |
| `ui/timeline/` | The timeline of Pro                                                                                                                                                                                                          |

- `ui/lite/` and `ui/pro/` are the map and the workbench. The new screens may use what they
  export, and nothing they need of them changes how the map and the workbench look or behave.
- Every class of the new screens begins with the short name of its folder, as every class of the
  app begins with one: `kit-`, `cd-` for the cards, `cv-` for the canvas, `tl-` for the timeline.
- Their colours are those of the reference, by the names the reference gives them. They stand in the
  `tokens.css` of these folders and nowhere else, as the colours of the map and the workbench stand
  in `ui/base/theme.css` (15.2), which does not change for them. `ui/kit/tokens.css` has both
  palettes; a part takes its own through the class of its look (`ui/kit/look.ts`).
- The texts are in `ui/l10n/` (`canvas.ts`, `time.ts`, `cards.ts`, `kit.ts`), in both
  languages as `copy.csv` has them. What an agent wrote is never translated.

## 11. Tests

`tests/ui/story/` tells the reference's story as the host would: the plan, the conversations, the
requests, the events and the changes at each of its scenes, worked out with the demo's own
calculation (`demo/js/engine.js`), so that a scene of the app can be laid beside the same scene of
the reference.

## 12. The canvas

Where things stand is `SPEC.md` chapter 7: 7.1 for 100 %, 7.4 for 25 %, 60 % and 200 %, 7.5 for a
plan of five features or more, 7.2 and 7.3 for the panel and the card of a step, chapter 12 for a
narrow window. The numbers that chapter lists for the story are what its rule gives for that plan;
the app has the rule and not the numbers.

- **Before a call.** A project nobody called, and a window without a project as after a new
  installation, have one dashed block that says so and below it how to call from each agent that is
  connected, or the way to the settings while none is. Below that stands the line that begins here
  instead, with `Open a folder…` and `New task…` (`docs/desktop.md` 11.9). A narrow window has the
  same in its list. A conversation that called and has no plan yet has the block alone, with its pill.
- **Rows.** In its feature a step stands one row below the lowest step of that feature it comes
  after. A dropped step passes its place on: what came after it comes after what it came after, so
  the step that takes its place stands beside it, and the lines are drawn that way too.
- **Another feature.** A step that comes after a step of another feature stands no higher than that
  step. The line between the two runs through the gap between their columns.
- **The plan block** has the title of the plan, and below it when the plan was made (`created`)
  and how many steps count; for 20 minutes after its last change, when it changed.
- **The end block** of a called conversation has the name of the project, and below it the end of
  section 4: about when the plan is done, marked as an estimate; that it is not known; or when the
  last step ended. Work in copies has the block of the reference, which asks to apply (section 7).
- **The second line of a block.** Being done: `now` and the minutes worked (section 4). Done:
  when it ended, and how many tests its last check passed where the check says so. Waiting: for how
  long. Stopped: since when. The agents are those of the conversations in `owners`. To do again after
  an undo (`undone`): `Undone 14:31, to do again`, with a mark of its own at every level, in its card
  and in the list of a narrow window, in the place it had when it was done, and the percentage says
  `Was 54%, 2 steps undone` where an undo made it fall. Being done while its conversation is at a
  usage limit (`docs/inside.md` section 10): `Usage limit reached` in the place of `now` and the
  minutes, with a mark of its own at every level, in its card and in the list of a narrow window,
  while nothing moves at the block, and the pill and the message bar say it of the conversation.
- **Two answers that are dates** of one year are written as days of it (`4월 3일`, `April 3`): the
  year says nothing of how they differ. The block, the card of the request and the view of two
  answers say the same words (`asDays` of `ui/kit/`).
- **The preview in a block.** While a step is being done: the lines it changed last, three at
  most, from the newest hunk of the file its last `edit` names (`changes.file` in the scope of the
  step). After its last check failed and until one passes: the first test that failed and its lines
  (`check.failed`). For five minutes after it is done: nothing more than the second line. A
  preview is asked for only while its block is on screen at 100 %.
- **200 %.** A step has the lines it changed in its file (nine at most, and how many more), its
  tasks, and below them its last check and its last command (the words of the newest `check` and
  `run` events of the step, and whether they went well).
- **25 % and 60 %.** A feature is a card at 25 % and a list of its steps at 60 %, where only a step
  that is being done, waits or stopped has its name. A press on a step of 60 % opens 100 % with
  that step chosen. A press on a card of 25 % opens 60 %, and the keys go on at the step of the
  feature's oldest request, else one that stopped, one that is being done, the next to do, the
  first that is done.
- **A press at 200 %** brings the block to the middle and marks it, so that 100 % is about that
  step afterwards. No card opens there.
- **The cursors.** One for each conversation that is there, on the step of its newest event; a
  conversation without events stands on the step it owns that is being done.
- **The conversation that is followed** is, of the conversations of the project that were called and
  are still there, the one called first: those that called later joined its plan, and the name on
  screen does not change when one more does. When all have ended, it is the one that ended last
  (`followedOf` of `ui/scene/`, for both screens). Its pill says
  the three things of `SPEC.md` 7.1; what stands beside them is in section 9. Work that was started
  in the app has no conversation of a terminal: where it is all there is, the pill and the bar below
  the large timeline say `Work started in LEMON`. With nothing at all they say that there is no
  conversation to follow, and lead to the settings only while no agent is connected.
- **The card of a step.** `Pro에서 보기` changes the mode and opens the step in the timeline. A
  stopped step whose conversation ended has `Go on here` (`docs/inside.md` section 3). The card
  has no `대화에 붙이기` (section 9). Below that stand the
  commands of the step (`ui/output/`), the newest three and the others behind `Show all`, each with
  `Output`, which reads what it wrote (`docs/inside.md` 10).
- **The panel** has, from the top: what went wrong (section 8), the requests, the last change of
  the plan with the percentages of `plan.changes` as a line, and one line for each request of
  another project. That the person has seen a change is kept in the window and not told to the host.
- **Five features or more.** A feature is one block: waiting when one of its steps waits, else
  stopped, being done, done or to do as its steps are, with `Feature.percent`. Its row is one below
  the lowest feature it comes after (`Feature.after`). Its percentage stands at the upper right,
  above the rows, and counts features. While its conversation is there the pill is a filter
  (`전부`, `움직이는 것`, `내 답이 필요한 것`) that leaves the other blocks pale, and a window of 1180
  or more has a small map of all blocks at the lower right: a press there shows the plan at 70 %
  with that place in the middle.

## 13. The timeline

Where things stand is `SPEC.md` chapter 8: 8.1 for the workbench, 8.2 for the time board, 8.3 for
the large timeline, 8.4 to 8.13 for the views, chapter 12 for a narrow window. As on the canvas, the
numbers that chapter lists for the story are what its rule gives for that plan.

- **Before a call.** A project nobody called has no tabs and no status row: the empty board with
  the line of now, and how to call from each agent that is connected (`docs/desktop.md` 5.1), or
  the way to the settings while none is. Below that stands the line that begins here instead, the
  same as on the canvas (`docs/desktop.md` 11.9). A window without a project, as after a new
  installation, shows the same.
- **Work that begins in the app.** The menu of the projects has `New task…` and `Open a folder…`
  as on the workbench (`docs/desktop.md` 5.8 and 12.10), with the window of 12.10 and its keys.
  After a start the timeline says that the work began; it comes into the timeline with its
  conversation. Its messages, the field, `Stop` and the other buttons of 12.10 and 14.7 stand in
  the tab `Conversation` of the workbench (`docs/inside.md` section 3).
- **Commit and push** (`docs/inside.md` 7). Once a result is applied its files are committed and
  the branch is pushed in the card that takes the place of the request on the canvas. On the
  timeline that is in the bar below the picture. The changes have the same below the undo of the set
  on screen, at the present moment alone. Each of these lines pulls first where the remote has newer
  commits, and has a choice of the remote where the branch follows none. Below them the changes list
  the branches that can be applied, each with its preview and `Apply to <branch>` (`docs/inside.md`
  9.1). The window of a new task, on both screens, makes the repository that a copy needs. The check
  command of each project is in the general settings.
- **A new branch from an earlier moment** (8.7). `New branch from here` stands beside `Go back to here`
  and is off for the same reasons, and the branch that was made stands below both until the window
  closes, with its name, how many files differ from the folder and `Start a task here`.
- **The flow of the code** is the map of 12.3 with its own tools, at the moment that is looked at.
- **A wait that names no conversation**, as that of work in copies, stands with the conversation
  that worked on its step first. The host names that agent first on the request too.
- **What an answer changes** (8.4) opens from a request of the kind `tool`. The row of allowing
  has the clips of section 4 from now on. The row of denying ends at now and says that no estimate
  was given. Both rows answer as the card does, and `Always` shows the rules the host offers (7.9)
  with the two scopes of `docs/inside.md` section 6.
  The permission modes of a request (`docs/desktop.md` 7.13) stand behind the other answers of the
  row of allowing. `Alt A` allows once, and `Alt D` goes to the reason of a denial.
- **The large timeline** (8.3) has above the board the percentage, the whole time in small with
  what is in view, and the end with the way to why it moved. At the upper right stands one thing
  at a time: an earlier moment as the workbench tells it, else the two oldest requests, else that
  the host is away, a conversation that ended, a plan that changed. A card that is higher than
  the reference's moves the board down. A request has a line to the piece that waits for it; the
  line takes the first way that crosses nothing else and is not drawn while a form is open. The
  bar below says which conversation is followed, leads back to the workbench and to now, says
  that files went back, and has the oldest request of another project.
- **The file view** (8.1) edits the file as it stands in the folder now (`docs/inside.md` section 10):
  text of 1 MB at most, and neither an earlier moment nor the version of a copy. `Edit` (`Ctrl E`)
  reads the file again and turns its lines into one field in the same place and type. `Save`
  (`Ctrl S`) sends the text with the hash that was read (`file.write`), each line with the line end
  it had, and nothing when the text is as it was read. The lines then show the save as a change of
  the person until the host tells of it. A refusal stands above the field and the text stays;
  `Reload` is there for the kind `stale`. `Discard`, `Reload` and every way out of the view (another
  file, tab, view, mode, project or moment) ask once in place when something is not saved, and do
  nothing until the answer. What was typed is kept for each file while the window is open, its tab has
  a dot, and a window that became too narrow for the view shows it again when it is wide.
- **A narrow window** (chapter 12) has the time running downwards and a column for each feature.
  Right below the line of now stand the requests, the change of the plan while it is news, a
  conversation that ended with a step open and the oldest request of each other project; at an
  earlier moment what the workbench tells of it stands there, and nothing can be answered.
- **A step in time** (8.6): one large clip from the first event of the step to its last or to now,
  and below it on the same scale the files it read (`read`), the files it changed with their lines
  (`edit`), its checks with their counts, red where one failed, with the first test that failed
  below the newest of them (`check.failed`), and the words of its agent (`message`). At the top
  right how many files it changed, the lines, how many checks ran and how the last one ended. A
  file opens under the tab of the timeline with that file chosen. A stopped step whose conversation
  ended has `Go on here` (`docs/inside.md` section 3). The tab `Step`, which a press on a clip
  opens, and this view have below
  what else they show the commands of the step (`ui/output/`), the newest six and the others behind
  `Show all`, each with `Output`, and at an earlier moment those until then.
- **A step that an undo set back** (`undone`) says `Undone 14:31, to do again` with the mark of the
  canvas where it is expected to be done again, in the tabs `Step` and `Plan`, on its page and in a
  narrow window, while what was done of it stays where it was on the track.
- **A step whose conversation is at a usage limit** (`limit`, `docs/inside.md` section 10) says
  `Usage limit reached` in the place of its state, with the mark of the canvas: in the tab `Step`
  with the time it began, in the tab `Plan` in the place of its minutes, and at the top of its page.
  The status row and the rows of the agents say it of an agent of which no conversation works or asks.
  The line of the tab `Conversation` says it in the place of `Idle`, and the bar below the large
  timeline and the page of the step behind the name of the conversation. In the tab `Conversation`
  the sentence of the agent stands between the messages and the field, with the end of the limit and
  `Tell me at 14:00`.
- **Why the end moved** (8.12) draws the moves of section 4 and the waits.
- **The day** (8.13) has every project with a step that began today or a conversation that was
  called today. One row for each conversation that worked today, in the colour of its agent: the
  steps it owns, each from `started` to `ended` or to now, and steps of one feature that follow each
  other without a pause are one clip with the name of the feature, drawn by the rule of 8.2. A
  conversation that owns no step is one clip from its call to its end or to now, with its title.
  Below the name of a project stand the title of its plan and its percentage. Above: how many
  projects, how many conversations and how many requests wait. Right of the line of now stands, for
  another project, its oldest open request with its step, how long it waits and the button that
  changes the project and opens it; for the project on screen the count of its requests. The scale
  begins at 9:00, or at the full hour before the first of these when that is earlier. When the
  person was away is not known and not drawn. The view is opened from the menu of the projects,
  which has its entry in the timeline alone. While it is shown the title bar says `All projects` in
  the place of a name, has no branch beside it, and none of the four tabs is the chosen one. A press
  on a project, in the view or in the menu, opens its timeline.

## 14. Two answers and applying

Both exist for work in copies (section 7), in both screens.

- **Two answers side by side** (`SPEC.md` 7.7 and 8.5) show what `app.compare` tells of the file
  of the request: each example with what each version gives for it, marked where they differ; what
  each agent says of its version, how long it took and how many of its checks passed; and the lines
  of each version round every place where they differ, with the whole file on request. There is no
  calendar (section 9). The button of a version is named as 7.14 names it and takes that version
  (`coderun.resolve`); the field for own words has an agent combine both (`agent-merge`). After
  the answer the version that was taken is marked with who chose it and when.
- **Applying** (`SPEC.md` 7.8 and 8.10) shows what `coderun.preview` tells of the result. A file
  stands once, with the feature of the step that changed it last: the newest of the sets of
  `app.changes` that have it and of the edits of `app.events` that name it, because work in a copy
  is in no set before it is applied. Files of no step are one group under the title of the work.
  The line of main has the three newest sets of the day that are not part of this result. Choosing
  features asks for a preview of their files and applies those alone (`files`); what is left out
  is named, and the sentence says that it waits as `Apply the rest`. The checks, a folder
  that changed and files that other work touches are those of 12.8, and applying makes no commit.
  `Later` leaves the view without an answer, and the toast of the frame (`ui/kit/Toast.tsx`,
  `SPEC.md` chapter 5) says where it opens again.
- **What an approval left out** (`docs/inside.md` section 5) is a request of its own, and
  `Apply the rest: <title>` is its title wherever a request has one. The page of the result that
  was applied in part says how many files wait, with `See the rest`, which opens that request in
  the same screen; once they were applied or discarded it says so with the time and has no button.
  Of a feature of which some files wait that page has only those that are in the folder.
  The page and the card of the rest name in one line how many files were applied before, which
  opens to their names. `Apply the rest` applies all of it or the part that is chosen, whose rest
  waits again. `Discard the rest` asks once in its place and is `coderun.reject` for the Run of
  the rest. Until the host has checked the rest on the folder there is no request: the page is
  drawn from the Run, says that it is checked and has no answer. Its files have the lines of the
  result they were left out of until then. A rest that does not fit the folder, whose check failed
  or whose check was interrupted says why, with `Check again` and `Discard the rest`. A work of
  which a result was applied reads as applied whatever becomes of its rest, and the tab of its
  conversation has one more line while files wait, with the way to them.
- **A folder in the way** (`docs/inside.md` section 10) adds `Move the folders aside and apply` to
  the refusal `run.refused.folderInPlace`, on both pages and on the card, for a whole result, a
  part and a rest. It sends the same approval with `aside`. The preview names such a folder too,
  in `changed` with a slash at its end (`docs/extension.md` section 14.5). That alone turns no
  approval off and is no row of the checks, since no recheck takes a folder away: the approval
  goes out, and its refusal has the button. The page of the result, and in the
  timeline the applied card, say where each folder went (`moved`) until the person leaves them; a
  card of the canvas opens the page for it. The host does not say it again, so it is in no record.
- **The applied card** of `My turn`: what was approved on the card there, or on the page of the
  timeline, stands in the place of the request with what was applied, the commit and the push of
  `docs/inside.md` section 7, and `Got it`, which puts it away. The column does not say that all
  steps are done while it stands. The request of its own rest comes below it, and once the rest is
  applied too, one card has all files of the work, so that one commit takes them. It leaves when
  another new request of the same work comes, and a new start of the window has none. The canvas has
  no such card: its page says the same.

## 15. What a paired computer has

A project here that a paired computer has too shows what that computer has of it (docs/inside.md
section 9.3), in the places where the same thing of this computer stands. Without a paired computer
every screen is as it was.

### 15.1 Conversations and requests

- **The label.** Behind the agent of a conversation or of a request stands the name of its computer
  with a small mark, in the size of the words around it (`ui/where/`). Its tip says `On nas`. A name
  that is too long ends with an ellipsis, and gives way before the words and the buttons beside it.
  It stands on a card and its row, on the page of a request, in the message bar, its pills and its
  menu, in the side panel, on a step, in the conversation tab, in the status of the timeline and in
  the line under the title bar. A thing of this computer has no label.
- **A step** names each of its agents once for each computer that works on it, those of this
  computer first. So does the status of the timeline.
- **A project that only is there** has its requests in the lines for other projects, under
  `photo-index on nas`, with the folder above it where two have one name (`work/site on nas`), and
  under `On nas` when the project was taken off the list there. The heading says where they are, so the
  lines below it have no label. There is no project here to go to, so
  a press opens the card in the place of the line. In the wide timeline, whose bar has no room for it,
  it opens above the line. The card is answered like every other. It has no number, no keys and no
  way to a page, which are those of the project on screen, and one button puts it back.
- **Away.** What was read before the computer went away keeps its place, without colour. The card of a
  request says what was asked and since when nothing was read, and has no button. The field of the
  message bar keeps the words that were typed and takes no more, its buttons are off, and its line
  says the same. A line of a project that is only there cannot be pressed. When the computer is there
  again everything is live without a press.
- **How many wait.** The panel, its handle, the sheet of a narrow window and the tab of the workbench
  count the requests that can be answered: those of this computer and of the paired ones that are
  connected. Where there is room for one card or one line, one that can be answered comes first.
- **A rule** that `Always allow` makes for a request there is kept there, and covers the project
  there. The card says both.
- **What has no way there.** A conversation there that ended and that LEMON cannot go on with is
  called from a new conversation on its own computer: one line says so in the place of the command,
  which is for a terminal there. `Go on here` starts it at the host that has it.

### 15.2 What a conversation there did

- **The events** of the project there are read from its host as those of this computer are: at once as
  many as a screen begins with, older ones when the person goes back, the new ones at each news of
  that computer. One question at a time goes to a computer, none is asked by a timer, and the host of
  this computer is not asked again. An event comes into the model with keys for its `id`, `call`,
  `calls` and `prompt`; its `step` stays, because it belongs to the one plan. The events of all
  computers stand in one order of time. Where the journal there forgot what the page had read last,
  the project is read again from now, and what is known stays until that is there. A journal with
  a lower number is another one: all that was read of that computer goes.
- **The canvas** reads the events of the kind `wait` alone, and again when the requests or the ends
  of the conversations there are other ones.
- **The name of the computer** (`Where`) stands in the head of a row of the timeline and of a column of
  the narrow one, once for each computer that has a conversation in it; in the block of a step at
  100 % and 200 % beside its agent, and where two answers are asked about beside how long it waits; in
  the pill of the conversation that is followed; and in the row of a command. A clip, a save, a check
  and a decision say it at the pointer and to a screen reader. In a narrow block, a low row and a row
  of files stands its mark alone, with the name at the pointer. A thing of this computer has no label.
- **While that computer is away** what was read stays without a colour, and nothing on the track can be
  pressed. What went on ends at the moment that was read last, and so do the minutes a step was
  worked on or waits. A wait keeps its number and is not yellow. What is expected of the plan stays.
  On the canvas the step has no cursor and nothing moves at it, and it still opens its card, because the
  step belongs to the plan. An agent all of whose conversations are there says `No updates`.
- **Words and output** are read from the host of their event, in a question for each computer. While
  that is away nothing is asked: the line of the event stands, and what was read of an output stays
  below its row, which cannot be pressed. A command that ran when it was read last says
  `Running at 14:31`. Both are asked for again when the computer is back.
- **When it is paired no more**, or refused, or its project is another repository, all of this goes.
- **Not here:** a block shows no lines of an edit there, and the counts of the checks at a step that
  is done are those of this computer. The changes, the files and the undo are in 15.3.

### 15.3 Its changes and its files

- **The sets.** The changes (8.9) have those of every folder of the project on a paired computer that
  was read, in the order of time with those here: `app.changes` with the key of the project there and
  the same `since`. Each host is asked again at its own news. A step that both computers worked on has a
  set from each, and each is chosen, opened and undone by itself. A set there has the title of its
  conversation there or the first words of its instruction, which its host is asked for (`app.words`).
  At an earlier moment `until` is the time of the last change there, from the events of that host
  (`app.events`): a host knows its own events alone. A folder whose sets could not be read has one line
  with the reason and `Try again`, above the sets of the others.
- **The files of a set** and their lines come from the host of its folder (`changes.list`,
  `changes.file`, with the key under `workspace`). So do the checks beside an undo, out of the events
  there; their row is left out until those are read. The commit below an undo is that of the folder
  there (15.4).
- **Two answers** (section 14) that a paired computer waits for are read from it (`coderun.list`,
  `app.compare`, `changes.file`) and answered on it (`coderun.resolve`). The head has the label.
- **An undo** of such a set is previewed and applied by the host there (`revert.preview`,
  `revert.apply`) and changes the files of that computer alone. The label stands below the title of the
  undo and in the button that does it, and the toast says the name. A refusal stands where one of this
  computer does.
- **A file there** opens in the file view with `Open file` above its lines (`journal.file`). Its tab
  and the head of the view have the label. The tree stays the folder of this computer and marks no file
  as the open one. It is shown until another file is opened, which is always the one here, also at the
  same path. That host gives a file as it is now alone: at an earlier moment `Open file` is not there and
  the view shows the files here. Neither is it in a narrow window, which has no file view, or for a file
  that was deleted. `Edit` and `Save` are those of section 13, and `file.write` goes to that computer
  with the hash that was read there. No file there has a control for an editor or a folder window of this
  computer.
- **While the computer is away** what was read of it stays without colour. `Undo`, `Open file`, `Edit`,
  `Save` and the answers are off, with one line that says why. What was typed stays in the field and can
  be saved when the computer is back. What could not be read is asked for again then.

### 15.4 Git and the check command of its folder

- **One part, two folders.** The commit, the push, the branches and the check command (section 13)
  have the same words and the same controls for the folder of a paired computer. The label with the
  name of the computer stands in their head, once for a commit with the push in it. A computer with
  two folders of the repository has the name of the project beside the label, with the folder above it.
  What is asked goes to that computer alone, and is asked again at its news.
- **While it is away** what was read last stays without colour. One line says since when, and nothing
  of the part can be pressed or typed in. A message or a command that was typed stays, and nothing of
  it is sent. Git is asked again when the computer is back.
- **After an approval** the commit is that of the folder the result went into. It stays that one when
  the host there does not tell of the request any more.
- **The changes**, at the present moment, have the push and the branches of each such folder below the
  lines of the folder here. They stand there only with something to say: commits to push or to pull,
  a branch to apply, or what came of a press. `Fetch` there comes with its list. A folder that was
  never read has nothing. A set of a paired computer (15.3) has the commit of its own folder below its
  undo, with the push of that folder in it, and the push of the folder here below that.
- **The settings** have the check command of each such folder below that of the project here. Its own
  host saves it.
- **What stays here.** A repository is made at the computer that has the folder. The window of a new
  task begins work in a folder of this computer, so a conflict there names its files and has no
  `Start a task for it`.

### 15.5 An earlier moment

- **Whose files.** The column at an earlier moment (8.7) has a part for each folder whose files would
  go back. That of this computer stands first. The folder of a paired computer in which a file was
  saved after the moment has a part of its own below it, under the label, and with the name of the
  project where that computer has two folders of the repository. The keys of an event say in which
  folder it was done. A step that was worked on in both has a line in each. A folder without work after
  the moment has no part.
- **`Go back to here` there** does in that folder what the button here does in this one. Its host is
  asked for the files since the moment and what an undo of them would do (`changes.list`,
  `revert.preview`), and does it (`revert.apply`), with the key of the project under `workspace`. One
  press goes back in one folder: a host can refuse while another has applied. What is paused first, a
  refusal and a problem of the link are said in the part of that folder, and after a refusal the
  preview is asked for again. The button of this computer undoes the files here alone.
- **After it** the window stays at the moment, because only that folder went back. The part says
  `Went back to 14:18 on nas` in the place of its list, its buttons are off, and a screen reader is
  told. When a file is saved there later the list is back, with what was done since. The window keeps
  this, not the host: in a new one the work is in the list again.
- **`New branch from here` there** makes the branch in that folder (`branch.at`, with the key under
  `project`). It stands in the part of its computer until the window closes. The window of a new task
  begins work in a folder of this computer, so one line says on which computer work on the branch
  starts, and `Start a task here` is not there.
- **The buttons there** are plain and have the words of those here. For a screen reader the name of the
  computer is in the name of each.
- **While that computer is away** its part stays as it was read, without colour. One line says since
  when, and its buttons are off. When it is back its host is asked again. Without the host of this
  computer no button of the column can be pressed.
- **The height.** The lists give way and the buttons stay in view. Each list has one line at least, a
  short one is whole before a long one has more, and how many more there are stands behind the last
  step. Where a list would have less than two, the percentage is small and stands in the head, in a
  narrow window below it. What does not fit then is scrolled to, and what came of a press comes into
  view by itself. Over the large timeline each part has the two columns of the card, with two lines for
  a list there, and the card grows.
