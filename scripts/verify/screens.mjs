// What the audits of one run of the VS Code suites say (<shot>.audit.json, docs/extension.md section
// 6.14 W15): how many screens were audited, how many hold no page of LEMON and so nothing to audit (a
// setting, the walkthrough, a notification, a native input), and every finding.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** The audits saved in `folder` since `since` (milliseconds). */
export function screens(folder, since) {
  const files = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((f) => f.endsWith(".audit.json") && statSync(join(folder, f)).mtimeMs >= since)
    .sort();
  const out = { audited: 0, withoutPage: 0, findings: [] };
  for (const file of files) {
    const { webviews = [] } = JSON.parse(readFileSync(join(folder, file), "utf8"));
    if (webviews.length === 0) out.withoutPage += 1;
    else out.audited += 1;
    for (const finding of webviews.flatMap((w) => w.findings ?? []))
      out.findings.push({ file, finding });
  }
  return out;
}

/** The line of the log that names both numbers. */
export function summary({ audited, withoutPage, findings }, folder) {
  return (
    `Screens: ${audited} audited, ${findings.length} finding(s); ${withoutPage} without a page of ` +
    `LEMON (a setting, the walkthrough, a notification, a native input), saved and not audited. All in ${folder}.`
  );
}
