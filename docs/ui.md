# How the screens are built

For everyone who works on `ui/` and `desktop/`. `docs/desktop.md` says what the app does, `docs/design/app/` how it looks. Product text is English and Korean. The approved screens in `docs/design/app/` are the visual baseline: size, place, colour, weight and wording are taken from there, not chosen again.

## Before a screen is built

1. Open its draft (`docs/design/app/README.md` has the addresses) in both languages and both themes.
2. Read its section in `docs/desktop.md` and the parts in `ui/base/`.
3. Take values from the variables in `ui/base/theme.css`. A colour, a font or a radius that is not there is not used.

## Rules

- What the person sees first: what is finished, what is being done, what waits for them. Nothing unrelated takes the focus. No introduction, no decoration, no badge without a meaning.
- Every control that is drawn works. One that cannot work here is absent, or off with the reason in its tooltip.
- The screen never says that something succeeded before the host did.
- State is shown by a shape or a word as well as a colour. Yellow means one thing: something waits for the person.
- What an agent claims, what LEMON infers and what is a fact look different and are named so to screen readers.
- Data comes from the host. No component branches on a name, an ID or a number of the sample.
- Text of a project is shown as text, never as markup.
- A list or a map that can be long draws only what is visible.
- Movement takes 240 ms at most and stops with reduced motion.

## Words

Texts stand in `ui/l10n/`, each as a pair of English and Korean. Short, in the tone of a product's own documents. A button says what it does. No slogans, no dash as a pause, no middle dot between things. The modes are `Lite` and `Pro` in both languages.

## Keys

Single keys do nothing while a text field has the focus or an input method composes. On macOS Ctrl is Cmd.

| Keys                       | Where                       | What                                                   |
| -------------------------- | --------------------------- | ------------------------------------------------------ |
| Alt A, Alt D               | request on screen           | allow once, deny; for a plan: start with it, change it |
| Enter                      | dialog, block, menu         | press what has the focus                               |
| Escape                     | dialog, block, menu         | close                                                  |
| Ctrl Enter                 | new task                    | start it                                               |
| 0, +, −                    | map                         | fit, zoom                                              |
| arrow keys                 | map, lists, timeline, menus | move along                                             |
| Shift ↑, Shift ↓           | a list of code              | select lines, Ctrl C copies them                       |
| Shift arrow keys           | map                         | move the picture                                       |
| Shift F10                  | map of the code             | menu of the file                                       |
| Escape                     | map of the code             | select nothing                                         |
| Shift ←, Shift →           | timeline                    | one minute back, one on                                |
| Home, End, Space           | timeline                    | the beginning, now, play or stop                       |
| arrow keys                 | edge of a panel             | smaller, larger; with Shift in larger steps            |
| Home, End, Enter           | edge of a panel             | its least, its largest, its first size                 |
| F6, Shift F6               | everywhere                  | next region, the one before                            |
| Ctrl + , Ctrl −, Ctrl 0    | everywhere                  | larger, smaller, normal                                |
| Ctrl ,                     | everywhere                  | settings                                               |
| Ctrl Shift M               | everywhere                  | Lite or Pro                                            |
| Ctrl K                     | Pro                         | finder                                                 |
| Ctrl B, Ctrl Alt B, Ctrl J | Pro                         | file tree, right panel, timeline                       |
| Ctrl 1, 2, 3               | Pro                         | map, changes, decisions                                |
| Ctrl O, Ctrl N             | Pro, with a project         | open a folder, new task                                |

## Checking a screen

- `npx vitest run` runs the unit tests of models and parts. `npm test` runs the Rust tests and them together.
- `node tests/e2e/run.mjs` runs the tests with the real window. Pass part of a test file name to run only matching files.
- `node scripts/gallery.mjs <folder>` takes pictures of the real window beside the drafts on Linux after a build, and writes them with `index.md` and `index.json` into `<folder>`. Pass state names (such as `pro-*`), `--language=en,ko` or `--theme=light,dark` to take only what changed, or `--app=<program>` to run a packaged build.
- A changed screen is looked at in both languages, both themes, wide and narrow, before it is handed over: before and after, side by side.
