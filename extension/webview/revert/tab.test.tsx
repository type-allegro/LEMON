// @vitest-environment jsdom
// The Revert tab (docs/extension.md section 13.9: RV13).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RevertPreview } from "../../src/shared/changes";
import type { FromWebview, RevertState } from "../../src/shared/messages";
import type { PageSignal } from "../App";
import { setCatalog } from "../l10n";
import { iconsOffTheirLine } from "../iconRows";
import { sentence, looseValues } from "../sentence";
import { RevertPage } from "./RevertPage";
import { sheet } from "../session/cascadeTest";

// One screen shows one clock: the person's local time zone. The tests run in Seoul (UTC+9), where
// 14:25 UTC is 23:25, so a time that is still UTC cannot pass for a local one.
process.env.TZ = "Asia/Seoul";

afterEach(cleanup);

/** What Intl.DateTimeFormat of the language writes for a moment, in the local time zone. */
function local(language: "en" | "ko", at: number): string {
  return new Intl.DateTimeFormat(language, { timeStyle: "short" }).format(at);
}

const enCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/revert.en.json"), "utf8"),
) as Record<string, string>;
const koCatalog = JSON.parse(
  readFileSync(join(process.cwd(), "extension/webview/l10n/revert.ko.json"), "utf8"),
) as Record<string, string>;

const NOW = Date.UTC(2026, 11, 18, 14, 31, 7);
// The moments the host's refusal sentences carry, as Unix milliseconds (section 6.13).
const LEFT_AT = Date.UTC(2026, 11, 18, 14, 9, 30);
const SAVED_AT = Date.UTC(2026, 11, 18, 14, 25, 12);

function okPreview(): RevertPreview {
  return {
    id: "rp-0001",
    digest: "sha256-digest-ok",
    target: { kind: "episode", episode: 14 },
    title: {
      code: "revert.title.episode",
      args: { number: 14, title: "Add monthly budget limits" },
      text: "Revert episode #14: Add monthly budget limits",
    },
    ok: true,
    refusal: null,
    pause: { session: 10 },
    files: [
      {
        path: "src/budget/limits.ts",
        tree: "",
        action: "delete",
        why: { code: "revert.why.created", args: { number: 14 }, text: "created by #14" },
        current: { sha256: "a", text: "export const x = 1;\n" },
        result: { text: null },
        conflict: null,
      },
      {
        path: "src/commands/add.ts",
        tree: "",
        action: "restore",
        why: {
          code: "revert.why.edited",
          args: { count: 2, restored: 1 },
          text: "removes 2 lines, restores 1",
        },
        current: { sha256: "b", text: "const a = 1;\ncheckLimit();\nreturn a;\n" },
        result: { text: "const a = 1;\nreturn a;\n" },
        conflict: null,
      },
    ],
    also: [
      {
        kind: "retire",
        decision: 7,
        checked: true,
        text: {
          code: "revert.also.retire",
          args: { number: 14, value: "Limits reset on the 1st, local time", decision: 7 },
          text: 'Retire the assumption made in #14: "Limits reset on the 1st, local time"',
        },
      },
      {
        kind: "note",
        text: {
          code: "revert.also.recorded",
          args: { number: 14 },
          text: "The revert is recorded as your change, linked to #14, so it can be reverted too.",
        },
      },
    ],
    ways: [],
  };
}

