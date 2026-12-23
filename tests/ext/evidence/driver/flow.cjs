"use strict";
// Steps that several scenarios share: the person's decisions on approvals and questions, Connect
// and Disconnect with the hashes of every file they write, an interactive agent in the VS Code
// terminal, the follow frames of B07, session exports and the markdown of an evidence file.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const { Missing, sleep } = require("./lib.cjs");
const { plainScreen, questionOn } = require("./screen.cjs");
const { compare, compareWords } = require("./shared.cjs");

const exec = promisify(execFile);

// ------------------------------------------------------------------------- stand-in steps

/**
 * The stand-in steps of a scenario with its placeholders filled: {{bin}} and {{root}}, and
 * @@NAME@@ for file texts the driver computes from the workspace (`texts`).
 */
function steps(d, name, texts = {}) {
  const list = d.scenario.standin?.[name];
  if (!list) throw new Error(`The scenario file has no stand-in steps ${name}.`);
  let json = JSON.stringify(list)
    .split("{{bin}}")
    .join(path.join(d.plan.root, "bin", "lemon-host"))
    .split("{{root}}")
    .join(d.plan.root);
  for (const [key, text] of Object.entries(texts))
    json = json.split(`@@${key}@@`).join(JSON.stringify(text).slice(1, -1));
  if (/@@[A-Z_]+@@/.test(json))
    throw new Error(`A file text of ${name} was not given: ${/@@[A-Z_]+@@/.exec(json)[0]}`);
  return JSON.parse(json);
}

/** A prompt with {{bin}} filled. */
function prompt(d, name) {
  return d
    .prompt(name)
    .split("{{bin}}")
    .join(path.join(d.plan.root, "bin", "lemon-host"));
}

/** A workspace file's text. */
function text(d, rel) {
  return fs.readFileSync(path.join(d.plan.workspace, rel), "utf8");
}

// ------------------------------------------------------------- approvals and questions

const TWO_WORDS = new Set([
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "git",
  "cargo",
  "go",
  "docker",
  "make",
  "node",
  "python",
  "python3",
  "pip",
  "dotnet",
  "gradle",
  "mvn",
  "bun",
  "deno",
]);

/** The rule the card's Always allow saves for a request (extension/webview/approval/model.ts prefill). */
function prefill(approval) {
  const risk = [...new Set(approval.risk.map((s) => s.kind))];
  const command = approval.detail.command;
  let match = { any: true };
  if (command) {
    const words = command.trim().split(/\s+/);
    match = { commandPrefix: words.slice(0, TWO_WORDS.has(words[0]) && words[1] ? 2 : 1) };
  } else if (approval.detail.files?.length) {
    match = { pathGlob: "**" };
  }
  return { match, agent: approval.tool, session: null, risk };
}

/**
 * Decides every approval of the watched sessions as the person does in the window: the card's
 * Approve, Deny with a reason, Always allow. `rules` are tried in order: { match(approval),
 * decision, reason, waiting }. Each decision is recorded with what it was for and how long the
 * request waited, by the host's own times. `waiting(session)` runs while the card waits, for a picture
 * of it.
 */
function approver(d, rules) {
  const decided = new Map();
  const chosen = new Map();
  const failed = new Map();
  const log = [];
  const watched = new Set();
  let running = true;
  let held = false;
  let deciding = false;
  const loop = (async () => {
    while (running) {
      deciding = !held;
      for (const session of held ? [] : watched) {
        let detail;
        try {
          detail = await d.detail(session);
        } catch {
          continue;
        }
        for (const approval of detail.approvals) {
          if (held || approval.state !== "pending" || decided.get(approval.id)) continue;
          // A rule may count its calls, so the one that was found stays for a second try.
          const rule = chosen.get(approval.id) ??
            rules.find((r) => r.match(approval, log)) ?? { decision: "allow" };
          chosen.set(approval.id, rule);
          decided.set(approval.id, rule);
          const what = approval.detail.command ?? approval.title?.text ?? approval.kind;
          try {
            await d.select(session);
            await d.card(session, "approvals", approval.id);
            await rule.waiting?.(session);
            if (rule.decision === "allowAlways") {
              // The card's Always allow: the decision with the rule it prefills (section 8.4).
              await d.post({
                type: "approve",
                host: "local",
                approval: approval.id,
                decision: "allowAlways",
                rule: prefill(approval),
              });
            } else {
              await d.post({
                type: "approve",
                host: "local",
                approval: approval.id,
                decision: rule.decision,
                ...(rule.reason ? { reason: rule.reason } : {}),
              });
            }
            const final = await d.until(
              `approval ${approval.id} decided`,
              async () => {
                const a = (await d.detail(session)).approvals.find((x) => x.id === approval.id);
                return a && a.state !== "pending" ? a : undefined;
              },
              15_000,
              200,
            );
            log.push({
              approval: approval.id,
              session,
              what,
              kind: approval.kind,
              decision: rule.decision,
              reason: rule.reason ?? null,
              state: final.state,
              risk: approval.risk.map((r) => r.kind),
              // The host's own times: how long the request stood before the person's answer.
              waitedMs: final.decided === null ? null : final.decided - final.requested,
            });
          } catch (error) {
            // Said at once, with what the window shows instead, and tried again: a person would look
            // for the card again too. A card that never comes is a failure of its own.
            const reason = error instanceof Error ? error.message : String(error);
            const tries = (failed.get(approval.id) ?? 0) + 1;
            failed.set(approval.id, tries);
            log.push({ approval: approval.id, what, error: reason });
            const shown = d.window.state.selected;
            d.log(
              `the approval of ${what} was not decided (try ${tries}): ${reason} The window shows session ${shown?.session.id ?? "none"} with ${(shown?.approvals ?? []).map((a) => `${a.id} ${a.state}`).join(", ") || "no approvals"}; the host has ${detail.approvals.map((a) => `${a.id} ${a.state}`).join(", ")}.`,
            );
            if (tries < 4) decided.set(approval.id, null);
            else d.defer(`The card of the approval ${what} could not be answered: ${reason}`);
          }
        }
      }
      deciding = false;
      await sleep(300);
    }
  })();
  return {
    log,
    watch(session) {
      if (session) watched.add(session);
    },
    /** Whether a watched session has a request that nobody has decided yet. */
    async waiting() {
      const all = await Promise.all([...watched].map((session) => d.detail(session)));
      return all.some((detail) => detail.approvals.some((a) => a.state === "pending"));
    },
    /** Leaves the window to the cards until no watched session waits for a decision. */
    async settle() {
      await d.until(
        "every request decided",
        async () => !deciding && !(await this.waiting()),
        90_000,
        100,
      );
    },
    /** Runs `work` while no card is opened or decided, so that a frame keeps the tab it is of. */
    async hold(work) {
      held = true;
      try {
        await d.until("the decision under way", () => !deciding, 40_000, 50);
        return await work();
      } finally {
        held = false;
      }
    },
    async stop() {
      running = false;
      await loop;
    },
  };
}

/**
 * Decides the next request of a session in its notification, as a person who works in a file does:
 * the file is in front of the session window, `ask` makes the agent ask, and `button` of the
 * notification is pressed. `shot` saves the screen before that, with the notification and the status
 * bar's count; `all` of the answer are the notifications that stood there. `decides: false` is for a
 * button that only opens the card. Run it inside the approver's hold().
 */
async function fromNotification(d, { session, file, ask, button, shot, decides = true }) {
  await vscode.commands.executeCommand("notifications.clearAll");
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(d.plan.workspace, file)), {
    viewColumn: d.window.viewColumn ?? vscode.ViewColumn.One,
    preview: false,
  });
  await d.until("the file in front of the session window", () =>
    d.activeTabs().some((t) => t.endsWith("lemon.session")) ? undefined : true,
  );
  await ask?.();
  const asked = await d.until(
    `a request of session ${session}`,
    async () => (await d.detail(session)).approvals.find((a) => a.state === "pending"),
    240_000,
    200,
  );
  const what = asked.detail.command ?? asked.title?.text ?? asked.kind;
  const words = String(what).split("\n")[0].replace(/\s+/g, " ").slice(0, 60);
  const notice = await d.notice(words);
  // Another one about the same request would come now.
  await sleep(1000);
  const all = (await d.notices()).map((n) => n.text);
  const count = (await d.statusBar()).find((t) => /\bapprovals?\b/.test(t)) ?? null;
  if (shot) await d.shot(shot, { keepNotices: true, ready: () => sleep(700) });
  await d.pressNotice(words, button);
  const final = !decides
    ? { state: asked.state, decidedBy: null }
    : await d.until(
        `the request ${asked.id} decided in its notification`,
        async () => {
          const a = (await d.detail(session)).approvals.find((x) => x.id === asked.id);
          return a && a.state !== "pending" ? a : undefined;
        },
        15_000,
        200,
      );
  return {
    approval: asked.id,
    session,
    what,
    risk: asked.risk.map((r) => r.kind),
    decision: button,
    state: final.state,
    decidedBy: final.decidedBy,
    notice: notice.text,
    buttons: notice.buttons,
    all,
    count,
  };
}

/**
 * How long a question stood before its answer, by the host's own times: from `asked` to the decision
 * the answer made. Null for a question without an answer.
 */
async function answeredAfter(d, question) {
  if (!question?.asked || question.decision === null) return null;
  const { decisions } = await d.rpc("journal.decisions", { workspace: d.wsId });
  const made = decisions.find((x) => x.id === question.decision);
  return made ? made.created - question.asked : null;
}

