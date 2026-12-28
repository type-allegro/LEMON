// Every state the gallery has a picture of: the whole windows of tests/ui/table.ts with the played
// host, which has the data of their drafts, and the scenes with the real one.
import { TABLE, wholeNames } from "../ui/table.ts";
import { DAY, SETUP } from "./scenes.mjs";

/** The name the table gives a whole window. */
const nameOf = (draft) => draft.replaceAll(":", "-");

/**
 * The lines of whole windows, each once. Where a part of the app has the line of a window for a piece
 * of it, the window is taken.
 */
function windows(table) {
  const lines = new Map();
  for (const line of table) {
    if (line.name !== nameOf(line.draft) && !wholeNames.includes(line.name)) continue;
    const { piece, of, size, part, ...whole } = line;
    lines.set(line.name, piece === undefined ? line : whole);
  }
  return [...lines.values()];
}

/** The menu of projects is one of the title bar, and only its line in Pro says how it opens. */
const withMenu = (shot, _, lines) =>
  shot.name === "lite-projects" && shot.before === undefined
    ? { ...shot, before: lines.find(({ name }) => name === "pro-pmenu").before }
    : shot;

/** `shot`: the line of the table, `scene`: the scene and the one it follows. */
export const STATES = [
  ...windows(TABLE)
    .map(withMenu)
    .map((shot) => ({ name: shot.name, draft: shot.draft, host: "played", shot })),
  ...[SETUP, DAY].flatMap((scenes) =>
    scenes.map(({ name, draft, how }, at) => ({
      ...{ name, draft, host: "real" },
      how: at === 0 ? [how] : [`after ${scenes[at - 1].name}`, how],
    })),
  ),
];

/** The states whose names are asked for, all without one. `pro-*` takes all that begin so. */
export function chosen(names) {
  if (names.length === 0) return STATES;
  const found = names.flatMap((name) => {
    const states = STATES.filter((state) =>
      name.endsWith("*") ? state.name.startsWith(name.slice(0, -1)) : state.name === name,
    );
    if (states.length === 0) throw new Error(`No state is called ${name}`);
    return states;
  });
  return STATES.filter((state) => found.includes(state));
}
