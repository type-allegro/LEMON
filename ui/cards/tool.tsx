// A command, an edit or a tool of a server that an agent wants to use, and a command that cannot be
// undone (docs/desktop.md sections 7.3, 7.6, 7.7, 7.9 and 7.13; SPEC.md chapter 9).
import { useId, useState, type ReactNode } from "react";
import type { Offer, ToolDetail } from "../../shared/app.ts";
import type { RuleRequest } from "../../shared/session.ts";
import { AGENTS, Button, CopyButton, Cut, Icon } from "../base/index.ts";
import { fieldOf, keep } from "../common/asks/answers.ts";
import { focusWhenMade } from "../common/asks/focus.ts";
import { Sentence } from "../common/asks/frame.tsx";
import { Modes } from "../common/asks/modes.tsx";
import { useKept, useScrolls } from "../common/asks/use.ts";
import { Quote } from "../common/asks/words.tsx";
import { t, tc } from "../l10n/index.ts";
import { useCommand } from "../state/keys.ts";
import type { Place } from "../state/far.ts";
import { useView } from "../state/view.ts";
import { useFrom } from "../where/index.ts";
import { Changed } from "./changed.tsx";
import { Frame, type CardProps } from "./frame.tsx";
import { Files, Known, Link, Scope, Source, useTitle, type Fact } from "./parts.tsx";
import { useAnswerKey, useBehind, useBrief, usePlace, useReply } from "./use.ts";
import { Send, Words } from "./words.tsx";

/** A command that names no more files than this has each of them named. */
const FEW = 3;

/** What a tool gets that is neither a command nor an edit. */
function inputOf(input: unknown): string | null {
  if (typeof input === "string") return input || null;
  const text = JSON.stringify(input, null, 2) as string | undefined;
  return text === undefined || text === "{}" || text === "null" ? null : text;
}

/**
 * The command, whole and with every line break. The button that copies it comes with the pointer.
 * `isStill`: the card has no button, because its computer is away.
 */
export function Command({ text, isStill = false }: { text: string; isStill?: boolean }) {
  const box = useScrolls<HTMLElement>();
  return (
    <div className="cd-command">
      <code ref={box}>{text}</code>
      {!isStill && <CopyButton text={text} />}
    </div>
  );
}

/** The request itself: the command, the files with their lines, or what the tool gets. */
export function Asked({
  detail,
  isWhole,
  isStill = false,
}: {
  detail: ToolDetail;
  isWhole: boolean;
  isStill?: boolean;
}) {
  if (detail.command !== null) return <Command text={detail.command} isStill={isStill} />;
  if (detail.files.length > 0)
    return isWhole ? <Changed detail={detail} /> : <Files files={detail.files} />;
  const input = inputOf(detail.input);
  return input === null ? null : <Command text={input} isStill={isStill} />;
}

/** What a command changes, as far as the host can tell: its name and what stands there. */
function changesOf({
  command,
  files,
  changes,
}: ToolDetail): [name: string, value: ReactNode] | null {
  if (command !== null && files.length > 0 && files.length <= FEW)
    return [t("card.row.files"), files.map(({ path }) => path).join(", ")];
  return changes ? [t("card.row.changes"), <Sentence key="changes" said={changes} />] : null;
}

/**
 * All that is known of a request, name by name: for a card with room, and for the view of the request
 * (SPEC.md 8.4). `behind` are the steps that wait for the answer.
 */
export function factsOf(detail: ToolDetail, behind: readonly string[]): Fact[] {
  const { reason, connects, undo, rule } = detail;
  const changes = changesOf(detail);
  const facts: (Fact | false | null)[] = [
    reason !== null && {
      id: "reason",
      name: t("ask.row.reason"),
      value: (
        <>
          <Quote>{reason}</Quote> <Source of="says" />
        </>
      ),
    },
    connects && {
      id: "connects",
      name: t("card.row.connects"),
      value: <Sentence said={connects} />,
    },
    changes && { id: "changes", name: changes[0], value: changes[1] },
    undo && { id: "undo", name: t("card.row.undo"), value: tc(undo) },
    rule && { id: "rule", name: t("ask.row.rule"), value: <Sentence said={rule} /> },
    behind.length > 0 && {
      id: "behind",
      name: t("card.row.waiting"),
      value: behind.join(", "),
    },
  ];
  return facts.filter((fact) => fact !== null && fact !== false);
}

/** What the person chose of `Always`: the place of the rule among the offers, and where it counts. */
export interface RuleChoice {
  place: number;
  everywhere: boolean;
}
/** What it opens with: the narrowest rule, in this project alone. */
export const NARROWEST: RuleChoice = { place: 0, everywhere: false };