/** Such a time in a table; a page never says a time the journal does not have. */
const waited = (n) =>
  n === null || n === undefined ? "not in the journal" : `${(n / 1000).toFixed(1)} s`;

/**
 * What the agent answered to the person's message `text`, from the journal: its newest message in the
 * episode of that prompt. Fails the scenario when there is none, and gives the words for the page.
 */
async function replyTo(d, session, text, item) {
  let prompt, episode;
  const reply = await d
    .until(
      `the reply to "${text}"`,
      async () => {
        const detail = await d.detail(session);
        prompt = detail.events.findLast((e) => e.kind === "prompt" && e.detail.text === text);
        episode = detail.episodes.find((e) => e.id === prompt?.episode);
        return detail.events.findLast((e) => e.kind === "message" && e.episode === prompt?.episode);
      },
      15_000,
      300,
    )
    .catch(() => null);
  if (!reply)
    d.defer(
      `${item}: the journal has no reply to "${text}" (episode ${episode?.number ?? "none"} of session #${session}).`,
    );
  return reply
    ? `episode ${episode.number} is that message (event #${prompt.id}), and the agent answered there (event #${reply.id}): "${reply.summary.replace(/^Replied: /, "")}"`
    : `NO REPLY to that message is in the journal (episode ${episode?.number ?? "none"})`;
}

/** When the window sent the answer to a question, by its id. */
const answeredAt = new Map();

/** Answers every question of the watched sessions in the window's question card. */
function answerer(
  d,
  choose = (q) => ({ option: Math.min(1, Math.max(0, q.options.length - 1)) }),
  answered = async () => {},
) {
  const log = [];
  const watched = new Set();
  const done = new Set();
  let running = true;
  const loop = (async () => {
    while (running) {
      for (const session of watched) {
        let detail;
        try {
          detail = await d.detail(session);
        } catch {
          continue;
        }
        for (const q of detail.questions) {
          if (q.state !== "pending" || done.has(q.id)) continue;
          done.add(q.id);
          const answer = choose(q);
          await d.select(session);
          // Without the card the answer is not sent; the wait below then records it unanswered.
          await d.card(session, "questions", q.id).catch(() => {});
          answeredAt.set(q.id, Date.now());
          await d.post({ type: "answer", host: "local", question: q.id, ...answer });
          await answered(session);
          const final = await d
            .until(
              `question ${q.id} answered`,
              async () => {
                const x = (await d.detail(session)).questions.find((y) => y.id === q.id);
                return x && x.state !== "pending" ? x : undefined;
              },
              15_000,
              200,
            )
            .catch(() => null);
          log.push({
            question: q.id,
            session,
            text: q.question,
            options: q.options.map((o) => o.label),
            answer: final?.answer ?? null,
            state: final?.state ?? "pending",
            decision: final?.decision ?? null,
            waitedMs: await answeredAfter(d, final),
          });
        }
      }
      await sleep(300);
    }
  })();
  return {
    log,
    watch(session) {
      watched.add(session);
    },
    async stop() {
      running = false;
      await loop;
    },
  };
}

// ------------------------------------------------------------------ session turns

function latestEpisode(detail) {
  return detail.episodes.reduce((a, b) => (!a || b.number > a.number ? b : a), null);
}

/**
 * B08 asks for five or more steps with their provenance in one session: the scenario fails without
 * them. Logs how many of them the window shows in the frame just taken.
 */
async function needSteps(d, detail, item) {
  const steps = (detail.steps ?? []).filter((s) => s.text && s.provenance);
  const shown = (await d.visibleTexts()).join("\n").replace(/\s+/g, " ");
  const seen = steps.filter((s) => shown.includes(s.text.replace(/\s+/g, " ").slice(0, 60)));
  d.log(
    `${item}: session #${detail.session.id} has ${steps.length} step(s) with provenance (${[...new Set(steps.map((s) => s.provenance))].join(", ")}), ${seen.length} of them in the window's text`,
  );
  // One reply of the agent is one event, whatever channels told LEMON of it.
  const replies = detail.events.filter((e) => e.kind === "message" && !e.detail.subagent);
  const twice = replies.filter((e, i) =>
    replies.slice(0, i).some((o) => o.episode === e.episode && o.detail.text === e.detail.text),
  );
  for (const e of twice)
    d.defer(
      `${item}: session #${detail.session.id} holds the reply "${String(e.detail.text).slice(0, 60)}" twice (event #${e.id}).`,
    );
  if (steps.length < 5)
    d.defer(
      `${item}: session #${detail.session.id} has ${steps.length} step(s) with their provenance, five or more needed (${steps.map((s) => `${s.kind} ${s.provenance}: ${s.text.slice(0, 60)}`).join("; ") || "none"}).`,
    );
  return { steps: steps.length, seen: seen.length };
}

/** The steps of the timeline that lie whole inside its visible part, with the badge of their provenance. */
const STEPS_IN_VIEW = `(doc) => {
  const box = doc.querySelector(".session-timeline");
  if (!box) return null;
  const view = box.getBoundingClientRect();
  const inside = (r) => r.height > 0 && r.top >= view.top + 26 && r.bottom <= view.bottom + 1;
  return [...box.querySelectorAll("li.lm-step[data-step]")]
    .filter((li) => {
      const badge = li.querySelector(".lm-prov");
      const text = li.querySelector(".lm-step-line");
      return badge && text && inside(badge.getBoundingClientRect()) && inside(text.getBoundingClientRect());
    })
    .map((li) => ({ id: li.dataset.step, kind: li.dataset.kind, provenance: li.dataset.provenance }));
}`;

/** Scrolls the timeline up by most of a screen, or to its end; the new position, null without one. */
const scrollTimeline = (to) => `(doc) => {
  const box = doc.querySelector(".session-timeline");
  if (!box) return null;
  const before = box.scrollTop;
  box.scrollTop = ${to === "up" ? "Math.max(0, before - box.clientHeight * 0.8)" : "box.scrollHeight"};
  return { before, after: box.scrollTop };
}`;

/**
 * B08 asks for a picture of five or more steps with their provenance, and one screen often holds
 * fewer: the window as it is, then the same timeline scrolled up, side by side. Fails when the
 * screens together show fewer than five.
 */
async function stepsShot(d, rel) {
  const parts = [];
  const seen = new Map();
  for (let i = 0; i < 4 && seen.size < 5; i += 1) {
    if (i > 0) {
      const moved = await d.inWebview(scrollTimeline("up"));
      if (!moved || moved.after === moved.before) break;
      await sleep(500);
    }
    const part = rel.replace(/\.png$/, `.part-${i + 1}.png`);
    // The first one closes what covers the window; the others keep the scrolled place.
    if (i === 0) await d.windowShot(part, { part: true });
    else await d.shot(part, { tab: "lemon.session", frame: true });
    parts.push(path.join(d.plan.out, part));
    for (const step of (await d.inWebview(STEPS_IN_VIEW)) ?? []) seen.set(step.id, step);
  }
  await d.inWebview(scrollTimeline("end"));
  await exec("convert", [...parts, "+append", path.join(d.plan.out, rel)]);
  for (const part of parts) fs.rmSync(part, { force: true });
  d.wrote(rel);
  const list = [...seen.values()].map((s) => `${s.kind} ${s.provenance}`).join(", ");
  d.log(`${rel}: ${seen.size} step(s) with their badge on ${parts.length} screen(s): ${list}`);
  if (seen.size < 5)
    d.defer(
      `${rel}: the picture shows ${seen.size} step(s) with their provenance (${list || "none"}), five or more needed.`,
    );
  return seen.size;
}

/** Fails when an isolated session, whose picture shows how it works in its worktree, edited nothing. */
function needEdit(d, detail, file, rel) {
  if (detail.events.some((e) => e.detail.kind === "edit" && e.detail.path === file)) return;
  const said = detail.events.filter((e) => e.detail.kind === "message").pop();
  d.defer(
    `${rel}: session #${detail.session.id} did not edit ${file}; it said: ${String(said?.detail.text ?? "nothing").slice(0, 160)}`,
  );
}

/** The kinds of risk a session raised: with a request, or with something that ran without one. */
function riskKinds(detail) {
  const asked = detail.approvals.flatMap((a) => a.risk.map((r) => r.kind));
  const ran = detail.events
    .filter((e) => e.detail.kind === "risk")
    .map((e) => e.detail.signal.kind);
  return [...new Set([...asked, ...ran])];
}

/** The files whose name `match` takes below a folder, the newest first. */
function filesOf(dir, match) {
  const found = [];
  const walk = (at, depth) => {
    for (const entry of fs.existsSync(at) ? fs.readdirSync(at, { withFileTypes: true }) : []) {
      const to = path.join(at, entry.name);
      if (entry.isDirectory() && depth > 0) walk(to, depth - 1);
      else if (entry.isFile() && match(entry.name)) found.push(to);
    }
  };
  walk(dir, 4);
  return found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

/** The JSON lines of a file. */
function linesIn(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // The last line may be half written.
      }
    });
}

/** The JSON lines of the newest file `match` finds below a folder; [] when none is there. */
function linesOf(dir, match) {
  return filesOf(dir, match).slice(0, 1).flatMap(linesIn);
}

/**
 * What the agent's own record of a session says it used: Claude Code's transcript has the usage of
 * each message (several lines per message, the same numbers), and a sub-agent's messages stand in a
 * file of its own in the folder beside it (section 11.2); Codex's rollout has a running total.
 */
