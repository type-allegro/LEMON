// What the person typed and chose for a request, and what of it goes to the host. It lives in the
// store of what was typed, by the ID of the request: a newer request, another mode or a closed panel
// takes nothing of it away (docs/desktop.md section 10.4). It goes with its request.
import type { AppRequest, QuestionDetail } from "../../../shared/app.ts";
import type { Params } from "../../../shared/host.ts";
import { forgetDecisions } from "../../state/decide.ts";
import { useView } from "../../state/view.ts";

const KINDS = [
  /** The reason of a denial, or what should change in a plan. */
  "reason",
  /** The field for the reason is open. */
  "denying",
  /** The question on the card, by its place and its words. */
  "place",
  /** The choices of a question, as a list of their places. */
  "chosen",
  /** The answer to a question in the person's own words. */
  "words",
  /** A result the person looks at later. */
  "later",
] as const;
type Kind = (typeof KINDS)[number];

/**
 * The name of a field in the store. What was given to a question has the words of the question in it:
 * its place on the card changes when another one is answered in the terminal (section 7.4).
 */
export const fieldOf = (kind: Kind, request: string, question?: Pick<Question, "text">): string =>
  question === undefined ? `${kind}:${request}` : `${kind}:${request}\n${question.text}`;

/** Keeps a text. The request it belongs to stays open, whatever comes. */
export function keep(
  kind: Kind,
  request: string,
  text: string,
  question?: Pick<Question, "text">,
): void {
  const view = useView.getState();
  view.type(fieldOf(kind, request, question), text);
  if (view.request !== request) view.openRequest(request);
}

/** The requests that were there last. */
let known: readonly string[] = [];

/** Forgets what belongs to a request that is not there any more. */
export function forgetGone(there: readonly string[]): void {
  const gone = known.filter((id) => !there.includes(id));
  known = [...there];
  if (gone.length > 0) forgetDecisions(gone, there);
  const { typed } = useView.getState();
  const kept = Object.entries(typed).filter(([field]) => {
    const kind = KINDS.find((one) => field.startsWith(`${one}:`));
    if (kind === undefined) return true;
    const rest = field.slice(kind.length + 1);
    return there.some((id) => rest === id || rest.startsWith(`${id}\n`));
  });
  if (kept.length < Object.keys(typed).length)
    useView.setState({ typed: Object.fromEntries(kept) });
}

// ---- questions ------------------------------------------------------------------------------

export type Question = QuestionDetail["questions"][number];

export interface Given {
  /** The places of the choices, in their order. */
  chosen: number[];
  words: string;
  /** What is sent: a label or the words, for several choices a list of both; null for nothing yet. */
  value: string | string[] | null;
}

/** What the store has for a question. `chosen` and `words` as they are kept there. */
export function readGiven(question: Question, chosen: string, words: string): Given {
  const places = chosen === "" ? [] : (JSON.parse(chosen) as number[]);
  const labels = places.flatMap((place) => question.options[place]?.label ?? []);
  const own = words.trim();
  if (!question.several) return { chosen: places, words, value: labels[0] ?? (own || null) };
  const all = own === "" ? labels : [...labels, own];
  return { chosen: places, words, value: all.length > 0 ? all : null };
}

export function givenTo(request: string, question: Question): Given {
  const { typed } = useView.getState();
  const read = (kind: Kind) => typed[fieldOf(kind, request, question)] ?? "";
  return readGiven(question, read("chosen"), read("words"));
}

/** A press on a choice. One of several is taken back by a second press. */
export function keepChoice(request: string, question: Question, place: number): void {
  const { chosen } = givenTo(request, question);
  const next = !question.several
    ? [place]
    : chosen.includes(place)
      ? chosen.filter((one) => one !== place)
      : [...chosen, place].sort((a, b) => a - b);
  keep("chosen", request, next.length > 0 ? JSON.stringify(next) : "", question);
}

/** Words in the place of a choice, or beside several. A choice leaves them in their field. */
export function keepWords(request: string, question: Question, words: string): void {
  if (!question.several) keep("chosen", request, "", question);
  keep("words", request, words, question);
}

/** Keeps which question is on the card. */
export function keepPlace(request: string, { questions }: QuestionDetail, place: number): void {
  keep("place", request, JSON.stringify([place, questions[place]?.text ?? ""]));
}

/**
 * The place of the question on the card, `kept` as it is in the store. It stays when one before it
 * is answered elsewhere, and when it is answered itself, the one after it comes.
 */
export function placeIn({ questions }: QuestionDetail, kept: string): number {
  if (kept === "") return 0;
  const [place, words] = JSON.parse(kept) as [number, string];
  if (questions[place]?.text === words) return place;
  const now = questions.findIndex(({ text }) => text === words);
  return now >= 0 ? now : Math.max(0, Math.min(place, questions.length - 1));
}

/** The first question without an answer, -1 when each has one. */
export const firstOpen = (request: string, { questions }: QuestionDetail): number =>
  questions.findIndex((question) => givenTo(request, question).value === null);

type Sent<M extends "approval.decide" | "question.answer"> = {
  method: M;
  params: M extends "approval.decide"
    ? Omit<Params<"approval.decide">, "change">
    : Omit<Params<"question.answer">, "change">;
};

/** The answers as the host takes them, all together; null while one is missing (section 7.4). */
export function answerOf(
  request: AppRequest,
  detail: QuestionDetail,
): Sent<"approval.decide"> | Sent<"question.answer"> | null {
  if (firstOpen(request.id, detail) >= 0) return null;
  const given = detail.questions.map((question) => givenTo(request.id, question));
  if (request.via !== "question") {
    const answers = Object.fromEntries(
      detail.questions.map(({ text }, part) => [text, given[part]?.value ?? ""]),
    );
    return {
      method: "approval.decide",
      params: { approval: request.id, decision: "allow", answers },
    };
  }
  // Codex takes the answers to the questions of one call in one message, each as a text.
  if (detail.questions.length > 1) {
    const answers = Object.fromEntries(
      detail.questions.map(({ text }, part) => [
        text,
        [given[part]?.value ?? ""].flat().join(", "),
      ]),
    );
    return { method: "question.answer", params: { question: request.id, answers } };
  }
  // A question of LEMON's own tools stands alone and has one answer, as one that is left of several.
  const [place] = given[0]?.chosen ?? [];
  return {
    method: "question.answer",
    params: {
      question: request.id,
      ...(place === undefined ? { answer: given[0]?.words.trim() ?? "" } : { option: place }),
    },
  };
}
