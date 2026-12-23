# LEMON desktop UI (Compact)

This is the shared contract for `ui/` and `desktop/`. Product text is English. The Compact layout below is the default and the visual baseline. Pixel values are starting points, not law. Colors, fonts and radii come from the variables in `ui/theme.css`. Do not add new palette values in components.

## What the first screen must do

An open project and one failure whose cause is visible. From a failed check the user reaches the node that causes it, from the node the user reaches its impact and its generated code. Nothing unrelated takes focus. No intro copy, no decorative dashboard, no badges without meaning, no permanent chat box, no oversized nodes.

Every visible control works. A feature that is not available on this host or in this build is hidden, or disabled with a reason in its tooltip. Never show a success state that the host did not report.

## Regions

| Region        | Size                           | Content                                                                                                                                                                                                         |
| ------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title bar     | 36px, draggable                | Lemon mark, menus File, Edit, View, Graph, Run, Help, undo and redo, the command field showing `<project> / LEMON`, Sessions button, toggles for the left, bottom and right panels, window controls             |
| Activity rail | 44px                           | Project, Search, Changes, Runs. Changes shows the Changes tab of the bottom panel and Runs shows Sessions in the right panel. This alpha has no Settings view                                                   |
| Left sidebar  | about 205px, resizable, Ctrl+B | Project list from the host, the open project's nodes, and its open assumptions with a count                                                                                                                     |
| Center        | rest                           | Tab strip (the Blueprint tab, then read-only tabs for generated code), breadcrumb with Add, zoom out, zoom percent, zoom in, fit and Run Tests, then the canvas. Optional code split to the right of the canvas |
| Right panel   | about 305px, Ctrl+Alt+B        | Tabs Inspector, Decisions, Sessions                                                                                                                                                                             |
| Bottom panel  | about 215px, Ctrl+J            | Tabs Tests with a passed/total count, Changes, Impact, Memory, Activity                                                                                                                                         |
| Status bar    | 22px                           | Failed and passed check counts, open assumption count, host name and connection state, `Blueprint`                                                                                                              |

Minimum window 880 by 560. At the minimum size the side panels may collapse but the canvas, the title bar and the failing check stay reachable. A larger window gives the canvas all of the new room and nothing else: text, bars, panel widths, cards and the canvas zoom stay as they were, also when the window is maximized. The window is never zoomed as a whole (Ctrl with the wheel, plus or minus does nothing outside the canvas); only the canvas has a zoom, and only the display scale of the system makes the interface larger. The layout must hold at 100%, 150% and 200% scale and with long English labels (ellipsis plus tooltip, never overlap).

## Canvas

- Nodes are small: header 29px, corners about 3px, a resolver about 218 by 158, sources and consumers about 210 wide. Inputs on the left edge, outputs on the right. Cables about 1.55px. Identifiers, file names and port names use the mono font. One row of thumbnails at most.
- State shows as a small mark plus text or a symbol, never color alone.
- A node shows a summary until it is selected. Details open in the Inspector. Below a small zoom level text and thumbnails drop out before shapes do.
- Typed ports. A connection of the wrong type is refused with a short message and the previous cable stays.
- A port answers to the pointer within 6px of its centre on the screen at every zoom, however small the dot is drawn. Where two ports are closer than that, the nearer one wins. A click there selects the card and a drag from there starts a cable.
- Shift+click adds to the selection. Dragging a multi-selection moves all of it and is one undo step. Alt while dragging turns alignment guides off.
- Data flow, the reason for a decision, and work order are different things. Do not draw them with the same line.
- Anything off screen can be found again: fit (0), the node list, and the command field reveal a node.
- Position and folding are presentation. Moving or folding never invalidates a check or a candidate.

## Panels

- Tests: every check with title, expected, observed and pass or fail, failures first reachable by keyboard. Selecting a check selects its node. Values come from the host evaluation only.
- Impact: before and after of a proposal side by side (originals, groups, collisions, checks), affected nodes, preserved record IDs. Labelled as a preview. It never changes the project.
- Changes: history newest first with summary, origin (direct, instruction, confirm, revert, run), touched IDs, and Revert for one change. A refused revert shows the host's reason. The list shows the newest 200 changes, and "Show older changes" at its end reaches the rest.
- Inspector: the selected node's title, detail, kind, ports, and each field's current value with its source.
- Decisions: every record with ID, value, kind (decision, guard, assumption), source (direct, instruction, agent, confirmed), reason, and what it supersedes. Confirming one value never changes another record's source.
- Sessions: runs on the connected host, each with host, assignee per role, state and the action that is valid now.
- Memory: per role, the records that would be sent, pinned required ones, excluded optional ones with the reason, and the exact packet preview with its size and digest.
- Dispatch Run (Run menu): the exact packet of each role before anything is sent. Only the descriptions of nodes (`note:<node id>`) can be left out, so "Notes to leave out" offers those and nothing else; a note that was chosen stays in the list as a checked box, also while the host refuses the packets, so the choice can always be undone. Every other record is always sent and shows as Required where the whole list is shown.

Words for the life of a change: Proposed, Verified, Approved, Rejected, Reverted. Words for provenance: User, Confirmed, Assumption, Guard, Evidence.

## Keyboard

Single-key shortcuts never fire while a text field has focus or an IME composition is active.

| Keys                                  | Action                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------- |
| Ctrl+K                                | Command field: commands, nodes, projects                               |
| Ctrl+B, Ctrl+Alt+B, Ctrl+J            | Toggle left, right, bottom panel                                       |
| Ctrl+Z, Ctrl+Shift+Z                  | Undo, redo (each is a new host revision)                               |
| Ctrl+N, Ctrl+O                        | New project, open project                                              |
| Ctrl+A, Delete                        | Select all nodes, remove selection                                     |
| C, D, 0                               | Fold selection, toggle density, fit view                               |
| +, -                                  | Zoom                                                                   |
| S, Shift+S                            | Code split, Sessions                                                   |
| M, I                                  | Session memory, impact preview                                         |
| F1                                    | Keyboard shortcuts                                                     |
| Tab, Shift+Tab, arrows, Enter, Escape | Move focus between regions and inside lists and menus, activate, close |

A card is moved with the pointer only: the arrow keys do not move cards. Focus is always visible. Every action in a menu is also reachable from the command field. When the command field closes, the focus is back where it was, or on the canvas when it was opened from the menu bar, so that Delete, F1 and the other keys work at once. When a button of the Inspector or the Tests panel is replaced by a form (Add field, Set value, Add item, Edit item, Add case, Edit case) or by a question (Remove node), the focus moves to the first field of the form that is not disabled (to Cancel for the question); when it closes by its save, by Cancel or by Escape, the focus goes back to the button that opened it, or when that is gone to the nearest control of the same section, never to the page body, and a form that goes away because the selection changed does not take the focus.

## Hosts

The status bar names the current host and its connection state with a symbol and a word. Clicking it opens the host menu: every host with its state, Connect or Disconnect, Retry, Pair again, Remove and Add host. This computer's own host is "This computer". Projects and runs always show which host owns them. While a host is away its last loaded project stays visible read-only and every write control is disabled with that reason. The exact texts, the pairing steps and the confirmation before a run is sent to a changed destination are in `docs/remote.md` section 5.

## Theme

Dark is the default. Light is `data-theme="light"` on the root element. Both must stay readable. The body font stack and the mono stack are system fonts from `ui/theme.css`. Do not load fonts or anything else from the network.
