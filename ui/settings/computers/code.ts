// The code of an offer to pair, as it is shown and as a person types it (docs/desktop.md section
// 14.13).

const LETTERS = 8;
const GROUP = 4;

/** In capitals and in groups of four, as in `K7QM 4XTR`. */
export const shownCode = (code: string): string =>
  code
    .toUpperCase()
    .replace(new RegExp(`.{${GROUP}}(?=.)`, "g"), "$& ")
    .trim();

/** What was typed, without regard to case, blanks and `-`. */
export const readCode = (typed: string): string => typed.replace(/[\s-]+/g, "").toUpperCase();

/** What has to be typed before an offer is asked. A code that cannot be one would cost a try. */
export function missingIn(address: string, code: string): "address" | "code" | "letters" | null {
  if (address.trim() === "") return "address";
  const read = readCode(code);
  if (read === "") return "code";
  return read.length === LETTERS && /^[A-Z0-9]+$/.test(read) ? null : "letters";
}
