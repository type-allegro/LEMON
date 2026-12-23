// @vitest-environment jsdom
// Notes on timeline rows and session rows (docs/extension.md sections 4.11, 4.13 and 6.3), in
// English and Korean.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { JournalEvent } from "../../src/shared/journal";
import { windowFixture } from "./fixture";
import { eventSummary } from "./presentation";
import { mountSession } from "./testHarness";

const DELIVERED = "Delivered at the agent's next tool call";
const DELIVERED_KO = "에이전트의 다음 도구 호출 때 전달됨";

/** The live window whose session is an observed Codex session with a message LEMON delivered. */
function delivered(code: string | null) {
  const state = windowFixture();
  const selected = state.selected!;
  selected.session = { ...selected.session, actor: "codex", tool: "codex", control: "observed" };
  const prompt: JournalEvent = {
    ...selected.events[0]!,
    id: 30,
    seq: 30,
    episode: 15,
    actor: "codex",
    at: selected.session.started + 300_000,
    detail: { kind: "prompt", text: "Use tabs.", via: "lemon" },
    summary: "Prompt: Use tabs.",
    summaryCode: code ? { code, args: { text: "Use tabs." }, text: "Prompt: Use tabs." } : null,
  };
  selected.events = [...selected.events, prompt];
  selected.episodes = [
    ...selected.episodes,
    {
      ...selected.episodes[0]!,
      id: 15,
      number: 15,
      title: "Use tabs.",
      instruction: 30,
      via: "lemon",
      started: prompt.at,
    },
  ];
  return state;
}

describe("section 4.13: a message delivered at the agent's next tool call", () => {
  it("says so under the message in the timeline, in English and Korean", () => {
    const view = mountSession(delivered("summary.prompt.delivered"));
    const notes = view.container.querySelectorAll('.session-timeline [data-note="delivered"]');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toBe(DELIVERED);
    // It sits in the episode the message started, under the message.
    const episode = notes[0]!.closest(".session-episode") as HTMLElement;
    expect(episode.querySelector(".session-instruction")?.textContent).toBe("Use tabs.");
    view.language("ko");
    expect(screen.getByText(DELIVERED_KO)).toBeTruthy();
  });

  it("says so on the event's row when every event is listed", () => {
    const view = mountSession(delivered("summary.prompt.delivered"));
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const row = view.container.querySelector('[data-event-id="30"]') as HTMLElement;
    expect(row.textContent).toContain("Prompt: Use tabs.");
    expect(row.querySelector('[data-note="delivered"]')?.textContent).toBe(DELIVERED);
    view.language("ko");
    expect(row.textContent).toContain("프롬프트: Use tabs.");
    expect(row.querySelector('[data-note="delivered"]')?.textContent).toBe(DELIVERED_KO);
  });

  it("says nothing for a message that LEMON sent another way", () => {
    const view = mountSession(delivered(null));
    expect(view.container.querySelector('[data-note="delivered"]')).toBeNull();
    expect(screen.queryByText(DELIVERED)).toBeNull();
  });
});

