// The files of a set as the view of code shows them (docs/desktop.md section 12.7): the heading of
// each with why it was changed and its undo, and its lines or what is said in their place.
import { memo } from "react";
import type { ChangeFileDetail } from "../../../shared/changes.ts";
import { AgentMark, Button, Cut, type AgentMarkProps } from "../../base/index.ts";
import { CodeHead, type CodeBody } from "../../common/code/index.ts";
import { currentLanguage, t, tc, type Key, type Language } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { whyNot } from "../../state/problem.ts";
import { share } from "../../state/share.ts";
import { useHostReady } from "../../state/shell.ts";
import { openDialog, usePro } from "../state.ts";
import { timeText } from "../timeline/calc/index.ts";
import { textsOf, undoOf, whatOf, type Entry } from "./calc.ts";
import type { Text } from "./texts.ts";

/** Takes one file back, or says why that cannot be. At an earlier time nothing is changed. */
export const UndoFile = memo(function UndoFile({ entry }: { entry: Entry }) {
  useLanguage();
  const ready = useHostReady();
  const now = usePro((pro) => pro.at === null);
  const { reverted, revertable, letter, path } = entry;
  if (reverted !== null)
    return <small>{t("changes.reverted.at", { time: timeText(reverted) })}</small>;
  if (!now || letter !== null) return null;
  const target = undoOf(entry);
  if (target === null)
    return typeof revertable === "object" && revertable !== null ? (
      <Cut className="lines-stays">{tc(revertable)}</Cut>
    ) : null;
  return (
    <Button
      size="small"
      icon="undo"
      off={!ready}
      aria-label={t("changes.undo.of", { path })}
      onClick={() => openDialog({ kind: "undo", target })}
    >
      {t("changes.undo")}
    </Button>
  );
});

const Marks = ({ agents }: { agents: AgentMarkProps["agent"][] }) =>
  agents.map((agent) => <AgentMark key={agent} agent={agent} />);

/** Drawn again only when something of this file changed. */
export const FileHead = memo(function FileHead({ entry }: { entry: Entry }) {
  useLanguage();
  const { path, added, removed, why, agents } = entry;
  return (
    <CodeHead
      title={path}
      start={<Marks agents={agents} />}
      added={added}
      removed={removed}
      why={why}
    >
      <UndoFile entry={entry} />
    </CodeHead>
  );
});

const whatText = (entry: Entry): string | null =>
  whatOf(entry)
    .map((what) => t(`changes.what.${what}`))
    .join(", ") || null;

function madeBody(entry: Entry, detail: ChangeFileDetail): CodeBody {
  const texts = textsOf(entry, detail);
  const what = whatText(entry);
  if ("before" in texts) return { kind: "texts", ...texts, what };
  const why = t(`changes.what.${texts.missing}` satisfies Key);
  return { kind: "note", text: what === null ? why : `${what}. ${why}` };
}

/** The body of each answer, so that it is the same object while the answer is. */
const made = new WeakMap<ChangeFileDetail, { entry: Entry; language: Language; body: CodeBody }>();
const isEqual = (a: CodeBody, b: CodeBody) => share(a, b) === a;
const waiting = new WeakMap<Entry, CodeBody>();
const failed = new WeakMap<Text, CodeBody>();

/** It is kept with its body, so it reads the language itself. */
function Problem({ text, again }: { text: Text; again: () => void }) {
  useLanguage();
  return (
    <>
      <span>{text.problem && whyNot(text.problem)}</span>
      <Button size="small" busy={text.asking} onClick={again}>
        {t("parts.again")}
      </Button>
    </>
  );
}

export function bodyOf(entry: Entry, text: Text | undefined, again: () => void): CodeBody {
  const detail = text?.data;
  if (detail) {
    const language = currentLanguage();
    const known = made.get(detail);
    if (known?.entry === entry && known.language === language) return known.body;
    // Another edit of the file that left its text as it was changes nothing here.
    const next = madeBody(entry, detail);
    const body = known && isEqual(known.body, next) ? known.body : next;
    made.set(detail, { entry, language, body });
    return body;
  }
  if (text?.state === "failed") {
    const known = failed.get(text);
    const body = known ?? { kind: "note", text: <Problem text={text} again={again} /> };
    if (!known) failed.set(text, body);
    return body;
  }
  const known = waiting.get(entry);
  const body = known ?? { kind: "wait", lines: entry.added + entry.removed };
  if (!known) waiting.set(entry, body);
  return body;
}
