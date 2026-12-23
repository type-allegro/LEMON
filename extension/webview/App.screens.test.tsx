// @vitest-environment jsdom
// Two screens of G8-MAPPOL-3 round 2 and the screenshot guard they meet (extension/test/suite/
// shots.ts notTheScreen refuses a webview whose audit answer has `busy`, which audit/index.ts sets
// from `[aria-busy="true"]`, so no frame of a page that has not finished drawing is ever saved):
// - the Project Map while the host reads the project for the first time is a screen, not a loading
//   state: a progress bar inside a polite status, without aria-busy;
// - a page whose state the host, while it runs, could not give says what could not be shown, why,
//   and offers Try again (docs/extension.md section 6.10), as the host notice alone is laid out.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FromWebview, ToWebview, WebviewView } from "../src/shared/messages";
import { WEBVIEW_VIEWS } from "../src/shared/messages";
import { App, type PageApi } from "./App";
import { AUDIT_REQUEST, answerAudits, type AuditAnswer } from "./audit";
import { MapTabPage } from "./map/MapTabPage";
import { loadMapCatalog, makeApi, makeBus, makeTabState } from "./map/testFixtures";

const catalog = (lang: "en" | "ko") =>
  Object.assign(
    {},
    ...Object.values(
      lang === "en"
        ? import.meta.glob<Record<string, string>>("./l10n/*.en.json", {
            eager: true,
            import: "default",
          })
        : import.meta.glob<Record<string, string>>("./l10n/*.ko.json", {
            eager: true,
            import: "default",
          }),
    ),
  ) as Record<string, string>;

let stop: (() => void) | null = null;
beforeEach(() => {
  document.body.dataset.testAudit = "on";
});
afterEach(() => {
  stop?.();
  stop = null;
  delete document.body.dataset.testAudit;
  cleanup();
});

/** The `busy` of the audit answer the page gives now, as the screenshots read it. */
async function busyNow(): Promise<boolean> {
  const answers: AuditAnswer[] = [];
  stop?.();
  stop = answerAudits(
    (answer) => answers.push(answer),
    "test",
    () => ({
      texts: 1,
      ellipsis: 0,
      findings: [],
    }),
  );
  window.dispatchEvent(new MessageEvent("message", { data: { type: AUDIT_REQUEST, id: "busy" } }));
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))),
  );
  expect(answers).toHaveLength(1);
  return answers[0]!.busy;
}

function mountApp(view: WebviewView) {
  const posted: FromWebview[] = [];
  const api: PageApi = {
    postMessage: (message) => posted.push(message),
    getState: () => undefined,
    setState: () => undefined,
  };
  const utils = render(<App api={api} view={view} />);
  const send = (message: ToWebview) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: message }));
    });
  return { ...utils, posted, send };
}

const init = (language: "en" | "ko"): ToWebview => ({
  type: "init",
  language,
  catalog: catalog(language),
  keys: {},
});

const loadFailed = {
  code: "map.unavailable.loadFailed",
  args: {},
  text: "The LEMON host did not send the Project Map of this folder.",
};
const noHost = {
  code: "changes.error.noHost",
  args: {},
  text: "LEMON is not connected to its host yet.",
};

describe("the screenshot guard still refuses every loading state", () => {
  it("refuses the App's loading paragraph, before init and while no state came", async () => {
    const { container, send } = mountApp("map");
    expect(container.querySelector("p.quiet.loading")).not.toBeNull();
    expect(await busyNow()).toBe(true);
    send(init("en"));
    const loading = container.querySelector("p.quiet.loading");
    expect(loading?.textContent).toContain("Loading…");
    expect(await busyNow()).toBe(true);
  });

  it("refuses any region that says it is busy, named by no scene", async () => {
    render(
      <section aria-label="Somewhere">
        <div role="status" aria-busy="true">
          Reading the project
        </div>
      </section>,
    );
    expect(await busyNow()).toBe(true);
  });

  it("takes the map while the host reads the project, and the page that could not be shown", async () => {
    loadMapCatalog("en");
    const state = makeTabState({ selected: null, node: null });
    const graph = { ...state.graph!, nodes: [], edges: [], indexing: { done: 180, total: 443 } };
    render(
      <MapTabPage
        language="en"
        state={{ ...state, graph }}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
    expect(await busyNow()).toBe(false);
    cleanup();
    const { send } = mountApp("map");
    send(init("en"));
    send({ type: "unavailable", reason: loadFailed });
    expect(await busyNow()).toBe(false);
  });
});

describe("the map while the host reads the project for the first time", () => {
  function reading(done: number, total: number, language: "en" | "ko" = "en") {
    loadMapCatalog(language);
    const state = makeTabState({ selected: null, node: null });
    const graph = { ...state.graph!, nodes: [], edges: [], indexing: { done, total } };
    return render(
      <MapTabPage
        language={language}
        state={{ ...state, graph }}
        api={makeApi()}
        subscribe={makeBus().subscribe}
      />,
    );
  }

  it("is a progress bar of the files read, inside a polite status, with no aria-busy", () => {
    const { container } = reading(180, 443);
    expect(container.querySelector("[aria-busy]")).toBeNull();
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live") ?? "polite").toBe("polite");
    expect(within(status).getByRole("heading").textContent).toBe("Indexing files: 180 of 443…");
    const bar = within(status).getByRole("progressbar", { name: "180 of 443 files" });
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("443");
    expect(bar.getAttribute("aria-valuenow")).toBe("180");
    const fill = bar.querySelector<HTMLElement>(".lm-progress-fill");
    expect(parseFloat(fill!.style.width)).toBeCloseTo((180 / 443) * 100, 1);
  });

  it("names one file in the singular", () => {
    reading(0, 1);
    expect(screen.getByRole("progressbar", { name: "0 of 1 file" })).toBeTruthy();
  });

  it("names the count in Korean", () => {
    reading(180, 443, "ko");
    expect(screen.getByRole("progressbar", { name: "파일 443개 중 180개" })).toBeTruthy();
  });

  it("has no value while the host has not counted the files", () => {
    const { container } = reading(0, 0);
    expect(container.querySelector("[aria-busy]")).toBeNull();
    const bar = screen.getByRole("progressbar", { name: "Indexing workspace files…" });
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.hasAttribute("aria-valuemax")).toBe(false);
    expect(bar.classList.contains("lm-progress-indeterminate")).toBe(true);
  });

  it("draws the bar in the theme's progress color, outlined in High Contrast, still with reduced motion", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/map/map.css"), "utf8");
    const rule = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    expect(rule(".lm-progress")).toContain("--lm-progress: var(--vscode-progressBar-background");
    expect(rule(".lm-progress-fill")).toContain("background: var(--lm-progress);");
    // The track is a tint of the fill's own color, never a border color equal to it in High Contrast.
    expect(rule(".lm-progress")).toContain(
      "color-mix(in srgb, var(--lm-progress) 22%, transparent)",
    );
    expect(rule(".lm-progress")).toContain("outline: 1px solid var(--vscode-contrastBorder");
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/\.lm-progress-indeterminate \.lm-progress-fill \{\s*animation: none;/);
  });
});

