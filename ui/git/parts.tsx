// What the four parts of git share: a sentence with a name of git in it, what was refused, what is
// not known yet, and the files of a commit.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from "react";
import type { GitFile } from "../../shared/app.ts";
import type { MessageArgs } from "../../shared/l10n.ts";
import type { Problem } from "../bridge.ts";
import { isComposed } from "../base/Field.tsx";
import { names } from "../base/names.ts";
import { Cut } from "../base/Tooltip.tsx";
import { KitButton, KitIcon } from "../kit/index.ts";
import { t, type Key } from "../l10n/index.ts";
import { isByKeys } from "../state/focus.ts";
import { whyNot } from "../state/problem.ts";
import "./git.css";

/** Around a word that is drawn as code. No name of git has these letters. */
const [FROM, TO] = ["\uE000", "\uE001"];
const CODE = new RegExp(`${FROM}(.*?)${TO}`, "su");

export interface PhraseProps {
  text: Key;
  args?: MessageArgs;
  /** The arguments that are branches, remotes, files or commands. */
  code: Readonly<Record<string, string>>;
}

/** A sentence with the names of git in it in the type of code. A name too long for its line is cut. */
export function Phrase({ text, args, code }: PhraseProps) {
  const marked = Object.entries(code).map(([name, word]) => [name, FROM + word + TO]);
  const words = t(text, { ...args, ...(Object.fromEntries(marked) as Record<string, string>) });
  return words.split(CODE).map((word, i) =>
    i % 2 === 0 ? (
      word
    ) : (
      <Cut key={i} className="git-name">
        <code>{word}</code>
      </Cut>
    ),
  );
}

/** What has not been answered yet. The words come when the answer takes a moment. */
export const Quiet = () => <p className="git-quiet">{t("git.loading")}</p>;

/** Why git could not be asked, and the way to ask again. */
export function Unread({
  problem,
  asking,
  again,
}: {
  problem: Problem;
  asking: boolean;
  again: () => void;
}) {
  return (
    <div className="git-unread">
      <Refused why={whyNot(problem)} />
      <KitButton
        small
        aria-busy={asking || undefined}
        aria-disabled={asking || undefined}
        onClick={() => asking || again()}
      >
        {t("parts.again")}
      </KitButton>
    </div>
  );
}

/** Why something was not done. What git or a hook wrote follows in its own lines. */
export function Refused({ why }: { why: string }) {
  const [sentence, ...lines] = why.split("\n");
  return (
    <div className="git-refused" role="alert">
      <p>{sentence}</p>
      {lines.length > 0 && (
        // Many lines are read by scrolling, also with the keys.
        <pre tabIndex={0} role="group" aria-label={t("git.output")}>
          {lines.join("\n")}
        </pre>
      )}
    </div>
  );
}

const FIELD = "textarea, input:not([type=checkbox])";

/**
 * Escape leaves a field of a part, and only the next one closes the page or the dialog around it
 * (docs/inside.md section 7). A dialog hears the key at the document, before every handler of React, so
 * this listens at the window.
 */
export function useLeave(box: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const leave = (event: KeyboardEvent) => {
      const { target, key } = event;
      if (key !== "Escape" || isComposed(event) || !(target instanceof HTMLElement)) return;
      if (!target.matches(FIELD) || !box.current?.contains(target)) return;
      event.preventDefault();
      box.current.focus({ focusVisible: true });
    };
    window.addEventListener("keydown", leave, true);
    return () => window.removeEventListener("keydown", leave, true);
  }, [box]);
}

/**
 * A press gives a part another form, and what was pressed is gone: the focus goes on to what has
 * `data-next` in the new form, else to the part itself. `form` names the form.
 */
export function useFollow<T extends HTMLElement>(form: string) {
  const box = useRef<T>(null);
  const isInside = useRef(false);
  useLeave(box);
  useLayoutEffect(() => {
    const now = document.activeElement;
    if (!isInside.current || (now !== null && now !== document.body)) return;
    const next = box.current?.querySelector<HTMLElement>("[data-next]") ?? box.current;
    next?.focus({ focusVisible: isByKeys() });
  }, [form]);
  return {
    ref: box,
    tabIndex: -1,
    onFocus: () => {
      isInside.current = true;
    },
    // React says nothing when the focus goes with what it takes away. When the whole window loses the
    // focus, what had it stays the active element.
    onBlur: ({ currentTarget, relatedTarget }: FocusEvent) => {
      isInside.current =
        currentTarget.contains(relatedTarget) || currentTarget.contains(document.activeElement);
    },
  };
}

/** Rows drawn at first. */
const ROWS = 100;

/** The files with what happened to each. */
function Rows({ id, files, more }: { id: string; files: readonly GitFile[]; more: number }) {
  const [isWhole, setWhole] = useState(false);
  const rows = isWhole ? files : files.slice(0, ROWS);
  return (
    <div id={id} className="git-rows">
      <ul aria-label={t("git.files.name")}>
        {rows.map(({ path, status }) => (
          <li key={path}>
            <Cut>
              <code>{path}</code>
            </Cut>
            <span>{t(`git.file.${status}`)}</span>
          </li>
        ))}
      </ul>
      {rows.length < files.length && (
        <KitButton small onClick={() => setWhole(true)}>
          {t("git.files.show", { count: files.length - rows.length })}
        </KitButton>
      )}
      {rows.length === files.length && more > 0 && <p>{t("git.files.more", { count: more })}</p>}
    </div>
  );
}

/** How many files there are. A press unfolds them below the line that the number stands in. */
export function useFiles(files: readonly GitFile[], more = 0) {
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const count = files.length + more;
  return {
    count: (
      <button
        type="button"
        className="git-count"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        onClick={() => setOpen(!isOpen)}
      >
        <KitIcon name={isOpen ? "chevron-down" : "chevron-right"} size={14} />
        {t("git.files", { count })}
      </button>
    ),
    rows: isOpen && <Rows {...{ id, files, more }} />,
  };
}

/** The class of a part: its own, and the one of its look. */
export const partOf = (look: string, own?: string) => names("git", look, own);