function ownTokens(d, session) {
  const env = process.env;
  const id = session.agentSession;
  if (!id) return null;
  if (session.tool === "codex") {
    const dir = path.join(env.CODEX_HOME || path.join(d.plan.home, ".codex"), "sessions");
    const total = linesOf(dir, (n) => n.startsWith("rollout-") && n.endsWith(`${id}.jsonl`))
      .map((x) => x.payload?.info?.total_token_usage)
      .filter(Boolean)
      .at(-1);
    return total ? { "input and cached": total.input_tokens, output: total.output_tokens } : null;
  }
  const dir = path.join(env.CLAUDE_CONFIG_DIR || path.join(d.plan.home, ".claude"), "projects");
  const messages = new Map();
  const files = filesOf(dir, (n) => n === `${id}.jsonl`)
    .slice(0, 1)
    .flatMap((own) => [
      own,
      ...filesOf(path.join(own.slice(0, -".jsonl".length), "subagents"), (n) =>
        n.endsWith(".jsonl"),
      ),
    ]);
  for (const line of files.flatMap(linesIn))
    if (line.type === "assistant" && line.message?.usage && line.message.model !== "<synthetic>")
      messages.set(line.message.id, line.message.usage);
  if (messages.size === 0) return null;
  const sum = (key) => [...messages.values()].reduce((n, u) => n + (u[key] ?? 0), 0);
  return {
    input: sum("input_tokens"),
    output: sum("output_tokens"),
    "cache read": sum("cache_read_input_tokens"),
    "cache write": sum("cache_creation_input_tokens"),
  };
}

/**
 * B17: the tokens the window shows for a session are those the agent itself recorded, within 5
 * percent. Real sessions only: the stand-ins report made-up numbers. The first real run showed 3.5
 * times the real ones, which no stand-in run could tell.
 */
function needTokens(d, session, item) {
  if (!d.real) return null;
  if (session.tool !== "cursor" && session.usage?.billing !== "subscription")
    d.defer(
      `${item}: session #${session.id} is billed as ${session.usage?.billing}, not subscription.`,
    );
  const own = ownTokens(d, session);
  if (!own) {
    d.defer(`${item}: the agent's own record of session #${session.id} was not found.`);
    return null;
  }
  const u = session.usage;
  const shown = {
    "input and cached": u.input + u.cacheRead,
    input: u.input,
    output: u.output,
    "cache read": u.cacheRead,
    "cache write": u.cacheWrite,
  };
  const rows = Object.entries(own).map(([what, real]) => ({ what, real, shown: shown[what] }));
  d.log(
    `${item}: session #${session.id}, window / agent's own record: ${rows.map((r) => `${r.what} ${r.shown} / ${r.real}`).join(", ")}`,
  );
  const wrong = rows.filter((r) => Math.abs(r.shown - r.real) > Math.max(100, r.real * 0.05));
  if (wrong.length)
    d.defer(
      `${item}: the window's tokens of session #${session.id} are not those of the agent's own record: ${wrong.map((r) => `${r.what} ${r.shown}, really ${r.real}`).join("; ")}.`,
    );
  return rows;
}

/** The words of TOKENS AND COST for the session on the screen, or null. */
function tokenWords(d) {
  return d.inWebview(`(doc) => {
    const words = (css) =>
      [...doc.querySelectorAll(css)].map((e) => e.innerText.replace(/\\s+/g, " ").trim());
    const all = [
      ...words(".lm-usage-cell"),
      ...words(".lm-usage-context-text"),
      ...words(".lm-usage-billing"),
    ];
    return all.length ? all : null;
  }`);
}

/** Who says how a session is billed, and where the other kind stands. */
function billedBy(billing) {
  const tests =
    '`cargo test`, u2_claude_code_billing_follows_the_api_key_source_of_the_init_line (host/tests/session/usage.rs) and billing_follows_the_account (host/src/usage/codex.rs), and `npx vitest run`, "shows an API session with the reported cost and today\'s total" (extension/webview/usage/usage.test.tsx)';
  if (billing === "api")
    return `A stand-in for Claude Code named an API key as the source of its login, as the real one does in its init line. The agents of these runs are signed in with a subscription, so no real session here is billed per token. Tests hold what such a session says: ${tests}.`;
  if (billing === "subscription")
    return `This session runs on a plan, as every real session of these runs does. A session billed per token (an API key) stands in B17/api-key.md, with a stand-in for the agent, and tests hold what it says: ${tests}.`;
  return "The agent does not say how this session is billed, and the window says no more than that.";
}

/**
 * B17: the frame of a session's tokens and, in `rel`, what it shows beside the agent's own record of
 * the same moment, the sum over the models (the estimate is made of it) and the sum turn by turn.
 */
async function tokensShot(d, session, rel, picture, title) {
  await d.windowShot(picture);
  const words = await tokenWords(d);
  const detail = await d.detail(session);
  const u = detail.session.usage;
  if (!words || !u) {
    d.defer(`B17: the window shows no tokens of session #${session}.`);
    return;
  }
  const own = needTokens(d, detail.session, "B17");
  const keys = [
    ["Input", "input"],
    ["Output", "output"],
    ["Cache read", "cacheRead"],
    ["Cache write", "cacheWrite"],
  ];
  const sum = (list, key) => list.reduce((n, x) => n + (x[key] ?? 0), 0);
  for (const [name, key] of keys)
    if (sum(u.models, key) !== u[key])
      d.defer(
        `B17: session #${session} has ${u[key]} (${name}), its models ${sum(u.models, key)}: the estimate leaves the rest out.`,
      );
  let running = 0;
  const turns = [...detail.episodes]
    .sort((a, b) => a.started - b.started)
    .map((e) => {
      const calls = detail.events
        .filter((x) => x.detail.kind === "usage" && x.episode === e.id)
        .map((x) => x.detail);
      const tokens = sum(
        keys.map(([, key]) => ({ n: sum(calls, key) })),
        "n",
      );
      running += tokens;
      return [e.number, calls.length, tokens, running];
    });
  d.writeText(
    rel,
    [
      head(d, title, "B17 (section 17)"),
      section(`What the window says of session #${session} (${path.basename(picture)})`, [
        ...words.map((w) => `- ${w}`),
        "",
        `Billing in the journal: ${u.billing}.`,
        "",
        billedBy(u.billing),
        "",
        `![The session's tokens and cost](${path.relative(path.dirname(rel), picture)})`,
      ]),
      section(
        "The same numbers from three sides",
        table(
          keys.map(([name, key]) => [
            name,
            u[key],
            sum(u.models, key),
            own
              ? (own.find((r) => r.what === name.toLowerCase())?.real ??
                (key === "input" ? `${own[0].real} with the cached input` : "not in its record"))
              : "made up by the stand-in",
          ]),
          ["Tokens", "The session", "Sum over its models", "The agent's own record"],
        ),
      ),
      section(
        "Running total, turn by turn",
        table(turns, ["Episode", "Model calls", "Tokens of the turn", "Running total"]),
      ),
      section(
        "By model",
        table(
          u.models.map((m) => [
            m.model,
            m.input,
            m.output,
            m.cacheRead,
            m.cacheWrite,
            m.costUsd ?? "",
          ]),
          ["Model", "Input", "Output", "Cache read", "Cache write", "Cost the agent named"],
        ),
      ),
      costNote(d, u, words),
    ].join("\n"),
  );
}

/**
 * Why the window's estimate and the agent's own cost differ: the shipped table has one rate for cache
 * writes, the 5-minute one, as the window's details say; the writes Claude Code keeps for an hour cost
 * twice the input rate. The sentence stands only when the numbers bear it out.
 */
function costNote(d, u, words) {
  const said = words.find((w) => /API prices: \$/.test(w));
  const agent = u.models.every((m) => typeof m.costUsd === "number")
    ? u.models.reduce((n, m) => n + m.costUsd, 0)
    : null;
  if (!said || !agent) return "";
  const { parsePrices, priceOf, costOf } = d.mod("prices.js");
  const table = parsePrices(
    JSON.parse(fs.readFileSync(path.join(d.extPath, "media", "prices.json"), "utf8")),
  );
  const cost = (hour) =>
    u.models.reduce((n, m) => {
      const price = priceOf(table, m.model);
      return (
        n + (price ? costOf(hour ? { ...price, cacheWrite: 2 * price.input } : price, m) : NaN)
      );
    }, 0);
  const near = (a, b) => Math.abs(a - b) <= 0.01 * b;
  const usd = (n) => `$${n.toFixed(4)}`;
  if (near(cost(false), agent))
    return section("The two costs", [
      `The estimate from the shipped prices (${usd(cost(false))}) and the cost the agent named (${usd(agent)}) agree.`,
    ]);
  if (near(cost(true), agent))
    return section("The two costs", [
      `The window's estimate is ${usd(cost(false))}, the agent named ${usd(agent)}. The estimate counts every cache write at the 5-minute rate, as the details of TOKENS AND COST say; Claude Code kept these writes for an hour. With the one-hour rate (twice the input rate) the same tokens cost ${usd(cost(true))}.`,
    ]);
  d.log(
    `B17: the window's estimate is ${usd(cost(false))} (${usd(cost(true))} with cache writes of an hour), the agent named ${usd(agent)}`,
  );
  return "";
}

/**
 * What LEMON's own numbers (`json`) say, by source and by kind of event. LEMON takes no sample of what
 * came while the window was covered or showed another session (section 5.5).
 */