describe("section 7.1: a message its agent did not get", () => {
  const again = () => screen.queryByRole("button", { name: "Send again" });
  const note = (view: ReturnType<typeof mountSession>, name = "not-delivered") =>
    view.container.querySelector(`.session-timeline [data-note="${name}"]`);

  it("says so where the message stands and sends the same words again, once", () => {
    const view = mountSession(delivered("summary.prompt.notDelivered"));
    expect(note(view)?.textContent).toBe("Codex did not get this message · Send again");
    expect(note(view)!.closest(".session-episode")?.textContent).toContain("Use tabs.");
    fireEvent.click(again()!);
    expect(view.posted.filter((message) => message.type === "send")).toEqual([
      { type: "send", host: "local", session: 1, text: "Use tabs." },
    ]);
    expect(again()).toBeNull();
    expect(note(view)?.textContent).toBe("Codex did not get this message · Sent again");
    view.language("ko");
    expect(note(view)?.textContent).toBe("Codex가 이 메시지를 받지 못했습니다 · 다시 보냈습니다");
    // Another session was looked at in between: the note still says it.
    view.unmount();
    const anew = mountSession(delivered("summary.prompt.notDelivered"));
    expect(again()).toBeNull();
    expect(note(anew)?.textContent).toBe("Codex did not get this message · Sent again");
  });

  it("takes the words to a new session when the session has ended", () => {
    const state = delivered("summary.prompt.notDelivered");
    const { session, events, episodes } = state.selected!;
    state.selected!.session = { ...session, state: "ended" };
    state.selected!.events = events.map((e) => (e.id === 30 ? { ...e, id: 31 } : e));
    state.selected!.episodes = episodes.map((e) =>
      e.instruction === 30 ? { ...e, instruction: 31 } : e,
    );
    const view = mountSession(state);
    view.language("ko");
    expect(note(view)?.textContent).toBe(
      "Codex가 이 메시지를 받지 못했습니다 · 새 세션으로 보내기",
    );
    view.language("en");
    fireEvent.click(screen.getByRole("button", { name: "Send to a new session" }));
    expect(view.posted.filter(({ type }) => type === "start" || type === "send")).toEqual([
      expect.objectContaining({
        type: "start",
        host: "local",
        workspace: session.workspace,
        tool: "codex",
        mode: "direct",
        prompt: "Use tabs.",
      }),
    ]);
    expect(note(view)?.textContent).toBe("Codex did not get this message · Sent to a new session");
  });

  it("offers no second way to send words the composer or the queue holds", () => {
    const failed = (id: number) => {
      const state = delivered("summary.prompt.notDelivered");
      const selected = state.selected!;
      selected.events = selected.events.map((e) => (e.id === 30 ? { ...e, id } : e));
      selected.episodes = selected.episodes.map((e) =>
        e.instruction === 30 ? { ...e, instruction: id } : e,
      );
      return state;
    };
    const item = { id: "r-1", host: "local", session: 1, text: "Use tabs.", at: 1 };
    const reason = "Codex did not take the message: busy";

    // The words are back in the composer with the reason. Deleted there, the timeline has them.
    const back = failed(32);
    back.composer.outbox = [{ ...item, state: "returned", reason }];
    const composer = mountSession(back);
    const field = composer.container.querySelector<HTMLTextAreaElement>('[data-draft="local:1"]')!;
    expect(field.value).toBe("Use tabs.");
    expect(note(composer)?.textContent).toBe("Codex did not get this message");
    fireEvent.change(field, { target: { value: "" } });
    expect(note(composer)?.textContent).toBe("Codex did not get this message · Send again");
    composer.unmount();

    // The queue holds the message its host refused, with Try again.
    const stuck = failed(33);
    stuck.composer.outbox = [{ ...item, state: "waiting", reason }];
    const queue = mountSession(stuck);
    expect(note(queue)?.textContent).toBe("Codex did not get this message");
    queue.unmount();
    // Another message that only waits for the turn's end says nothing of this one.
    stuck.composer.outbox = [{ ...item, text: "And the docs", state: "waiting", reason: null }];
    const next = mountSession(stuck);
    expect(note(next)?.textContent).toBe("Codex did not get this message · Send again");
    next.unmount();

    // Sent again from there, also before this window was loaded: the timeline has them twice.
    const repeated = failed(34);
    const prompt = repeated.selected!.events.at(-1)!;
    repeated.selected!.events.push({ ...prompt, id: 40, seq: 40, summaryCode: null });
    const sent = mountSession(repeated);
    expect(note(sent)?.textContent).toBe("Codex did not get this message · Sent again");
  });

  it("names a message the agent may have, and offers no second one", () => {
    const view = mountSession(delivered("summary.prompt.deliveryUnknown"));
    expect(note(view, "delivery-unknown")?.textContent).toBe(
      "Codex did not confirm this message, so it may not have it",
    );
    expect(again()).toBeNull();
    view.language("ko");
    expect(note(view, "delivery-unknown")?.textContent).toBe(
      "Codex가 이 메시지를 받았는지 확인되지 않았습니다",
    );
  });

  it("says nothing under a message that arrived", () => {
    const view = mountSession(delivered(null));
    expect(note(view)).toBeNull();
    expect(note(view, "delivery-unknown")).toBeNull();
  });
});

