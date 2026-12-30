// The keys of a text field that belong to the browser and not to the page: where the caret goes, what
// is taken back, copied and selected. The browser of a Mac has its own for them. The keys of the page
// itself are those of Linux and Windows on every computer (harness.ts).
const MAC = process.platform === "darwin";

/** The caret goes to the end or the beginning of its line. */
export const LINE_END = MAC ? "Meta+ArrowRight" : "End";
export const LINE_START = MAC ? "Meta+ArrowLeft" : "Home";
/** The caret goes to the end or the beginning of the whole text. */
export const TEXT_END = MAC ? "Meta+ArrowDown" : "Control+End";
export const TEXT_START = MAC ? "Meta+ArrowUp" : "Control+Home";
export const UNDO = MAC ? "Meta+z" : "Control+z";
export const COPY = MAC ? "Meta+c" : "Control+c";
export const SELECT_ALL = MAC ? "Meta+a" : "Control+a";
