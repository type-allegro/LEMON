// Entry of the webview bundle (docs/extension.md section 23.1). Renders the page of the view that
// document.body.dataset.view names and talks to the extension only through acquireVsCodeApi().
// Every page links the codicon stylesheet (section 24.1).
import { createRoot } from "react-dom/client";
import type { FromWebview } from "../src/shared/messages";
import { App, isView, type PageApi } from "./App";
import { answerAudits } from "./audit";
import { getVsCodeApi } from "./vscode";
import "./webview.css";
import "./lang.css";

const mount = document.getElementById("root");
const view = document.body.dataset.view;
const vscode = getVsCodeApi();
answerAudits((answer) => vscode.postMessage(answer as never), view);

if (mount && isView(view)) {
  const api: PageApi = {
    postMessage: (message: FromWebview) => vscode.postMessage(message),
    getState: () => vscode.getState?.(),
    setState: (state) => vscode.setState?.(state),
  };
  createRoot(mount).render(<App api={api} view={view} />);
}