function refusedPreview(): RevertPreview {
  return {
    id: "rp-0002",
    digest: "sha256-digest-refused",
    target: { kind: "episode", episode: 14 },
    title: {
      code: "revert.title.episode",
      args: { number: 14, title: "Add monthly budget limits" },
      text: "Revert episode #14: Add monthly budget limits",
    },
    ok: false,
    refusal: {
      code: "revert.refused.laterEdit",
      args: { path: "src/commands/add.ts", number: 14, by: "You", lines: "30–31", time: SAVED_AT },
      text: "Refused: src/commands/add.ts changed after #14. You changed lines 30–31 at 14:25. Reverting the file now would also remove that change, so LEMON stopped before writing anything. Nothing was changed.",
    },
    pause: null,
    files: [
      {
        path: "src/budget/limits.ts",
        tree: "",
        action: "delete",
        why: { code: "revert.why.created", args: { number: 14 }, text: "created by #14" },
        current: { sha256: "a", text: "export const x = 1;\n" },
        result: { text: null },
        conflict: null,
      },
      {
        path: "src/commands/add.ts",
        tree: "",
        action: "refused",
        why: {
          code: "revert.why.changedSince",
          args: { by: "You", time: SAVED_AT },
          text: "You changed it at 14:25",
        },
        current: { sha256: "b2", text: "now\n" },
        result: null,
        conflict: {
          reason: {
            code: "revert.conflict.reason",
            args: {},
            text: "A later change overlaps the lines this revert would restore",
          },
          left: {
            label: {
              code: "revert.conflict.left",
              args: { number: 14, time: LEFT_AT },
              text: "#14 left, 14:09",
            },
            lines: ["if (status.over) warn(msg);"],
            start: 30,
          },
          right: {
            label: {
              code: "revert.conflict.nowSave",
              args: { time: SAVED_AT },
              text: "Now, your save at 14:25",
            },
            lines: ["if (status.over && !quiet) warn(msg);"],
            start: 30,
          },
        },
      },
    ],
    also: okPreview().also,
    ways: [
      {
        target: { kind: "files", episode: 14, paths: ["src/budget/limits.ts"], tree: "" },
        label: { code: "revert.way.others", args: { count: 1 }, text: "Revert the other 1 file…" },
        effect: {
          code: "revert.way.othersEffect",
          args: { paths: "src/commands/add.ts" },
          text: "keeps src/commands/add.ts as it is now, with the later change",
        },
      },
      {
        target: { kind: "hunks", episode: 14, path: "src/commands/add.ts", tree: "" },
        label: {
          code: "revert.way.hunks",
          args: { number: 14, file: "src/commands/add.ts" },
          text: "Revert only #14's lines in src/commands/add.ts…",
        },
        effect: {
          code: "revert.way.hunksEffect",
          args: { lines: "30–31", count: 1 },
          text: "keeps lines 30–31 as they are now and reverts the 1 other change that nothing overlaps",
        },
      },
      {
        target: null,
        label: { code: "revert.way.again", args: {}, text: "Preview again" },
        effect: {
          code: "revert.way.againEffect",
          args: { paths: "src/commands/add.ts" },
          text: "after you change src/commands/add.ts yourself",
        },
      },
    ],
  };
}