async function latencyTable(d, json, rel) {
  const events = new Map((await d.events()).map((e) => [e.id, e]));
  const samples = JSON.parse(fs.readFileSync(path.join(d.plan.out, json), "utf8")).samples.map(
    (s) => ({
      ...s,
      session: events.get(s.id)?.session ?? "",
      kind: events.get(s.id)?.detail.kind ?? "",
    }),
  );
  const summary = (list) => {
    const sorted = list.map((s) => s.latencyMs).sort((a, b) => a - b);
    const at = (p) => sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1] ?? "";
    return [sorted.length, at(50), at(95), at(100), sorted.filter((ms) => ms > 2000).length];
  };
  const by = (first, key) =>
    table(
      [
        ...[...new Set(samples.map((s) => s[key]))]
          .sort()
          .map((value) => [value, ...summary(samples.filter((s) => s[key] === value))]),
        ["all", ...summary(samples)],
      ],
      [first, "Events", "p50 ms", "p95 ms", "Maximum ms", "Above 2000 ms"],
    );
  const late = samples.filter((s) => s.latencyMs > 2000);
  const clock = (ms) => new Date(ms).toISOString().slice(11, 23);
  d.writeText(
    rel,
    [
      head(d, "From the event to its row on the screen", "B02 (sections 5.4 and 5.5)"),
      section("What the agent and the person did, in the session the window showed", [
        `The samples of "LEMON: Show Event Latency" (${path.basename(json)}), each from the event's own time to the frame that shows its row. LEMON takes none of what came while the window was covered or showed another session.`,
        "",
        by("Source", "source"),
        "",
        by("Kind", "kind"),
      ]),
      ...(late.length
        ? [
            section(
              "Each of them above 2000 ms",
              table(
                late.map((s) => [
                  s.id,
                  s.session,
                  s.source,
                  s.kind,
                  clock(s.eventAt),
                  clock(s.renderedAt),
                  s.latencyMs,
                ]),
                ["Event", "Session", "Source", "Kind", "Happened", "Painted", "ms"],
              ),
            ),
          ]
        : []),
    ].join("\n"),
  );
  // Of fewer than 20 the p95 is only the maximum.
  if (samples.length < 20) d.defer(`B02: only ${samples.length} events were timed (${rel}).`);
  if (late.length) {
    const words = `B02: ${late.length} of ${samples.length} events took more than 2000 ms to the screen, the slowest ${Math.max(...late.map((s) => s.latencyMs))} ms (${rel}).`;
    // B02 asks for the numbers of real sessions, on a computer that does nothing else.
    if (d.real) d.defer(words);
    else d.log(words);
  }
}

/** Fails the frame just taken of a session at work when its turn had already ended. */
async function stillRunning(d, session, rel) {
  const state = await d.processState(session);
  if (state !== "running")
    d.defer(`${rel}: session #${session} was ${state}, not running, when the frame was taken.`);
}

/** Waits until a session has more than `after` episodes and its newest one ended, the process in `states`. */
async function turn(
  d,
  session,
  after,
  { ms = 240_000, states = ["idle", "paused", "ended", "interrupted", "failed"] } = {},
) {
  return d.until(
    `turn ${after + 1} of session ${session}`,
    async () => {
      const detail = await d.detail(session);
      const episode = latestEpisode(detail);
      if (!episode || detail.episodes.length <= after || episode.state === "running")
        return undefined;
      return states.includes(detail.session.process?.state ?? "ended") ? detail : undefined;
    },
    ms,
    400,
  );
}

/** When a message was sent, when the journal had it, and when its turn ended (B03). */
function steerTimes(sent, event, detail) {
  const episode = detail.episodes.find((e) => e.id === event.episode) ?? latestEpisode(detail);
  const at = (t) => new Date(t).toISOString().slice(11, 23);
  // A message into a running turn opens an episode of its own, and the one before it ends there.
  const before = detail.episodes
    .filter((e) => e.id !== episode.id && e.started < episode.started)
    .sort((a, b) => a.started - b.started)
    .at(-1);
  const inside =
    event.detail.via === "steer" && !!before && (before.ended === null || before.ended >= sent);
  return {
    inside,
    words: `sent ${at(sent)} UTC while the turn of episode ${before?.number ?? "NONE"} ran (since ${before ? at(before.started) : "never"}), in the journal ${at(event.at)} (event #${event.id}, via ${event.detail.via ?? "none"}); the same turn went on under it as episode ${episode.number} until ${episode.ended ? at(episode.ended) : "now"}.`,
  };
}

/** The event of a session that matches, once it is in the journal. */
async function event(d, session, what, predicate, ms = 120_000) {
  return d.until(what, async () => (await d.detail(session)).events.find(predicate), ms, 300);
}

/**
 * The commit an agent's command made, once it stands in the agent's session (sections 4.3 and 4.10),
 * and, when it stood in the day's git session before, when it was seen there first. A commit that
 * never leaves the git session comes back as it stands there.
 */
async function commitOf(d, session, subject, ms = 300_000) {
  const mine = (e) => e.detail.kind === "commit" && subject.test(e.detail.subject);
  let first = null;
  const commit = await d
    .until(
      "the commit made inside the agent's command, in the agent's session",
      async () => {
        const own = (await d.detail(session)).events.find(mine);
        if (own) return own;
        for (const s of first ? [] : await d.sessions()) {
          if (s.actor !== "git") continue;
          const event = (await d.detail(s.id)).events.find(mine);
          if (event) first = { at: Date.now(), event };
        }
        return undefined;
      },
      ms,
      300,
    )
    .catch((error) => {
      if (first) return first.event;
      throw error;
    });
  return { commit, first, at: Date.now() };
}

/** The commit's event as the journal has it. */
function commitEvent(commit) {
  const { seq, session, episode, actor, summary, detail } = commit;
  return section(
    "The commit event",
    fence("json", JSON.stringify({ seq, session, episode, actor, summary, detail }, null, 2)),
  );
}

function commandOf(approval) {
  return String(approval.detail.command ?? "");
}

// ------------------------------------------------------------------------- reverts

/**
 * Opens a revert preview as the person does: with a revert command, or with `command` as the function
 * that presses the button. Resolves with the tab's state.
 */
async function revertPreview(d, command, arg) {
  const before = d.mod("revert.js").activeRevertPanels()?.lastState()?.preview?.id ?? null;
  if (typeof command === "function") await command();
  else await vscode.commands.executeCommand(command, arg);
  return d.until(
    typeof command === "function" ? "the preview of the revert" : `the preview of ${command}`,
    () => {
      const state = d.mod("revert.js").activeRevertPanels()?.lastState();
      return state && state.preview.id !== before && state.stage !== "applying" ? state : undefined;
    },
    30_000,
    200,
  );
}

/** Presses Revert in the revert tab; resolves with the state it ended in. */
async function revertApply(d, state) {
  const panels = d.mod("revert.js").activeRevertPanels();
  const label = (count) => d.l10n("revert.footer.apply", { count });
  // The button shows its key too.
  await d.press(new RegExp(`^(${label(1)}|${label(2).replace("2", "[0-9]+")})( |$)`));
  return d.until(
    "the revert to apply or be refused",
    () => {
      const s = panels.lastState();
      return s &&
        s.preview.id === state.preview.id &&
        (s.stage === "applied" || s.stage === "refused")
        ? s
        : undefined;
    },
    30_000,
    200,
  );
}

/** A webview tab of LEMON in front, given time to draw, saved as a screenshot. */
async function panelShot(d, rel, tab, ready) {
  return d.shot(rel, {
    tab,
    ready: async () => {
      if (ready) await ready();
      await sleep(1500);
    },
  });
}

// ---------------------------------------------------------------- Connect and Disconnect

/** The lines of the agent's own record of a session, its transcript or rollout (none of a stand-in). */
function ownRecord(d, session) {
  const id = session.agentSession;
  if (!id) return [];
  const env = process.env;
  const [dir, match] =
    session.tool === "codex"
      ? [
          path.join(env.CODEX_HOME || path.join(d.plan.home, ".codex"), "sessions"),
          (n) => n.startsWith("rollout-") && n.endsWith(`${id}.jsonl`),
        ]
      : [
          path.join(env.CLAUDE_CONFIG_DIR || path.join(d.plan.home, ".claude"), "projects"),
          (n) => n === `${id}.jsonl`,
        ];
  return linesOf(dir, match);
}

/**
 * What the agent's own record of a session holds of a text: the whole string it is in, cut to 300
 * characters. Null when it holds none, or keeps no record (a stand-in).
 */
function agentHeard(d, session, text) {
  const find = (value) => {
    if (typeof value === "string") return value.includes(text) ? value : null;
    if (!value || typeof value !== "object") return null;
    for (const inner of Object.values(value)) {
      const found = find(inner);
      if (found) return found;
    }
    return null;
  };
  for (const line of ownRecord(d, session)) {
    const found = find(line);
    if (found) return found.replace(/\s+/g, " ").slice(0, 300);
  }
  return null;
}

/**
 * B08 (section 9.2, EX6): the reasoning items of Codex sessions as their rollouts hold them, with the
 * model and the effort of the turn, and what LEMON made of them. `sessions`: `[{ detail, how }]`.
 */
