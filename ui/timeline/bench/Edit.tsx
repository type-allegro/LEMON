// The file on screen as a field (docs/inside.md section 10): the text in the type of the lines it takes
// the place of, the buttons in the head of the view, and between both the one line that asks, or that
// says why the host did not write.
import { memo, useEffect, useId, useLayoutEffect, useRef } from "react";
import { isComposed, isEscape } from "../../base/Field.tsx";
import { nameIn } from "../../canvas/two/say.ts";
import { clockTime, KitButton } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { nameOf } from "../../pro/tree/paths.ts";
import { useDecisions } from "../../state/decide.ts";
import { useCommand } from "../../state/keys.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway } from "../../where/index.ts";
import type { FolderThere } from "../changes/folder.ts";
import {
  askFirst,
  discard,
  keepEditing,
  keepSpot,
  LINE,
  save,
  spots,
  type,
  unsaved,
  useEdits,
  wantCaret,
} from "./edits.ts";
import { countLines, indentOf } from "./typing.ts";

// ---- the head ----------------------------------------------------------------------------------

/** On the tab of a file with text that is not saved. */
export function Unsaved({ of }: { of: string }) {
  useLanguage();
  if (!useEdits(unsaved(of))) return null;
  return <i className="tl-dot tl-dot-own" role="img" aria-label={t("time.edit.unsaved")} />;
}

const nothing = () => {};

/**
 * `Save` stands where `Edit` did, and is off at first: a double click there does no harm. `isThere`: the
 * computer of the folder is connected.
 */
export function EditButtons({ of, isThere }: { of: string; isThere: boolean }) {
  useLanguage();
  const isReady = useHostReady() && isThere;
  const hasText = useEdits(unsaved(of));
  const isAsked = useEdits(({ question }) => question?.of === of);
  const busy = useDecisions((all) => all[of]?.state === "sending");
  const off = !isReady || !hasText;
  const press = () => void save(of);
  useCommand("file.save", { keys: "Ctrl S", off: off || busy, run: press });
  return (
    <>
      {/* The question has a button of this name. */}
      {!isAsked && (
        <KitButton small off={busy} onClick={() => askFirst(of, nothing)}>
          {t("time.edit.discard")}
        </KitButton>
      )}
      <KitButton
        small
        kind="dark"
        keys="Ctrl S"
        off={off}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        onClick={busy ? undefined : press}
      >
        {t("time.edit.save")}
      </KitButton>
    </>
  );
}

// ---- the line below the head -------------------------------------------------------------------

/** The dialogs and menus of the window. One that closes gives the focus back to where it was. */
const LAYER = "[role=dialog], [role=menu]";
const CLOSED_MS = 120;

