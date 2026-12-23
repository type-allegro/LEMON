// The HTML of every contract 2 webview (docs/extension.md section 23.1): one bundle that reads
// document.body.dataset.view, the codicon font of media/codicons/, and the Content Security
// Policy `default-src 'none'; style-src <cspSource>; script-src 'nonce-<nonce>';
// img-src <cspSource> data:; font-src <cspSource>`. Slice S2 owns this file.
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Language } from "../shared/l10n";
import type { WebviewView } from "../shared/messages";

export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function pageCsp(cspSource: string, nonce: string): string {
  return (
    `default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}'; ` +
    `img-src ${cspSource} data:; font-src ${cspSource}`
  );
}

export interface PageInput {
  view: WebviewView;
  language: Language;
  cspSource: string;
  nonce: string;
  /** media/webview.js, media/webview.css and media/codicons/codicon.css as webview URIs. */
  script: string;
  style: string;
  codicons: string;
  /** Test only: the page answers the e2e audit request (`data-test-audit`, section 6.14 W15). */
  audits?: boolean;
}

let testAudits = false;
/**
 * Called once at activation with true only when VS Code runs the extension in test mode for the
 * screenshots (LEMON_TEST_SHOTS); a shipped page never answers an audit request.
 */
export function answerTestAudits(on: boolean): void {
  testAudits = on;
}

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function pageHtml(input: PageInput): string {
  return `<!DOCTYPE html>
<html lang="${input.language}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${pageCsp(input.cspSource, input.nonce)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${escape(input.codicons)}">
<link rel="stylesheet" href="${escape(input.style)}">
<title>LEMON</title>
</head>
<body data-view="${input.view}"${input.audits ? ' data-test-audit="on"' : ""}>
<div id="root"></div>
<script nonce="${input.nonce}" src="${escape(input.script)}"></script>
</body>
</html>
`;
}

/** The options every contract 2 webview gets: scripts on, resources only from media/. */
export function pageOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(extensionUri, "media")] };
}

/** The HTML of `view` for one webview. */
export function htmlFor(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  view: WebviewView,
  language: Language,
): string {
  const media = (...parts: string[]) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", ...parts)).toString();
  return pageHtml({
    view,
    language,
    cspSource: webview.cspSource,
    nonce: newNonce(),
    script: media("webview.js"),
    style: media("webview.css"),
    codicons: media("codicons", "codicon.css"),
    audits: testAudits,
  });
}
