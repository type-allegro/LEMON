// Applying the work in copies to main, in the place of the board (SPEC.md 7.8, docs/canvas-timeline.md
// section 14): each feature with its files, the lines from them to the block of the result on the line
// of main, the lines of one file, and the request that applies them once.
import { useRef, useState, useSyncExternalStore } from "react";
import { names } from "../../base/names.ts";
import { KitIcon, LOOK } from "../../kit/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useCommand } from "../../state/keys.ts";
import { useCanvas } from "../state.ts";
import { Away } from "./Away.tsx";
import { Code } from "./Code.tsx";
import { Features } from "./Features.tsx";
import { Main } from "./Main.tsx";
import { Placed, useGoesOn } from "./Placed.tsx";
import { After, Request, Rows } from "./Request.tsx";
import { useSize } from "./size.ts";
import { useApplying, useResult, type Result } from "./use.ts";
import { blockWidth, LINK } from "./wires.ts";
import "../../cards/tokens.css";
import "../../cards/cards.css";
import "./apply.css";

/** From this width on the request stands beside the features, and lines join them to main. */
const WIDE = "(width >= 1180px)";
const watchWide = (changed: () => void) => {
  const list = window.matchMedia(WIDE);
  list.addEventListener("change", changed);
  return () => list.removeEventListener("change", changed);
};
const useWide = () => useSyncExternalStore(watchWide, () => window.matchMedia(WIDE).matches);

const leave = () => useCanvas.getState().set({ page: null });
const show = (request: string) => useCanvas.getState().set({ page: { kind: "apply", request } });

function Top({ title }: { title: string }) {
  return (
    <header className="cv-apply-top">
      <button type="button" className="cv-apply-back" onClick={leave}>
        <KitIcon name="chevron-left" />
        {t("apply.page.back")}
      </button>
      <h2>{title}</h2>
    </header>
  );
}

function View({ result, byPerson }: { result: Result; byPerson: boolean }) {
  const view = useApplying(result, { leave, show, later: "apply.page.later.canvas" });
  const { branch, title, groups, chosen, before, isAway } = view;
  const isWide = useWide();
  const left = useRef<HTMLDivElement>(null);
  const width = useSize(left)?.width ?? null;
  const block = isWide && width !== null ? blockWidth(width) : null;
  const to = block === null ? null : view.earlier.length * (block + LINK) + block / 2;

  const [pressed, setPressed] = useState<string | null>(null);
  const code = useRef<HTMLElement>(null);
  const all = groups.flatMap((group) => group.files.map((file) => ({ file, group })));
  const shown =
    all.find(({ file }) => file.path === pressed) ??
    all.find(({ group }) => chosen.groups.includes(group)) ??
    all[0];
  const showFile = (path: string) => {
    setPressed(path);
    // The lines stand far below the cards then.
    if (!isWide) code.current?.scrollIntoView({ block: "start" });
  };

  const right = useRef<HTMLDivElement>(null);
  useGoesOn(right, view.is, byPerson);

  return (
    <>
      <Top
        title={
          before
            ? tc(result.request.title)
            : branch === null
              ? t("apply.page.title.project", { title })
              : t("apply.page.title", { title, branch })
        }
      />
      {isAway && <Away className="cv-apply-away" />}
      <div className={names("cv-apply-view", isAway && "cv-apply-still")}>
        <div ref={left} className="cv-apply-left">
          <Features
            view={view}
            width={width}
            to={to}
            file={shown?.file.path ?? null}
            onFile={showFile}
          />
          <Main view={view} width={width} block={block} />
          {shown && (
            <Code
              key={shown.file.path}
              ref={code}
              view={view}
              file={shown.file}
              feature={shown.group.name}
            />
          )}
        </div>
        <div ref={right} className="cv-apply-right">
          <div className={names("cd", LOOK.canvas)}>
            {result.isOpen ? (
              <Request view={view} byPerson={byPerson} />
            ) : (
              <After view={view} isChecking={result.isChecking} />
            )}
          </div>
          <Rows rows={view.rows} />
        </div>
      </div>
    </>
  );
}

export function Apply() {
  useLanguage();
  const page = useCanvas((chosen) => chosen.page?.request ?? null);
  // The page of another result is another view: what was chosen for the one does not count for it.
  const [first] = useState(page);
  const result = useResult(page);
  useCommand("page.back", { keys: "Escape", run: leave });
  return (
    <section
      className="cv-apply"
      data-region=""
      tabIndex={-1}
      aria-label={t("apply.page.features")}
    >
      {result ? (
        <Placed look="canvas" request={result.request.id}>
          <View key={page} result={result} byPerson={page !== first} />
        </Placed>
      ) : (
        <Top title={result === null ? t("apply.gone") : ""} />
      )}
    </section>
  );
}
