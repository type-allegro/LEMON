// What a change made of a file besides its text, in words (docs/extension.md section 13.1): a script
// that can now be run or a file that became a link has no changed line that would say so.
import type { FileKinds } from "../../src/shared/coderun";
import { kindWord } from "../../src/shared/kind";
import { t } from "../l10n";

/** The words of a file's row; nothing for a file that stayed what it was. */
export function KindOf({
  file,
  className,
  spaced,
}: {
  file: FileKinds & { status: string };
  className: string;
  /** The counts of its lines stand before the words. */
  spaced?: boolean;
}) {
  const word = kindWord(file);
  if (!word) return null;
  return (
    <>
      {spaced ? " " : null}
      <span className={className}>{t(`run.file.${word}`)}</span>
    </>
  );
}
