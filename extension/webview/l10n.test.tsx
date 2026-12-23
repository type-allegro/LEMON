// @vitest-environment jsdom
// The webview shell and its t() (docs/extension.md sections 6.13 and 23): `ready` once, the catalog
// and language of `init`, a language change without a reload, the newest full state, and the page
// of each view.
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Coded } from "../src/shared/journal";
import type { ToWebview, WebviewView } from "../src/shared/messages";
import { App, isView, type PageApi, type PageProps } from "./App";
import { currentLanguage, formatDate, formatNumber, keyLabel, setCatalog, t, tc } from "./l10n";

vi.mock("./session/SessionPage", () => ({ SessionPage: page("session") }));
vi.mock("./map/MapViewPage", () => ({ MapViewPage: page("mapView") }));
vi.mock("./map/MapTabPage", () => ({ MapTabPage: page("map") }));
vi.mock("./changes/ChangesPage", () => ({ ChangesPage: page("changes") }));
vi.mock("./impact/ImpactPage", () => ({ ImpactPage: page("impact") }));
vi.mock("./revert/RevertPage", () => ({ RevertPage: page("revert") }));
vi.mock("./runs/RunPage", () => ({ RunPage: page("run") }));

/** A page that shows its view, the language and one translated key, and counts its mounts. */
function page(view: string) {
  return function Page({ language, subscribe }: PageProps<unknown>) {
    const [mounted] = useMountCount();
    const [signals, setSignals] = useState<string[]>([]);
    useEffect(() => subscribe((s) => setSignals((all) => [...all, s.type])), [subscribe]);
    return (
      <section aria-label={view}>
        <h1>{t("session.title")}</h1>
        <p data-testid="language">{language}</p>
        <p data-testid="mounts">{String(mounted)}</p>
        <p data-testid="signals">{signals.join(",")}</p>
      </section>
    );
  };
}

let mounts = 0;
function useMountCount(): [number] {
  const first = useRef<number | null>(null);
  if (first.current === null) first.current = ++mounts;
  return [first.current];
}

const CATALOGS = {
  en: {
    "session.title": "Sessions",
    "common.loading": "Loading…",
    "common.unavailable.session": "The session window could not be shown.",
    "common.unavailable.retry": "Try again",
    "risk.network": "{tool} wants the network",
  },
  ko: {
    "session.title": "세션",
    "common.loading": "불러오는 중…",
    "common.unavailable.session": "세션 창을 표시할 수 없습니다.",
    "common.unavailable.retry": "다시 시도",
    "risk.network": "{tool|이/가} 네트워크를 쓰려고 합니다",
  },
};

function standIn(): PageApi & { posted: unknown[] } {
  const posted: unknown[] = [];
  return {
    posted,
    postMessage: (m) => posted.push(m),
    getState: () => undefined,
    setState: () => undefined,
  };
}

function send(message: ToWebview | { type: string }) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: message }));
  });
}

const init = (language: "en" | "ko"): ToWebview => ({
  type: "init",
  language,
  catalog: CATALOGS[language],
  keys: { approve: "Alt+A" },
});
const state = (rev: number): ToWebview =>
  ({ type: "state", rev, state: { now: 1 } }) as unknown as ToWebview;

afterEach(() => {
  cleanup();
  setCatalog("en", {});
});