function writeReasoning(d, rel, sessions) {
  const recording = rel.replace(/\.md$/, ".jsonl");
  const items = [];
  const rows = sessions.map(({ detail, how }) => {
    const { session, events, steps } = detail;
    let turn = {};
    const own = [];
    for (const line of ownRecord(d, session)) {
      if (line.type === "turn_context") turn = line.payload ?? {};
      if (line.type !== "response_item" || line.payload?.type !== "reasoning") continue;
      own.push({
        session: session.id,
        at: line.timestamp,
        model: turn.model ?? null,
        effort: turn.effort ?? null,
        summarySetting: turn.summary ?? null,
        summary: (line.payload.summary ?? []).map((part) => part.text ?? part),
        content: line.payload.content ?? null,
        encrypted: Boolean(line.payload.encrypted_content),
      });
    }
    items.push(...own);
    return [
      `#${session.id}, ${how}`,
      [...new Set(own.map((i) => i.model))].join(", ") || (turn.model ?? "no rollout"),
      [...new Set(own.map((i) => i.effort))].join(", ") || (turn.effort ?? ""),
      own.length,
      own.filter((i) => i.summary.length).length,
      unhooked(events).thinking.length,
      steps.filter((s) => s.source === "reasoning").length,
    ];
  });
  const told = items.filter((i) => i.summary.length);
  d.writeText(recording, items.map((i) => JSON.stringify(i)).join("\n"));
  d.writeText(
    rel,
    [
      head(d, "What Codex tells of its reasoning", "B08 (section 9.2, EX6)"),
      section("Reasoning items of this run's Codex sessions", [
        table(rows, [
          "Session",
          "Model",
          "Effort",
          "Reasoning items in its rollout",
          "Of them with a summary",
          "Thinking facts in LEMON",
          "Steps LEMON made of a summary",
        ]),
        "",
        `The items are in [${path.basename(recording)}](${path.basename(recording)}), one per line, without their encrypted content.`,
      ]),
      section(
        "What the summaries say",
        told.length
          ? told.flatMap((i) => i.summary.map((text) => `- #${i.session}: ${JSON.stringify(text)}`))
          : ["No item of this run has one."],
      ),
    ].join("\n"),
  );
  if (d.real && items.length === 0)
    d.defer("B08: no reasoning item is in the rollouts of this run's Codex sessions.");
}

/** B08: the interpretation steps of a session with their kind, provenance and source (section 9). */
function writeSteps(d, rel, { title, detail, picture, exported }) {
  const steps = detail.steps ?? [];
  const kinds = [...new Set(steps.map((s) => s.kind))];
  const by = (key) =>
    [...new Set(steps.map((s) => s[key]))].map(
      (v) => `${v} ${steps.filter((s) => s[key] === v).length}`,
    );
  d.writeText(
    rel,
    [
      head(d, title, "B08 (section 9)"),
      section("What the session holds", [
        `Session #${detail.session.id} has ${steps.length} steps of the kinds ${kinds.join(", ")}.`,
        "",
        `- By provenance: ${by("provenance").join(", ")}.`,
        `- By source: ${by("source").join(", ")}.`,
        "",
        `![The steps in the window, each with its label](${picture})`,
        "",
        `The same steps are in ${exported}, written by \`lemon sessions export\`.`,
      ]),
      section(
        "Steps",
        table(
          steps.map((s) => [
            s.id,
            s.kind,
            s.provenance,
            s.source,
            String(s.text).replace(/\s+/g, " ").slice(0, 160),
          ]),
          ["Step", "Kind", "Provenance", "Source", "Text"],
        ),
      ),
    ].join("\n"),
  );
}

/** The tools LEMON's MCP server lists (tools/list of `lemon-host mcp`), asked as an agent asks. */
async function listedTools(d) {
  const lines = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "evidence", version: "1" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  const child = spawn(path.join(d.plan.root, "bin", "lemon-host"), ["mcp", "--root", d.plan.root], {
    cwd: d.plan.workspace,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stdin.write(lines.map((l) => JSON.stringify(l) + "\n").join(""));
  try {
    const answer = await d.until(
      "the tools of lemon-host mcp",
      () =>
        out
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null; // The last line may be half written.
            }
          })
          .find((m) => m?.id === 2),
      15_000,
      100,
    );
    return answer.result.tools.map((t) => t.name);
  } finally {
    child.stdin.end();
    child.kill();
  }
}

/** What an agent did next after each answered question of its session (B09): the answer makes a decision. */
function afterAnswers(detail) {
  return detail.questions
    .filter((q) => q.state === "answered")
    .map((q) => {
      // The decision itself is in the person's own session.
      const next = detail.events
        .filter(
          (e) =>
            e.at >= (answeredAt.get(q.id) ?? Infinity) &&
            ["message", "edit"].includes(e.detail.kind),
        )
        .sort((a, b) => a.at - b.at)
        .slice(0, 2);
      return [
        q.question,
        String(q.answer ?? "").slice(0, 80),
        next.map((e) => e.summary).join("; ") || "nothing recorded",
      ];
    });
}

/** The files Connect of a tool writes (docs/extension.md section 4.14). */
function connectFiles(d, tool) {
  const home = d.plan.home;
  const env = process.env;
  const ws = d.plan.workspace;
  if (tool === "claude") {
    const dir = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
    const json = env.CLAUDE_CONFIG_DIR
      ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json")
      : path.join(home, ".claude.json");
    return [
      path.join(ws, ".claude", "settings.local.json"),
      json,
      path.join(dir, "skills", "lemon", "SKILL.md"),
    ];
  }
  if (tool === "codex") {
    const codex = env.CODEX_HOME || path.join(home, ".codex");
    return [
      path.join(codex, "hooks.json"),
      path.join(codex, "config.toml"),
      path.join(codex, "skills", "lemon", "SKILL.md"),
      path.join(home, ".agents", "skills", "lemon", "SKILL.md"),
      path.join(codex, "AGENTS.md"),
    ];
  }
  return [
    path.join(home, ".cursor", "hooks.json"),
    path.join(home, ".cursor", "mcp.json"),
    path.join(home, ".cursor", "cli-config.json"),
    path.join(ws, ".cursor", "rules", "lemon.mdc"),
    path.join(ws, ".git", "info", "exclude"),
  ];
}

const COMMANDS = {
  claude: ["lemon.connectClaudeCode", "lemon.disconnectClaudeCode"],
  codex: ["lemon.connectCodex", "lemon.disconnectCodex"],
  cursor: ["lemon.connectCursor", "lemon.disconnectCursor"],
};

/** Runs Connect of a tool from the palette and returns the hashes before and after. */
async function connect(d, tool) {
  const files = connectFiles(d, tool);
  const before = files.map((f) => d.hash(f));
  const had = files.map(hasLemonServer);
  const shared = files.find((f) => SHARED.test(f));
  const text = shared ? readOr(shared) : "";
  const started = Date.now();
  await vscode.commands.executeCommand(COMMANDS[tool][0]);
  const after = files.map((f) => d.hash(f));
  const record = { tool, files, before, had, after, connectMs: Date.now() - started };
  if (shared) {
    SHARED_BEFORE.set(record, text);
    record.shared = { connected: compare(text, readOr(shared), d.plan.run) };
  }
  d.log(
    `Connect ${tool}: ${files
      .filter((_, i) => before[i] !== after[i])
      .map((f) => d.rel(f))
      .join(", ")}`,
  );
  return record;
}

/** Disconnect of a tool, completing the record of `connect`. */
async function disconnect(d, record) {
  const started = Date.now();
  await vscode.commands.executeCommand(COMMANDS[record.tool][1]);
  record.disconnected = record.files.map((f) => d.hash(f));
  record.disconnectMs = Date.now() - started;
  if (record.shared) {
    const now = readOr(record.files.find((f) => SHARED.test(f)));
    record.shared.disconnected = compare(SHARED_BEFORE.get(record), now, d.plan.run);
  }
  // The files the running tool rewrote itself, which hold no entry of LEMON's any more.
  record.byTool = record.files.filter(
    (f, i) =>
      record.disconnected[i] !== record.before[i] &&
      OWN_FILE[record.tool].test(f) &&
      record.disconnected[i] !== "absent" &&
      (SHARED.test(f)
        ? !record.shared.disconnected.lemonAfter
        : record.had[i] || !hasLemonServer(f)),
  );
  record.restored = record.files.every(
    (f, i) => record.disconnected[i] === record.before[i] || record.byTool.includes(f),
  );
  return record;
}

/**
 * The files an agent rewrites itself while it runs: Claude Code its counters and the folder's trust,
 * Codex the folder's trust and its trusted hooks, Cursor its own settings. When one changed after
 * Connect, Disconnect takes out only LEMON's entries and keeps the rest (section 4.14).
 */
const OWN_FILE = {
  claude: /\.claude\.json$/,
  codex: /config\.toml$/,
  cursor: /cli-config\.json$/,
};

/**
 * The one file of Claude Code that every live session of the account writes (shared.cjs): its hash
 * says nothing in a --real run, so its members are compared, without the projects of others. The
 * text before Connect stays in memory: it holds account details.
 */
const SHARED = /\.claude\.json$/;
const SHARED_BEFORE = new WeakMap();
const readOr = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}");
/** Whether the comparison takes the place of the hashes of a file of the table. */
const byMembers = (d, record, i) =>
  SHARED.test(record.files[i]) && (d.real || record.disconnected?.[i] !== record.before[i]);

