// What the person and an agent said to each other (docs/desktop.md 14.7): who, when and every line, the
// newest at the bottom. What the agent did between two messages stands on the board.
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { Tool } from "../../../shared/journal.ts";
import { Told } from "../../common/asks/words.tsx";
import { AgentMark, agentName } from "../../kit/index.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { readBack, useRecorded } from "../../pro/data/index.ts";
import type { Said } from "../../pro/start/calc/work.ts";
import { momentText } from "../../pro/timeline/calc/index.ts";
import { useWords } from "../../state/words.ts";

/** Closer to the end than this, the list follows what comes. */
const NEAR = 40;
/** Closer to the beginning than this, what was said before it is asked for. */
const EARLY = 200;

/** Every line as it was written: the marks inside a line are drawn, and those of lines stay letters. */
const Text = ({ text }: { text: string }) => (
  <p>
    {text
      .trimEnd()
      .split(/\r?\n/)
      .map((line, at) => (
        <Fragment key={at}>
          {at > 0 && "\n"}
          <Told>{line}</Told>
        </Fragment>
      ))}
  </p>
);

const Message = memo(function Message({
  who,
  at,
  text,
  missed,
  isUnsure = false,
}: {
  who: Tool | null;
  at: number;
  text: string;
  /** The agent that never got it, or that has not confirmed it. */
  missed: string | null;
  isUnsure?: boolean;
}) {
  useLanguage();
  return (
    <li data-who={who ?? "me"}>
      <header>
        {who && <AgentMark agent={who} size={14} named />}
        <b>{who ? agentName(who, true) : t("start.work.you")}</b>
        <time dateTime={new Date(at).toISOString()}>
          {momentText(at, currentLanguage(), Date.now())}
        </time>
      </header>
      <Text text={text} />
      {missed !== null && (
        <p role="status" className="tl-talk-missed">
          {t(isUnsure ? "start.work.unsure" : "start.work.missed", { agent: missed })}
        </p>
      )}
    </li>
  );
});

/** The events may go back further than what was read of them. */
function readMore(): void {
  const { from, reading } = useRecorded.getState();
  if (from !== null && !reading) readBack(from - 1);
}

export const Messages = memo(function Messages({
  said,
  agent,
  isRead,
}: {
  said: readonly Said[];
  agent: Tool;
  /** Everything since the conversation began is known. */
  isRead: boolean;
}) {
  useLanguage();
  const project = useRecorded((recorded) => recorded.project);
  const asked = useMemo(() => said.map(({ id }) => id), [said]);
  const texts = useWords(project, asked);
  const list = useRef<HTMLUListElement>(null);
  const isAtEnd = useRef(true);
  const follow = () => {
    const box = list.current;
    if (box && isAtEnd.current) box.scrollTop = box.scrollHeight;
  };
  // Who reads further up stays at what they read: the browser holds it while text above it grows.
  useLayoutEffect(follow, [said, texts]);
  // What stands above and below it can take a line more.
  const isEmpty = said.length === 0;
  useEffect(() => {
    if (isEmpty) return;
    const watch = new ResizeObserver(follow);
    watch.observe(list.current!);
    return () => watch.disconnect();
  }, [isEmpty]);

  if (isEmpty)
    return (
      <div
        className="tl-talk-list"
        role="group"
        aria-label={t("start.work.messages")}
        tabIndex={-1}
      >
        {isRead && <p className="tl-talk-none">{t("time.talk.none")}</p>}
      </div>
    );
  return (
    <ul
      ref={list}
      className="tl-talk-list"
      aria-label={t("start.work.messages")}
      tabIndex={0}
      onScroll={({ currentTarget: box }) => {
        isAtEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR;
        if (box.scrollTop < EARLY) readMore();
      }}
    >
      {said.map(({ id, who, at, text, lost, unsure }) => (
        <Message
          key={id}
          who={who}
          at={at}
          text={texts.get(id) ?? tc(text)}
          missed={lost || unsure ? agentName(agent, true) : null}
          isUnsure={unsure}
        />
      ))}
    </ul>
  );
});