function makeApi(sent: FromWebview[]) {
  return {
    postMessage: (m: FromWebview) => sent.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
}

describe("RevertPage (RV13)", () => {
  it("renders an ok preview with stages, banner, rows, diff, ALSO and pause notice; Ctrl+Enter sends revertApply with digest", () => {
    setCatalog("en", enCatalog, { revert: "Ctrl+Enter" });
    const sent: FromWebview[] = [];
    const listeners = new Set<(s: PageSignal) => void>();
    const state: RevertState = {
      now: NOW,
      host: "local",
      workspace: "ws-1",
      preview: okPreview(),
      pauseSessions: [{ session: 10, actor: "codex", title: "Write tests" }],
      stage: "rechecked",
      recheckedAt: NOW,
      result: null,
      selected: "src/commands/add.ts",
    };

    const { container } = render(
      <RevertPage
        language="en"
        state={state}
        api={makeApi(sent)}
        subscribe={(fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        }}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Revert episode #14: Add monthly budget limits" }),
    ).toBeTruthy();
    expect(screen.getByText("Preview: nothing has changed")).toBeTruthy();
    expect(screen.getByText(/Base recheck passed/)).toBeTruthy();
    expect(screen.getByText("Apply once")).toBeTruthy();
    expect(screen.getByText(sentence(/All 2 files still look the way/))).toBeTruthy();
    expect(screen.getByText(/Codex · “Write tests” is still working here/)).toBeTruthy();
    expect(screen.getByText("Delete")).toBeTruthy();
    expect(screen.getByText("Restore")).toBeTruthy();
    expect(screen.getByText(/Retire the assumption made in #14/)).toBeTruthy();
    expect(screen.getByText("checkLimit();")).toBeTruthy();

    // Direct Ctrl+Enter in webview sends revertApply with preview id, digest and checked retire IDs.
    fireEvent.keyDown(container.firstChild as Element, { key: "Enter", ctrlKey: true });
    // VS Code keybinding signal sends the exact same revertApply payload.
    for (const fn of listeners) fn({ type: "key", command: "revert" });

    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({
      type: "revertApply",
      host: "local",
      workspace: "ws-1",
      preview: "rp-0001",
      digest: "sha256-digest-ok",
      retire: [7],
    });
    expect(sent[1]).toEqual(sent[0]);
  });

  it("renders a refused preview with side-by-side compare, WAYS FORWARD and disabled Revert button", () => {
    setCatalog("en", enCatalog, { revert: "Ctrl+Enter" });
    const sent: FromWebview[] = [];
    const state: RevertState = {
      now: NOW,
      host: "local",
      workspace: "ws-1",
      preview: refusedPreview(),
      stage: "refused",
      recheckedAt: NOW,
      result: null,
      selected: "src/commands/add.ts",
    };

    render(
      <RevertPage
        language="en"
        state={state}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Refused: src\/commands\/add\.ts changed after #14/)).toBeTruthy();
    expect(screen.getByText("Refused")).toBeTruthy();
    expect(screen.getByText(sentence(`#14 left, ${local("en", LEFT_AT)}`))).toBeTruthy();
    expect(screen.getByText(sentence(`Now, your save at ${local("en", SAVED_AT)}`))).toBeTruthy();
    expect(local("en", SAVED_AT)).toBe("11:25 PM");
    expect(screen.getByText("Ways forward")).toBeTruthy();

    const applyBtn = screen.getByRole("button", { name: /Revert 2 files/ }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);

    fireEvent.click(
      screen.getByRole("button", { name: "Revert only #14's lines in src/commands/add.ts…" }),
    );
    expect(sent[0]).toEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-1",
      target: { kind: "hunks", episode: 14, path: "src/commands/add.ts", tree: "" },
    });

    // Once on the page, among the ways forward, with what to do first (G8-DESIGN-8 P2-16): it asks
    // for this target again.
    const again = screen.getByRole("button", { name: "Preview again" });
    expect(again.closest(".rv-way-row")!.textContent).toContain(
      "after you change src/commands/add.ts yourself",
    );
    fireEvent.click(again);
    expect(sent[1]).toEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-1",
      target: { kind: "episode", episode: 14 },
    });
  });

  it("switches to Korean text and uses only theme variables in CSS", () => {
    setCatalog("ko", koCatalog, { revert: "Ctrl+Enter" });
    const sent: FromWebview[] = [];
    const state: RevertState = {
      now: NOW,
      host: "local",
      workspace: "ws-1",
      preview: refusedPreview(),
      stage: "refused",
      recheckedAt: NOW,
      result: null,
      selected: "src/commands/add.ts",
    };
    render(
      <RevertPage
        language="ko"
        state={state}
        api={makeApi(sent)}
        subscribe={() => () => undefined}
      />,
    );
    expect(screen.getByText("진행 방법")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "다시 미리 보기" })).toHaveLength(1);

    const css = readFileSync(join(process.cwd(), "extension/webview/revert/revert.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
  });

  it("writes the times of a refusal and of the step line in the same local clock, in English and in Korean", () => {
    const refusalTime = Date.UTC(2026, 11, 18, 8, 33, 35);
    for (const language of ["en", "ko"] as const) {
      setCatalog(language, language === "en" ? enCatalog : koCatalog, { revert: "Ctrl+Enter" });
      const preview = refusedPreview();
      const state: RevertState = {
        now: refusalTime,
        host: "local",
        workspace: "ws-1",
        preview: {
          ...preview,
          refusal: {
            code: "revert.refused.laterEdit",
            args: {
              path: "src/commands/add.ts",
              number: 14,
              by: "You",
              lines: "30–31",
              time: refusalTime,
            },
            text: "Refused: src/commands/add.ts changed after #14. You changed lines 30–31 at 08:33 UTC. Reverting the file now would also remove that change, so LEMON stopped before writing anything. Nothing was changed.",
          },
        },
        stage: "refused",
        recheckedAt: refusalTime,
        result: null,
        selected: "src/commands/add.ts",
      };
      const { container, unmount } = render(
        <RevertPage
          language={language}
          state={state}
          api={makeApi([])}
          subscribe={() => () => undefined}
        />,
      );
      const clock = local(language, refusalTime);
      expect(clock).toBe(language === "en" ? "5:33 PM" : "오후 5:33");
      const text = container.textContent ?? "";
      // The step line and the refusal both carry the local time of the same moment.
      expect(text).toContain(
        language === "en" ? `Base recheck refused ${clock}` : `기준 재확인 거부됨 ${clock}`,
      );
      const banner = screen.getByRole("alert").textContent ?? "";
      expect(banner).toContain(clock);
      // Nothing on the screen is still UTC.
      expect(text).not.toMatch(/UTC|08:33/);
      unmount();
    }
  });

  it("puts the particle of a Korean sentence after the word before it", () => {
    setCatalog("ko", koCatalog, { revert: "Ctrl+Enter" });
    const preview = refusedPreview();
    const state: RevertState = {
      now: NOW,
      host: "local",
      workspace: "ws-1",
      preview: {
        ...preview,
        files: preview.files.map((file) =>
          file.action === "refused" && file.why.code === "revert.why.changedSince"
            ? { ...file, why: { ...file.why, args: { by: "You", time: SAVED_AT } } }
            : file,
        ),
      },
      stage: "refused",
      recheckedAt: NOW,
      result: null,
      selected: "src/commands/add.ts",
    };
    const { container } = render(
      <RevertPage
        language="ko"
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain(`${local("ko", SAVED_AT)}에 직접 바꿈`);
    expect(text).toContain("src/commands/add.ts는 #14 이후 바뀌었습니다");
    expect(text).not.toContain("내가 ");
    expect(text).toContain(`현재(${local("ko", SAVED_AT)} 저장)`);
    expect(text).toContain("#14가 만듦");
    expect(text).not.toMatch(/이\(가\)|을\(를\)|은\(는\)|와\(과\)|\|/);
  });
});

describe("RevertPage empty list", () => {
  it("says no file is left and offers the way back to Changes", () => {
    const sent: FromWebview[] = [];
    for (const [language, catalog, sentence, action] of [
      ["en", enCatalog, "No file is left to revert.", "Back to Changes"],
      ["ko", koCatalog, "되돌릴 파일이 남아 있지 않습니다.", "변경 사항으로 돌아가기"],
    ] as const) {
      cleanup();
      setCatalog(language, catalog, {});
      const preview = { ...refusedPreview(), files: [], ways: [], also: [] };
      render(
        <RevertPage
          language={language}
          state={{
            now: NOW,
            host: "local",
            workspace: "ws-1",
            preview,
            stage: "refused",
            recheckedAt: NOW,
            result: null,
            selected: null,
          }}
          api={makeApi(sent)}
          subscribe={() => () => undefined}
        />,
      );
      expect(screen.getByText(sentence)).toBeTruthy();
      expect(document.querySelector("ul.rv-files")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: action }));
      expect(sent.at(-1)).toEqual({
        type: "openTab",
        tab: "changes",
        host: "local",
        workspace: "ws-1",
      });
    }
  });
});

