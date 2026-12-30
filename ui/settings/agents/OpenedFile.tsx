// The view of a settings file of an agent (docs/inside.md section 10, `Repairs (37)`): its text with
// the numbers of the lines, the buttons above it, and between both the one line that asks, or that
// says what is wrong with the file and what came of a save.
import { memo, useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { AGENTS, Button, Cut, isComposed } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useCommand } from "../../state/keys.ts";
import { whyNot } from "../../state/problem.ts";
import { countLines, indentOf, startOf } from "../../timeline/bench/typing.ts";
import { problemText } from "./agent.ts";
import { useConnecting } from "./connecting.ts";
import {
  discard,
  edit,
  goBack,
  isUnsaved,
  keepEditing,
  reload,
  save,
  stopEditing,
  type,
  type Opened,
} from "./opened.ts";
import "./agents.css";

/** The height of a line, and what stands above the first one (agents.css). */
const LINE = 18;
const ABOVE = 8;

const nameOf = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

export interface OpenedFileProps {
  file: Opened;
  /** `Save` goes back to where the file was opened, which says what came of it: the first setup. */
  returns?: boolean;
}

// ---- the head ----------------------------------------------------------------------------------

/** `Save` stands where `Edit` did, and is off at first: a double click there does no harm. */
function EditButtons({ file, returns }: OpenedFileProps) {
  const others = useConnecting(({ doing }) => doing !== null);
  const busy = file.doing === "save";
  const off = !isUnsaved(file) || file.doing === "read" || others;
  useCommand("file.save", {
    ...{ keys: "Ctrl S", inSettings: true, off: off || busy },
    run: () => void save(returns),
  });
  return (
    <>
      {/* The question has a button of this name. */}
      {!file.question && (
        <Button off={file.doing !== null} onClick={stopEditing}>
          {t("time.edit.discard")}
        </Button>
      )}
      <Button kind="main" keys="Ctrl S" busy={busy} off={off} onClick={() => void save(returns)}>
        {t("time.edit.save")}
      </Button>
    </>
  );
}

// ---- the line below the head -------------------------------------------------------------------

function Asked({ path }: { path: string }) {
  const id = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => keep.current?.focus({ preventScroll: true }), []);
  return (
    <div className="agent-file-line" role="group" aria-labelledby={id}>
      <p id={id}>{t("time.edit.ask", { name: nameOf(path) })}</p>
      <Button onClick={discard}>{t("time.edit.discard")}</Button>
      <Button ref={keep} aria-describedby={id} onClick={keepEditing}>
        {t("time.edit.keep")}
      </Button>
    </div>
  );
}

const Bad = ({ children, more }: { children: ReactNode; more?: ReactNode }) => (
  <div className="agent-file-line">
    <p role="alert" className="agent-file-bad">
      {children}
    </p>
    {more}
  </div>
);
const Said = ({ children }: { children: ReactNode }) => (
  <div className="agent-file-line">
    <p role="status">{children}</p>
  </div>
);

/** One thing at a time: the question, why it was not saved, what came of the save. */
function Line({ file }: { file: Opened }) {
  const failed = useConnecting((state) => state.failed);
  const refused = useConnecting((state) => state.refused);
  const { path, problem, doing, isTried } = file;
  const agent = AGENTS[file.agent].name;
  const own = failed.filter((one) => one.agent === file.agent);
  const met = own.find((one) => one.path === path);
  if (file.question) return <Asked path={path} />;
  if (problem)
    return (
      <Bad
        more={
          // The file is another one since it was read.
          problem.kind === "stale" && (
            <Button off={doing !== null} onClick={reload}>
              {t("time.edit.reload")}
            </Button>
          )
        }
      >
        {whyNot(problem)}
      </Bad>
    );
  if (doing === "connect") return <Said>{t("repair.connecting", { agent })}</Said>;
  if (refused?.agents.includes(file.agent)) return <Bad>{refused.message}</Bad>;
  if (met) return <Bad>{problemText(met)}</Bad>;
  if (!isTried) return null;
  if (own.length > 0) return <Bad>{t("repair.others", { agent, count: own.length })}</Bad>;
  return <Said>{t("repair.connected", { agent })}</Said>;
}

// ---- the text ----------------------------------------------------------------------------------

/** So many numbers are one piece. The browser draws those that are on screen. */
const PIECE = 200;

const Piece = memo(function Piece({ from, count }: { from: number; count: number }) {
  return (
    <div style={{ height: count * LINE }}>
      {Array.from({ length: count }, (_, i) => from + i).join("\n")}
    </div>
  );
});

const Numbers = memo(function Numbers({ count }: { count: number }) {
  return (
    <div
      className="agent-file-numbers"
      style={{ width: `calc(max(4ch, ${String(count).length + 1}ch) + 30px)` }}
      aria-hidden="true"
    >
      {Array.from({ length: Math.ceil(count / PIECE) }, (_, i) => (
        <Piece key={i} from={i * PIECE + 1} count={Math.min(PIECE, count - i * PIECE)} />
      ))}
    </div>
  );
});

