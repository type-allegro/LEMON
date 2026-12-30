// A command, an edit or a tool of a server that an agent wants to use (docs/desktop.md sections 7.3,
// 7.6, 7.7, 7.9 and 7.13).
import { useMemo, useState, type ReactNode } from "react";
import type { AppRequest, ToolDetail } from "../../../shared/app.ts";
import {
  AGENTS,
  Button,
  Buttons,
  Command,
  Facts,
  Icon,
  Menu,
  SmallDiff,
} from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useView } from "../../state/view.ts";
import { fieldOf, keep } from "./answers.ts";
import { changedLines, type ChangedFile } from "./diff.ts";
import { Files } from "./files.tsx";
import { focusWhenMade } from "./focus.ts";
import { Frame, Sentence, type CardProps, type Size } from "./frame.tsx";
import { Modes } from "./modes.tsx";
import { Reason } from "./reason.tsx";
import { useAnswer, useKept, useStepName, type Answer } from "./use.ts";
import { Quote } from "./words.tsx";

/** More changed lines than this are drawn only when the person asks for them. */
const LINES = 200;
/** A command that names no more files than this has each in a line of its own. */
const FEW = 3;

/** What a tool gets that is neither a command nor an edit. */
function inputOf(input: unknown): string | null {
  if (typeof input === "string") return input || null;
  const text = JSON.stringify(input, null, 2) as string | undefined;
  return text === undefined || text === "{}" || text === "null" ? null : text;
}

/** The request itself: the command, the files, or what the tool gets. */
function Asked({ detail, size }: { detail: ToolDetail; size: Size }) {
  if (detail.command !== null) return <Command text={detail.command} />;
  if (detail.files.length > 0) return <Files files={detail.files} size={size} />;
  const input = inputOf(detail.input);
  return input === null ? null : <Command text={input} sign="" />;
}

/** The lines as far as they are shown, file by file. */
function upTo(files: readonly ChangedFile[], most: number): ChangedFile[] {
  let left = most;
  return files.flatMap((file) => {
    const lines = file.lines.slice(0, left);
    left -= lines.length;
    return lines.length > 0 ? [{ ...file, lines }] : [];
  });
}

/** The changed lines, and the files that change without lines to show. */
function Changed({ detail, lines }: { detail: ToolDetail; lines: ChangedFile[] }) {
  const [isWhole, setWhole] = useState(false);
  const count = lines.reduce((sum, file) => sum + file.lines.length, 0);
  const named = new Set(lines.map(({ path }) => path));
  const [path, ...more] = detail.files.map((file) => file.path).filter((one) => !named.has(one));
  return (
    <>
      {upTo(lines, isWhole ? count : LINES).map((file, i) => (
        <SmallDiff key={i} {...file} file={file.path} />
      ))}
      {!isWhole && count > LINES && (
        <Button size="small" className="asks-more" onClick={() => setWhole(true)}>
          {t("ask.lines.more", { count: count - LINES })}
        </Button>
      )}
      {path !== undefined && (
        <p className="asks-also">
          <Sentence
            said={{
              code: more.length > 0 ? "ask.also.more" : "ask.also.one",
              args: { path, count: more.length },
              text: path,
            }}
          />
        </p>
      )}
    </>
  );
}

function rowsOf(request: AppRequest, detail: ToolDetail, size: Size, hasLines: boolean) {
  const { reason, connects, changes, undo, risk, rule, command, files } = detail;
  const rows: { id: string; name: string; value: ReactNode }[] = [];
  const add = (id: string, name: string, value: ReactNode) => rows.push({ id, name, value });
  const isPro = size === "pro";
  if (isPro && reason) add("reason", t("ask.row.reason"), <Quote>{reason}</Quote>);
  // A risk is one more fact. Only what is dangerous has a sentence: the other rows say the rest.
  const dangers = risk.filter(({ severity }) => severity === "danger");
  if (dangers.length > 0)
    add(
      "risk",
      t("ask.row.risk"),
      dangers.map(({ id, text }) => (
        <div key={id}>
          <Sentence said={text} />
        </div>
      )),
    );
  if (connects) add("connects", t("ask.row.connects"), <Sentence said={connects} />);
  if (command !== null && files.length > 0 && files.length <= FEW && !hasLines)
    add(
      "changes",
      t("ask.row.changes"),
      files.map(({ path }) => (
        <div key={path}>
          <code>{path}</code>
        </div>
      )),
    );
  else if (changes && !hasLines) add("changes", t("ask.row.changes"), <Sentence said={changes} />);
  if (undo) add("undo", t("ask.row.undo"), tc(undo));
  // Only where the person can allow it here could a rule have done so.
  if (isPro && (rule || request.can.includes("allow")))
    add("rule", t("ask.row.rule"), rule ? <Sentence said={rule} /> : t("ask.rule.none"));
  return rows;
}

