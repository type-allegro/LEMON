# The approved screens

What the LEMON app looks like. The person who owns the product approved this state on 2026-12-25. `docs/desktop.md` says what the screens do; these files say how they look. The data in them is made up (a project `expense-cli`). The name on screen is LEMON; the development name lemonade never appears.

A change of a screen, and a screen that was not here, is added here and nowhere else.

## Opening them

Open `screens/index.html` in a browser and choose the screen in the address.

- For all: `lang=ko|en` and `theme=light|dark`. Without `theme` a screen is light; only the first setup with Pro chosen is dark.
- Pictures: `node docs/design/app/screens/shoot.mjs <folder> <scale> "<name>=<width>x<height>?<address>" …`
- Check: `node docs/design/app/screens/check.mjs` measures the contrast of text and icons on the rendered pixels and finds text that overflows, is covered or overlaps. It counts what is cut with an ellipsis apart from what is cut by mistake. On 2026-12-25: 336 screens (84 addresses in two languages and two themes), 28,312 texts and icons, no finding, lowest contrast 4.54 for text and 3.50 for icons. Long English names of tasks are cut with an ellipsis in the narrow window of Pro and beside `Stopped`.

## Lite (1440 × 900, `small` 480 × 900)

| Address                                                    | What it shows                                                                                                  |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `?view=start`                                              | the first screen without a conversation: how to call LEMON from one (`/lemon app`, `$lemon app`), nothing else |
| `?view=run`                                                | the plan map while work goes on. Without a request there is no side panel                                      |
| `?view=plan`                                               | right after a plan arrived: start with it?                                                                     |
| `?view=ask`                                                | a request to install a package. `t=0` to `t=1` is the movement of the panel sliding in                         |
| `?view=pick`                                               | a question: one of two answers, or own words                                                                   |
| `?view=apply`                                              | whether to apply the work of a copy to main                                                                    |
| `?view=grow`                                               | right after the plan changed: new block, dropped step, reasons, the percentage that fell                       |
| `?view=open`                                               | one block opened, with the tasks in it                                                                         |
| `?view=far`                                                | a plan with many steps from afar                                                                               |
| `?view=free`                                               | a conversation without a plan: only the way so far, no percentage                                              |
| `?view=done`                                               | finished                                                                                                       |
| `?view=small`                                              | the narrow window                                                                                              |
| `?view=at&m=830`, `850`, `867`, `871`, `873`, `878`, `904` | the same project at several moments                                                                            |

Colours: see-through grey is to do; white with a check is done; a dark border filled from the left is in progress; yellow waits for the person; dashed and struck through is dropped. A dark line is the way already gone. The percentage is the sum of the sizes of finished steps divided by the sum of all sizes, and a step in progress counts with the part that is done.

## Pro (`?mode=pro&view=…`, 1440 × 900, `small` 480 × 900, dark by default)

| Address                | What it shows                                                           |
| ---------------------- | ----------------------------------------------------------------------- |
| `first`                | the first screen without a conversation                                 |
| `ask`                  | the workbench: file tree, map, requests, timeline                       |
| `calm`                 | nothing to answer                                                       |
| `two`                  | the results of two agents side by side, to choose one                   |
| `reach`                | what a file reaches                                                     |
| `code`                 | the map with code                                                       |
| `far`                  | a large repository by names only                                        |
| `menu`                 | the menu of a file                                                      |
| `pmenu`, `task`        | the project's menu and "New task". Only here does work start from LEMON |
| `changes`, `decisions` | the tabs of changes and decisions                                       |
| `rewind`               | an earlier time through the timeline                                    |
| `apply`, `undo`        | confirming an application, preview of an undo                           |
| `find`                 | the finder (Ctrl K)                                                     |
| `small`                | the narrow window                                                       |

Colours: yellow is only for the row that waits for an answer and one button. Each agent has one colour: Claude Code red-brown, Codex blue, Cursor olive.

## The screens the first drafts did not have