describe("t()", () => {
  it("formats with the catalog and the language of the last init", () => {
    setCatalog("ko", { "files#other": "파일 {count}개", x: "{n}" }, { approve: "Alt+A" });
    expect(currentLanguage()).toBe("ko");
    expect(t("files", { count: 3 })).toBe("파일 3개");
    expect(t("x", { n: 12000 })).toBe("12,000");
    expect(t("missing.key")).toBe("missing.key");
    expect(keyLabel("approve")).toBe("Alt+A");
    expect(formatNumber(0.58, { style: "percent" })).toBe("58%");
    setCatalog("en", { "files#one": "{count} file", "files#other": "{count} files" });
    expect(t("files", { count: 1 })).toBe("1 file");
  });

  it("puts the particle of a Korean message after the word before it", () => {
    setCatalog("ko", {
      "a.by": "{by|이/가} 바꿈",
      "a.path": "{path|을/를} 읽음",
      "a.name": "{name|은/는} 없음",
      "a.with": "{x|와/과} 연결",
      "a.to": "{x|으로/로} 이동",
    });
    expect(t("a.by", { by: "사용자" })).toBe("사용자가 바꿈");
    expect(t("a.by", { by: "#14" })).toBe("#14가 바꿈");
    expect(t("a.path", { path: "src/a.ts" })).toBe("src/a.ts를 읽음");
    expect(t("a.by", { by: "Claude Code" })).toBe("Claude Code가 바꿈");
    expect(t("a.name", { name: "파일" })).toBe("파일은 없음");
    expect(t("a.with", { x: "파일" })).toBe("파일과 연결");
    expect(t("a.to", { x: "서울" })).toBe("서울로 이동");
    expect(t("a.to", { x: "세션" })).toBe("세션으로 이동");
    expect(t("a.by", { by: "" })).toBe("가 바꿈");
    // A host sentence of a code the catalog knows takes its particle the same way.
    expect(tc({ code: "a.by", args: { by: "파일" }, text: "File changed it" })).toBe("파일이 바꿈");
  });

  it("writes a time in the chosen language and the local time zone, not in UTC", () => {
    const at = Date.UTC(2026, 11, 18, 8, 33, 35);
    setCatalog("ko", { "a.at": "{time, time}에 바꿈" });
    expect(t("a.at", { time: at })).toBe(
      new Intl.DateTimeFormat("ko", { timeStyle: "short" }).format(at) + "에 바꿈",
    );
    expect(formatDate(at, { timeStyle: "short" })).toBe(
      new Intl.DateTimeFormat("ko", { timeStyle: "short" }).format(at),
    );
    expect(t("a.at", { time: at })).not.toContain("UTC");
  });

  it("shows a host sentence by its code, or the host's English text for a code it lacks", () => {
    setCatalog("ko", CATALOGS.ko);
    const known: Coded = {
      code: "risk.network",
      args: { tool: "Codex" },
      text: "Codex wants the network",
    };
    expect(tc(known)).toBe("Codex가 네트워크를 쓰려고 합니다");
    expect(tc({ ...known, code: "risk.other" })).toBe("Codex wants the network");
  });
});

describe("App", () => {
  it("posts ready once and shows only a spinner before init", () => {
    const api = standIn();
    const { container, rerender } = render(<App api={api} view="session" />);
    rerender(<App api={api} view="session" />);
    expect(api.posted).toEqual([{ type: "ready" }]);
    expect(container.querySelector(".codicon-loading")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says Loading in the chosen language until the first state", () => {
    render(<App api={standIn()} view="session" />);
    send(init("ko"));
    expect(screen.getByRole("status").textContent).toContain("불러오는 중…");
    expect(document.documentElement.lang).toBe("ko");
  });

  it("routes each view to its page", () => {
    const views: WebviewView[] = [
      "session",
      "mapView",
      "map",
      "changes",
      "impact",
      "revert",
      "run",
    ];
    for (const view of views) {
      render(<App api={standIn()} view={view} />);
      send(init("en"));
      send(state(1));
      expect(screen.getByRole("region", { name: view })).toBeTruthy();
      cleanup();
    }
    expect(isView("session")).toBe(true);
    expect(isView("episode")).toBe(false);
  });

  it("changes the language of a page without a reload and keeps the page mounted", () => {
    render(<App api={standIn()} view="session" />);
    send(init("en"));
    send(state(1));
    expect(screen.getByRole("heading").textContent).toBe("Sessions");
    const mounted = screen.getByTestId("mounts").textContent;
    send(init("ko"));
    expect(screen.getByRole("heading").textContent).toBe("세션");
    expect(screen.getByTestId("language").textContent).toBe("ko");
    expect(screen.getByTestId("mounts").textContent).toBe(mounted);
  });

  it("keeps the newest state and passes focus and key messages to the page", () => {
    render(<App api={standIn()} view="session" />);
    send(init("en"));
    send(state(2));
    send(state(1));
    send({ type: "other" });
    send({ type: "key", command: "approve" });
    send({ type: "focus", target: "composer" });
    expect(screen.getByTestId("signals").textContent).toBe("key,focus");
  });

  it("shows the reason of unavailable in the chosen language in place of the page", () => {
    render(<App api={standIn()} view="session" />);
    send(init("ko"));
    send(state(1));
    send({
      type: "unavailable",
      reason: { code: "risk.network", args: { tool: "Codex" }, text: "Codex wants the network" },
    });
    expect(screen.getByRole("heading").textContent).toBe("세션 창을 표시할 수 없습니다.");
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Codex가 네트워크를 쓰려고 합니다");
    send(state(2));
    expect(screen.getByRole("region", { name: "session" })).toBeTruthy();
  });
});