/** Whether a settings file names LEMON's MCP server. Nothing of the file is kept or printed. */
function hasLemonServer(file) {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  if (file.endsWith(".toml")) return /^\s*\[mcp_servers\."?lemon"?[.\]]/m.test(text);
  if (file.endsWith("cli-config.json")) return /Mcp\(lemon\b/.test(text);
  if (!file.endsWith(".json")) return false;
  try {
    const doc = JSON.parse(text);
    return [doc, ...Object.values(doc.projects ?? {})].some((x) => x?.mcpServers?.lemon);
  } catch {
    return false;
  }
}

/**
 * Section 4.14: Connect writes every file of the tool's table, and after Disconnect each file is
 * byte-identical to before Connect (a file Connect created is gone). Deferred failures, named.
 */
function checkConnect(d, record, item) {
  const unwritten = record.files.filter(
    (f, i) =>
      WRITTEN[record.tool].test(f) &&
      (record.before[i] === record.after[i] ||
        (SHARED.test(f) && !record.shared.connected.lemonAfter)),
  );
  if (unwritten.length)
    d.defer(
      `${item}: Connect ${record.tool} did not write ${unwritten.map((f) => d.rel(f)).join(", ")} (section 4.14).`,
    );
  const differs = record.files.filter(
    (f, i) => record.disconnected?.[i] !== record.before[i] && !record.byTool?.includes(f),
  );
  if (differs.length)
    d.defer(
      `${item}: after Disconnect ${differs.map((f) => d.rel(f)).join(", ")} differ from before Connect (section 4.14).`,
    );
}

/** The files of section 4.14 that Connect must write (the skill places other than EX3's are optional). */
const WRITTEN = {
  claude: /settings\.local\.json$|\.claude\.json$|skills\/lemon\/SKILL\.md$/,
  codex: /hooks\.json$|config\.toml$/,
  cursor: /hooks\.json$|mcp\.json$|cli-config\.json$|lemon\.mdc$/,
};

/** The episodes of a session as a table. */
function episodeTable(detail) {
  const took = (n) => `${(n / 1000).toFixed(1)} s`;
  return table(
    detail.episodes
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((e) => [
        e.number,
        e.title.slice(0, 80),
        e.via ?? "",
        e.state,
        e.counts.edits,
        e.counts.commands,
        e.ended ? took(e.ended - e.started) : "",
      ]),
    ["Episode", "Instruction", "Via", "State", "Edits", "Commands", "Took"],
  );
}

function hashTable(d, record) {
  const short = (h) => (h === "absent" ? "absent" : h);
  const lines = [
    "| File | Before Connect | After Connect | After Disconnect |",
    "| ---- | -------------- | ------------- | ---------------- |",
  ];
  record.files.forEach((f, i) => {
    if (byMembers(d, record, i)) {
      lines.push(`| \`${d.rel(f)}\` | compared below | compared below | compared below |`);
      return;
    }
    lines.push(
      `| \`${d.rel(f)}\` | ${short(record.before[i])} | ${short(record.after[i])} | ${short(record.disconnected?.[i] ?? "not disconnected")} |`,
    );
  });
  lines.push(
    "",
    record.restored
      ? record.byTool.length === 0
        ? "Every file is byte-identical to before Connect after Disconnect."
        : `Every file is byte-identical to before Connect after Disconnect, except ${record.byTool.map((f) => `\`${d.rel(f)}\``).join(", ")}, which the agent itself changed while it ran: Disconnect took out only LEMON's entries there (section 4.14; no LEMON server is left in it).`
      : "A FILE DIFFERS after Disconnect from before Connect.",
  );
  const i = record.files.findIndex((f) => SHARED.test(f));
  if (i >= 0 && byMembers(d, record, i)) {
    const state = (c) =>
      `${compareWords(c)}; LEMON's server in the project of this workspace: ${c.lemonAfter ? "yes" : "no"}`;
    lines.push(
      "",
      `\`${d.rel(record.files[i])}\` is one file for every Claude Code session of the account, and each session writes its counters and its project there, so its hash says nothing about Connect. Compared with before Connect member by member, without the projects of others (names only):`,
      "",
      `- After Connect: ${state(record.shared.connected)}`,
      `- After Disconnect: ${record.shared.disconnected ? state(record.shared.disconnected) : "not disconnected"}`,
    );
  }
  return lines.join("\n");
}

// ------------------------------------------------------------------- the journal

/** The MCP calls of a session as the journal holds them: steps from report_step, questions, notes. */
async function mcpCalls(d, session) {
  const detail = await d.detail(session);
  const steps = (detail.steps ?? []).filter((s) => s.source === "report_step");
  const tools = detail.events.filter(
    (e) =>
      e.detail.kind === "tool" &&
      /lemon|report_step|ask_decision|note_assumption|get_|why_line|impact_of|recent_changes/.test(
        String(e.detail.name ?? ""),
      ),
  );
  return { detail, steps, questions: detail.questions, tools };
}

/** `lemon sessions export` of a session (section 21.1), parsed. */
async function exportSession(d, session) {
  const text = await d.lemonCli(
    "sessions",
    "export",
    String(session),
    "--workspace",
    d.plan.workspace,
  );
  return JSON.parse(text);
}

/**
 * B03 in the isolated mode: a message into the running turn, Stop this turn, End session, Resume and
 * a message after it. `prompts` names the scenario's prompts: `wait` and `interrupt` each make the
 * agent run one command (`commands` match them), `steer` is the message sent while the first runs.
 */
async function steerStopResume(d, session, { tool, prompts, commands, item = "B03" }) {
  const send = (name) =>
    d.post({ type: "send", host: "local", session, text: prompt(d, prompts[name]) });
  const runs = (command) =>
    d.until(
      `the command ${command} approved in session ${session}`,
      async () =>
        (await d.detail(session)).approvals.find(
          (a) => command.test(commandOf(a)) && a.state !== "pending",
        ),
      180_000,
      200,
    );
  let before = (await d.detail(session)).episodes.length;
  await send("wait");
  await runs(commands.wait);
  await sleep(800);
  const steerAt = Date.now();
  await send("steer");
  const steered = await event(
    d,
    session,
    "the message sent during the turn",
    (e) => e.detail.kind === "prompt" && e.detail.text === prompt(d, prompts.steer),
    60_000,
  );
  const first = await turn(d, session, before + 1, { ms: 180_000 });
  const steer = steerTimes(steerAt, steered, first);
  if (!steer.inside)
    d.defer(
      `${item}: the message to the isolated session #${session} did not reach a running turn.`,
    );
  before = first.episodes.length;
  await send("interrupt");
  await runs(commands.interrupt);
  await sleep(1500);
  await d.post({ type: "interrupt", host: "local", session });
  const stopped = latestEpisode(await turn(d, session, before, { ms: 60_000 }));
  // The window asks before it ends an agent of a Run: the Run waits until the agent works again.
  const [asks, end] = ["window.endRun", "window.endSession"].map((key) =>
    d.l10n(key, {}, { bundle: true }),
  );
  d.expect("warn", asks, () => end, end);
  await d.post({ type: "stop", host: "local", session });
  await d.untilProcess(session, ["ended"], 60_000);
  d.standIn(tool, steps(d, "resumed"));
  before = (await d.detail(session)).episodes.length;
  await d.post({ type: "resume", host: "local", session });
  await d.untilProcess(session, ["idle", "running", "waiting"], 60_000);
  // Resume sends "Continue." by itself: its turn first, then the person's own message.
  const resumed = await turn(d, session, before, { ms: 180_000 });
  await send("resumed");
  await turn(d, session, resumed.episodes.length, { ms: 180_000 });
  const reply = await replyTo(d, session, prompt(d, prompts.resumed), item);
  return {
    words: `${steer.words} Stop this turn: episode ${stopped.number} ended ${stopped.state}. After End session and Resume, ${reply}`,
  };
}

/**
 * The exports of B03, read back from the files as an auditor does: what each one holds of the message
 * into the turn, the stopped turn, the resume and the login. What a file does not hold fails the run.
 */
function exportsTable(d, files, item = "B03") {
  const rows = files.map(([name, rel]) => {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(d.plan.out, rel), "utf8"));
    } catch (error) {
      d.defer(`${item}: ${rel} does not parse: ${error.message}`);
      return [name, "does not parse", "", "", "", "", ""];
    }
    const events = data.events ?? [];
    const steered = events.find((e) => e.kind === "prompt" && e.detail.via === "steer");
    const stopped = (data.episodes ?? []).find((e) => e.state === "interrupted");
    const resume = events.findLast((e) => e.kind === "session" && e.detail.phase === "resumed");
    const asked = events.find(
      (e) => resume && e.kind === "prompt" && e.detail.via === "lemon" && e.id > resume.id,
    );
    const reply = events.find(
      (e) => asked && e.kind === "message" && e.episode === asked.episode && e.id > asked.id,
    );
    const billing = data.session?.usage?.billing;
    const cells = {
      "a message into a running turn": steered && `event ${steered.id}`,
      "a stopped turn": stopped && `episode ${stopped.number}`,
      "a resume": resume && `event ${resume.id}`,
      "a message after the resume": asked && `event ${asked.id}`,
      "the reply to it": reply && `event ${reply.id}: "${String(reply.detail.text).slice(0, 80)}"`,
    };
    for (const [what, cell] of Object.entries(cells))
      if (!cell) d.defer(`${item}: ${rel} holds no event for ${what}.`);
    if (billing !== "subscription")
      d.defer(`${item}: ${rel} names the billing ${billing ?? "none"}, not the subscription.`);
    return [
      `[${name}](${path.basename(rel)})`,
      ...Object.values(cells).map((cell) => cell || "NONE"),
      billing ?? "NONE",
    ];
  });
  return table(rows, [
    "Export",
    "Message into a running turn",
    "Stopped turn",
    "Resume",
    "Message after it",
    "Reply",
    "Billing",
  ]);
}

