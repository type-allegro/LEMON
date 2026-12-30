// The card of a request whose paired computer is away (docs/canvas-timeline.md section 15.1). It keeps
// its place and what was asked, without colour and without a button, and says since when nothing was
// read. It is its own card again as soon as the computer is there: nobody has to press for it.
import type { AppRequest } from "../../shared/app.ts";
import { Quote, Told } from "../common/asks/words.tsx";
import type { Place } from "../state/far.ts";
import { whereText } from "../where/index.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { useTitle } from "./parts.tsx";
import { Asked } from "./tool.tsx";

/** What was asked, as far as the title does not say it. */
function About({ detail, title: { args } }: AppRequest) {
  switch (detail.kind) {
    case "tool":
      return (
        <>
          {detail.reason && (
            <p>
              <Quote>{detail.reason}</Quote>
            </p>
          )}
          <Asked detail={detail} isWhole={false} isStill />
        </>
      );
    case "question":
      return detail.questions.map(({ text, options }, i) => (
        <div key={i} className="cd-listed">
          {detail.questions.length > 1 && (
            <b>
              <Told>{text}</Told>
            </b>
          )}
          {options.map(({ label }) => (
            <span key={label}>
              <Told>{label}</Told>
            </span>
          ))}
        </div>
      ));
    case "apply":
      return typeof args.title === "string" ? <p className="cd-given">{args.title}</p> : null;
    default:
      return null;
  }
}

export function AwayCard({
  request,
  place,
  ...common
}: Omit<CardProps, "detail"> & { place: Place }) {
  const title = useTitle(request);
  return (
    <Frame {...common} request={request} title={title} isMain={false} refused={null} answers={null}>
      <About {...request} />
      <p className="cd-away">{whereText(place)}</p>
    </Frame>
  );
}
