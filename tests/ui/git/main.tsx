// The parts of git, each in a state of its own, in the look of the mode: that of the canvas in Lite and
// that of the timeline in Pro. It is not part of the product.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { App } from "../../../ui/App.tsx";
import { announce } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { names, Region } from "../../../ui/base/index.ts";
import { onEvent } from "../../../ui/bridge.ts";
import { BranchList, ChecksField, CommitBox, InitCard, PushLine } from "../../../ui/git/index.ts";
import { LOOK, type Look } from "../../../ui/kit/index.ts";
import { usePro, type Dialog } from "../../../ui/pro/state.ts";
import { startData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startFocus } from "../../../ui/state/focus.ts";
import { startKeys } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import { installGit } from "./host.ts";
import "./page.css";

/** One part of the page (states.ts). */
export interface Piece {
  /** The project, and the name of its folder. */
  id: string;
  part: "commit" | "push" | "init" | "checks" | "branches";
  files: string[];
  title: string;
}
declare global {
  interface Window {
    gitPieces: Piece[];
    gitWidth: number;
    /** The commits a card told of. */
    gitDone: string[];
    /** Takes the parts off the page, and puts them there again. */
    showParts: (isShown: boolean) => void;
    /** The set of a part has these files from now on. */
    putFiles: (id: string, files: string[]) => void;
    /** The window that a part opened over the page. */
    openedDialog: () => Dialog | null;
    /** A second is over, so the next press is no second one of a double click. */
    passTime: () => void;
  }
}

function Part({ piece: { id, part, files, title }, look }: { piece: Piece; look: Look }) {
  if (part === "commit") return <CommitBox {...{ project: id, files, title, look }} />;
  if (part === "push") return <PushLine {...{ project: id, look }} />;
  if (part === "branches") return <BranchList {...{ project: id, look }} />;
  if (part === "checks") return <ChecksField {...{ project: id, look }} />;
  const onDone = (commit: string) => void window.gitDone.push(commit);
  return <InitCard {...{ root: `/work/${id}`, look, onDone }} />;
}

function Page({ look }: { look: Look }) {
  const [isShown, setShown] = useState(true);
  const [pieces, setPieces] = useState(window.gitPieces);
  window.showParts = setShown;
  window.putFiles = (id, files) =>
    setPieces((all) => all.map((piece) => (piece.id === id ? { ...piece, files } : piece)));
  return (
    <Region label="Page" className={names("page-git", LOOK[look])}>
      {isShown &&
        pieces.map((piece) => (
          <section key={piece.id} data-piece={piece.id}>
            <div style={{ width: window.gitWidth }}>
              <Part piece={piece} look={look} />
            </div>
          </section>
        ))}
    </Region>
  );
}
const Canvas = () => <Page look="canvas" />;
const Timeline = () => <Page look="timeline" />;
const Nothing = () => null;

let passed = 0;
const clock = performance.now.bind(performance);
performance.now = () => clock() + passed;
window.passTime = () => void (passed += 1000);
window.openedDialog = () => usePro.getState().dialog;
window.gitDone = [];
installGit();
startLook();
startData();
startTelling(announce);
startKeys();
startFocus();
listen();
const settled = new Promise<void>((resolve) => {
  onEvent((event) => event.type === "agents" && resolve());
});
await Promise.all([loadFonts(), settled]);
createRoot(document.getElementById("root") as HTMLElement).render(
  <App
    screens={{
      ...{ lite: Canvas, canvas: Canvas, pro: Timeline, timeline: Timeline },
      ...{ setup: Nothing, settings: Nothing },
    }}
  />,
);