describe("G8-PAGEPOL-1 the Revert tab", () => {
  const refusedState = (lines: string, hunkLines: string): RevertState => {
    const preview = refusedPreview();
    return {
      now: NOW,
      host: "local",
      workspace: "ws-1",
      preview: {
        ...preview,
        refusal: {
          code: "revert.refused.laterEdit",
          args: { path: "src/commands/add.ts", number: 14, by: "You", lines, time: SAVED_AT },
          text: "",
        },
        ways: preview.ways.map((way) =>
          way.effect.code === "revert.way.hunksEffect"
            ? { ...way, effect: { ...way.effect, args: { lines: hunkLines, count: 2 } } }
            : way,
        ),
      },
      stage: "refused",
      recheckedAt: NOW,
      result: null,
      selected: "src/commands/add.ts",
    };
  };
  const show = (language: "en" | "ko", state: RevertState) => {
    setCatalog(language, language === "en" ? enCatalog : koCatalog, { revert: "Ctrl+Enter" });
    return render(
      <RevertPage
        language={language}
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };

  it("P1-17: one line is `line 10`, several are `lines 10–12`, in the refusal and in the ways", () => {
    show("en", refusedState("10", "10"));
    const one = screen.getByRole("alert").textContent ?? "";
    expect(one).toContain("changed line 10 at");
    expect(one).not.toContain("lines 10");
    expect(
      screen.getByText(sentence(/keeps line 10 as it is now and reverts the 2 other changes/)),
    ).toBeTruthy();
    cleanup();
    show("en", refusedState("10–12", "10–12"));
    expect(screen.getByRole("alert").textContent).toContain("changed lines 10–12 at");
    expect(
      screen.getByText(
        sentence(/keeps lines 10–12 as they are now and reverts the 2 other changes/),
      ),
    ).toBeTruthy();
    cleanup();
    show("en", refusedState("30–31", "30–31"));
    expect(screen.getByRole("alert").textContent).toContain("You changed lines 30–31 at");
  });

  it("N-P2-32: the clause of a row starts in lower case like its neighbours; the notice does not", () => {
    show("en", refusedState("30–31", "30–31"));
    const details = [...document.querySelectorAll(".rv-detail")].map((el) => el.textContent ?? "");
    expect(details.some((text) => text === "created by #14")).toBe(true);
    const changed = details.find((text) => text.includes("changed it at"));
    expect(changed).toMatch(/^you changed it at /);
    // The sentence of the refusal is a sentence: it starts with a capital.
    expect(screen.getByRole("alert").textContent).toContain("You changed lines 30–31 at");
    cleanup();
    // A tool keeps its own capital: only the person's `You` is a pronoun.
    const state = refusedState("30–31", "30–31");
    const row = state.preview.files.find((f) => f.action === "refused")!;
    row.why = {
      code: "revert.why.changedSince",
      args: { by: "Claude Code", time: SAVED_AT },
      text: "Claude Code changed it at 14:25",
    };
    show("en", state);
    expect(
      [...document.querySelectorAll(".rv-detail")].some((el) =>
        /^Claude Code changed it at /.test(el.textContent ?? ""),
      ),
    ).toBe(true);
  });

  it("P1-17: Korean keeps 번 줄 and its particle", () => {
    show("ko", refusedState("10", "10"));
    expect(screen.getByRole("alert").textContent).toContain("10번 줄을 직접 바꿨습니다");
    expect(
      screen.getByText(sentence(/10번 줄은 지금 그대로 두고 겹치지 않는 다른 변경 2개를/)),
    ).toBeTruthy();
  });

  it("K5-4: Korean host-notice prose keeps words and 이 페이지 together", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");
    expect(css).toMatch(/\.host-notice-text:lang\(ko\) p \{[^}]*word-break: keep-all;/);
    const common = JSON.parse(
      readFileSync(join(process.cwd(), "extension/webview/l10n/common.ko.json"), "utf8"),
    );
    expect(common["common.host.alone"]).toContain("이\u00a0페이지");
  });

  it("offers Preview again in the notice only while no way forward on the page does", () => {
    const where = () =>
      screen
        .getAllByRole("button", { name: "Preview again" })
        .map((button) => button.closest(".rv-banner, .rv-way-row")!.classList[0]);
    const refused = refusedState("30–31", "30–31");
    show("en", refused);
    expect(where()).toEqual(["rv-way-row"]);
    // Another file is chosen: the ways stand beside the refused one, which is not shown.
    const other = refused.preview.files.findIndex(({ action }) => action !== "refused");
    fireEvent.click(document.querySelectorAll(".rv-item-btn")[other]!);
    expect(document.querySelector(".rv-ways")).toBeNull();
    expect(where()).toEqual(["rv-banner"]);
    cleanup();
    refused.preview.ways = refused.preview.ways.filter(
      ({ label }) => label.code !== "revert.way.again",
    );
    show("en", refused);
    expect(where()).toEqual(["rv-banner"]);
  });

  it("P2-12: the refusal is a bold reason, a plain account and a bold outcome", () => {
    show("en", refusedState("30–31", "30–31"));
    const banner = screen.getByRole("alert");
    const paragraphs = banner.querySelectorAll("p");
    // `Preview again` stands among the ways forward.
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]!.className).toContain("rv-strong");
    expect(paragraphs[0]!.textContent).toBe("Refused: src/commands/add.ts changed after #14.");
    expect(paragraphs[1]!.className).not.toContain("rv-strong");
    expect(paragraphs[1]!.textContent).toMatch(
      /^You changed lines 30–31 at .* so LEMON stopped before writing anything\. Nothing was changed\.$/,
    );
    expect(paragraphs[1]!.querySelector("strong")!.textContent).toBe("Nothing was changed.");
  });

  it("RV18: a change made between the edits is told as one, in both languages", () => {
    const between = (by: string, actor: string): RevertState => {
      const state = refusedState("30–31", "30–31");
      state.preview.refusal = {
        code: "revert.refused.betweenEdit",
        args: { path: "src/commands/add.ts", number: 14, by, lines: "30–31", time: SAVED_AT },
        text: "",
      };
      const right = state.preview.files.find((f) => f.action === "refused")!.conflict!.right;
      right.actor = actor;
      right.label = {
        code: by === "You" ? "revert.conflict.thenSave" : "revert.conflict.thenChange",
        args: { by, time: SAVED_AT },
        text: "",
      };
      const codes: Record<string, string> = {
        "revert.way.hunksEffect": "revert.way.hunksEffectBetween",
        "revert.way.othersEffect": "revert.way.othersKeep",
      };
      state.preview.ways = state.preview.ways.map((way) => ({
        ...way,
        effect: { ...way.effect, code: codes[way.effect.code] ?? way.effect.code },
      }));
      return state;
    };
    const { container } = show("en", between("You", "person"));
    const said = screen.getByRole("alert").textContent ?? "";
    expect(said).toContain(
      "src/commands/add.ts was also changed between the edits being reverted.",
    );
    expect(said).toContain("You changed lines 30–31 at");
    expect(said).toContain("would also undo that change");
    expect(
      screen.getByText(
        sentence(
          "keeps the change made in between at lines 30–31 and reverts the 2 other changes that nothing overlaps",
        ),
      ),
    ).toBeTruthy();
    expect(screen.getByText("keeps src/commands/add.ts as it is now")).toBeTruthy();
    expect(
      screen.getByText("what the change left, and what was there before its next edit"),
    ).toBeTruthy();
    expect(container.querySelectorAll(".rv-col-head")[1]!.textContent).toMatch(
      /Then, your save at /,
    );
    cleanup();
    // The mark is that of who made this file's change, not of the first refused file's.
    const codex = show("en", between("Codex", "codex"));
    const head = codex.container.querySelectorAll(".rv-col-head")[1]!;
    expect(head.textContent).toMatch(/Then, Codex's change at /);
    expect(head.querySelector(".actor-codex")).toBeTruthy();
    cleanup();
    const korean = show("ko", between("You", "person"));
    const koSaid = screen.getByRole("alert").textContent ?? "";
    expect(koSaid).toContain("되돌리려는 수정들 사이에도 바뀌었습니다.");
    expect(koSaid).toContain("30–31번 줄을 직접 바꿨습니다");
    expect(korean.container.querySelectorAll(".rv-col-head")[1]!.textContent).toMatch(/그 뒤\(/);
    expect(
      screen.getByText(
        sentence(/^그 사이 30–31번 줄에 생긴 변경은 남기고 겹치지 않는 다른 변경 2개를/),
      ),
    ).toBeTruthy();
  });

  it("P2-12: only the lines the later change added carry a +", () => {
    const state = refusedState("30–31", "30–31");
    const file = state.preview.files.find((f) => f.action === "refused")!;
    file.conflict!.left.lines = ["same", "old"];
    file.conflict!.right.lines = ["same", "new"];
    const { container } = show("en", state);
    const right = container.querySelectorAll(".rv-compare-col")[1]!;
    const marks = [...right.querySelectorAll(".rv-dl")].map((row) => [
      row.querySelector("pre")!.textContent,
      row.querySelector(".rv-sg")!.textContent,
    ]);
    expect(marks).toEqual([
      ["same", " "],
      ["new", "+"],
    ]);
  });
});