describe("section 4.11: a command whose text VS Code could not read reliably", () => {
  function uncertain(value: boolean | undefined) {
    const state = windowFixture();
    const selected = state.selected!;
    const command: JournalEvent = {
      ...selected.events[3]!,
      id: 40,
      seq: 40,
      actor: "person",
      step: null,
      call: null,
      at: selected.session.started + 365_000,
      detail: {
        kind: "command",
        command: "npm tset",
        exitCode: 1,
        failed: true,
        check: false,
        output: "",
        durationMs: 300,
        declined: false,
        terminal: "zsh",
        ...(value === undefined ? {} : { uncertain: value }),
      },
      summary: "Ran npm tset (exit 1)",
      summaryCode: null,
    };
    selected.events = [...selected.events, command];
    return state;
  }

  it("shows (command text uncertain) after the command, in English and Korean", () => {
    const view = mountSession(uncertain(true));
    const row = view.container.querySelector('[data-event-id="40"]') as HTMLElement;
    expect(row.textContent).toContain("Ran npm tset (exit 1)");
    const note = row.querySelector('[data-note="uncertain"]');
    expect(note?.textContent).toBe("(command text uncertain)");
    // After the command's line, before its exit and time.
    expect(row.querySelector(".session-command-detail")?.firstElementChild).toBe(note);
    view.language("ko");
    expect(row.querySelector('[data-note="uncertain"]')?.textContent).toBe("(명령 텍스트 불확실)");
  });

  it("shows nothing for a command read with confidence", () => {
    for (const value of [false, undefined]) {
      const view = mountSession(uncertain(value));
      expect(view.container.querySelector('[data-note="uncertain"]')).toBeNull();
      view.unmount();
    }
  });
});

describe("section 8.3: the reason of a denial, which Codex gets after a sentence of LEMON's", () => {
  const SENT = "I declined Run curl example.com. No network here.";
  const denied = (sent?: string) => {
    const state = delivered(null);
    const { events, episodes, session } = state.selected!;
    const text = "No network here.";
    events.at(-1)!.detail = { kind: "prompt", text, via: "steer", ...(sent ? { sent } : {}) };
    Object.assign(episodes.at(-1)!, { title: text, via: "steer" });
    session.now = null;
    return state;
  };

  it("shows what the person typed as theirs, and what Codex got on request, in both languages", () => {
    const view = mountSession(denied(SENT));
    const sentence = () => [...view.container.querySelectorAll('[data-note="sent"]')];
    const why = view.container.querySelectorAll(".session-now > div")[1]!;
    expect(why.textContent).toContain("Your prompt: “No network here.”");
    expect(why.textContent).not.toContain("I declined");
    expect(sentence()).toHaveLength(1);
    const [note] = sentence() as HTMLDetailsElement[];
    expect(note!.open).toBe(false);
    expect(note!.closest(".session-episode")!.querySelector("summary")!.textContent).toMatch(
      /^Your message/,
    );
    expect(note!.querySelector("summary")!.textContent).toBe("What Codex got");
    expect(note!.querySelector("pre")!.textContent).toBe(SENT);
    view.language("ko");
    expect(note!.querySelector("summary")!.textContent).toBe("Codex가 받은 글");
    // The list of all events has it too.
    view.language("en");
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const row = view.container.querySelector('[data-event-id="30"] [data-note="sent"]');
    expect(row?.querySelector("pre")?.textContent).toBe(SENT);
  });

  it("a message Codex got as the person typed it has no such note", () => {
    const view = mountSession(denied());
    expect(view.container.querySelector('[data-note="sent"]')).toBeNull();
  });
});

