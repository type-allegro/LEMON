// A line an agent or a person wrote, with what stands in its marks of code, strong and emphasis.
import { t } from "../../l10n/index.ts";
import { wordsOf, type Words } from "./markdown.ts";

const TAGS = { strong: "strong", em: "em", code: "code" } as const;

export const Drawn = ({ words }: { words: readonly Words[] }) =>
  words.map(({ kind, text }, i) => {
    if (kind === "text") return text;
    const Tag = TAGS[kind];
    return <Tag key={i}>{text}</Tag>;
  });

export const Told = ({ children }: { children: string }) => <Drawn words={wordsOf(children)} />;

/** What an agent said, in quotation marks. */
export const Quote = ({ children }: { children: string }) => (
  <Told>{t("ask.quote", { words: children })}</Told>
);

/** The same words where nothing is drawn: in the name of a control. */
export const plainOf = (line: string): string =>
  wordsOf(line)
    .map(({ text }) => text)
    .join("");