describe("G8-PAGEPOL-1 the Revert tab subtitle and heads", () => {
  const about = {
    actors: ["claude-code"],
    at: Date.UTC(2026, 11, 18, 5, 12, 0),
    workspace: "expense-cli",
    branch: "main" as string | null,
  };
  const refused = (change: Partial<RevertState> = {}): RevertState => {
    const preview = refusedPreview();
    return {
      now: NOW,
      host: "local",
      workspace: "ws-1",
      preview: { ...preview, about },
      stage: "refused",
      recheckedAt: NOW,
      result: null,
      selected: "src/commands/add.ts",
      from: "changes",
      ...change,
    };
  };
  const show = (language: "en" | "ko", state: RevertState) => {
    setCatalog(language, language === "en" ? enCatalog : koCatalog, { revert: "Ctrl+Enter" });
    return render(
      <RevertPage
        language={language}
        state={state}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
  };

  it("says who made the change, when, where and where the revert was opened from", () => {
    show("en", refused());
    const sub = document.querySelector(".rv-sub")!;
    expect(sub.textContent).toBe(
      `CClaude Code·ended ${local("en", about.at)}·2 files in expense-cli on main·opened from Changes`,
    );
    expect(sub.querySelector(".mark.actor-claude-code")).toBeTruthy();
  });

  it("says the same in Korean, and leaves out what it does not know", () => {
    show("ko", refused());
    expect(document.querySelector(".rv-sub")!.textContent).toContain(
      "expense-cli의 main 브랜치, 파일 2개",
    );
    expect(document.querySelector(".rv-sub")!.textContent).toContain("변경 사항에서 열었음");
    cleanup();
    show(
      "en",
      refused({
        from: undefined,
        preview: { ...refusedPreview(), about: { ...about, branch: null, at: null } },
      }),
    );
    expect(document.querySelector(".rv-sub")!.textContent).toBe(
      "CClaude Code·2 files in expense-cli",
    );
    cleanup();
    // An older host sends no `about`: no subtitle, nothing broken.
    show("en", refused({ preview: refusedPreview(), from: undefined }));
    expect(document.querySelector(".rv-sub")).toBeNull();
  });

  it("names a tool that sends its events by its own label (section 3.1)", () => {
    const preview = { ...refusedPreview(), about: { ...about, actors: ["other"] } };
    for (const language of ["en", "ko"] as const) {
      show(language, refused({ preview, ownTool: "budget-bot" }));
      expect(document.querySelector(".rv-sub")!.textContent).toContain("budget-bot");
      cleanup();
    }
    show("en", refused({ preview }));
    expect(document.querySelector(".rv-sub")!.textContent).toContain("Another source");
  });

  it("puts C on the head of the agent's side and Y on the person's save", () => {
    show("en", refused());
    const heads = [...document.querySelectorAll(".rv-compare-col .rv-col-head")];
    expect(heads).toHaveLength(2);
    expect(heads[0]!.querySelector(".mark")!.textContent).toBe("C");
    expect(heads[1]!.querySelector(".mark")!.textContent).toBe("Y");
    expect(heads[1]!.querySelector(".mark.actor-person")).toBeTruthy();
  });
});

describe("G8-PAGEPOL-3 N-P2-6 the Revert buttons", () => {
  it("marks the apply button primary and sets no resting border color of its own", () => {
    setCatalog("en", enCatalog, { revert: "Ctrl+Enter" });
    render(
      <RevertPage
        language="en"
        state={{ now: NOW, host: "local", workspace: "ws-1", preview: okPreview() } as RevertState}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    const buttons = [...document.querySelectorAll<HTMLElement>(".rv-btn")];
    expect(buttons.filter((b) => b.classList.contains("primary"))).toHaveLength(1);
    expect(buttons.filter((b) => b.classList.contains("secondary")).length).toBeGreaterThan(0);
    const css = readFileSync(join(process.cwd(), "extension/webview/revert/revert.css"), "utf8");
    expect(/[.]rv-btn [{][^}]*border:/.test(css)).toBe(false);
    expect(/[.]rv-btn[.]secondary [{][^}]*border-color/.test(css)).toBe(false);
  });
});

it("P2-1: an icon stands in the middle of the first line of its words, in the title too", () => {
  setCatalog("en", enCatalog, {});
  for (const [preview, stage] of [
    [okPreview(), "rechecked"],
    [refusedPreview(), "refused"],
  ] as const) {
    const { container, unmount } = render(
      <RevertPage
        language="en"
        state={{ now: NOW, host: "local", workspace: "ws-1", preview, stage } as RevertState}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(iconsOffTheirLine(container)).toEqual([]);
    unmount();
  }
});

it.each(["en", "ko"] as const)("keeps every time and count in one piece (%s)", (language) => {
  setCatalog(language, language === "en" ? enCatalog : koCatalog, { revert: "Ctrl+Enter" });
  const styles = sheet("extension/webview/webview.css", "extension/webview/revert/revert.css");
  for (const [preview, stage] of [
    [okPreview(), "rechecked"],
    [refusedPreview(), "refused"],
  ] as const) {
    const { container, unmount } = render(
      <RevertPage
        language={language}
        state={{ now: NOW, host: "local", workspace: "ws-1", preview, stage } as RevertState}
        api={makeApi([])}
        subscribe={() => () => undefined}
      />,
    );
    expect(container.querySelector(".lm-keep")).not.toBeNull();
    expect(looseValues(container, styles)).toEqual([]);
    unmount();
  }
});