/** The step lines of a session: kind, provenance, source and text. */
function stepLines(detail) {
  return (detail.steps ?? []).map(
    (s) =>
      `- ${s.kind} · ${s.provenance} · ${s.source}: ${String(s.text).replace(/\n/g, " ").slice(0, 160)}`,
  );
}

/** The newest events of a session, without telemetry: a real agent sends more of it than the rest. */
/**
 * B10: what a recorded session holds that no payload of the agent's hooks has, each row with its
 * event or step. `none` names the kinds of facts of which the session has none.
 */
function unhooked(events, steps = []) {
  const quote = (e, n) => `"${String(e.detail.text ?? e.summary).slice(0, n)}"`;
  const of = (kind) => events.filter((e) => e.detail.kind === kind);
  const thinking = of("telemetry").filter((e) => e.detail.name === "thinking");
  const usage = of("usage");
  const models = [...new Set(usage.map((e) => e.detail.model).filter(Boolean))];
  const said = of("message").filter((e) => !e.detail.subagent);
  const helpers = of("subagent");
  const byHelper = events.filter((e) => e.detail.subagent && e.detail.kind !== "subagent");
  // A plan that the agent told LEMON with report_step is a call, which its hooks carry.
  const plans = steps.filter((s) => s.kind === "plan" && s.source !== "report_step");
  return {
    models,
    usage,
    thinking,
    helpers,
    byHelper,
    commentary: said.filter((e) => e.detail.phase !== "final"),
    none: Object.entries({
      plan: plans,
      thinking,
      "model change": of("model"),
      tokens: usage,
      "sub-agent": [...helpers, ...byHelper],
    })
      .filter(([, list]) => list.length === 0)
      .map(([what]) => what),
    rows: [
      ...said.map((e) =>
        e.detail.phase === "final"
          ? ["Text of a final answer", quote(e, 120), e]
          : ["Text between tool calls", quote(e, 90), e],
      ),
      ...plans.map((s) => [
        "The agent's own plan",
        `"${s.text.slice(0, 120)}", ${s.items.length} item(s), from ${s.source}`,
        s,
      ]),
      ...thinking.slice(0, 5).map((e) => ["Thinking", e.summary, e]),
      ...of("model").map((e) => ["Model change", e.summary, e]),
      ...models.map((m) => {
        const all = usage.filter((e) => e.detail.model === m);
        const n = all.reduce((sum, e) => sum + (e.detail.output ?? 0), 0);
        return [
          "Model and tokens of each reply",
          `${m}: ${all.length} call(s), ${n} tokens out`,
          all[0],
        ];
      }),
      ...helpers
        .filter((e) => e.detail.phase === "start")
        .map((e) => ["Sub-agent, its start", e.summary, e]),
      ...byHelper.map((e) => ["Sub-agent, what it did", e.summary, e]),
      ...helpers
        .filter((e) => e.detail.phase !== "start")
        .map((e) => ["Sub-agent, its end", e.summary, e]),
    ].map(([what, value, e]) => [what, value, `${e.provenance ? "step " : ""}#${e.id}`]),
  };
}
const UNHOOKED = ["Fact", "Value", "Event ID"];

function eventLines(detail, limit = 80) {
  return detail.events
    .filter((e) => e.kind !== "telemetry")
    .slice(-limit)
    .map((e) => `- #${e.id} ${e.kind}: ${String(e.summary).slice(0, 160)}`);
}

// ---------------------------------------------------------------------- markdown

/** The head every evidence file has: date, mode, tool versions, LEMON and the workspace. */
/** The models the runner was told to use, for the head of an evidence file. */
function modelNames({ claude, codex, codexEffort, cursor } = {}) {
  const own = "the agent's own default";
  const effort = codexEffort
    ? ` at ${codexEffort} effort (a Run's agents: the model's default)`
    : "";
  return `Claude Code ${claude ?? own}; Codex ${codex ?? own}${effort}; Cursor ${cursor ?? own}`;
}

function head(d, title, item) {
  const v = d.plan.versions;
  return [
    `# ${title}`,
    "",
    `Evidence for ${item} (docs/extension.md section 0), written by \`node tests/ext/evidence.mjs --scenario=${d.plan.scenario}${d.real ? " --real" : ""}\`.`,
    "",
    `- Date: ${new Date().toISOString()}`,
    `- Agents: ${d.real ? "the person's installed agents with their own logins (--real)" : "the stand-in agents of section 7.9 (lemon-host stand-in-agent and tests/ext/evidence/standins), LEMON_EXTERNAL_PROVIDERS=off, a temporary HOME; no model was called"}`,
    `- claude --version: ${v.claude}`,
    `- codex --version: ${v.codex}`,
    `- cursor-agent --version: ${v.cursorAgent}`,
    ...(d.real ? [`- Models asked for: ${modelNames(d.plan.models)}`] : []),
    `- LEMON ${d.ext.packageJSON.version}: the VSIX ${d.plan.packed}; installed into a temporary VS Code profile. The title bar says Extension Development Host because the evidence driver runs as the window's test extension`,
    "- Workspace: a fresh copy of tests/ext/evidence/template (a git repository); paths below are relative to it, `~` is the home folder and `<root>` the journal root; an event is named by its `id`, which never changes (its `seq` does)",
    "",
  ].join("\n");
}

function section(title, lines) {
  return [`## ${title}`, "", ...[].concat(lines), ""].join("\n");
}

function fence(lang, body) {
  return ["```" + lang, String(body).trimEnd(), "```"].join("\n");
}

function table(rows, columns) {
  const out = [`| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`];
  for (const row of rows)
    out.push(
      `| ${row
        .map((c) =>
          String(c ?? "")
            .replace(/\|/g, "\\|")
            .replace(/\n/g, " "),
        )
        .join(" | ")} |`,
    );
  return out.join("\n");
}

// --------------------------------------------------------------------- the terminal

/**
 * An interactive agent typed in the VS Code terminal as the person starts it: `command` is typed
 * with its prompt; `done` resolves once the session reached what the scenario waits for; then
 * `exit` is typed (Claude Code: /exit). Returns the terminal.
 */
/**
 * Follows the screen of what runs in a terminal (VS Code's shell integration gives its output) and
 * answers the questions of screen.cjs there, as the person at the keyboard does. Call it
 * before the command is typed. `screen()` is the text since the last answer or `clear()`.
 */
function terminalPerson(d, terminal) {
  let raw = "";
  let open = true;
  const answered = [];
  const starts = vscode.window.onDidStartTerminalShellExecution((event) => {
    if (event.terminal !== terminal) return;
    void (async () => {
      for await (const data of event.execution.read()) {
        if (!open) return;
        raw = (raw + data).slice(-200_000);
      }
    })().catch(() => undefined);
  });
  const loop = (async () => {
    while (open) {
      if (questionOn(raw)) {
        // The screen is read again once it is drawn to its end.
        await sleep(700);
        const question = questionOn(raw);
        if (question?.send !== undefined) {
          d.keepScreen(terminal.name, raw);
          // What comes from now on is the next screen, which may be a question again.
          raw = "";
          terminal.sendText(question.send, question.enter);
          if (question.answers) {
            answered.push(question.name);
            d.log(`answered in the ${terminal.name} terminal: ${question.name}`);
          }
        }
        await sleep(600);
      }
      await sleep(250);
    }
  })();
  return {
    answered,
    screen: () => plainScreen(raw),
    raw: () => raw,
    clear() {
      raw = "";
    },
    async stop() {
      open = false;
      starts.dispose();
      d.keepScreen(terminal.name, raw);
      await loop;
    },
  };
}

/** The model options of a command the person types, as separate words. */
const modelWords = (d, tool) => d.modelFlags(tool).split(" ").filter(Boolean);

/**
 * The commands a person types to start an agent in the terminal. `shown` is the command as an
 * evidence file names it, with the prompt left out.
 */