/** The rule as the host offered it, with the scope and nothing else changed. */
export function ruleOf(
  offers: readonly Offer[],
  { place, everywhere }: RuleChoice,
): RuleRequest | undefined {
  const rule = offers[place]?.rule;
  return rule && everywhere ? { ...rule, everywhere } : rule;
}

/** What `Always` asks: where the rule counts, then what it covers. */
export function Ruling({
  offers,
  chosen,
  project,
  where = null,
  onChoose,
  onBack,
}: {
  offers: readonly Offer[];
  chosen: RuleChoice;
  project: string;
  /** The paired computer whose host keeps the rule. */
  where?: Place | null;
  onChoose: (choice: RuleChoice) => void;
  onBack: () => void;
}) {
  const { place, everywhere } = chosen;
  const group = useId();
  const computer = where?.name;
  const everyProject = computer
    ? t("far.always.everywhere", { computer })
    : t("card.always.text.everywhere");
  useCommand("card.back", { keys: "Escape", run: onBack });
  return (
    <>
      <Scope
        everywhere={everywhere}
        onChoose={(everywhere) => onChoose({ ...chosen, everywhere })}
      />
      <p id={group}>{everywhere ? everyProject : t("card.always.text", { project })}</p>
      <div className="cd-rules" role="radiogroup" aria-labelledby={group}>
        {offers.map(({ text }, i) => (
          // A rule that is cut says the whole of it wherever the pointer or the keys are on its line.
          <label key={i} className="cd-rule" data-tip-cut="">
            <span className="cd-mark">
              <input
                type="radio"
                name={group}
                checked={i === place}
                onChange={() => onChoose({ ...chosen, place: i })}
              />
              <Icon name="check" size={10} weight={3.4} />
            </span>
            <Cut>
              <code>{tc(text)}</code>
            </Cut>
          </label>
        ))}
      </div>
      <p className="cd-small">
        {computer ? t("far.always.where", { computer }) : t("card.always.where")}
      </p>
    </>
  );
}

