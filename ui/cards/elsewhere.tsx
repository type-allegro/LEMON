// The line of a request that is not of the project on screen (docs/canvas-timeline.md section 15.1). A
// press goes to its project, where its plan is. A project that only a paired computer has is not there
// to go to: the card of the request opens in the place of its line, and is answered there.
import { useMemo, useState, type ReactNode, type Ref } from "react";
import type { AppRequest } from "../../shared/app.ts";
import { focusWhenMade } from "../common/asks/focus.ts";
import type { Look } from "../kit/look.ts";
import { useView } from "../state/view.ts";
import { isAway, useFrom, whereText, type From } from "../where/index.ts";
import { Cards } from "./index.tsx";
import type { Shape } from "./use.ts";

/** For the button of the line. */
export interface Pressed {
  /** Null while the computer of the request is away: nothing of it can be pressed. */
  press: (() => void) | null;
  /** The focus comes back to the line when its card is closed. */
  ref: Ref<HTMLButtonElement> | undefined;
  /** The card of the request is open beside the line (`isBeside`). */
  isOpen: boolean;
}

export interface ElsewhereProps {
  request: AppRequest;
  look: Look;
  shape?: Shape;
  /** The line stays while the card is open, and a press on it closes the card. */
  isBeside?: boolean;
  /** The line, as its screen draws it. */
  children: (line: Pressed) => ReactNode;
}

const close = () => useView.getState().openRequest(null);

export function Elsewhere({ request, look, shape, isBeside = false, children }: ElsewhereProps) {
  const { id, project } = request;
  const { isThere, place } = useFrom(request);
  const isOpen = useView((view) => view.request === id) && isThere;
  const requests = useMemo(() => [request], [request]);
  /** What the person pressed last here, so that the focus goes with it. */
  const [pressed, setPressed] = useState<"line" | "card" | null>(null);
  const fold = () => {
    setPressed("card");
    close();
  };
  const press = () => {
    const view = useView.getState();
    if (!isThere) return view.showProject(project, id);
    setPressed("line");
    view.openRequest(id);
  };
  const line = () =>
    children({
      press: isOpen ? close : isAway(place) ? null : press,
      ref: pressed === "card" && !isOpen ? focusWhenMade : undefined,
      isOpen,
    });
  if (!isOpen) return line();
  return (
    <>
      {isBeside && line()}
      <Cards {...{ requests, look, shape }} byPerson={pressed === "line"} onFold={fold} />
    </>
  );
}

/** The lines of one project: whose they are, and why none of them can be pressed. */
export function useGroup(requests: readonly AppRequest[]): { from: From; why: string | null } {
  const from = useFrom(requests[0] ?? { id: "", project: "" });
  const { isThere, place } = from;
  // An open card says it itself, and of a project here each line has the label of its computer.
  const isOpen = useView((view) => requests.some(({ id }) => id === view.request));
  return { from, why: isThere && place && isAway(place) && !isOpen ? whereText(place) : null };
}
