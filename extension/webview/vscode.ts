// The only door to VS Code from the webview. Tests inject a stand-in through `App`'s `api` prop
// or `setVsCodeApi`; the real `acquireVsCodeApi()` may be called only once per page, so it is cached.
import type { FromWebview } from "../src/shared/messages";

export interface VsCodeApi {
  postMessage(message: FromWebview): void;
  getState?(): unknown;
  setState?(state: unknown): void;
}

let cached: VsCodeApi | null = null;

/** Replace the API (tests); pass null to forget it. */
export function setVsCodeApi(api: VsCodeApi | null): void {
  cached = api;
}

export function getVsCodeApi(): VsCodeApi {
  if (cached) return cached;
  const acquire = (globalThis as { acquireVsCodeApi?: () => VsCodeApi }).acquireVsCodeApi;
  cached = acquire ? acquire() : { postMessage: () => undefined };
  return cached;
}
