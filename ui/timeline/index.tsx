// The timeline of Pro (docs/canvas-timeline.md): the frame of the screen. It shows the view that is
// chosen and nothing else: the day of all projects, the page of a project nobody called yet, a view
// that lies over the tabs, or the part of the tab with the status row below it. Each part reads what
// is drawn from ui/scene/ and what the person chose from state.ts, so no part is handed anything by
// another.
//
// The frame is a column. A view takes the height that is left (`flex: 1; min-height: 0`), a bar its
// own. The time board fills the place the workbench leaves it and measures that place itself.
import { useEffect } from "react";
import { names } from "../base/names.ts";
import { LOOK } from "../kit/look.ts";
import { Toast } from "../kit/Toast.tsx";
import { useNarrowWindow } from "../kit/narrow.ts";
import { useCommand } from "../state/keys.ts";
import { useView } from "../state/view.ts";
import { Apply } from "./apply/Apply.tsx";
import { Ask } from "./ask/Ask.tsx";
import { Before } from "./before/Before.tsx";
import { Bench } from "./bench/Bench.tsx";
import { Status } from "./bench/Status.tsx";
import { Board } from "./board/Board.tsx";
import { Marks } from "./board/Marks.tsx";
import { Zoom } from "./board/Zoom.tsx";
import { useCalled } from "./called.ts";
import { Changes } from "./changes/Changes.tsx";
import { Day } from "./day/Day.tsx";
import { Drift } from "./drift/Drift.tsx";
import { Flow } from "./flow/Flow.tsx";
import { useTimeKeys } from "./keys.ts";
import { Narrow } from "./narrow/Narrow.tsx";
import { Rules } from "./rules/Rules.tsx";
import { Starts } from "./Starts.tsx";
import { useTimeline, type Page } from "./state.ts";
import { StepPage } from "./step/StepPage.tsx";
import { Tabs } from "./Tabs.tsx";
import { toTalk } from "./talk/go.ts";
import { TalkPage } from "./talk/Talk.tsx";
import { Two } from "./two/Two.tsx";
import { Wide } from "./wide/Wide.tsx";
import "./timeline.css";

/** Opens a view about the request a card has just named (ui/cards/use.ts). */
function open(page: Page): void {
  const { request } = useView.getState();
  if (request !== null) useTimeline.getState().set({ page, request });
}

/** Esc closes one thing at a time: a view, then the earlier moment, then the large timeline (SPEC.md 13). */
function back(): void {
  const { page, at, wide, set } = useTimeline.getState();
  if (page !== null) set({ page: null });
  else if (at !== null) set({ at: null, playing: false });
  else if (wide) set({ wide: false });
}
// It is offered from the first moment on, so that whatever opens later hears Esc before it.
const BACK = { keys: "Escape", run: back };
/** From wherever the person is, to the field of the conversation that is followed (docs/inside.md 3). */
const TALK = { keys: "Ctrl L", run: () => toTalk(null, { caret: true }) };

function Shown() {
  const tab = useTimeline((chosen) => chosen.tab);
  const page = useTimeline((chosen) => chosen.page);
  useCommand("view.back", BACK);
  // The menu of the projects opens the day of all projects, and closes it for a project (SPEC.md 8.13).
  const day = page === "day";
  useCommand("day", {
    on: day,
    run: () => useTimeline.getState().set({ page: day ? null : "day" }),
  });
  // A card has the way to a view only while the screen offers it, and none from inside a view.
  useCommand("ask", page === null ? { run: () => open("ask") } : null);
  useCommand("compare", page === null ? { run: () => open("two") } : null);
  useCommand("apply", page === null ? { run: () => open("apply") } : null);
  const wide = useTimeline((chosen) => chosen.wide);
  const narrow = useNarrowWindow();
  const called = useCalled();
  useCommand("talk", called === true ? TALK : null);
  // The conversation is a view of its own in a narrow window only: a wide one has its tab.
  const isTab = page === "talk" && !narrow;
  useEffect(() => {
    if (isTab) useTimeline.getState().set({ page: null });
  }, [isTab]);
  // No view over the tabs hears the keys of the time, and no project that was not called.
  useTimeKeys(page === null && called === true);
  // The day is of all projects, also of those nobody called.
  if (page === "day") return <Day />;
  if (called === null) return null;
  if (!called) return <Before />;
  if (page === "ask") return <Ask />;
  if (page === "two") return <Two />;
  if (page === "step") return <StepPage />;
  if (page === "drift") return <Drift />;
  if (page === "talk" && narrow)
    return (
      <>
        <TalkPage />
        <Tabs below />
      </>
    );
  if (page === "apply")
    return (
      <>
        <Apply />
        {!narrow && <Status />}
      </>
    );
  const time = narrow ? (
    <Narrow />
  ) : wide ? (
    <Wide />
  ) : (
    <Bench zoom={<Zoom />}>
      <Board />
      <Marks />
    </Bench>
  );
  return (
    <>
      {tab === "time" && time}
      {tab === "flow" && <Flow />}
      {tab === "changes" && <Changes />}
      {tab === "rules" && <Rules />}
      {/* A narrow window has the tabs here, and the large timeline a bar of its own. */}
      {narrow ? <Tabs below /> : !(tab === "time" && wide) && <Status />}
    </>
  );
}

export default function Timeline() {
  return (
    <div className={names("tl", LOOK.timeline)}>
      <Shown />
      <Starts />
      <Toast />
    </div>
  );
}
