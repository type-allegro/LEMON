// @vitest-environment jsdom
// P4 & P13 (docs/extension.md section 12.10): side panel buttons post section 23 messages,
// and selected module, file and cluster render the regions of map-{modules,files,clusters}-*.png.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MapPage, MapTabPage } from "./MapTabPage";
import {
  budgetNodeResult,
  clusteredGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
} from "./testFixtures";
import { mapFileCount } from "../../src/shared/mapSummary";
import type { HostReach, MapTabState } from "../../src/shared/messages";

afterEach(cleanup);

describe("P4 & P13: Project Map side panel", () => {
  it("P4: pressing each button on a selected module sends the contract 23 message", () => {
    loadMapCatalog("en");
    const api = makeApi();
    const state = makeTabState();
    render(<MapTabPage language="en" state={state} api={api} subscribe={makeBus().subscribe} />);

    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    expect(api.posted).toContainEqual({
      type: "mapOpen",
      host: "local",
      workspace: "ws-expense",
      node: "m:src/budget/",
    });

    fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
    expect(api.posted).toContainEqual({
      type: "reveal",
      workspace: "ws-expense",
      path: "src/budget",
    });

    fireEvent.click(screen.getByRole("button", { name: "All changes" }));
    expect(api.posted).toContainEqual({
      type: "openTab",
      tab: "changes",
      host: "local",
      workspace: "ws-expense",
      scope: { node: "m:src/budget/" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    expect(api.posted).toContainEqual({
      type: "showDiff",
      host: "local",
      workspace: "ws-expense",
      version: 101,
    });

    fireEvent.click(screen.getByRole("button", { name: "Revert…" }));
    expect(api.posted).toContainEqual({
      type: "revertPreview",
      host: "local",
      workspace: "ws-expense",
      target: { kind: "file", path: "src/budget/limits.ts", tree: "" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Open Impact" }));
    expect(api.posted).toContainEqual({
      type: "openTab",
      tab: "impact",
      host: "local",
      workspace: "ws-expense",
      paths: ["src/budget/limits.ts", "src/budget/alerts.ts"],
    });

    fireEvent.click(screen.getByRole("button", { name: "Run 1 related test" }));
    expect(api.posted).toContainEqual({
      type: "runTests",
      host: "local",
      workspace: "ws-expense",
      commands: ["npm test -- budget cli csv"],
    });

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(api.posted).toContainEqual({
      type: "decide",
      host: "local",
      workspace: "ws-expense",
      action: "confirm",
      id: 7,
    });

    fireEvent.click(screen.getByRole("button", { name: "Change…" }));
    expect(api.posted).toContainEqual({
      type: "decide",
      host: "local",
      workspace: "ws-expense",
      action: "replace",
      id: 7,
    });

    fireEvent.click(screen.getByRole("button", { name: "Open episode #14" }));
    expect(api.posted).toContainEqual({
      type: "select",
      host: "local",
      session: 14,
      target: { episode: 14 },
    });

    // Impact highlight toggle highlights impacted nodes on the canvas (P9)
    fireEvent.click(screen.getByRole("button", { name: "Highlight impact" }));
    expect(document.querySelector('button[data-node="m:src/commands/"]')?.className).toContain(
      "lm-node-impacted",
    );
  });

  it("P13: renders module, file and cluster side-panel regions matching the mockups", () => {
    loadMapCatalog("en");

    // 1. Module panel (map-modules-*.png)
    const mod = render(
      <MapTabPage
        language="en"
        state={makeTabState()}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const aside = screen.getByRole("complementary", { name: "Selected Module" });
    expect(aside.textContent).toContain("src/budget");
    expect(aside.textContent).toContain("expense add");
    expect(aside.textContent).toContain("expense import");
    expect(aside.textContent).toContain("npm test -- budget cli csv");
    expect(aside.textContent).toContain("Agent claim");
    expect(aside.textContent).toContain("Limits reset on the 1st of each month");
    mod.unmount();

    // 2. File panel (map-files-*.png)
    const fileDetail = {
      ...budgetNodeResult(),
      node: makeNode({
        id: "f:src/commands/add.ts",
        level: "file",
        path: "src/commands/add.ts",
        name: "add.ts",
        openable: false,
      }),
      files: ["src/commands/add.ts"],
    };
    const fileApi = makeApi();
    const fileView = render(
      <MapTabPage
        language="en"
        state={makeTabState({ selected: "f:src/commands/add.ts", node: fileDetail })}
        api={fileApi}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(screen.getByRole("complementary", { name: "Selected File" }).textContent).toContain(
      "src/commands/add.ts",
    );
    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    expect(fileApi.posted).toContainEqual({
      type: "openFile",
      host: "local",
      workspace: "ws-expense",
      tree: "",
      path: "src/commands/add.ts",
    });
    fileView.unmount();

    // 3. Clustered workspace panel (map-clusters-*.png) with HOW N FILES STAY READABLE and Not drawn
    const clApi = makeApi();
    const clGraph = clusteredGraph(true);
    render(
      <MapTabPage
        language="en"
        state={makeTabState({
          graph: clGraph,
          selected: "m:packages/budget/limits/",
          node: {
            ...budgetNodeResult(),
            node: makeNode({
              id: "m:packages/budget/limits/",
              level: "module",
              path: "packages/budget/limits",
              name: "limits",
              files: 12,
              openable: true,
            }),
          },
        })}
        api={clApi}
        subscribe={makeBus().subscribe}
      />,
    );
    // As many files as the toolbar counts, the Other files boxes and the modules of an open
    // cluster with them: the clusters' own sum said another number beside it (G8-DESIGN-5 N5-P2-20).
    const counted = mapFileCount(clGraph).toLocaleString("en");
    expect(document.body.textContent).toContain(`How ${counted} files stay readable`);
    expect(document.querySelector(".lm-info-btn")?.textContent).toContain(`${counted} files`);
    expect(document.body.textContent).toContain("At most 24 clusters");
    expect(document.body.textContent).toContain("Not drawn:");
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(clApi.posted).toContainEqual({ type: "mapEditExclude" });
  });

  it("P16: a map of the first 50 000 source files says how many there are, in both languages", () => {
    const says = (language: "en" | "ko", totalSources?: number) => {
      loadMapCatalog(language);
      const graph = { ...clusteredGraph(true), ...(totalSources ? { totalSources } : {}) };
      const page = render(
        <MapTabPage
          language={language}
          state={makeTabState({ graph })}
          api={makeApi()}
          subscribe={makeBus().subscribe}
        />,
      );
      const boxes = [...document.querySelectorAll(".lm-excluded")].map((box) => box.textContent);
      page.unmount();
      return boxes;
    };
    const [en, left] = says("en", 61_204);
    expect(en).toBe("This workspace has 61,204 source files; the map shows 50,000.");
    expect(left).toContain("Not drawn:");
    expect(says("ko", 61_204)[0]).toBe(
      "이 작업 영역에는 소스 파일이 61,204개 있습니다. 맵에는 50,000개만 표시됩니다.",
    );
    // A map of every source file has the one box it had.
    expect(says("en")).toEqual([left]);
    loadMapCatalog("en");
  });

  it("P15: embedded MapPage shows Open in tab button and posts openTab", () => {
    loadMapCatalog("en");
    const api = makeApi();
    render(
      <MapPage
        embedded
        language="en"
        state={makeTabState()}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));
    expect(api.posted).toContainEqual({
      type: "openTab",
      tab: "map",
      host: "local",
      workspace: "ws-expense",
      node: "m:src/budget/",
    });
  });
});

describe("RM18: the writes of the map while its computer does not answer (sections 6.10 and 15.4)", () => {
  const WRITES = {
    en: ["Confirm", "Change…", "Revert…", "Change"],
    ko: ["확정", "변경…", "되돌리기…", "변경"],
  };
  const NOTICE = {
    en: "On desktop · it does not answer: Confirm, Change…, Revert and Exclude are off until it is back.",
    ko: "데스크톱에서 · 응답이 없습니다. 돌아올 때까지 확정, 변경, 되돌리기, 제외 설정을 쓸 수 없습니다.",
  };
  const state = (over: Partial<MapTabState>) => {
    const shown = makeTabState(over);
    return {
      ...shown,
      graph: { ...shown.graph, excluded: { patterns: ["dist/**"], files: 6 } },
    };
  };
  const mount = (lang: "en" | "ko", over: Partial<MapTabState>) => {
    loadMapCatalog(lang);
    const api = makeApi();
    render(
      <MapTabPage language={lang} state={state(over)} api={api} subscribe={makeBus().subscribe} />,
    );
    const sent = api.posted.length;
    const buttons = WRITES[lang].map(
      (name) => screen.getByRole("button", { name }) as HTMLButtonElement,
    );
    return { buttons, posted: () => api.posted.slice(sent) };
  };
  const notice = { code: "map.notice.desktopDown", args: {}, text: "" };

  it.each(["en", "ko"] as const)(
    "draws each off while desktop's link is down, with the reason (%s)",
    (lang) => {
      const { buttons, posted } = mount(lang, { host: "desktop", linkDown: true, notice });
      expect(screen.getByRole("alert").textContent).toBe(NOTICE[lang]);
      for (const button of buttons) {
        expect(button.disabled, button.textContent!).toBe(true);
        expect(button.title).toBe(NOTICE[lang]);
        expect(button.classList).toContain("rm-off");
        fireEvent.click(button);
      }
      expect(posted()).toEqual([]);
    },
  );

  it("draws none off while desktop answers, or on this computer", () => {
    for (const host of ["desktop", "local"]) {
      const { buttons } = mount("en", { host });
      for (const button of buttons) {
        expect(button.disabled, button.textContent!).toBe(false);
        expect(button.title).toBe("");
        expect(button.className).not.toContain("rm-off");
      }
      cleanup();
    }
  });

  it("draws the host's writes off while this computer's host does not run, and not the setting", () => {
    const { buttons } = mount("en", { reach: { state: "unreachable" } as HostReach });
    expect(buttons.map((button) => button.disabled)).toEqual([true, true, true, false]);
  });
});

describe("P4: Reveal says where it shows the file", () => {
  const button = (lang: "en" | "ko", revealsIn?: MapTabState["revealsIn"]) => {
    cleanup();
    loadMapCatalog(lang);
    const api = makeApi();
    render(
      <MapTabPage
        language={lang}
        state={makeTabState({ revealsIn })}
        api={api}
        subscribe={makeBus().subscribe}
      />,
    );
    const found = [...document.querySelectorAll<HTMLButtonElement>(".lm-p-actions button")].find(
      (item) => item.querySelector(".codicon-files"),
    )!;
    fireEvent.click(found);
    expect(api.posted.at(-1)).toMatchObject({ type: "reveal", path: "src/budget" });
    return [found.textContent, found.title];
  };

  it("in the Explorer, or outside the opened folder in the file manager", () => {
    expect(button("en")).toEqual(["Reveal", ""]);
    expect(button("en", "explorer")).toEqual(["Reveal", "Shows it in VS Code's Explorer."]);
    expect(button("en", "system")).toEqual([
      "Reveal in File Manager",
      "It is outside the opened folder, so the Explorer does not list it. Shows it in the file manager of this computer.",
    ]);
    expect(button("ko", "explorer")).toEqual([
      "탐색기에서 보기",
      "VS Code 탐색기에서 보여 줍니다.",
    ]);
    expect(button("ko", "system")).toEqual([
      "파일 관리자에서 보기",
      "열린 폴더 밖에 있어 탐색기에 나오지 않습니다. 이 컴퓨터의 파일 관리자에서 보여 줍니다.",
    ]);
  });
});

describe("F36: the side panel says of which files it denies a use (section 12.8)", () => {
  /** The sentence of IMPACT for a node a change of which reaches `files` other files. */
  const sentence = (lang: "en" | "ko", files: number | null, totalSources?: number) => {
    cleanup();
    loadMapCatalog(lang);
    const result = budgetNodeResult();
    const total = totalSources ? { totalSources } : {};
    const node = {
      ...result,
      ...total,
      impact:
        files === null
          ? null
          : {
              ...result.impact!,
              ...total,
              files: Array.from({ length: files }, (_, i) => ({
                path: `src/f${i}.ts`,
                distance: 1,
              })),
              tests: [],
              entries: [],
              commands: [],
              run: [],
            },
    };
    render(
      <MapTabPage
        language={lang}
        state={makeTabState({ node })}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    const section = [...document.querySelectorAll(".lm-p-sec")].find((item) =>
      item.querySelector(".codicon-target"),
    )!;
    return [...section.querySelectorAll("p")].map((item) => item.textContent);
  };

  it("when the folder has more source files than LEMON read, and only then", () => {
    const total = "This workspace has 61,204 source files; the map shows 50,000.";
    expect(sentence("en", null, 61_204)).toEqual([
      `No downstream impact found statically in the source files LEMON read. ${total}`,
    ]);
    expect(sentence("en", 0, 61_204)).toEqual([
      `No other file LEMON read uses this code, so a change here reaches none of them. ${total}`,
    ]);
    expect(sentence("en", 1, 61_204)).toEqual([
      `Of the source files LEMON read, a change here can reach 1 file, which is not an entry point or a test. ${total}`,
    ]);
    expect(sentence("en", 3, 61_204)).toEqual([
      `Of the source files LEMON read, a change here can reach 3 files; none is an entry point or a test. ${total}`,
    ]);
    const all = "이 작업 영역에는 소스 파일이 61,204개 있습니다. 맵에는 50,000개만 표시됩니다.";
    expect(sentence("ko", null, 61_204)).toEqual([
      `LEMON이 읽은 소스 파일 안에서는 정적 분석으로 하위 영향이 발견되지 않았습니다. ${all}`,
    ]);
    expect(sentence("ko", 0, 61_204)).toEqual([
      `LEMON이 읽은 소스 파일 중에는 이 코드를 쓰는 다른 파일이 없어, 여기를 바꿔도 그 파일들에는 닿지 않습니다. ${all}`,
    ]);
    expect(sentence("ko", 3, 61_204)).toEqual([
      `LEMON이 읽은 소스 파일 중에서는 여기를 바꾸면 파일 3개에 닿을 수 있지만, 그중 진입점이나 테스트는 없습니다. ${all}`,
    ]);

    expect(sentence("en", null)).toEqual(["No downstream impact found statically."]);
    expect(sentence("en", 0)).toEqual([
      "No other file in the map uses this code, so a change here reaches no other file.",
    ]);
    expect(sentence("en", 3)).toEqual([
      "A change here can reach 3 files; none is an entry point or a test.",
    ]);
    expect(sentence("ko", 0)).toEqual([
      "맵에서 이 코드를 쓰는 다른 파일이 없어, 여기를 바꿔도 다른 파일에 닿지 않습니다.",
    ]);
  });
});