function typed(line, text) {
  const quoted = text.replace(/["$`\\]/g, "\\$&");
  return { command: `${line} "${quoted}"`, shown: `${line} "<prompt>"` };
}
const claudeCommand = (d, text, { model, resume } = {}) =>
  typed(
    `claude --permission-mode acceptEdits${model ? ` --model ${model}` : d.modelFlags("claude")}${resume ? ` --resume ${resume}` : ""}`,
    text,
  );
/**
 * The person's codex in the terminal. The person's own configuration may allow more than the
 * scenario expects: the sandbox and the approvals are named (codex-cli 0.177.4 knows no approval
 * policy above on-request here). codex does not start its shared daemon when its command line
 * has -c (codex-cli 0.177.4), so the one that LEMON attaches to has none: the person skips the
 * question about a new version there, and the effort is the one of the person's config.
 */
const codexCommand = (d, text, { daemon = true } = {}) =>
  typed(
    `codex${daemon ? "" : " --no-daemon"} --sandbox workspace-write --ask-for-approval on-request${daemon ? "" : " -c check_for_update_on_startup=false"}${d.modelFlags("codex", { overrides: !daemon })}`,
    text,
  );
/**
 * The person's cursor-agent: always in print mode and without its update. Version 2026.12.15 can
 * replace itself with another program when it runs interactively (the demo has the same rule).
 */
const cursorCommand = (d, text, more = "") =>
  typed(`cursor-agent -p --force --disable-auto-update${more}${d.modelFlags("cursor")}`, text);

/**
 * Trusts LEMON's hooks in the codex screen: /hooks opens the list, t trusts all of them, Escape
 * closes it (section 19.4). `whileOpen` runs while the list is on the screen.
 */
async function trustCodexHooks(d, terminal, person, whileOpen) {
  person.clear();
  await say(terminal, "/hooks");
  await d.until("the hooks list of codex", () => /trustall/.test(person.screen()), 20_000, 200);
  await sleep(500);
  d.keepScreen(terminal.name, person.raw());
  await whileOpen?.();
  person.clear();
  terminal.sendText("t", false);
  await sleep(1500);
  terminal.sendText("\u001b", false);
  await sleep(1000);
  person.clear();
  d.log("typed in the terminal: /hooks, then t (trust all) and Escape");
}

/**
 * Types a line into an agent's own screen: the text, then Enter by itself. A screen takes text and
 * Enter that arrive together for a paste and keeps the line unsent.
 */
async function say(terminal, line) {
  terminal.sendText(line, false);
  await sleep(700);
  terminal.sendText("", true);
}

/**
 * Runs an agent once outside VS Code, in the workspace (claude -p, codex exec, cursor-agent -p). Its
 * input is closed: codex exec reads an open one to its end before it starts.
 */
async function runAgent(d, command, args, extra = {}) {
  const run = exec(command, args, {
    cwd: d.plan.workspace,
    env: { ...process.env, ...extra },
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  run.child.stdin.end();
  return run;
}

/**
 * An interactive agent the person starts in the VS Code terminal. `done` is polled until it returns
 * something; `exit`, when given, is typed then. The questions of its screen are answered until
 * `person.stop()`, which the exit does too.
 */
async function interactive(d, { name, command, done, exit, ms = 300_000 }) {
  const terminal = await d.terminal(name);
  const person = terminalPerson(d, terminal);
  terminal.sendText(command, true);
  d.log(`typed in the terminal: ${command.length > 120 ? command.slice(0, 120) + "…" : command}`);
  let result;
  try {
    result = await d.until(`the ${name} session`, done, ms, 500);
  } catch (error) {
    await person.stop();
    throw error;
  }
  if (exit) {
    await person.stop();
    await say(terminal, exit);
    d.log(`typed in the terminal: ${exit}`);
  }
  return { terminal, person, result };
}

// --------------------------------------------------------------------- B07 frames

/**
 * One frame per second for `seconds` while the person types in an editor left of the session
 * window: the followed files open in the group to the window's right (section 6.8). After each
 * burst of typing the person's editor must still have the focus, its cursor behind the last letter,
 * and hold what was typed. `after` goes on in the same layout, the person's editor still open.
 */
async function followFrames(d, { seconds = 60, folder = "B07/frames", start, after }) {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("workbench.action.closePanel");
  const notes = await vscode.workspace.openTextDocument({ language: "markdown", content: "" });
  await vscode.window.showTextDocument(notes, {
    viewColumn: vscode.ViewColumn.One,
    preview: false,
  });
  d.window.open();
  await d.until("the session window", () => d.window.isReady, 30_000);
  await vscode.commands.executeCommand("workbench.action.moveEditorToNextGroup");
  await d.until(
    "the session window right of the person's editor",
    () => (d.window.viewColumn === vscode.ViewColumn.Two ? true : undefined),
    10_000,
  );
  await d.window.painted();
  const session = await start();
  // The person's editor gets the focus back, in VS Code and on the X display.
  await vscode.window.showTextDocument(notes, {
    viewColumn: vscode.ViewColumn.One,
    preview: false,
    preserveFocus: false,
  });
  const id = await d.windowId();
  await exec("xdotool", ["windowfocus", "--sync", id]);
  // The composer takes the keys a frame after `Message` was pressed, which can be after the editor
  // got them: the person clicks into the editor once more. From here on nothing may take them.
  await d.until(
    "the person's editor to have the keys",
    async () => {
      await sleep(300);
      if (!(await d.inWebviews("(doc) => doc.hasFocus()")).includes(true)) return true;
      await vscode.window.showTextDocument(notes, {
        viewColumn: vscode.ViewColumn.One,
        preview: false,
        preserveFocus: false,
      });
      return undefined;
    },
    10_000,
  );
  const phrases = [
    "Notes while the agent works. ",
    "The total must add whole cents. ",
    "Ask about the report format. ",
    "Check the storage path. ",
    "Follow mode keeps my cursor here. ",
    "Last line of my notes. ",
  ];
  let typed = "";
  const behind = () => {
    const editor = vscode.window.activeTextEditor;
    return editor?.document === notes && notes.offsetAt(editor.selection.active) === typed.length;
  };
  const checks = [];
  const shown = [];
  const frames = [];
  // A frame of a busy computer takes longer than a second to save: up to four are on their way.
  const saving = new Set();
  const failed = [];
  const times = [];
  const t0 = Date.now();
  let typing = Promise.resolve();
  for (let i = 0; i < seconds; i += 1) {
    const due = t0 + i * 1000;
    if (Date.now() < due) await sleep(due - Date.now());
    if (i % 10 === 2) {
      const phrase = phrases[(i / 10) | 0] ?? "More notes. ";
      typing = typing.then(async () => {
        await exec("xdotool", ["type", "--delay", "25", phrase]);
        typed += phrase;
        // The keys reach the editor through X and the renderer: a busy computer takes a moment.
        const sent = Date.now();
        while (notes.getText() !== typed && Date.now() - sent < 3000) await sleep(50);
        // VS Code tells the new text and the new place of the cursor in two messages.
        for (let n = 0; n < 20 && !behind(); n += 1) await sleep(50);
        const active = vscode.window.activeTextEditor?.document;
        checks.push({
          at: Date.now() - t0,
          focused: active === notes,
          holds: notes.getText() === typed,
          cursor: behind(),
          arrivedMs: Date.now() - sent,
        });
      });
    }
    const rel = `${folder}/frame-${String(i + 1).padStart(3, "0")}.png`;
    while (saving.size >= 4) await Promise.race(saving);
    times.push(Date.now() - t0);
    const shot = d
      .shot(rel, { frame: true, keepNotices: true, drawn: true })
      .catch((error) => failed.push(error))
      .finally(() => saving.delete(shot));
    saving.add(shot);
    frames.push(rel);
    for (const group of vscode.window.tabGroups.all) {
      if (
        group.viewColumn === vscode.ViewColumn.Three &&
        group.activeTab?.input instanceof vscode.TabInputText
      ) {
        shown.push({ rel, at: Date.now(), file: d.rel(group.activeTab.input.uri.fsPath) });
      }
    }
  }
  await typing;
  await Promise.all(saving);
  if (failed.length) throw failed[0];
  for (const rel of frames) d.wrote(rel);
  const lost = checks.filter((c) => !c.focused || !c.holds || !c.cursor);
  if (lost.length > 0)
    throw new Missing(
      `B07: the person's editor lost the focus, its cursor or the typed text: ${JSON.stringify(lost)}`,
    );
  if (shown.length === 0)
    throw new Missing("B07: no followed file opened beside the session window during the frames.");
  const more = await after?.({ notes, session });
  await vscode.window.showTextDocument(notes, {
    viewColumn: vscode.ViewColumn.One,
    preview: false,
  });
  await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  return {
    session,
    frames: frames.length,
    seconds: Math.round(times.at(-1) / 1000),
    longestGap: Math.max(...times.slice(1).map((at, i) => at - times[i])),
    checks,
    opened: [...new Set(shown.map((s) => s.file))],
    shown,
    typed,
    more,
  };
}

/** Sets the lemon.language setting (auto, en, ko); the window follows it without a reload. */
async function setLanguage(lang) {
  await vscode.workspace
    .getConfiguration("lemon")
    .update("language", lang, vscode.ConfigurationTarget.Global);
}

/**
 * The window in English and in Korean: for each language it sets lemon.language, waits until the
 * window shows every catalog sentence `texts(lang)` gives (d.seeText reads the webview's text), and
 * takes `<rel>.<lang>.png` with the last of them scrolled into view: a real agent's rows after it can
 * fill the screen. The language goes back to English. Returns the sentences seen.
 */
async function bilingual(d, rel, texts) {
  const seen = {};
  try {
    for (const lang of ["en", "ko"]) {
      await setLanguage(lang);
      seen[lang] = await d.seeText(`${rel} (${lang})`, texts(lang), 15_000);
      const words = seen[lang].at(-1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await d.windowShot(`${rel}.${lang}.png`, { reveal: new RegExp(words) });
    }
  } finally {
    await setLanguage("en");
  }
  return seen;
}

module.exports = {
  setLanguage,
  bilingual,
  prefill,
  latestEpisode,
  needSteps,
  stepsShot,
  needEdit,
  needTokens,
  tokensShot,
  latencyTable,
  tokenWords,
  riskKinds,
  stillRunning,
  turn,
  steerTimes,
  event,
  commandOf,
  commitEvent,
  commitOf,
  revertPreview,
  revertApply,
  panelShot,
  steps,
  prompt,
  text,
  approver,
  fromNotification,
  answerer,
  connect,
  disconnect,
  checkConnect,
  episodeTable,
  connectFiles,
  hashTable,
  mcpCalls,
  exportSession,
  steerStopResume,
  exportsTable,
  waited,
  replyTo,
  agentHeard,
  writeSteps,
  writeReasoning,
  listedTools,
  afterAnswers,
  stepLines,
  eventLines,
  unhooked,
  UNHOOKED,
  head,
  section,
  fence,
  table,
  interactive,
  terminalPerson,
  say,
  runAgent,
  modelWords,
  claudeCommand,
  codexCommand,
  cursorCommand,
  trustCodexHooks,
  followFrames,
};