function Asked({ path }: { path: string }) {
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useCommand("file.keep", { keys: "Escape", run: keepEditing });
  useLayoutEffect(() => {
    const go = () => keep.current?.focus({ preventScroll: true });
    if (!document.querySelector(LAYER)) return go();
    const timer = setTimeout(go, CLOSED_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="tl-vask" role="group" aria-labelledby={id}>
      <p id={id}>{t("time.edit.ask", { name: nameOf(path) })}</p>
      <span>
        <KitButton small onClick={discard}>
          {t("time.edit.discard")}
        </KitButton>
        <KitButton ref={keep} small aria-describedby={id} onClick={keepEditing}>
          {t("time.edit.keep")}
        </KitButton>
      </span>
    </div>
  );
}

/** Its computer is away (docs/canvas-timeline.md section 15.3). What was typed waits for it. */
function Off({ of, far: { place } }: { of: string; far: FolderThere }) {
  const isTyped = useEdits(({ drafts }) => drafts[of] !== undefined);
  const computer = nameIn(place);
  return (
    <div className="tl-vask">
      <p className="tl-vask-quiet" role="status">
        {isTyped
          ? t("farFiles.edit.away", { computer })
          : t("far.away", { computer, at: clockTime(place.away!) })}
      </p>
    </div>
  );
}

/**
 * One thing at a time: the question, that the computer of the file is away, why the file was not
 * written, why it could not be read. `far`: the folder of a paired computer it is in.
 */
export function Notice({ of, path, far }: { of: string; path: string; far: FolderThere | null }) {
  useLanguage();
  const isReady = useHostReady();
  const isAsked = useEdits(({ question }) => question?.of === of);
  const why = useEdits(({ told }) => (told?.of === of ? told.why : null));
  const refused = useDecisions((all) => all[of]?.problem ?? null);
  if (isAsked) return <Asked path={path} />;
  if (far && isAway(far.place)) return <Off of={of} far={far} />;
  if (why === "large")
    return (
      <div className="tl-vask">
        <p className="tl-vask-quiet" role="status">
          {t("time.edit.large")}
        </p>
      </div>
    );
  const problem = why ?? refused;
  // The computer is back since it was said to be away.
  if (problem === null || (far && problem.kind === "away")) return null;
  return (
    <div className="tl-vask">
      <p className="tl-vask-bad" role="alert">
        {whyNot(problem)}
      </p>
      {/* The file is another one since it was read (docs/protocol.md). */}
      {refused?.kind === "stale" && (
        <KitButton small off={!isReady} onClick={() => askFirst(of, null)}>
          {t("time.edit.reload")}
        </KitButton>
      )}
    </div>
  );
}

// ---- the field ---------------------------------------------------------------------------------

/** So many numbers are one piece. The browser draws those that are on screen. */
const PIECE = 200;

const Piece = memo(function Piece({ from, count }: { from: number; count: number }) {
  return (
    <div style={{ height: count * LINE }}>
      {Array.from({ length: count }, (_, i) => from + i).join("\n")}
    </div>
  );
});

function Numbers({ of }: { of: string }) {
  const count = useEdits(({ drafts }) => countLines(drafts[of]?.text ?? ""));
  return (
    <div
      className="tl-edit-ns"
      style={{ width: `calc(max(34px, ${String(count).length}ch) + 22px)` }}
      aria-hidden="true"
    >
      {Array.from({ length: Math.ceil(count / PIECE) }, (_, i) => (
        <Piece key={i} from={i * PIECE + 1} count={Math.min(PIECE, count - i * PIECE)} />
      ))}
    </div>
  );
}

/** What scrolls. A ref to it is not there yet when a whole view with a field in it comes on screen. */
const boxOf = (field: HTMLElement) => field.closest<HTMLElement>(".tl-vcode");

/**
 * The text of a draft. The browser has what is typed, and with it Ctrl Z; the draft is told of it.
 */
function Field({ of }: { of: string }) {
  useLanguage();
  const field = useRef<HTMLTextAreaElement>(null);
  const begin = useRef(useEdits.getState().drafts[of]);
  const indent = useRef<string | null>(null);
  const caret = useEdits((edits) => edits.caret);

  useLayoutEffect(() => {
    const text = field.current;
    const view = text && boxOf(text);
    const spot = useEdits.getState().drafts[of]?.spot;
    if (!text || !view || !spot) return;
    text.setSelectionRange(spot.caret, spot.caret);
    view.scrollTop = spot.top;
    view.scrollLeft = 0;
    const now = () => ({ top: view.scrollTop, caret: text.selectionStart });
    spots.set(of, now);
    useEdits.setState({ shown: of });
    return () => {
      keepSpot(of, now());
      if (spots.get(of) === now) spots.delete(of);
      useEdits.setState(({ shown }) => ({ shown: shown === of ? null : shown }));
    };
  }, [of]);
  useEffect(() => {
    if (!caret) return;
    field.current?.focus({ preventScroll: true });
    wantCaret(false);
  }, [caret]);

  const { path, text, first } = begin.current!;
  return (
    <div className="kit-code tl-edit">
      <Numbers of={of} />
      <textarea
        ref={field}
        className="tl-edit-tx"
        aria-label={t("time.edit.field", { name: nameOf(path) })}
        aria-description={t("time.edit.keys")}
        defaultValue={text}
        wrap="off"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(event) => type(of, event.target.value)}
        onKeyDown={(event) => {
          // The keys go on in the view, as from the field for a message.
          if (isEscape(event)) return boxOf(event.currentTarget)?.focus({ preventScroll: true });
          const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
          if (key !== "Tab" || shiftKey || ctrlKey || altKey || metaKey) return;
          if (isComposed(event.nativeEvent)) return;
          event.preventDefault();
          // The one way to write into a field that Ctrl Z takes back.
          document.execCommand("insertText", false, (indent.current ??= indentOf(first)));
        }}
      />
    </div>
  );
}

/** The field of a file. Another text that nobody typed begins a new one. */
export const Draft = memo(function Draft({ of }: { of: string }) {
  const turn = useEdits(({ drafts }) => drafts[of]?.turn);
  return turn === undefined ? null : <Field key={`${turn} ${of}`} of={of} />;
});