export function ToolCard({ request, detail, number, byPerson }: CardProps<ToolDetail>) {
  const { id, can, offers } = request;
  const { look, wide, shape, tight, isFirst } = usePlace();
  const reply = useReply(id);
  const { send, press, of, off } = reply;
  const title = useTitle(request);
  const behind = useBehind(request);
  const words = useKept("reason", id);
  const isDenying = useKept("denying", id) !== "";
  /** What is chosen while the person looks at what `Always` asks. */
  const [rule, setRule] = useState<RuleChoice | null>(null);
  const [isListed, setListed] = useState(false);
  /** Where the last press in this card takes the focus. */
  const [moved, setMoved] = useState<"field" | "deny" | "always" | null>(null);
  const { whole: project, place: where } = useFrom(request);

  const dangers = detail.risk.filter(({ severity }) => severity === "danger");
  const isDanger = dangers.length > 0;
  const mayBeBrief = useBrief(request);
  const brief = isDanger ? null : mayBeBrief;
  const mayAllow = can.includes("allow");
  const mayDeny = can.includes("deny");
  const isMain = !isDenying && rule === null;

  const decide = (button: string, decision: "allow" | "terminal") =>
    press(button, () => send("approval.decide", { approval: id, decision }));
  const allow = () => decide("allow", "allow");
  const deny = (reason: string) =>
    press("deny", () =>
      send("approval.decide", {
        approval: id,
        decision: "deny",
        ...(reason !== "" && { reason }),
      }),
    );
  const openReason = () => {
    keep("denying", id, "yes");
    setMoved("field");
  };
  const denyIt = isDanger ? () => deny("") : openReason;
  // Nobody allows with a key what cannot be undone.
  useAnswerKey(
    "allow",
    mayAllow && isMain && !isDanger ? { keys: "Alt A", off, run: allow } : null,
  );
  useAnswerKey("deny", mayDeny && isMain ? { keys: "Alt D", off, run: denyIt } : null);

  const common = { request, number, byPerson, refused: reply.refused };
  if (isDenying) {
    const sendWords = () => !off && deny(words.trim());
    const back = () => {
      useView.getState().type(fieldOf("denying", id), "");
      setMoved("deny");
    };
    return (
      <Frame
        {...common}
        isMain={false}
        isDanger={isDanger}
        title={t("card.deny.title")}
        answers={
          <Send reply={reply} name="deny" onSend={sendWords} onBack={back}>
            {words.trim() === "" ? t("ask.deny") : t("card.deny.with")}
          </Send>
        }
      >
        <p>{t("card.deny.text")}</p>
        <Words
          words={words}
          onType={(next) => keep("reason", id, next)}
          label={t("card.deny.label")}
          hint={t("ask.deny.hint")}
          isOpened={moved === "field"}
          onSend={sendWords}
          onBack={back}
        />
      </Frame>
    );
  }
  if (rule !== null) {
    const asked = ruleOf(offers, rule);
    const back = () => {
      setRule(null);
      setMoved("always");
    };
    const always = () =>
      asked &&
      press("always", () =>
        send("approval.decide", { approval: id, decision: "allowAlways", rule: asked }),
      );
    return (
      <Frame
        {...common}
        isMain={false}
        title={t("card.always.title")}
        answers={
          <>
            <Button kind="answer" {...of("always")} onClick={always}>
              {t("card.always")}
            </Button>
            <Button ref={focusWhenMade} off={of("always").busy} onClick={back}>
              {t("card.back")}
            </Button>
          </>
        }
      >
        <Ruling {...{ offers, project, where }} chosen={rule} onChoose={setRule} onBack={back} />
      </Frame>
    );
  }

  const allowing = mayAllow && (
    <Button
      key="allow"
      kind={isDanger ? "plain" : "answer"}
      keys={isFirst && !isDanger ? "Alt A" : undefined}
      {...of("allow")}
      onClick={allow}
    >
      {t("ask.allow")}
    </Button>
  );
  const passing = can.includes("pass") && (
    <Button
      key="pass"
      kind={isDanger ? "plain" : "answer"}
      {...of("pass")}
      onClick={() => decide("pass", "terminal")}
    >
      {t("ask.cursor")}
    </Button>
  );
  const denying = mayDeny && (
    <Button
      key="deny"
      ref={moved === "deny" && !isDanger ? focusWhenMade : undefined}
      kind={isDanger ? "main" : "plain"}
      keys={isFirst ? "Alt D" : undefined}
      {...of("deny")}
      onClick={denyIt}
    >
      {t("ask.deny")}
    </Button>
  );
  const ruling = can.includes("always") && offers.length > 0 && !isDanger && (
    <Button
      key="always"
      ref={moved === "always" ? focusWhenMade : undefined}
      {...of("always")}
      onClick={() => setRule(NARROWEST)}
    >
      {t("ask.always")}
    </Button>
  );
  const hasList = isDanger && detail.command !== null && detail.files.length > 0;
  const links = [
    hasList && (
      <Link key="list" open={isListed} onPress={() => setListed(!isListed)}>
        {t(isListed ? "card.list.hide" : "card.list.show")}
      </Link>
    ),
    isDanger && mayDeny && (
      <Link
        key="reason"
        {...of("deny")}
        // The way back does not end on a button that denies at once.
        isFocused={moved === "deny"}
        onPress={openReason}
      >
        {t("card.deny.title")}
      </Link>
    ),
    can.includes("terminal") && (
      <Link key="there" {...of("terminal")} onPress={() => decide("terminal", "terminal")}>
        {t("ask.there", { agent: AGENTS[request.agent].name })}
      </Link>
    ),
  ].filter(Boolean);
  const changes = changesOf(detail);
  const asked = <Asked detail={detail} isWhole={wide || look === "timeline"} />;
  const listed = isListed && <Files files={detail.files} />;
  const warned = dangers.map(({ id: risk, text }) => (
    <p key={risk}>
      <Sentence said={text} />
    </p>
  ));
  // Where there is little height, what cannot be undone stands beside the command.
  const isBeside = isDanger && detail.command !== null && (tight !== null || shape === "bare");

  return (
    <Frame
      {...common}
      title={title}
      isDanger={isDanger}
      hasKeys={wide || isDanger}
      brief={brief}
      answers={
        can.length > 0 && (
          <>
            {isDanger ? [denying, allowing, passing] : [allowing, passing, ruling, denying]}
            <Modes request={request} answer={reply} what="allow" className="cd-mode" />
          </>
        )
      }
      links={links.length > 0 && links}
    >
      {!wide && !brief && detail.reason && (
        <p>
          <Quote>{detail.reason}</Quote>
        </p>
      )}
      {isBeside ? (
        <>
          <div className="cd-beside">
            {asked}
            <div>{warned}</div>
          </div>
          {listed}
        </>
      ) : (
        <>
          {asked}
          {listed}
          {warned}
        </>
      )}
      {wide ? (
        <Known rows={factsOf(detail, behind)} />
      ) : (
        look === "canvas" &&
        changes &&
        !isListed && (
          <p className="cd-small">
            {changes[0]} {changes[1]}
          </p>
        )
      )}
      {!brief && can.includes("pass") && <p className="cd-small">{t("ask.cursor.note")}</p>}
    </Frame>
  );
}