describe("section 6.3: a session whose last episode the person reverted", () => {
  function reverted() {
    const state = windowFixture();
    // `Add --json to list` ended with its checks passed; the host's Now line says it was reverted.
    const row = state.sessions.find(({ session }) => session.title === "Add --json to list")!;
    row.session = {
      ...row.session,
      now: {
        ...row.session.now!,
        activity: "ended",
        path: null,
        why: null,
        where: null,
        text: { code: "now.reverted", args: {}, text: "Reverted by you" },
      },
    };
    return state;
  }

  const detail = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("[data-session-row] .session-row-detail"))
      .map((element) => element.textContent)
      .find((text) => text?.includes("Reverted by you") || text?.includes("직접 되돌림"));

  it("reads Reverted by you ahead of its check outcome, in English and Korean", () => {
    const view = mountSession(reverted());
    expect(detail(view.container)).toBe("Reverted by you");
    expect(screen.queryByRole("button", { name: /Add --json to list.*Checks passed/ })).toBeNull();
    view.language("ko");
    expect(detail(view.container)).toBe("직접 되돌림");
  });

  it("reads its check outcome again when no revert is the newest", () => {
    const { container } = mountSession(windowFixture());
    expect(detail(container)).toBeUndefined();
    expect(screen.getByRole("button", { name: /Add --json to list.*Checks passed/ })).toBeTruthy();
  });
});

describe("section 6.4: what a read and a call that was not let through say", () => {
  function added(detail: JournalEvent["detail"], summary: string, code: string | null = null) {
    const state = windowFixture();
    const selected = state.selected!;
    const event: JournalEvent = {
      ...selected.events[1]!,
      id: 50,
      seq: 50,
      step: null,
      at: selected.session.started + 366_000,
      detail,
      summary,
      summaryCode: code ? { code, args: { command: "touch x" }, text: summary } : null,
    };
    selected.events = [...selected.events, event];
    return state;
  }

  it("names the project for a search over the whole of it, not a path", () => {
    const summary = "Searched for TODO in the project";
    const state = added({ kind: "read", paths: ["."] }, summary);
    // Under the step it belongs to, which does not say what was searched for.
    const own = state.selected!.steps.find(({ kind }) => kind === "hypothesis")!.id;
    state.selected!.events = state.selected!.events.map((event) =>
      event.id === 50 ? { ...event, step: own } : event,
    );
    const view = mountSession(state);
    const line = () => view.container.querySelector('.session-read[title="."]')?.textContent;
    expect(line()).toBe("Read the project");
    view.language("ko");
    expect(line()).toBe("프로젝트 전체를 읽음");
    // Its own row has the search in its sentence and no second line (G8-DESIGN-8 P2-19).
    fireEvent.click(screen.getByRole("button", { name: "모든 이벤트 보기" }));
    expect(view.container.querySelector('[data-event-id="50"] .session-event')!.textContent).toBe(
      "프로젝트에서 TODO 검색",
    );
  });

  it("says of a search under its step what it looked for, never how many files it read", () => {
    const state = windowFixture();
    const selected = state.selected!;
    const own = selected.steps.find(({ kind }) => kind === "hypothesis")!.id;
    const searches: [paths: string[], tool: string, summary: string, korean: string][] = [
      // Cursor names no folder for a search of the whole project.
      [[], "Glob", "Searched files for **/*.{js,json}", "**/*.{js,json} 파일 찾기"],
      [["src"], "Grep", "Searched for kilometers in src", "src에서 kilometers 검색"],
      [["."], "Grep", "Searched for TODO in the project", "프로젝트에서 TODO 검색"],
    ];
    selected.events = [
      ...selected.events,
      ...searches.map(([paths, tool, summary], index) => ({
        ...selected.events[1]!,
        id: 50 + index,
        seq: 50 + index,
        step: own,
        at: selected.session.started + 366_000 + index,
        detail: { kind: "read" as const, paths, tool, pattern: "x" },
        summary,
        summaryCode: null,
      })),
    ];
    const view = mountSession(state);
    const said = () =>
      [...view.container.querySelectorAll(".session-step-facts .session-read")].map(
        ({ textContent }) => textContent,
      );
    expect(said()).toEqual(expect.arrayContaining(searches.map(([, , summary]) => summary)));
    expect(view.container.textContent).not.toMatch(
      /Read 0 files|Read 1 file: src|Read the project/,
    );
    view.language("ko");
    expect(said()).toEqual(expect.arrayContaining(searches.map(([, , , korean]) => korean)));
  });

  it("says that a refused command did not run, in English and Korean", () => {
    const command: JournalEvent["detail"] = {
      kind: "command",
      command: "touch x",
      exitCode: null,
      failed: true,
      check: false,
      output: "",
      durationMs: null,
      declined: true,
      declinedBy: "config",
    };
    const summary = "Did not run touch x (not allowed)";
    const view = mountSession(added(command, summary, "summary.command.notRun"));
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const row = () => view.container.querySelector('[data-event-id="50"]')?.textContent;
    expect(row()).toContain(summary);
    expect(row()).not.toContain("Ran ");
    view.language("ko");
    expect(row()).toContain("touch x 실행 안 함 (허용되지 않음)");
  });
});

