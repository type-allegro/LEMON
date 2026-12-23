// @vitest-environment jsdom
// What the Revert tab says of what a revert leaves (docs/extension.md sections 13.5 and 13.7).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RevertPreview } from "../../src/shared/changes";
import type { RevertState } from "../../src/shared/messages";
import { setCatalog, t } from "../l10n";
import { looseValues, sentence } from "../sentence";
import { sheet } from "../session/cascadeTest";
import { RevertPage } from "./RevertPage";

afterEach(cleanup);

const catalog = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/revert.${language}.json`), "utf8"),
  ) as Record<string, string>;

const NOW = Date.UTC(2026, 11, 18, 14, 31, 7);
const coded = (code: string, args = {}) => ({ code, args, text: code });
type File = RevertPreview["files"][number];

function row(path: string, over: Partial<File> = {}): File {
  return {
    path,
    tree: "",
    action: "restore",
    why: coded("revert.why.edited", { count: 1, restored: 1 }),
    current: { sha256: "a", text: "AGENT\n" },
    result: { text: "one\n" },
    conflict: null,
    ...over,
  };
}

function state(files: File[], over: Partial<RevertState> = {}, preview = {}): RevertState {
  return {
    now: NOW,
    host: "local",
    workspace: "ws-1",
    preview: {
      id: "rp-1",
      digest: "d",
      target: { kind: "episode", episode: 14 },
      title: coded("revert.title.episode", { number: 14, title: "Limits" }),
      about: { actors: ["claude-code"], at: NOW, workspace: "expense-cli", branch: "main" },
      ok: true,
      refusal: null,
      pause: null,
      files,
      also: [],
      ways: [],
      ...preview,
    },
    stage: "rechecked",
    recheckedAt: NOW,
    result: null,
    selected: files[0]?.path ?? null,
    ...over,
  };
}

function show(shown: RevertState, language: "en" | "ko" = "en", posted: unknown[] = []) {
  setCatalog(language, catalog(language), { revert: "Ctrl+Enter" });
  const api = {
    postMessage: (sent: unknown) => posted.push(sent),
    getState: () => undefined,
    setState: () => undefined,
  };
  return render(
    <RevertPage language={language} state={shown} api={api} subscribe={() => () => undefined} />,
  );
}

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";

describe("a revert that left files alone", () => {
  const files = [row("a.txt"), row("b.txt"), row("a.txt", { tree: "../wt" })];
  const applied = {
    stage: "applied" as const,
    result: { files: ["b.txt"], episode: 20, partial: ["a.txt", "../wt/a.txt"] },
  };

  it("names them in the notice and on their rows", () => {
    show(state(files, applied));
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("Reverted 1 file. 2 files are left as they were.");
    expect(notice.textContent).toContain("a.txt, ../wt/a.txt");
    const rows = [...document.querySelectorAll(".rv-item-btn")].map((r) => r.textContent ?? "");
    expect(rows.map((r) => r.startsWith("Left"))).toEqual([true, false, true]);
    expect(text(".rv-footer")).not.toContain("Applied once.");
    expect(document.querySelector<HTMLButtonElement>(".rv-btn.primary")?.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Preview again" })).toBeTruthy();
  });

  it("says the same in Korean", () => {
    show(state(files, applied), "ko");
    const notice = screen.getByRole("alert").textContent ?? "";
    expect(notice).toContain("파일 1개를 되돌렸고 2개는 그대로 두었습니다");
    expect(notice).toContain("a.txt, ../wt/a.txt");
  });

  it("says nothing of it when every file was reverted", () => {
    show(state(files, { ...applied, result: { files: ["b.txt"], episode: 20 } }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(text(".rv-banner")).toContain("Reverted 1 file");
  });

  it("names the revert's episode by its number, and never by its ID", () => {
    const done = (number?: number) =>
      state(files, {
        ...applied,
        result: { files: ["b.txt"], episode: 8402, ...(number === undefined ? {} : { number }) },
      });
    const view = show(done(15));
    expect(text(".rv-banner")).toContain("Recorded as your change in episode #15. Pressing");
    view.unmount();
    // An older host does not say the number.
    const older = show(done());
    expect(text(".rv-banner")).toContain("Recorded as your change. Pressing");
    older.unmount();
    show(done(15), "ko");
    expect(text(".rv-banner")).toContain("에피소드 #15에 기록되었습니다");
  });

  it("has a line for the timeline in both languages", () => {
    for (const language of ["en", "ko"] as const) {
      setCatalog(language, catalog(language));
      const args = { target: "episode #14", files: 1, count: 1, paths: "a.txt, b.txt, c.txt" };
      expect(t("revert.summaryPartial", args)).toContain("a.txt, b.txt, c.txt");
      expect(t("revert.summaryPartialMore", { ...args, more: 2 })).toMatch(/2/);
    }
  });
});

describe("a preview that was refused", () => {
  const reach = coded("revert.refused.noHooks", { who: "Codex" });
  const clash = coded("revert.refused.laterEditUntimed", {
    path: "a.txt",
    number: 14,
    by: "You",
    lines: "line 1",
  });
  const refusals = [
    ["a session LEMON cannot pause", reach, [row("a.txt")]],
    ["a file that changed since", clash, [row("a.txt", { action: "refused", result: null })]],
    ["nothing to revert", coded("revert.refused.nothing"), []],
  ] as const;

  it("offers Preview again in its notice, whatever the reason", () => {
    for (const [reason, refusal, files] of refusals) {
      const posted: unknown[] = [];
      const shown = state([...files], { stage: "refused" }, { ok: false, refusal });
      const view = show(shown, "en", posted);
      fireEvent.click(
        within(screen.getByRole("alert")).getByRole("button", { name: "Preview again" }),
      );
      expect(posted, reason).toEqual([
        { type: "revertPreview", host: "local", workspace: "ws-1", target: shown.preview.target },
      ]);
      view.unmount();
    }
  });

  it("says why it waits for the end of the turn, in English and Korean", () => {
    const shown = state([row("a.txt")], { stage: "refused" }, { ok: false, refusal: reach });
    const view = show(shown);
    expect(text(".rv-danger-box .rv-strong")).toBe(
      "LEMON cannot pause this Codex session, because LEMON's hooks have not run in it.",
    );
    expect(text(".rv-danger-box")).toContain(
      "Revert when its turn has ended, or stop it in Codex first. Nothing was changed.",
    );
    expect(document.querySelector<HTMLButtonElement>(".rv-btn.primary")?.disabled).toBe(true);
    view.unmount();
    show(shown, "ko");
    expect(text(".rv-danger-box")).toContain(
      "이 Codex 세션에서 LEMON 훅이 실행되지 않아 LEMON이 일시 중지할 수 없습니다.",
    );
    expect(screen.getByRole("button", { name: "다시 미리 보기" })).toBeTruthy();
  });
});

describe("several places that somebody else changed", () => {
  const refused = (args: object, by = "You") =>
    state(
      [
        row("a.txt", {
          action: "refused",
          why: coded("revert.why.changedSince", { by, time: NOW }),
          result: null,
        }),
      ],
      { stage: "refused" },
      {
        ok: false,
        refusal: coded("revert.refused.laterEdit", {
          path: "a.txt",
          number: 14,
          by,
          lines: "5",
          time: NOW,
          ...args,
        }),
        ways: [
          {
            target: { kind: "hunks", episode: 14, path: "a.txt", tree: "" },
            label: coded("revert.way.hunks", { number: 14, file: "a.txt" }),
            effect: coded("revert.way.hunksEffect", { lines: "5", count: 1, ...args }),
          },
        ],
      },
    );

  it("are counted in the refusal and in the way that keeps them", () => {
    show(refused({ places: 3 }));
    expect(screen.getByRole("alert").textContent).toContain(
      "You changed line 5, one of 3 places that overlap, at",
    );
    expect(text(".rv-ways")).toContain(
      "keeps the 3 places that overlap as they are now and reverts the 1 other change that nothing overlaps",
    );
    cleanup();
    show(refused({}));
    expect(screen.getByRole("alert").textContent).toContain("You changed line 5 at");
    expect(text(".rv-ways")).toContain("keeps line 5 as it is now");
  });

  it("read as Korean", () => {
    show(refused({ places: 3 }, "Codex"), "ko");
    expect(screen.getByRole("alert").textContent).toContain(
      "겹치는 3곳 중 하나인 5번 줄을 바꿨습니다",
    );
    expect(text(".rv-ways")).toContain("겹치는 3곳은 지금 그대로 두고 겹치지 않는 다른 변경 1개를");
  });
});

describe("one state on one page (N4-P2-37)", () => {
  it("does not say ended of a session that is still working here", () => {
    const pause = { session: 5 };
    const pauseSessions = [{ session: 5, actor: "claude-code", title: "Limits" }];
    show(state([row("a.txt")], { pauseSessions }, { pause }));
    expect(document.body.textContent).toContain("is still working here");
    expect(text(".rv-sub")).not.toContain("ended");
    expect(text(".rv-sub")).toContain("last edit");
    cleanup();
    show(state([row("a.txt")]));
    expect(text(".rv-sub")).toContain("ended");
    cleanup();
    show(state([row("a.txt")], {}, { pause }), "ko");
    expect(text(".rv-sub")).not.toContain("끝남");
    expect(text(".rv-sub")).toContain("마지막 수정");
  });
});

describe("files of several episodes (RV22)", () => {
  const title = (count: number) =>
    coded("revert.title.filesEpisodes", { count, episodes: count === 5 ? 3 : 2 });
  const files = (n: number) => Array.from({ length: n }, (_, i) => row(`f${i}.txt`));
  const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
  const also = [{ kind: "note", text: coded("revert.also.recordedEpisodes", { count: 3 }) }];

  it("are named by how many there are of both, the same number as the button's", () => {
    show(state(files(5), {}, { title: title(5), also }));
    expect(heading()).toBe("Revert 5 files from 3 episodes");
    expect(screen.getByRole("button", { name: /^Revert 5 files/ })).toBeTruthy();
    expect(text(".rv-side")).toContain("linked to the 3 episodes");
    cleanup();
    show(state(files(1), {}, { title: title(1) }));
    expect(heading()).toBe("Revert 1 file from 2 episodes");
    cleanup();
    const hunks = coded("revert.title.editEpisodes", { path: "f0.txt", episodes: 2 });
    show(state(files(1), {}, { title: hunks }));
    expect(heading()).toBe("Revert edits in f0.txt from 2 episodes");
  });

  it("read as Korean", () => {
    show(state(files(5), {}, { title: title(5), also }), "ko");
    expect(heading()).toBe("에피소드 3개의 파일 5개 되돌리기");
    expect(text(".rv-side")).toContain("에피소드 3개와 연결되므로");
  });
});

describe("a session without a title (RV26)", () => {
  const note = () => screen.getAllByRole("note").map((n) => n.textContent ?? "")[0];
  const pause = { session: 4711, sessions: [4711] };
  const untitled = { session: 4711, actor: "codex", title: " " };

  it("is named by its agent and the number of its newest episode, and never by its ID", () => {
    show(state([row("a.txt")], { pauseSessions: [{ ...untitled, number: 1012 }] }, { pause }));
    expect(note()).toMatch(/^Codex #1012 is still working here\. LEMON pauses it/);
    cleanup();
    show(state([row("a.txt")], { pauseSessions: [untitled] }, { pause }));
    expect(note()).toMatch(/^Codex is still working here\./);
    cleanup();
    show(state([row("a.txt")], {}, { pause }));
    expect(note()).toMatch(/^An agent session is still working in this folder\./);
    cleanup();
    show(state([row("a.txt")], { paused: [{ ...untitled, number: 1012 }] }));
    expect(screen.getByRole("button", { name: "Continue Codex #1012" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("4711");
  });

  it("reads as Korean", () => {
    show(state([row("a.txt")], { pauseSessions: [{ ...untitled, number: 12 }] }, { pause }), "ko");
    expect(note()).toContain("Codex #12 작업이 아직 이곳에서 진행 중입니다.");
    cleanup();
    show(state([row("a.txt")], {}, { pause }), "ko");
    expect(note()).toMatch(/^에이전트 세션이 아직 이 폴더에서 작업 중입니다\./);
    expect(document.body.textContent).not.toContain("4711");
  });
});

describe("what git still has staged (RV26)", () => {
  const two = ["src/a.ts", "src/b.ts"];
  const result = { files: two, episode: 15 };
  const said =
    "Git still has 2 of these files staged: src/a.ts, src/b.ts. LEMON leaves that alone; " +
    "unstage them in Source Control if they should not be committed.";
  const banner = () => text(".rv-banner");

  it("stands with the side effects before the revert, and with the result after it", () => {
    show(state([row("src/a.ts"), row("src/b.ts")], {}, { staged: two }));
    expect(text(".rv-side")).toContain(said);
    expect(banner()).not.toContain("staged");
    cleanup();
    const done = { stage: "applied" as const, result: { ...result, staged: ["src/b.ts"] } };
    show(state([row("src/a.ts"), row("src/b.ts")], done, { staged: two }));
    expect(banner()).toContain("Git still has 1 of these files staged: src/b.ts.");
    expect(banner()).toContain("unstage it in Source Control if it should not be committed.");
    expect(text(".rv-side")).not.toContain("staged");
  });

  it("is said of a revert that left files as they were too", () => {
    const partial = { ...result, files: ["src/a.ts"], partial: ["src/b.ts"], staged: ["src/a.ts"] };
    show(state([row("src/a.ts"), row("src/b.ts")], { stage: "applied", result: partial }));
    expect(banner()).toContain("Git still has 1 of these files staged: src/a.ts.");
  });

  it("names three of many, and all in the tooltip", () => {
    const many = ["a", "b", "c", "d", "e"].map((n) => `${n}.ts`);
    show(state([row("a.ts")], {}, { staged: many }));
    const note = screen.getByText(
      sentence(/^Git still has 5 of these files staged: a\.ts, b\.ts, c\.ts and 2/),
    );
    expect(note.parentElement?.title).toBe(many.join("\n"));
  });

  it("is not said where nothing is staged, by an older host, or of a refused revert", () => {
    const refused = { ok: false, refusal: coded("revert.refused.nothing"), staged: two };
    for (const preview of [{ staged: [] }, {}, refused]) {
      show(state([row("src/a.ts")], {}, preview));
      expect(document.body.textContent).not.toContain("staged");
      cleanup();
    }
  });

  it("reads as Korean", () => {
    show(state([row("src/a.ts"), row("src/b.ts")], {}, { staged: two }), "ko");
    expect(text(".rv-side")).toContain(
      "Git에는 이 중 파일 2개가 아직 스테이징되어 있습니다: src/a.ts, src/b.ts.",
    );
  });
});

describe("several sessions at work on the files (RV23)", () => {
  const one = { session: 5, actor: "claude-code", title: "Limits" };
  const two = { session: 6, actor: "codex", title: "Write tests" };
  const pause = { session: 5, sessions: [5, 6, 7] };
  const notes = () => screen.getAllByRole("note").map((n) => n.textContent ?? "");

  it("are all named before anything is pressed, also one the window does not know", () => {
    show(state([row("a.txt")], { pauseSessions: [one, two] }, { pause }));
    const [note] = notes();
    expect(note).toContain("3 agent sessions are still working on these files.");
    expect(note).toContain("each stays paused until you continue it");
    const items = [...document.querySelectorAll(".rv-sessions li")].map((li) => li.textContent);
    expect(items).toEqual(["Claude Code · “Limits”", "Codex · “Write tests”", "Agent session"]);
  });

  it("keep a name with a number in one piece", () => {
    const counted = { ...one, title: "Return 0 km for 3 files" };
    show(state([row("a.txt")], { pauseSessions: [counted, two] }, { pause }));
    const list = document.querySelector(".rv-sessions")!;
    expect(list.querySelector(".lm-keep")).not.toBeNull();
    const styles = sheet("extension/webview/webview.css", "extension/webview/revert/revert.css");
    expect(looseValues(list, styles)).toEqual([]);
  });

  it("have a Continue each while they are paused after an apply that wrote nothing", () => {
    const posted: unknown[] = [];
    const refused = { ok: false, refusal: coded("revert.refused.nothing") };
    show(state([row("a.txt")], { stage: "refused", paused: [one, two] }, refused), "en", posted);
    expect(notes()[0]).toContain("2 sessions are paused now.");
    fireEvent.click(screen.getByRole("button", { name: "Continue Codex · “Write tests”" }));
    expect(posted).toEqual([{ type: "continue", host: "local", session: 6 }]);
    cleanup();
    show(state([row("a.txt")], { stage: "applying", paused: [one] }));
    expect(notes()[0]).toContain("1 session is paused now. It stays paused");
    const button = screen.getByRole<HTMLButtonElement>("button", { name: /^Continue Claude/ });
    expect(button.disabled).toBe(true);
  });

  it("read as Korean", () => {
    show(state([row("a.txt")], { pauseSessions: [one], paused: [two] }, { pause }), "ko");
    expect(notes()[0]).toContain("에이전트 세션 3개가 아직 이 파일들에서 작업 중입니다.");
    expect(notes()[0]).toMatch(/에이전트 세션$/);
    expect(notes()[1]).toContain("지금 세션 1개가 일시 중지되어 있습니다.");
    expect(within(screen.getAllByRole("note")[1]!).getByRole("button").textContent).toBe(
      "계속하기",
    );
  });
});

describe("the files of an applied Run", () => {
  it("name the agent and the step that made them", () => {
    show(
      state([
        row("bin/orders.js", {
          action: "delete",
          why: coded("revert.why.createdBy", { by: "Claude Code" }),
          by: [{ actor: "claude-code", step: "Write the command" }],
        }),
        row("src/sum.js", {
          by: [
            { actor: "claude-code", step: null },
            { actor: "codex", step: "Write the tests" },
          ],
        }),
      ]),
    );
    const rows = [...document.querySelectorAll(".rv-item-btn")].map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("created by Claude Code");
    expect(rows[0]).toContain("Write the command");
    expect(rows[1]).toContain("Claude Code");
    expect(rows[1]).toContain("Codex");
    expect(rows[1]).toContain("Write the tests");
  });
});

describe("two files of the same path", () => {
  it("are two rows with their folders, and each shows its own diff", () => {
    show(
      state(
        [
          row("a.txt", { current: { sha256: "a", text: "of main\n" } }),
          row("a.txt", { tree: "../wt", current: { sha256: "b", text: "of the worktree\n" } }),
        ],
        { selected: "../wt/a.txt" },
      ),
    );
    expect(text(".rv-diff-box")).toContain("of the worktree");
    const rows = [...document.querySelectorAll<HTMLElement>(".rv-item-btn")];
    expect(rows[0]!.textContent).toContain("main folder");
    expect(rows[1]!.textContent).toContain("../wt");
    fireEvent.click(rows[0]!);
    expect(text(".rv-diff-box")).toContain("of main");
    expect(rows[0]!.getAttribute("aria-current")).toBe("true");
    expect(rows[1]!.getAttribute("aria-current")).toBeNull();
  });
});

describe("chosen files this revert does not touch", () => {
  it("are named above the button, with how to undo them, in both languages", () => {
    const note = (code: string, args: Record<string, string | number>) => ({
      kind: "note" as const,
      text: coded(code, args),
    });
    const also = [
      note("revert.also.rest", { count: 1, paths: "b.txt" }),
      note("revert.also.rest", { count: 2, paths: "b.txt, ../wt/c.txt" }),
      note("revert.also.restMore", { count: 5, paths: "b.txt, c.txt, d.txt", more: 2 }),
    ];
    const seen = (language: "en" | "ko") => {
      const s = state([row("a.txt")]);
      show({ ...s, preview: { ...s.preview, also } }, language);
      const lines = [...document.querySelectorAll("p.rv-check")].map((p) => p.textContent);
      cleanup();
      return lines;
    };
    expect(seen("en")).toEqual([
      "b.txt stays as it is: this change did not edit it. To undo it, revert it in Changes on its own.",
      "b.txt, ../wt/c.txt stay as they are: this change did not edit them. To undo them, revert them in Changes on their own.",
      "b.txt, c.txt, d.txt and 2 more stay as they are: this change did not edit them. To undo them, revert them in Changes on their own.",
    ]);
    const ko = seen("ko");
    expect(ko[0]).toContain("그대로 둡니다. 이 변경에서 수정한 파일이 아니므로");
    expect(ko[2]).toContain("b.txt, c.txt, d.txt 외 2개는");
    for (const line of ko) expect(line).not.toMatch(/[{}|]/);
  });
});

describe("files LEMON had not looked at before the command", () => {
  it("say what goes with the revert, in both languages", () => {
    const note = (code: string, args: Record<string, string | number>) => ({
      kind: "note" as const,
      text: coded(code, args),
    });
    const also = [
      note("revert.also.assumedHead", { count: 1, paths: "src/x.ts" }),
      note("revert.also.assumedHead", { count: 2, paths: "a.ts, b.ts" }),
      note("revert.also.assumedHeadMore", {
        count: 5,
        paths: "a.ts, b.ts, c.ts",
        more: 2,
        names: "a.ts\nb.ts\nc.ts\nd.ts\ne.ts",
      }),
    ];
    const tips = () =>
      [...document.querySelectorAll<HTMLElement>("p.rv-check")].map((p) => p.title);
    const seen = (language: "en" | "ko") => {
      const s = state([row("src/x.ts")]);
      show({ ...s, preview: { ...s.preview, also } }, language);
      const lines = [...document.querySelectorAll("p.rv-check")].map((p) => p.textContent);
      // The names the sentence has no room for.
      expect(tips()).toEqual(["", "", "a.ts\nb.ts\nc.ts\nd.ts\ne.ts"]);
      cleanup();
      return lines;
    };
    expect(seen("en")).toEqual([
      "Where the command changed src/x.ts, what was committed before it comes back. LEMON had not looked at it before the command, so changes you had not committed go too.",
      "Where the command changed a.ts, b.ts, what was committed before it comes back. LEMON had not looked at them before the command, so changes you had not committed go too.",
      "Where the command changed a.ts, b.ts, c.ts and 2 more, what was committed before it comes back. LEMON had not looked at them before the command, so changes you had not committed go too.",
    ]);
    const ko = seen("ko");
    expect(ko[0]).toContain("src/x.ts에서 명령이 바꾼 곳은 그 전에 커밋된 내용으로 돌아갑니다.");
    expect(ko[2]).toContain("a.ts, b.ts, c.ts 외 2개에서");
    for (const line of ko) {
      expect(line).toContain("직접 고치고 커밋하지 않은 내용도 함께 사라집니다.");
      expect(line).not.toMatch(/[{}|]/);
    }
  });
});

describe("files nothing of the change is left in (RV25)", () => {
  const paths = { count: 1, paths: "README.md" };
  const note = { kind: "note" as const, text: coded("revert.also.gone", paths) };
  const counts = () => [
    text(".rv-sub"),
    text(".rv-ok-box .rv-strong"),
    text(".rv-list .rv-aside"),
    text(".rv-btn.primary"),
  ];

  it("are named above the button, and every number is of the files that change", () => {
    show(state([row("src/a.ts")], {}, { also: [note] }));
    expect(text(".rv-side")).toContain(
      "Nothing of this change is left in README.md: it stays as it is now.",
    );
    const [sub, banner, list, button] = counts();
    expect(sub).toContain("1 file in expense-cli");
    expect(banner).toBe("1 file still looks the way the change left it");
    expect(list).toBe("1 file");
    expect(button).toContain("Revert 1 file");
  });

  it("are listed by an older host, and still in no number", () => {
    const same = row("README.md", { why: coded("revert.why.same") });
    const went = row("new.ts", {
      action: "delete",
      why: coded("revert.why.created", { number: 14 }),
      current: { sha256: null, text: null },
      result: null,
    });
    show(state([same, went, row("src/a.ts")]));
    expect(document.querySelectorAll(".rv-item-btn")).toHaveLength(3);
    const [sub, banner, list, button] = counts();
    expect(sub).toContain("1 file in expense-cli");
    expect(banner).toBe("1 file still looks the way the change left it");
    expect(list).toBe("1 file");
    expect(button).toContain("Revert 1 file");
    cleanup();
    // None is left: there is no sentence of how the files look, and nothing to press.
    show(state([same]));
    expect(document.querySelector(".rv-ok-box .rv-strong")).toBeNull();
    expect(document.querySelector(".rv-btn.primary")).toBeNull();
  });

  it("are all of them when the change was reverted already, in both languages", () => {
    const refused = { ok: false, refusal: coded("revert.refused.reverted") };
    show(state([], {}, refused));
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).toContain("This was reverted already, so there is nothing left of it to revert.");
    expect(alert).toContain("Nothing was changed.");
    expect(text(".rv-sub")).not.toContain("0 files");
    expect(document.querySelector(".rv-btn.primary")).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    cleanup();
    show(state([], {}, { ...refused, also: [note] }), "ko");
    expect(screen.getByRole("alert").textContent).toContain("이미 되돌린 변경이라");
    expect(text(".rv-side")).toContain("README.md에는 이 변경에서 남은 것이 없으므로");
  });
});

describe("texts that are not sent", () => {
  it("are said to be left out, not taken for a binary file", () => {
    show(
      state([
        row("a.txt", {
          cut: true,
          current: { sha256: "a", text: null },
          result: { text: null },
        }),
      ]),
    );
    expect(text(".rv-diff-box")).toContain("This preview is too large to show every file.");
    expect(text(".rv-diff-box")).not.toContain("Binary");
  });
});

describe("a file whose kind alone goes back", () => {
  it("has a sentence of its own in the place of the lines, in both languages", () => {
    const same = { current: { sha256: "a", text: "one\n" }, result: { text: "one\n" } };
    for (const [kind, en, ko] of [
      ["program", "the file can be run again", "이 파일을 다시 실행할 수 있습니다"],
      ["noProgram", "the file can no longer be run", "이 파일을 더는 실행할 수 없습니다"],
      ["link", "it is a link again", "다시 링크가 됩니다"],
      ["noLink", "it is no link any more", "더는 링크가 아닙니다"],
    ] as const) {
      for (const [language, said] of [
        ["en", en],
        ["ko", ko],
      ] as const) {
        show(state([row("a.sh", { ...same, why: coded(`revert.why.${kind}`) })]), language);
        expect(text(".rv-diff-box"), kind).toContain(said);
        cleanup();
      }
    }
    show(state([row("a.txt", same)]));
    expect(text(".rv-diff-box")).toBe("No line differences.");
  });
});

describe("words", () => {
  it("a deleted file does not say who deleted it, in either language", () => {
    for (const language of ["en", "ko"] as const) {
      show(state([row("a.txt", { why: coded("revert.why.deletedSince") })]), language);
      expect(text(".rv-detail")).toBe(language === "en" ? "deleted since" : "이후 삭제됨");
      cleanup();
    }
  });

  it("Korean does not call the reader 사용자 or 나", () => {
    for (const [key, value] of Object.entries(catalog("ko"))) {
      expect(value, key).not.toMatch(/(^|[\s"“(])(나|내|내가|나의)($|[\s"”).,])|사용자/);
    }
  });
});