/** What scrolls. */
const boxOf = (one: Element) => one.closest<HTMLElement>(".agent-file-box");

/** The browser has what is typed, and with it Ctrl Z; the store is told of it. */
function Field({ file, line }: { file: Opened; line: number | undefined }) {
  const field = useRef<HTMLTextAreaElement>(null);
  /** The text it begins with: a field that is written into by the page loses its Ctrl Z. */
  const begin = useRef({ text: file.text ?? "", first: file.first, line });
  useLayoutEffect(() => {
    const text = field.current;
    const box = text && boxOf(text);
    if (!text || !box) return;
    // At the line in question while that is on screen, else at the first one that is.
    const top = 1 + Math.max(0, Math.ceil((box.scrollTop - ABOVE) / LINE));
    const { line: wanted = top, text: all } = begin.current;
    const isSeen = wanted >= top && wanted * LINE + ABOVE <= box.scrollTop + box.clientHeight;
    const caret = startOf(all, isSeen ? wanted : top);
    text.setSelectionRange(caret, caret);
    text.focus({ preventScroll: true });
  }, []);
  return (
    <textarea
      ref={field}
      aria-label={t("time.edit.field", { name: nameOf(file.path) })}
      aria-description={t("time.edit.keys")}
      defaultValue={begin.current.text}
      // What is typed while it is saved would be lost with the field.
      readOnly={file.doing !== null}
      wrap="off"
      spellCheck={false}
      autoComplete="off"
      autoCapitalize="off"
      onChange={(event) => type(event.target.value)}
      onKeyDown={(event) => {
        const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
        if (key !== "Tab" || shiftKey || ctrlKey || altKey || metaKey) return;
        if (isComposed(event.nativeEvent) || event.currentTarget.readOnly) return;
        event.preventDefault();
        // The dialog would take it as a step from its last control to the first one.
        event.stopPropagation();
        // The one way to write into a field that Ctrl Z takes back.
        document.execCommand("insertText", false, indentOf(begin.current.first));
      }}
    />
  );
}

/**
 * Escape answers the question or leaves the field. The dialog of the settings listens before
 * everything in it, and would close.
 */
function useEscape(view: { current: HTMLElement | null }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const { target } = event;
      if (event.key !== "Escape" || isComposed(event) || !(target instanceof Element)) return;
      if (!view.current?.contains(target)) return;
      const isAsked = view.current.querySelector("[role=group]") !== null;
      if (!isAsked && !target.matches("textarea")) return;
      event.preventDefault();
      if (isAsked) keepEditing();
      else boxOf(target)?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", key, { capture: true });
    return () => window.removeEventListener("keydown", key, { capture: true });
  }, [view]);
}

export function OpenedFile({ file, returns = false }: OpenedFileProps) {
  const view = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { path, first, text, doing, question } = file;
  const line = useConnecting(
    ({ failed }) => failed.find((one) => one.agent === file.agent && one.path === path)?.line,
  );
  useEscape(view);
  // Where the reader stopped, with a third of the view above it and a whole line at the top.
  useLayoutEffect(() => {
    const { current } = box;
    if (!current || line === undefined) return;
    const above = Math.ceil(line - 1 - current.clientHeight / 3 / LINE);
    current.scrollTop = above <= 1 ? 0 : ABOVE + above * LINE;
  }, [line]);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  // The button that was pressed is gone: the person goes on in the field, or where it stood.
  const before = useRef({ question, text });
  useEffect(() => {
    const { question: asked, text: typed } = before.current;
    before.current = { question, text };
    if (question || !((asked && text !== null) || (typed !== null && text === null))) return;
    const field = view.current?.querySelector("textarea");
    if (!view.current?.contains(document.activeElement) || field)
      (field ?? box.current)?.focus({ preventScroll: true });
  }, [question, text]);
  return (
    <div ref={view} className="agent-file">
      <header>
        <Button onClick={goBack}>{t("setup.back")}</Button>
        <Cut>
          <code>{path}</code>
        </Cut>
        {text === null ? (
          <Button off={doing !== null} onClick={() => void edit()}>
            {t("time.edit")}
          </Button>
        ) : (
          <EditButtons file={file} returns={returns} />
        )}
      </header>
      <Line file={file} />
      <div
        ref={box}
        className="agent-file-box"
        role="region"
        tabIndex={0}
        aria-label={t("time.edit.field", { name: nameOf(path) })}
      >
        <div className="agent-file-text">
          {/* As long as the lines are those of the file. */}
          {line !== undefined && !isUnsaved(file) && (
            <i className="agent-file-mark" style={{ top: (line - 1) * LINE + ABOVE }} />
          )}
          <Numbers count={countLines(text ?? first)} />
          {text === null ? <pre>{first}</pre> : <Field key={file.turn} file={file} line={line} />}
        </div>
      </div>
    </div>
  );
}