describe("a page whose state the host could not give", () => {
  it("names what the Project Map could not show, gives the reason and offers Try again", () => {
    const { posted, send } = mountApp("map");
    send(init("en"));
    send({ type: "unavailable", reason: loadFailed });
    const main = screen.getByRole("main", { name: "The Project Map could not be shown." });
    expect(main.classList.contains("unavailable")).toBe(true);
    expect(main.getAttribute("data-unavailable")).toBe("map.unavailable.loadFailed");
    expect(main.querySelector(".unavailable-icon.codicon-warning")).not.toBeNull();
    expect(within(main).getByRole("status").textContent).toBe(
      "The LEMON host did not send the Project Map of this folder.",
    );
    expect(screen.queryByText("LEMON is unavailable")).toBeNull();
    const before = posted.length;
    fireEvent.click(within(main).getByRole("button", { name: "Try again" }));
    expect(posted.slice(before)).toEqual([{ type: "ready" }]);
    fireEvent.click(within(main).getByRole("button", { name: "Show log" }));
    expect(posted.slice(before)).toEqual([{ type: "ready" }, { type: "showLog" }]);
    expect(within(main).queryByRole("button", { name: "Start LEMON host" })).toBeNull();
  });

  it("says it in Korean in the Changes tab", () => {
    const { send } = mountApp("changes");
    send(init("ko"));
    // changes.error.noHost is a key of the extension's bundle: the panel sends its Korean text.
    send({
      type: "unavailable",
      reason: { ...noHost, text: "LEMON이 아직 호스트에 연결되지 않았습니다." },
    });
    const main = screen.getByRole("main", { name: "변경 사항을 표시할 수 없습니다." });
    expect(within(main).getByRole("status").textContent).toBe(
      "LEMON이 아직 호스트에 연결되지 않았습니다.",
    );
    expect(within(main).getByRole("button", { name: "다시 시도" })).toBeTruthy();
  });

  it.each(WEBVIEW_VIEWS)("has a heading of its own in the %s view, in both languages", (view) => {
    for (const language of ["en", "ko"] as const) {
      const { send, unmount } = mountApp(view);
      send(init(language));
      send({ type: "unavailable", reason: loadFailed });
      const heading = screen.getByRole("heading", { level: 1 }).textContent ?? "";
      expect(heading).not.toMatch(/^common\./);
      expect(heading).toBe(
        catalog(language)[
          view === "mapView" ? "common.unavailable.map" : `common.unavailable.${view}`
        ],
      );
      unmount();
    }
  });

  it("gives way to the state the panel sends once it can", () => {
    loadMapCatalog("en");
    const { send } = mountApp("map");
    send(init("en"));
    send({ type: "unavailable", reason: loadFailed });
    send({ type: "state", rev: 1, state: makeTabState() });
    expect(screen.queryByRole("main", { name: "The Project Map could not be shown." })).toBeNull();
  });

  it("stands as the host notice alone does: centred, with the same measures", () => {
    const css = readFileSync(join(process.cwd(), "extension/webview/HostNotice.css"), "utf8");
    const block = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    const alone = block(".host-notice-alone");
    const page = block(".unavailable");
    for (const property of [
      "flex-direction: column",
      "align-items: center",
      "justify-content: center",
      "gap: 12px",
      "min-height: 100vh",
      "padding: 32px 24px",
      "text-align: center",
    ]) {
      expect(alone, property).toContain(property);
      expect(page, property).toContain(property);
    }
    expect(block(".unavailable > .codicon.unavailable-icon")).toContain(
      block(".host-notice-alone > .codicon.host-notice-icon").match(/font-size: [^;]+;/)![0],
    );
    const webview = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");
    expect(webview).not.toMatch(/\n\.unavailable[ ,{]/);
  });
});
