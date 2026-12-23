// The types of docs/design/beta/audit.mjs, which the webview bundle imports (the webview's
// tsconfig does not check JavaScript). ./index.ts passes its result as the AuditResult of
// ./protocol.ts, so the two cannot drift apart.
declare module "*/docs/design/beta/audit.mjs" {
  export function auditPage(): {
    texts: number;
    findings: {
      kind: "contrast" | "clipped" | "overflow" | "sideways" | "overlap";
      ratio?: number;
      need?: number;
      text: string;
      at: string;
      by?: string;
    }[];
    ellipsis: number;
  };
}
