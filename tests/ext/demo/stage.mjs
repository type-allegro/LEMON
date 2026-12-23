// What every step of the demo uses: the window, the journal of its host, the log of what was
// checked, and the frames. A step works the window as a person does; the journal, git and the files
// say whether what the frame shows is so.
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { digest } from "./backup.mjs";
import { look } from "./png.mjs";
import { lemonServers } from "./shared.mjs";
import { git, repo } from "./setup.mjs";
import { sleep, until } from "./vscode.mjs";

/** The notifications the extension can show, from its own catalogs: any other one is a stranger. */
function lemonWords() {
  const folder = join(repo, "extension", "l10n", "src");
  const all = readdirSync(folder).filter((name) => name.endsWith(".en.json"));
  return all
    .flatMap((name) => Object.values(JSON.parse(readFileSync(join(folder, name), "utf8"))))
    .filter((text) => typeof text === "string" && text.replace(/\{[^}]*\}/g, "").trim().length > 8)
    .map((text) =>
      text
        .split(/\{[^}]*\}/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*"),
    )
    .map((pattern) => new RegExp(`^${pattern}`, "s"));
}

/** A command of one line without what its heredocs hold. */
export const withoutHeredocs = (command) =>
  command.replace(/<<-?\s*(["']?)(\w+)\1 .*?\s\2(?=\s|$)/g, "<<$2");

export class Stage {
  /** `out` is the folder of this run's results; `state` what earlier steps left for later ones. */
  constructor({
    window,
    host,
    folder,
    env,
    real,
    task: { prompts, names },
    out,
    agents = [],
    remote,
    desktop,
    again = null,
    state = {},
  }) {
    Object.assign(this, { w: window, h: host, folder, env, real, prompts, names, out, state });
    /** The agents' setting files, the frames of B06 (b06.mjs) or null, and the desktop of step 8. */
    Object.assign(this, { agents, remote, desktop });
    /** Quits VS Code and starts it again: `{window, from}`; null in the person's own. */
    this.again = again;
    this.step = "0";
    this.began = Date.now();
    this.checks = [];
    this.faults = [];
    this.frames = [];
    this.own = lemonWords();
    /** Real agents think for minutes; the stand-ins answer at once. */
    this.long = real ? 420_000 : 60_000;
    mkdirSync(join(out, "frames"), { recursive: true });
  }

  // ------------------------------------------------------------------------------------- the log

  note(text) {
    const at = ((Date.now() - this.began) / 1000).toFixed(1).padStart(6);
    const line = `[${at} s] step ${this.step}  ${text}`;
    appendFileSync(join(this.out, "demo.log"), line + "\n");
    console.log(line);
  }

  /** One thing this demo proves. A check that fails fails the demo; the step goes on. */
  check(what, ok, detail = "") {
    this.checks.push({ step: this.step, what, ok: !!ok, ...(detail ? { detail } : {}) });
    this.note(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
    return !!ok;
  }

  /**
   * A fault of LEMON this build is known to have: the demo goes on and says so, and result.json keeps
   * it, so that build.mjs makes no final deck of this run.
   */
  fault(what) {
    this.faults.push({ step: this.step, what });
    this.note(`FAULT ${what}`);
  }

  // ----------------------------------------------------------------------------------- the frames

  /** Closes the notifications on the screen, as a person does with their X. */
  async clearToasts() {
    await this.w.closeToasts();
  }

  /**
   * Brings a page of LEMON that is open to the front. Follow opens the agent's file in the group that
   * has the focus while LEMON's window is hidden, so it can cover the page: a person presses its tab.
   */
  async tab(title, view) {
    const css = ".tabs-container .tab";
    let pressed = 0;
    await until(`the tab ${title}`, async () => {
      if ((await this.w.words(view)).trim().length > 20) return true;
      if (Date.now() - pressed < 2000) return false;
      pressed = Date.now();
      const at = await this.w.locate("workbench", { css, has: title });
      if (at) await this.w.clickAt(at.x, at.y);
      return false;
    });
  }

  /** Closes the tab of a page with the middle button, wherever it is. */
  async closeTab(title) {
    const css = ".tabs-container .tab";
    const at = await this.w.locate("workbench", { css, has: title });
    if (!at) return;
    await this.w.clickAt(at.x, at.y, { button: "middle" });
    await until(
      `the tab ${title} to close`,
      async () => !(await this.w.locate("workbench", { css, has: title })),
    );
  }

  /**
   * Saves the whole window as frame `id`. `toasts` keeps the notifications that belong to it;
   * `shows` is the kind of LEMON's page it is about, which must be on the screen.
   */
  async frame(id, { toasts = false, settle = 700, rest = true, shows = null } = {}) {
    if (!toasts) await this.clearToasts();
    if (rest) await this.w.rest();
    await sleep(settle);
    const shown = await this.w.toasts();
    const strangers = shown.filter((t) => !this.own.some((words) => words.test(t.text)));
    const views = await this.w.views();
    const pages = [];
    for (const view of views)
      pages.push([
        view.view,
        await this.w.client.evaluate(
          view.session,
          '(document.getElementById("active-frame")?.contentDocument?.body?.innerText ?? "").trim().length',
        ),
        await this.w.client.evaluate(
          view.session,
          'document.getElementById("active-frame")?.contentDocument?.scrollingElement?.scrollTop ?? 0',
        ),
      ]);
    const path = join(this.out, "frames", `${id}.png`);
    // While an agent works, LEMON may open a file beside the page in the same moment: once more then.
    let there = false;
    for (let i = 0; i < 3 && !there; i += 1) {
      if (i) await sleep(1500);
      const before = !shows || (await this.w.view(shows));
      await this.w.shot(path);
      there = Boolean(before && (!shows || (await this.w.view(shows))));
    }
    const { width, height, blank, colours } = look(path);
    const faults = [
      ...(width < 1600 || height < 1000 ? [`${width}x${height} is too small`] : []),
      ...(blank ? [`blank (${colours} colours)`] : []),
      ...strangers.map((t) => `a notification that is not LEMON's: ${t.text}`),
      ...(there ? [] : [`the ${shows} page is not on the screen`]),
      ...pages.filter(([, words]) => words < 20).map(([view]) => `the ${view} page is empty`),
      ...pages
        .filter(([, , scrolled]) => scrolled > 0)
        .map(([view, , scrolled]) => `the whole ${view} page is scrolled by ${scrolled}`),
    ];
    this.frames.push({ id, step: this.step, width, height, ok: faults.length === 0 });
    this.check(
      `frame ${id}`,
      faults.length === 0,
      faults.join("; ") ||
        `${width}x${height}, ${pages.map(([view]) => view).join(" + ") || "editor"}`,
    );
  }

  /** Takes a frame another run saved, such as those of the real desktop. */
  bring(id, from) {
    const path = join(this.out, "frames", `${id}.png`);
    copyFileSync(from, path);
    const { width, height, blank } = look(path);
    const ok = !blank && width >= 1600 && height >= 1000;
    this.frames.push({ id, step: this.step, width, height, ok, from });
    this.check(`frame ${id}`, ok, `${width}x${height}, from ${from}`);
  }

  /**
   * The agents' settings that Connect writes: each path with its hash, null when it is not there.
   * Real agents write in most of these files too (a trusted folder, their own counters): of those the
   * state is how often LEMON is named.
   */
  agentState() {
    const run = dirname(dirname(this.folder));
    const state = (entry) => {
      if (!this.real || entry.kind === "dir" || !existsSync(entry.path)) return digest(entry);
      const text = readFileSync(entry.path, "utf8");
      const count = entry.shared
        ? lemonServers(text, run)
        : (text.replaceAll(run, "").match(/lemon/gi)?.length ?? 0);
      return `LEMON ${count} times`;
    };
    return [
      ...this.agents,
      ...[
        ".claude/settings.local.json",
        ".mcp.json",
        ".cursor/hooks.json",
        ".git/info/exclude",
      ].map((path) => ({ kind: "file", path: join(this.folder, path) })),
    ].map((entry) => ({ path: entry.path, sha: state(entry) }));
  }

  // ---------------------------------------------------------------------------------- the journal

  async workspace() {
    this.state.workspace ??= (await this.h.read("journal.workspaces")).workspaces.find(
      (w) => w.root === this.folder,
    )?.id;
    if (!this.state.workspace) throw new Error("The host does not know the demo's folder.");
    return this.state.workspace;
  }

  async sessions() {
    return (
      await this.h.read("journal.sessions", { workspace: await this.workspace(), limit: 200 })
    ).sessions;
  }

  /** A session with its episodes and events. */
  async detail(id) {
    return this.h.read("journal.session", {
      workspace: await this.workspace(),
      id,
      limit: 2000,
    });
  }

  async runs() {
    return (await this.h.read("coderun.list", { workspace: await this.workspace() })).runs;
  }

  git(...args) {
    return git(this.folder, this.env, ...args);
  }

  read(path) {
    return readFileSync(join(this.folder, path), "utf8");
  }

  has(path) {
    return existsSync(join(this.folder, path));
  }

  // ------------------------------------------------------------------------- what agents ask

  /**
   * The approval or question the session window shows: { question, asks, command, files }, or null.
   * The command is without the text of its heredocs: a real agent changes files with them, and the
   * words of a README it writes there are no command.
   */
  async card() {
    const card = await this.w.inView(
      "session",
      `(doc) => {
        const card = doc.querySelector(".ap-card");
        if (!card) return null;
        const words = (e) => (e?.innerText ?? "").replace(/\\s+/g, " ").trim();
        return {
          question: card.classList.contains("ap-question"),
          asks: words(card.querySelector(".ap-asks")),
          command: words(card.querySelector(".ap-command, .ap-asks-command")),
          files: [...card.querySelectorAll(".ap-path")].map(words),
        };
      }`,
    );
    return card && { ...card, command: withoutHeredocs(card.command) };
  }

  /** The approvals and questions that wait for the person, in this folder and the worktrees of Runs. */
  async pending() {
    const [{ approvals }, { questions }] = await Promise.all([
      this.h.read("approval.list", { state: "pending" }),
      this.h.read("question.list", { state: "pending" }),
    ]);
    return [...approvals, ...questions];
  }

  /** Presses a button of the card and waits until that card has gone. */
  async press(css, query = {}) {
    // The next request may have the same words, so the card itself is marked: each has its own element.
    const shown = (use) =>
      this.w.inView("session", `(doc) => { const card = doc.querySelector(".ap-card"); ${use} }`);
    await shown("if (card) card.pressed = true;");
    await this.w.click("session", { css: `.ap-card ${css}`, ...query });
    await until("the card to go", async () => !(await shown("return card?.pressed === true;")));
  }

  /** What the person of the demo says to a request the script does not name. */
  refuses(card) {
    return /\b(npm (i|install|add|update|publish)|npx|curl|wget|ssh|git (push|reset|checkout|commit|clean|stash)|rm -r|sudo)\b/.test(
      card.command,
    );
  }

  /** Answers the shown card: the first option of a question, yes to a command it does not refuse. */
  async answer(card, where = "") {
    if (card.question) {
      this.note(`answered a question${where}: ${card.asks}`);
      await this.press(".ap-options button", { nth: 0 });
      return;
    }
    const no = this.refuses(card);
    this.note(`${no ? "denied" : "approved"}${where}: ${card.asks}`);
    await this.press(no ? "button" : "button.ap-primary", no ? { has: "Deny" } : {});
  }

  /**
   * Waits for `done()`, and answers on the way what the agents ask beside the script: a real agent
   * may ask for an edit or a look at a file the story does not show. A request whose command matches
   * `leave` is one the script answers later: it stays. `back` goes back to what the person did before
   * the answer took them to LEMON.
   */
  async attend(what, done, { ms = this.long, every = 300, leave = null, back = null } = {}) {
    return until(
      what,
      async () => {
        const found = await done();
        if (found) return found;
        const card = await this.card();
        if (!card || !this.real || (!card.question && leave?.test(card.command))) return null;
        if (await done()) return done();
        await this.answer(card, " beside the script");
        await back?.();
        return null;
      },
      ms,
      every,
    );
  }

  // --------------------------------------------------------------------------------- the terminal

  /** LEMON's window by its key, with the focus in it. */
  async lemon() {
    const there = () =>
      this.w.page(`document.activeElement?.tagName === "IFRAME" &&
      document.querySelector(".editor-group-container.active .tab.active .label-name")?.innerText === "LEMON"`);
    // The key does not reach LEMON from a terminal (the shell takes it) or without the focus
    // anywhere in the window: a person clicks the tab then.
    const deaf = await this.w.page(
      '!document.hasFocus() || !!document.activeElement?.classList.contains("xterm-helper-textarea")',
    );
    const tab = { css: ".tabs-container .tab", has: "LEMON" };
    if (!deaf) {
      await this.w.key("ctrl+alt+l");
      for (let i = 0; i < 20 && !(await there()); i += 1) await sleep(200);
    }
    if (!(await there())) await this.w.click("workbench", tab);
    await until("the focus in LEMON's window", there);
    await sleep(400);
  }

  /** A new terminal of VS Code in the demo's folder, with the focus in it. */
  async openTerminal() {
    await this.w.command("Terminal: Create New Terminal");
    await until("the terminal", () =>
      this.w.page('!!document.activeElement?.classList.contains("xterm-helper-textarea")'),
    );
    await sleep(900);
  }

  async closePanel() {
    if (await this.w.locate("workbench", { css: ".part.panel" }))
      await this.w.command("Terminal: Kill the Active Terminal Instance");
    await sleep(400);
  }

  /** Types a line in the terminal that has the focus and presses Enter. */
  async run(line) {
    await this.w.paste(line);
    await sleep(150);
    await this.w.key("enter");
  }

  terminalText() {
    return this.w.page(
      '[...document.querySelectorAll(".terminal-wrapper.active .xterm-rows > div")].map((e) => e.textContent.trimEnd()).join("\\n").trimEnd()',
    );
  }

  // ------------------------------------------------------------------------------------- the editor

  /**
   * Presses a CodeLens: the one above the line with `text`, or the first one of that title. `who`
   * names the writer its row has to speak of: blocks that stand close have one row, that of the
   * upper one (docs/extension.md section 6.9).
   */
  async lens(text, title, { who = "", ms } = {}) {
    const row = () =>
      this.w.page(`(() => {
        const text = ${JSON.stringify(text)};
        const box = (e) => e.getBoundingClientRect();
        const plain = (e) => e.textContent.replace(/\\u00a0/g, " ");
        const line = text && [...document.querySelectorAll(".monaco-editor .view-line")].find((e) => plain(e).includes(text));
        if (text && !line) return null;
        const lenses = [...document.querySelectorAll(".monaco-editor .codelens-decoration")]
          .filter((e) => !line || box(e).top <= box(line).top)
          .sort((a, b) => (line ? box(b).top - box(a).top : box(a).top - box(b).top));
        const link = lenses[0] && [...lenses[0].querySelectorAll("a")].find((a) => plain(a).trim() === ${JSON.stringify(title)});
        if (!link || !plain(lenses[0]).includes(${JSON.stringify(who)})) return null;
        const r = box(link);
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
    const at = await until(`the CodeLens ${title}${who ? ` of ${who}` : ""}`, row, ms);
    await sleep(300);
    await this.w.clickAt(at.x, at.y);
    await sleep(600);
  }

  /** The words of the hover on the screen. */
  async hover() {
    return (
      (await this.w.page(
        '[...document.querySelectorAll(".monaco-hover-content")].map((e) => e.innerText).join("\\n")',
      )) ?? ""
    );
  }
}
