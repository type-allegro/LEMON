// The drafts as pictures: the harness of the screen tests with a window of Electron in the place of
// its browser for them (drafts.cjs).
import { rmSync } from "node:fs";
import { join } from "node:path";
import electronPath from "electron";
import { _electron } from "playwright";
import { sandboxUnavailable } from "../e2e/app.mjs";
import { scratch } from "../host.mjs";
import { openHarness, sizeOf } from "../ui/harness.ts";
import { addressOf, draftQuery } from "../ui/sample.ts";
import { resize } from "./view.mjs";

export async function openDrafts() {
  const harness = await openHarness();
  const folder = scratch("gallery-drafts");
  const off = sandboxUnavailable();
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [
      ...(off ? ["--no-sandbox"] : []),
      ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
      join(import.meta.dirname, "drafts.cjs"),
    ],
    chromiumSandbox: !off,
    artifactsDir: folder,
    env: {
      ...process.env,
      ...{ LEMON_GALLERY_DRAFTS: join(folder, "profile"), HOME: folder, TMPDIR: folder },
      ...{ XDG_CONFIG_HOME: folder, XDG_CACHE_HOME: folder },
      DBUS_SESSION_BUS_ADDRESS: "disabled:",
    },
  });
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: "reduce" });

  // The address below which the harness serves them is that of any draft it opens.
  const first = await harness.openDraft("lite:ask");
  const base = first.url().split("?")[0];
  await first.context().close();

  /** `compare` closes what it opened; this window stays for the next draft. */
  const lent = new Proxy(page, {
    get(target, name) {
      if (name === "context") return () => ({ close: async () => {} });
      const value = target[name];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    /** The browser in which pixels are counted. */
    lab: harness.browser,
    /** `compare` of tests/ui/compare.ts takes this: the draft from here, the app as it stands. */
    beside: (shown) => ({
      browser: harness.browser,
      openDraft: async (address, { size = sizeOf(address), language, theme }) => {
        await resize({ app, page }, size);
        await page.goto(base + draftQuery(addressOf(address), language, theme));
        await page.evaluate(() => document.fonts.ready);
        return lent;
      },
      open: async () => ({ page: shown, close: async () => {} }),
    }),
    async close() {
      await app.close();
      await harness.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}
