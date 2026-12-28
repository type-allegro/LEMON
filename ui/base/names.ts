/** The class names that apply, as one text. */
export const names = (...all: (string | false | null | undefined)[]): string =>
  all.filter(Boolean).join(" ");