Added on 2026-12-25 from the same parts (`docs/desktop.md` chapter 14). The approved screens did not change by it. All of them exist for Lite and for Pro (`mode=pro`) unless the table says otherwise; `narrow=1` shows `ended`, `settings` and `small` in the narrow window (480 × 900).

| Address                                                    | What it shows                                                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `lost`, `stopped`                                          | the host is away: reconnecting, and stopped with `Start again`                                            |
| `ended`, `cleared`                                         | a conversation that ended, with the command that goes on with it; a new conversation in the same terminal |
| `trust`                                                    | Codex has to trust the hook                                                                               |
| `versions`                                                 | the records belong to a newer LEMON                                                                       |
| `settings` with `page=general\|agents\|rules\|data\|about` | the settings, a page over the window                                                                      |
| `closing`                                                  | closing the window while work that was started in it runs                                                 |
| `deny`, `always`                                           | the reason of a denial; what `Always` can allow                                                           |
| `question`, `several`                                      | the first of three questions; the last one, where several answers can be chosen                           |
| `text`                                                     | a plan that is only text                                                                                  |
| `cursor`                                                   | a request of Cursor, which asks for permission itself                                                     |
| `terminal`                                                 | a request that waits in the terminal, and one that was answered there                                     |
| `long`                                                     | the longest names an agent may give                                                                       |
| `projects` (Lite)                                          | the projects whose conversations called LEMON                                                             |
| `branch`, `events`, `work` (Pro)                           | the menu of the branch; the list of events; work that was started in LEMON, with a field for a message    |
| `names`, `checks` (Pro)                                    | the map with names only; which files the last checks covered                                              |
| `nogit`, `empty`, `reading` (Pro)                          | a folder without git, one with no files, a large one that is being read                                   |

## First setup (`?mode=setup&view=mode|agents&pick=lite|pro`, 1120 × 700)

Two steps, mode and agents. The look of the window follows the mode that is chosen. `view=agents` has `state=mixed` (signed out, not installed) and `state=files` (the settings files that change, opened).

## Files

`screens/lite.js`, `pro.js`, `more.js`, `extra.js` and `setup.js` are the screens, the `.css` files of the same names their look. `screens/word.js` holds the outlines of the logos Lite and Pro, `screens/icons.js` the icons, `data.js` the sample. The scripts that run a screen place the sample by hand; the app computes places by the rules of `docs/desktop.md`.

## Licenses

| What                                               | From                                                                           | License                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `fonts/Pretendard-*.otf`                           | Kil Hyung-jin, https://github.com/orioncactus/pretendard                       | SIL Open Font License 1.1, `fonts/Pretendard-OFL.txt`                                                                            |
| `fonts/JetBrainsMono-latin.woff2`                  | The JetBrains Mono Project Authors, https://github.com/JetBrains/JetBrainsMono | SIL Open Font License 1.1, `fonts/JetBrainsMono-OFL.txt`                                                                         |
| `fonts/PublicSans-latin.woff2`                     | The Public Sans Project Authors, https://github.com/uswds/public-sans          | SIL Open Font License 1.1, `fonts/PublicSans-OFL.txt`                                                                            |
| `screens/word.js`, Lite                            | The Roboto Serif Project Authors, https://github.com/googlefonts/RobotoSerif   | SIL Open Font License 1.1, `fonts/RobotoSerif-OFL.txt`                                                                           |
| `screens/word.js`, Pro                             | The Inter Project Authors, https://github.com/rsms/inter                       | SIL Open Font License 1.1, `fonts/Inter-OFL.txt`                                                                                 |
| `screens/icons.js`                                 | Lucide 1.92.0, https://lucide.dev                                              | ISC, `icons/Lucide-LICENSE.txt`                                                                                                  |
| `icons/claude-code.svg`, `codex.svg`, `cursor.svg` | Gil Barbara, https://github.com/gilbarbara/logos                               | CC0 1.0, details in `icons/icons-credits.json`. The marks belong to Anthropic, OpenAI and Anysphere and only name their products |