function Answers({
  request,
  answer,
  isBack,
  onDeny,
}: {
  request: AppRequest;
  answer: Answer;
  /** The field for the reason was closed a moment ago. */
  isBack: boolean;
  onDeny: () => void;
}) {
  const { id, can, offers } = request;
  const { send, press, of, off } = answer;
  const project = useData(
    ({ projects }) => projects.find((one) => one.id === request.project)?.name ?? "",
  );
  const decide = (button: string, decision: "allow" | "terminal") =>
    press(button, () => send("approval.decide", { approval: id, decision }));
  const allow = () => decide("allow", "allow");
  const mayAllow = can.includes("allow");
  const mayDeny = can.includes("deny");
  useCommand("allow", mayAllow ? { keys: "Alt A", off, run: allow } : null);
  useCommand("deny", mayDeny ? { keys: "Alt D", off, run: onDeny } : null);

  return (
    <Buttons label={t("ask.answer")}>
      {mayAllow && (
        <Button kind="answer" size="card" keys="Alt A" {...of("allow")} onClick={allow}>
          {t("ask.allow")}
        </Button>
      )}
      {can.includes("pass") && (
        <Button
          kind="answer"
          size="card"
          {...of("pass")}
          onClick={() => decide("pass", "terminal")}
        >
          {t("ask.cursor")}
        </Button>
      )}
      {can.includes("always") && offers.length > 0 && (
        <Menu
          title={t("ask.always.in", { project })}
          width={268}
          rows={offers.map(({ text, rule }, i) => ({
            id: String(i),
            text: tc(text),
            code: true,
            onChoose: () =>
              press("always", () =>
                send("approval.decide", { approval: id, decision: "allowAlways", rule }),
              ),
          }))}
        >
          <Button size="card" menu {...of("always")}>
            {t("ask.always")}
          </Button>
        </Menu>
      )}
      {mayDeny && (
        <Button
          ref={isBack ? focusWhenMade : undefined}
          size="card"
          keys="Alt D"
          {...of("deny")}
          onClick={onDeny}
        >
          {t("ask.deny")}
        </Button>
      )}
      {can.includes("terminal") && (
        <Button size="card" {...of("terminal")} onClick={() => decide("terminal", "terminal")}>
          {t("ask.there", { agent: AGENTS[request.agent].name })}
        </Button>
      )}
      <Modes request={request} answer={answer} what="allow" size="card" className="asks-mode" />
    </Buttons>
  );
}

export function ToolCard({ request, detail, size, byPerson }: CardProps<ToolDetail>) {
  const { id } = request;
  const answer = useAnswer(id);
  const step = useStepName(request);
  const isDenying = useKept("denying", id) !== "";
  /** Where the last press in this card takes the focus. */
  const [moved, setMoved] = useState<"field" | "button" | null>(null);
  const lines = useMemo(
    () => (size === "pro" && detail.diff ? changedLines(detail.diff, detail.files) : []),
    [size, detail],
  );
  const hasLines = lines.length > 0;
  const rows = rowsOf(request, detail, size, hasLines);
  const passes = request.can.includes("pass");

  const deny = (reason: string) =>
    answer.press("deny", () =>
      answer.send("approval.decide", {
        approval: id,
        decision: "deny",
        ...(reason !== "" && { reason }),
      }),
    );
  return (
    <Frame
      request={request}
      size={size}
      byPerson={byPerson}
      title={tc(request.title)}
      about={step}
      refused={answer.refused}
      hasKeys={size === "pro" && !passes}
      foot={
        isDenying ? (
          <Reason
            request={id}
            isOpened={moved === "field"}
            text={t("ask.deny")}
            hint={t("ask.deny.hint")}
            answer={answer}
            onSend={deny}
            onBack={() => {
              useView.getState().type(fieldOf("denying", id), "");
              setMoved("button");
            }}
          />
        ) : request.can.length > 0 ? (
          <Answers
            request={request}
            answer={answer}
            isBack={moved === "button"}
            onDeny={() => {
              keep("denying", id, "yes");
              setMoved("field");
            }}
          />
        ) : null
      }
    >
      {(detail.command !== null || !hasLines || isDenying) && <Asked detail={detail} size={size} />}
      {!isDenying && (
        <>
          {size === "lite" && detail.reason && (
            <p className="asks-why">
              <Quote>{detail.reason}</Quote>
            </p>
          )}
          {rows.length > 0 && <Facts rows={rows} />}
          {hasLines && <Changed detail={detail} lines={lines} />}
          {passes && (
            <p className="asks-hint">
              <Icon name="info" size={14} />
              {t("ask.cursor.note")}
            </p>
          )}
        </>
      )}
    </Frame>
  );
}
