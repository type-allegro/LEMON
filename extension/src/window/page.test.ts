// The HTML of the contract 2 webviews (docs/extension.md sections 23.1 and 24.1): the Content
// Security Policy, the codicon stylesheet and the view.
import { describe, expect, it } from "vitest";
import { emptySessionState, WINDOW_COMMANDS, sessionBanners } from "./index";
import { selectionOf, windowMessage } from "./messages";
import { newNonce, pageCsp, pageHtml } from "./page";

describe("session window page", () => {
  const html = pageHtml({
    view: "session",
    language: "ko",
    cspSource: "vscode-resource:",
    nonce: "abc123",
    script: "vscode-resource:/media/webview.js",
    style: "vscode-resource:/media/webview.css",
    codicons: "vscode-resource:/media/codicons/codicon.css",
  });

  it("allows only the extension's own styles, fonts and images, and the nonce script", () => {
    expect(pageCsp("SRC", "N")).toBe(
      "default-src 'none'; style-src SRC; script-src 'nonce-N'; img-src SRC data:; font-src SRC",
    );
    expect(html).toContain(`content="${pageCsp("vscode-resource:", "abc123")}"`);
    expect(html).toContain('<script nonce="abc123" src="vscode-resource:/media/webview.js">');
  });

  it("makes a fresh nonce each time", () => {
    expect(newNonce()).not.toBe(newNonce());
    expect(newNonce()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("links the codicon font from media/codicons and names the view and language", () => {
    expect(html).toContain(
      '<link rel="stylesheet" href="vscode-resource:/media/codicons/codicon.css">',
    );
    expect(html).toContain('<body data-view="session">');
    expect(html).toContain('<html lang="ko">');
  });

  it("marks the page for the e2e audit only when the extension asks for it (section 6.14 W15)", () => {
    expect(html).not.toContain("data-test-audit");
    const audited = pageHtml({
      view: "run",
      language: "en",
      cspSource: "vscode-resource:",
      nonce: "abc123",
      script: "vscode-resource:/media/webview.js",
      style: "vscode-resource:/media/webview.css",
      codicons: "vscode-resource:/media/codicons/codicon.css",
      audits: true,
    });
    expect(audited).toContain('<body data-view="run" data-test-audit="on">');
  });

  it("starts with an empty window and the tools of the setting", () => {
    const tools = { edit: "allow", bash: "ask", web: "ask" } as const;
    const state = emptySessionState(9, tools);
    expect(state).toMatchObject({ now: 9, selected: null, start: null, sessions: [] });
    expect(state.composer.toolsChoice).toEqual(tools);
    expect(WINDOW_COMMANDS).toContain("lemon.newTask");
  });

  it("validates restored selection and rejects malformed or overlong messages", () => {
    const selection = { host: "local", session: 1 };
    expect(selectionOf({ selected: selection, mode: "newTask" })).toEqual(selection);
    expect(selectionOf({ selected: { ...selection, session: -1 } })).toBeNull();
    expect(windowMessage({ type: "send", ...selection, text: "next step" })).toMatchObject({
      type: "send",
    });
    expect(windowMessage({ type: "send", ...selection, text: "x".repeat(20_001) })).toBeNull();
    expect(windowMessage({ type: "command", command: "workbench.action.reloadWindow" })).toBeNull();
    expect(windowMessage({ type: "openCursorChat" })).toEqual({ type: "openCursorChat" });
    expect(windowMessage({ type: "rendered", last: 0, at: 5 })).toMatchObject({
      type: "rendered",
      last: 0,
    });
    expect(windowMessage({ type: "rendered", last: 0, at: 5, mode: "newTask" })).toMatchObject({
      mode: "newTask",
    });
    expect(windowMessage({ type: "rendered", last: 0, at: 5, mode: "map" })).toBeNull();
    const banner = (id: string) => ({ id, text: { code: id, args: {}, text: id }, actions: [] });
    const ids = (...notices: (ReturnType<typeof banner> | null)[]) =>
      sessionBanners(notices).map(({ id }) => id);
    expect(ids(null, null)).toEqual([]);
    expect(ids(banner("codexTrust"), null)).toEqual(["codexTrust"]);
    expect(ids(null, banner("cursorReload"))).toEqual(["cursorReload"]);
    expect(ids(banner("codexTrust"), banner("cursorReload"))).toEqual([
      "codexTrust",
      "cursorReload",
    ]);
    expect(
      windowMessage({
        type: "openFile",
        host: "local",
        workspace: "example",
        tree: "",
        path: "x".repeat(1001),
      }),
    ).toBeNull();
  });
});
