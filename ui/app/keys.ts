import type { Command } from "./commands";

/** The parts of a keyboard event that shortcuts read. A real KeyboardEvent satisfies it. */
export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  target: EventTarget | null;
}

/** Writes an event as a chord such as "Ctrl+Shift+Z", "Delete", "C" or "+". Cmd counts as Ctrl. */
export function chordOf(e: KeyLike): string {
  // With Option held, macOS changes e.key. The physical letter is what the user means.
  const physical = e.altKey && e.code && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.key;
  const letter = /^[A-Za-z]$/.test(physical);
  const key = physical.length === 1 ? physical.toUpperCase() : physical;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  // Shift is part of a symbol such as "+", but it distinguishes C from Shift+C.
  if (e.shiftKey && (letter || key.length > 1)) parts.push("Shift");
  parts.push(key === " " ? "Space" : key);
  return parts.join("+");
}

/** Chords that a text field uses itself. They never reach the app from inside one. */
const editing = new Set(["Ctrl+Z", "Ctrl+Shift+Z", "Ctrl+Y", "Ctrl+A"]);
const textField = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
const overlay = '[role="dialog"],[role="menu"],[role="menubar"],[role="listbox"]';

export function composing(e: Pick<KeyLike, "isComposing" | "keyCode">) {
  return e.isComposing === true || e.keyCode === 229;
}

/**
 * For the onKeyDown of a form. An Enter that an input method still uses (it picks a candidate or
 * ends the composition) must not submit the form. Returns whether the press was held back.
 */
export function holdComposedEnter(e: {
  key: string;
  keyCode?: number;
  nativeEvent: { isComposing?: boolean };
  preventDefault(): void;
}): boolean {
  if (
    e.key !== "Enter" ||
    !composing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })
  )
    return false;
  e.preventDefault();
  return true;
}

/** The command a key press should run, or undefined when the press belongs to someone else. */
export function resolveShortcut(e: KeyLike, commands: readonly Command[]): Command | undefined {
  if (e.defaultPrevented || composing(e)) return undefined;
  const chord = chordOf(e);
  const command = commands.find((c) => c.keys.includes(chord));
  if (!command) return undefined;
  const target = e.target instanceof Element ? e.target : null;
  const inText = !!target?.closest(textField);
  const modified = chord.startsWith("Ctrl+") || chord.startsWith("Alt+");
  // A single key is a letter the user may be typing, or a key an open menu or dialog uses.
  if (!modified && (inText || target?.closest(overlay))) return undefined;
  if (inText && editing.has(chord)) return undefined;
  return command;
}

/** Runs the command for a key press if it is enabled. Returns whether the press was used. */
export function handleKey(e: KeyboardEvent, commands: readonly Command[]): boolean {
  const command = resolveShortcut(e, commands);
  if (!command || !command.enabled()) return false;
  e.preventDefault();
  void command.run();
  return true;
}

/** "Ctrl+Shift+Z" as the text shown in menus and the help dialog. */
export function showChord(chord: string) {
  return chord === "Delete" ? "Del" : chord;
}
