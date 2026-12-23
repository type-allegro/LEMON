// B26/listing.md: the listing as it is packed. The output of `vsce package` and check-listing.mjs,
// the parts of the listing with their sizes, a check of the rules of Open VSX that sends nothing,
// the extension's page in VS Code, and what waits for the person (docs/extension.md section 24.2).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PERSON_OWNED,
  RESUME,
  SCREENSHOTS,
  imagesOf,
  openVsix,
  pngSize,
  readmeBases,
} from "../../../scripts/check-listing.mjs";
import { readmeForVsce } from "../../../scripts/packed-readme.mjs";
import {
  Commands,
  Editor,
  commandBlock,
  endAll,
  repo,
  scrubber,
  sha256,
  sleep,
  table,
  vsixLine,
} from "./editor.mjs";
import { CLI, VSCODE, profileOf } from "./linux.mjs";
import { makeWorkspace } from "./workspace.mjs";

const kib = (n) => (n / 1024).toFixed(1) + " KiB";

/**
 * The rules the registry of Open VSX applies to a package it is sent, on the packed VSIX. ovsx is
 * not a dependency of this repository, so its client is not run; the rules are written here.
 * Each is [rule, status, what was seen]; BLOCKED is a rule that waits for the person.
 */
export function openVsxRules(vsix) {
  const m = vsix.manifest;
  const rules = [];
  const add = (rule, status, seen) => rules.push([rule, status, String(seen)]);
  const need = (rule, ok, seen) => add(rule, ok ? "holds" : "FAILS", seen);
  const NAME = /^[\w\-+$~]+$/;
  const TARGETS =
    /^(win32-(x64|ia32|arm64)|linux-(x64|arm64|armhf)|alpine-(x64|arm64)|darwin-(x64|arm64)|web|universal)$/;
  const short = (text, limit) =>
    typeof text === "string" && text.length > 0 && text.length <= limit;
  need("namespace (publisher) is a valid name", NAME.test(m.publisher), m.publisher);
  need("extension name is a valid name", NAME.test(m.name), m.name);
  need(
    "version is SemVer and not a reserved word",
    /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(m.version),
    m.version,
  );
  need(
    "target platform is one the registry knows",
    TARGETS.test(vsix.platform ?? ""),
    vsix.platform,
  );
  need("engines.vscode is set", Boolean(m.engines?.vscode), m.engines?.vscode);
  const nls = JSON.parse(vsix.files.get("extension/package.nls.json").read().toString("utf8"));
  const text = (value) => String(value ?? "").replace(/^%(.+)%$/, (_, key) => nls[key] ?? "");
  need(
    "display name, at most 255 characters",
    short(text(m.displayName), 255),
    text(m.displayName),
  );
  need(
    "description, at most 2048 characters",
    short(text(m.description), 2048),
    text(m.description).length + " characters",
  );
  need(
    "categories and keywords, each at most 255 characters",
    [...m.categories, ...m.keywords].every((t) => short(t, 255)),
    m.categories.length + " and " + m.keywords.length,
  );
  need(
    "gallery theme is dark or light",
    /^(dark|light)$/.test(m.galleryBanner?.theme),
    m.galleryBanner?.theme,
  );
  need(
    "extension dependencies are none or in the registry",
    !(m.extensionDependencies?.length || m.extensionPack?.length),
    "none",
  );
  const licensed = Boolean(m.license) && m.license !== "UNLICENSED";
  const file = [...vsix.files.keys()].find((n) => /^extension\/licen[sc]e(\.[a-z]+)?$/i.test(n));
  add(
    "a license, with its file in the package",
    licensed ? (file ? "holds" : "FAILS") : "BLOCKED",
    licensed ? m.license + ", " + (file ?? "no file") : "license is " + m.license,
  );
  const repository = typeof m.repository === "string" ? m.repository : m.repository?.url;
  add(
    "repository address",
    repository ? (/^(git\+)?https:\/\//.test(repository) ? "holds" : "FAILS") : "BLOCKED",
    repository ?? "not set: it is the address of the person's repository",
  );
  return rules;
}

/**
 * A repository address nobody has: names under .invalid lead nowhere. The run itself answers the
 * requests below it, with the files of the VSIX.
 */
const STAND_IN = "https://repository.invalid/raw/HEAD/extension";

/**
 * The extension's page in the Extensions view: the icon, the name and the README as a person sees
 * them. Returns the frame and the README's pictures: their address and the width they are drawn from,
 * which is 0 for a picture that is not shown.
 */
async function pageFrame({ path, model, file, log }) {
  const run = realpathSync(mkdtempSync(join(tmpdir(), "ll-")));
  const { env, ws, profile, windowArgs, ud } = profileOf(run);
  const commands = new Commands((text) => text);
  let editor = null;
  try {
    makeWorkspace(ws, env);
    commands.run(CLI, [...profile, "--install-extension", path, "--force"], { env });
    editor = await new Editor({
      program: VSCODE,
      args: windowArgs,
      env,
      userData: ud,
      windowClass: "code",
      log,
    }).start();
    await editor.page.context().route(STAND_IN + "/**", (route) => {
      const name = decodeURIComponent(
        route
          .request()
          .url()
          .slice(STAND_IN.length + 1),
      );
      const picture = model.files.get("extension/" + name);
      return picture
        ? route.fulfill({ contentType: "image/png", body: picture.read() })
        : route.fulfill({ status: 404 });
    });
    await editor.lemonView("the LEMON window on the first run", /trip-notes/, 90_000);
    await editor.page.keyboard.press("Control+Shift+x");
    const search = editor.page.locator(".extensions-viewlet .suggest-input-container");
    await search.click({ timeout: 30_000 });
    await editor.page.keyboard.type("@installed lemon");
    const row = editor.page
      .locator(".extensions-viewlet .extension-list-item")
      .filter({ hasText: "LEMON" })
      .first();
    await row.waitFor({ state: "visible", timeout: 30_000 });
    await row.click();
    const page = editor.page.locator(".extension-editor");
    await page.locator(".header .name").filter({ hasText: "LEMON" }).waitFor({ timeout: 30_000 });
    // The README is a webview of its own: wait until its heading is drawn.
    const end = Date.now() + 30_000;
    let pictures = null;
    for (;;) {
      const pages = await Promise.all(
        editor.page
          .frames()
          .filter((f) => /^vscode-webview:/.test(f.url()))
          .map((f) =>
            f
              .evaluate(() => ({
                text: document.body?.innerText ?? "",
                pictures: [...document.images].map((i) => ({
                  from: i.getAttribute("src"),
                  loaded: i.complete,
                  width: i.naturalWidth,
                })),
              }))
              .catch(() => null),
          ),
      );
      const readme = pages.find((p) => /Getting started/i.test(p?.text ?? ""));
      if (readme?.pictures.every((p) => p.loaded)) {
        pictures = readme.pictures;
        break;
      }
      if (Date.now() > end) throw new Error("The README of the extension's page was not drawn.");
      await sleep(300);
    }
    // The pointer still rests on the row, whose hover covers the page's title: it goes to the status bar.
    await editor.page.mouse.move(800, 990);
    await editor.page
      .locator(".monaco-hover")
      .filter({ visible: true })
      .first()
      .waitFor({ state: "detached", timeout: 10_000 });
    await sleep(1500);
    return { ...(await editor.shot(file)), pictures };
  } finally {
    await editor?.quit().catch(() => undefined);
    await endAll(run);
    rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

export async function listing({ vsix, out, log }) {
  const began = new Date();
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "lp-")));
  const scrub = scrubber([
    [repo, "."],
    [temp, "<tmp>"],
    [process.env.HOME ?? "", "~"],
  ]);
  const commands = new Commands(scrub);
  const problems = [];
  const files = ["B26/listing.md", "B26/listing.png"];
  const model = vsix.model;
  const m = model.manifest;
  const at = (name) => model.files.get("extension/" + name) ?? null;
  try {
    // vsce package, into a temporary folder: out/ and vsix.json stay as the release build left them.
    if (!existsSync(join(repo, "extension", "bin", vsix.target, "lemon-host")))
      throw new Error("extension/bin holds no host. Run node scripts/package-extension.mjs first.");
    const again = join(temp, "again.vsix");
    const bases = readmeBases(m);
    const pack = (to, links) => {
      const args = [
        ...["vsce", "package", "--target", vsix.target, "--no-dependencies"],
        ...(!m.license || m.license === "UNLICENSED" ? ["--skip-license"] : []),
        ...links,
        ...["--out", to],
      ];
      return commands.run("npx", args, {
        cwd: join(repo, "extension"),
        shown: "cd extension && npx " + args.join(" "),
      });
    };
    // The same README as scripts/package-extension.mjs packs: without a repository address it has no
    // pictures.
    const readme = readmeForVsce(join(repo, "extension"), m);
    let packed;
    try {
      packed = pack(again, readme.args);
    } finally {
      readme.done();
    }
    if (readme.note) log(readme.note);
    const pictures = imagesOf(readFileSync(join(repo, "extension", "README.md"), "utf8")).length;
    const bytes = (v) => new Map([...v.files].map(([n, f]) => [n, sha256(f.read())]));
    const [one, two] = [bytes(model), bytes(openVsix(again))];
    const differ = [...new Set([...one.keys(), ...two.keys()])].filter(
      (n) => one.get(n) !== two.get(n),
    );
    if (differ.length)
      problems.push(
        "vsce package made other files than the release VSIX holds: " + differ.join(", "),
      );
    log("vsce package: " + one.size + " files, " + (differ.length || "none") + " different");

    const checked = commands.run(
      process.execPath,
      [join(repo, "scripts", "check-listing.mjs"), "--vsix", vsix.path],
      { cwd: repo, ok: [0, 1], shown: "node scripts/check-listing.mjs --vsix " + vsix.name },
    );
    if (checked.exit !== 0) problems.push("check-listing.mjs exited " + checked.exit);
    if (/^MISSING/m.test(checked.output))
      problems.push("check-listing.mjs reports a missing screenshot");

    const rules = openVsxRules(model);
    for (const [rule, status, seen] of rules) {
      log(status + " " + rule + ": " + seen);
      if (status === "FAILS") problems.push("Open VSX: " + rule + " (" + seen + ")");
    }

    const shots = SCREENSHOTS.flatMap((name) => [name, name + "-ko"]).map((name) => {
      const path = "media/screenshots/" + name + ".png";
      const file = at(path);
      const size = file && pngSize(file.read());
      if (!size) problems.push(path + " is missing or no PNG");
      return [
        path,
        size ? size.width + " x " + size.height : "MISSING",
        file ? kib(file.size) : "",
      ];
    });
    const icon = at(m.icon);
    const iconSize = icon && pngSize(icon.read());
    const documents = ["README.md", "CHANGELOG.md"].map((name) => {
      const file = [...model.files].find(
        ([n]) => n.toLowerCase() === "extension/" + name.toLowerCase(),
      );
      const text = file?.[1].read().toString("utf8") ?? "";
      if (!text) problems.push(name + " is not in the VSIX");
      const heads = [...text.matchAll(/^## (.+)$/gm)].map((h) => h[1]);
      return [name, kib(file?.[1].size ?? 0), imagesOf(text).length, heads.join("; ")];
    });

    const drawn = (page) => page.pictures.filter((p) => p.width > 0).length;
    const of = (page) => drawn(page) + " of " + page.pictures.length;
    const frame = await pageFrame({
      path: vsix.path,
      model,
      file: join(out, "B26", "listing.png"),
      log,
    });
    const broken = frame.pictures.length - drawn(frame);
    log("the extension's page: " + of(frame) + " README pictures shown, " + broken + " broken");
    if (broken) problems.push("the extension's page shows " + broken + " broken pictures");
    // Without the person's repository the page can show no picture. A second package, made of the
    // whole README with the flags the release gets once the address is set, shows that nothing else
    // is missing.
    let addressed = null;
    if (!bases) {
      const other = join(temp, "addressed.vsix");
      const links = ["--baseContentUrl", STAND_IN, "--baseImagesUrl", STAND_IN];
      const packedOther = pack(other, ["--allow-missing-repository", ...links]);
      const page = await pageFrame({
        path: other,
        model: openVsix(other),
        file: join(out, "B26", "listing-pictures.png"),
        log,
      });
      addressed = { page, packed: packedOther };
      files.push("B26/listing-pictures.png");
      log("the same page with a repository address: " + of(page) + " README pictures shown");
    }
    const complete = addressed?.page ?? frame;
    if (drawn(complete) !== pictures || complete.pictures.length !== pictures)
      problems.push(
        "with an address the page shows " +
          of(complete) +
          " of the README's " +
          pictures +
          " pictures",
      );

    const checkBlocked = [...checked.output.matchAll(/^BLOCKED (\S+):/gm)].map((b) => b[1]);
    const stray = checkBlocked.filter((id) => !PERSON_OWNED.includes(id));
    if (stray.length)
      problems.push("BLOCKED for something that is not the person's: " + stray.join(", "));
    // The facts of docs/extension.md section 20.3, with the resume points check-listing prints.
    const blocked = [
      ["license", "The license", "`license` is " + m.license],
      [
        "publisher",
        "The publisher account",
        "`publisher` is the placeholder `" + m.publisher + "`",
      ],
      [
        "repository",
        "The repository address, which comes with the account",
        "`repository` and `bugs` are not set; the README is packed without its " +
          pictures +
          " pictures",
      ],
    ]
      .filter(([id]) => checkBlocked.includes(id))
      .map(([id, what, now]) => [what, now, RESUME[id]]);
    const notices = at("THIRD-PARTY-NOTICES.txt");
    const named =
      notices
        ?.read()
        .toString("utf8")
        .match(/^\[(npm|crate)\] /gm) ?? [];

    const text = [
      "# B26: the listing",
      "",
      "Contract: docs/extension.md section 24.2. Date: " +
        began.toISOString() +
        ". Written by `node tests/ext/install-evidence.mjs`; result: " +
        (problems.length
          ? "FAILED: " + problems.join("; ")
          : "every rule that is not the person's holds") +
        ". Nothing was published and nothing was sent.",
      "",
      "- VSIX: " + vsixLine(vsix),
      "- `vsce package` was run again into a temporary folder: " +
        (differ.length
          ? differ.length + " files differ from the release VSIX."
          : "its " + one.size + " files are byte for byte those of the release VSIX."),
      "",
      "## The listing",
      "",
      table(
        ["Part", "Value"],
        [
          [
            "Name",
            JSON.parse(at("package.nls.json").read().toString("utf8")).displayName +
              " (`" +
              vsix.id +
              "` " +
              m.version +
              ")",
          ],
          [
            "Icon",
            "`" +
              m.icon +
              "`, " +
              (iconSize ? iconSize.width + " x " + iconSize.height + " PNG" : "MISSING") +
              ", " +
              kib(icon?.size ?? 0),
          ],
          ["Banner", m.galleryBanner.color + ", " + m.galleryBanner.theme],
          ["Categories", m.categories.join(", ")],
          ["Keywords", m.keywords.join(", ")],
          ["Engine", "VS Code " + m.engines.vscode],
          ["Package", kib(model.sizeBytes) + ", target " + model.platform],
          [
            "Notices",
            notices
              ? "THIRD-PARTY-NOTICES.txt, " +
                kib(notices.size) +
                ", " +
                named.length +
                " programs of others with their licenses"
              : "MISSING",
          ],
        ],
      ),
      "",
      table(["Document", "Size", "Images", "Sections"], documents),
      "",
      table(["Screenshot", "Pixels", "Size"], shots),
      "",
      "![The extension's page in VS Code](listing.png)",
      "",
      "The extension's page in VS Code, from the installed VSIX (" +
        frame.width +
        " x " +
        frame.height +
        "). " +
        (addressed
          ? "VS Code shows README pictures of https addresses only, so the README is packed without its " +
            pictures +
            " pictures until the person names the repository (see BLOCKED below): the page has " +
            (broken ? broken + " broken pictures." : "no broken picture.") +
            " The files are in the VSIX, as the table above lists."
          : "README pictures shown: " + of(frame) + "."),
      "",
      ...(addressed
        ? [
            "![The same page once the repository is named](listing-pictures.png)",
            "",
            "The same page from a second package, made of the whole README with the flags the release gets once the address is set. README pictures shown: " +
              of(addressed.page) +
              ". The address is the stand-in `" +
              STAND_IN +
              "`; this run answered it with the files of the VSIX, and nothing left the computer. What stays open is the address itself.",
            "",
          ]
        : []),
      "## Open VSX",
      "",
      "`ovsx` is not installed here and was not installed, so its client and the registry were not asked. These are the registry's rules for a package, checked on the VSIX without a network. The registry's own answer is known only when the person publishes.",
      "",
      table(["Rule", "Result", "Seen"], rules),
      "",
      "## BLOCKED: what only the person can give",
      "",
      blocked.length ? table(["What", "Now", "Resume point"], blocked) : "Nothing.",
      "",
      "## Output of vsce package",
      "",
      commandBlock([packed, addressed?.packed].filter(Boolean)),
      "",
      "## Output of check-listing.mjs",
      "",
      commandBlock([checked]),
    ].join("\n");
    mkdirSync(join(out, "B26"), { recursive: true });
    writeFileSync(join(out, "B26", "listing.md"), text + "\n");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  for (const problem of problems) log("FAIL " + problem);
  return { ok: problems.length === 0, files };
}
