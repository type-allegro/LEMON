// What stands right below the line of the narrow timeline: the requests of this project, the change of
// its plan while it is news, a conversation that ended with a step open, and the oldest request of each
// other project. At an earlier moment it is what the workbench shows then, and nothing can be answered.
import { memo, useMemo } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { Elsewhere, useGroup } from "../../cards/elsewhere.tsx";
import { Cards } from "../../cards/index.tsx";
import { aloneOf } from "../../cards/order.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { whereIs } from "../../state/keyed.ts";
import { useView } from "../../state/view.ts";
import { useConnected } from "../../where/index.ts";
import { useWhole, WorkProvider } from "../bench/data.ts";
import { Rewound } from "../bench/Rewound.tsx";
import {
  ChangeCard,
  EndedCard,
  Fixes,
  OtherLine,
  useNews,
  useRequests,
  useStood,
  Went,
} from "../bench/Turn.tsx";

/** The time goes on beside it: it is drawn again only for what it says itself. */
export const Strip = memo(function Strip({ at, isEmpty }: { at: number | null; isEmpty: boolean }) {
  useLanguage();
  return at === null ? <Now isEmpty={isEmpty} /> : <Then at={at} />;
});

function Now({ isEmpty }: { isEmpty: boolean }) {
  const { mine, others } = useRequests();
  const changed = useNews();
  const { ended, rest } = useStood();
  return (
    <>
      {isEmpty && <p className="tl-n-empty">{t("timeline.empty")}</p>}
      <Went />
      {mine.length > 0 && <Cards requests={mine} look="timeline" shape="low" />}
      {changed && <ChangeCard changed={changed} />}
      {ended && <EndedCard call={ended.call} />}
      {rest.length > 0 && <Fixes stopped={rest} />}
      <Others requests={others} />
    </>
  );
}

/** The height for which the list of what would be lost has five lines, as in the reference. */
const HEIGHT = 349;

function Then({ at }: { at: number }) {
  const work = useWhole();
  return (
    <WorkProvider value={work}>
      <aside className="tl-n-then">
        <Rewound at={at} height={HEIGHT} />
      </aside>
    </WorkProvider>
  );
}

/** The oldest of each project. One of a computer that is away stands only where no other waits. */
function Others({ requests }: { requests: readonly AppRequest[] }) {
  const connected = useConnected(requests);
  const open = useView((view) => (whereIs(view.request) ? view.request : null));
  const oldest = useMemo(() => {
    const projects = [...new Set(requests.map(({ project }) => project))];
    const of = (list: readonly AppRequest[], project: string) =>
      list.filter((request) => request.project === project).sort((a, b) => a.at - b.at);
    return projects.flatMap((project) => {
      const one = aloneOf(of(requests, project), of(connected, project), open);
      return one ? [one] : [];
    });
  }, [requests, connected, open]);
  return oldest.map((request) => <Other key={request.project} request={request} />);
}

function Other({ request }: { request: AppRequest }) {
  const only = useMemo(() => [request], [request]);
  const { from, why } = useGroup(only);
  const label = from.isThere ? from.name : t("card.from", { project: from.name });
  return (
    <section className="tl-n-other" aria-label={label}>
      <h4>{from.isThere ? <Cut className="cd-from">{label}</Cut> : label}</h4>
      {why !== null && <p className="tl-pn">{why}</p>}
      <Elsewhere key={request.id} request={request} look="timeline" shape="low">
        {(line) => <OtherLine {...{ request, line }} />}
      </Elsewhere>
    </section>
  );
}