describe("section 3.3: a file of another worktree than the session's", () => {
  /** The live window whose last edit went to `tree`, which the session does not work in. */
  function elsewhere(tree: string, own = "") {
    const state = windowFixture();
    const selected = state.selected!;
    selected.session = {
      ...selected.session,
      tree: own,
      now: { ...selected.session.now!, where: { path: "a.ts", adds: null, tree } },
    };
    const edit: JournalEvent = {
      ...selected.events[0]!,
      id: 90,
      seq: 90,
      kind: "edit",
      detail: { kind: "edit", path: "a.ts", added: 5, removed: 1, version: 7, patch: "", tree },
      summary: "Edited a.ts",
      summaryCode: null,
    } as JournalEvent;
    selected.events = [...selected.events, edit];
    selected.editingNow = {
      ...selected.editingNow!,
      event: 90,
      path: "a.ts",
      tree,
      version: 7,
      diff: "@@ -1 +1 @@\n+b\n",
      lines: [1, 1],
    };
    selected.changes = [
      { path: "a.ts", tree: own, added: 2, removed: 0, status: "modified" },
      { path: "a.ts", tree, added: 5, removed: 1, status: "modified" },
    ];
    return { state, edit };
  }

  it("is named with that worktree, or as one of the main folder, in English and Korean", () => {
    const view = mountSession(elsewhere("../wt").state);
    const files = () =>
      [...view.container.querySelectorAll(".session-changes code")].map((c) => c.textContent);
    expect(files()).toEqual(["a.ts", "../wt/a.ts"]);
    const editing = view.container.querySelector(".session-step-editing code");
    expect(editing?.textContent).toBe("../wt/a.ts");
    expect(view.container.querySelector(".session-now code")?.textContent).toBe("../wt/a.ts");

    expect(eventSummary(elsewhere("../wt").edit)).toBe("Edited ../wt/a.ts (+5 −1)");
    expect(eventSummary({ ...elsewhere("../wt").edit, actor: "person" })).toBe(
      "You saved ../wt/a.ts in VS Code",
    );
    const main = elsewhere("", "../wt").edit;
    expect(eventSummary(main)).toBe("Edited a.ts in the main folder (+5 −1)");
    view.language("ko");
    expect(eventSummary(main)).toBe("메인 폴더의 a.ts 수정 (+5 −1)");
  });

  it("opens from CHANGES in its own worktree", () => {
    const view = mountSession(elsewhere("../wt").state);
    fireEvent.click(screen.getByRole("button", { name: "../wt/a.ts" }));
    expect(view.posted).toContainEqual(
      expect.objectContaining({ type: "openFile", tree: "../wt", path: "a.ts" }),
    );
  });
});
