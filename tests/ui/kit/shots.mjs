// One picture of all parts in each look and theme, below out/kit-shots/:
//   node tests/ui/kit/shots.mjs [ko|en]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../build.ts";
import { openHarness } from "../harness.ts";
import { openKit } from "./page.ts";

const language = process.argv[2] ?? "ko";
const folder = join(ROOT, "out", "kit-shots");
mkdirSync(folder, { recursive: true });

const harness = await openHarness();
for (const theme of ["light", "dark"]) {
  const view = await openKit(harness, { theme, language });
  for (const [look, mode] of [
    ["canvas", "lite"],
    ["timeline", "pro"],
  ])
    await view.page
      .locator(`[data-look="${look}"]`)
      .screenshot({ path: join(folder, `${mode}-${theme}.png`) });
  console.log(theme, view.problems.length ? view.problems : "no problems");
  await view.close();
}
await harness.close();
console.log(folder);
