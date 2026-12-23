"use strict";
// B02: the pictures of the session window at the moments an agent works, waits and stands still, and
// the page that names each of them with what the window said when it was taken.
const vscode = require("vscode");
const path = require("node:path");
const { sleep, TOOLS } = require("./lib.cjs");
const F = require("./flow.cjs");

/**
 * What the session window says of the session on the screen, as a person reads it: the words beside
 * its title, DOING, the edit under way and whether its diff is in view, the request that waits with
 * its risk, the composer and the header's buttons. Null while no session is on the screen.
 */
async function says(d) {
  const labels = {
    doing: d.l10n("session.doing"),
  };
  return d.inWebview(`(doc) => {
    const labels = ${JSON.stringify(labels)};
    const plain = (n) => (n?.innerText ?? "").replace(/\\s+/g, " ").trim();
    const find = (selector, from = doc) =>
      [...from.querySelectorAll(selector)].filter((n) => n.getClientRects().length > 0);
    // Where a person sees it, with nothing over it.
    const inView = (n) => {
      const box = n.getBoundingClientRect();
      const top = doc.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 20));
      return !!top && (n.contains(top) || top.contains(n));
    };
    const title = find("header h1")[0];
    if (!title) return null;
    const edit = find("[data-editing=now]")[0];
    const card = find("[data-approval][data-state=pending]")[0];
    // What the rules saw alone: the same row also says what the command does.
    const risks = card ? find(".rk-item", card).map(plain).filter(Boolean).join(", ") : "";
    return {
      title: plain(title),
      state: [...title.parentElement.children].slice(1).map(plain).filter(Boolean),
      doing: plain(find("dt").find((n) => plain(n) === labels.doing)?.nextElementSibling),
      editing: edit ? plain(edit.querySelector("code")) : null,
      diff: !!edit && find("[class*=diff-line]", edit).some(inView),
      card: card && inView(card) ? plain(card.querySelector("h3")) : null,
      risk: risks || null,
      mode: find("[role=radio][aria-checked=true]").map(plain),
      asks: find("textarea").map((n) => n.placeholder).filter(Boolean).at(-1) ?? "",
      buttons: find("header button").map(plain).filter(Boolean),
    };
  }`);
}

/** What each kind of picture shows, and how the window's own words prove it. */
function kindsOf(d, tool) {
  const state = (key) => d.l10n(`session.state.${key}`);
  const is = (key) => (s) => s.state.includes(state(key));
  const [before, between] = d.l10n("now.step").split(/\{step\}|\{total\}/);
  const step = new RegExp(`^${before}\\d+${between}\\d+`);
  return {
    edit: {
      words: "during an edit, with the diff in its row",
      holds: (s) => is("running")(s) && !!s.editing && s.diff,
    },
    plan: {
      words: "while a step of the plan is in progress",
      holds: (s) => is("running")(s) && step.test(s.doing),
    },
    card: {
      words: "while a request with a risk waits",
      holds: (s) => is("waiting")(s) && !!s.card && !!s.risk,
    },
    message: {
      words: "with the composer in Message mode while the turn runs",
      holds: (s) =>
        is("running")(s) &&
        s.mode.includes(d.l10n("session.messageTool", { tool })) &&
        s.asks === d.l10n("session.steer", { tool }),
    },
    paused: {
      words: "after Pause",
      holds: (s) =>
        is("paused")(s) && s.buttons.some((b) => b.startsWith(d.l10n("session.continue"))),
    },
    stopped: {
      words: "after Stop this turn",
      holds: (s) => !is("running")(s) && s.asks === d.l10n("session.compose.next", { tool }),
    },
  };
}

/**
 * The pictures of one tool. `wanted` is every kind with its file. A picture stays only when the
 * window says what its kind is of; one that was never taken fails the scenario.
 */
function moments(d, toolId, wanted) {
  const tool = TOOLS[toolId];
  const kinds = kindsOf(d, tool);
  const taken = new Map();
  const holds = (kind, said) => !!said && kinds[kind].holds(said);
  const keep = async (session, kind, said) => {
    const at = new Date().toISOString().slice(11, 23);
    const episode = F.latestEpisode(await d.detail(session))?.number;
    taken.set(kind, { session, episode, said, at });
    d.log(`${wanted[kind]}: ${JSON.stringify(said)}`);
  };
  return {
    /**
     * Takes the pictures of `some` kinds as soon as the window shows them, while `going()` holds and
     * one is open. Such a state lasts a second or two: the page is read, the picture taken and the
     * page read again, and the picture stays only when both readings hold.
     */
    async catch(session, some, going) {
      const open = some.filter((kind) => !taken.has(kind));
      if (open.length === 0) return;
      await d.select(session);
      // A followed file would open beside the window and take half of its width.
      await d.post({ type: "follow", host: "local", session, enabled: false });
      await d.alone();
      await vscode.commands.executeCommand("notifications.clearAll");
      while (open.length > 0 && going()) {
        const said = await says(d);
        const kind = open.find((k) => holds(k, said));
        if (!kind) {
          await sleep(80);
          continue;
        }
        await d.shot(wanted[kind], {
          tab: "lemon.session",
          frame: true,
          drawn: true,
          keepNotices: true,
        });
        if (!holds(kind, await says(d))) continue;
        d.wrote(wanted[kind]);
        open.splice(open.indexOf(kind), 1);
        await keep(session, kind, said);
      }
      await d.post({ type: "follow", host: "local", session, enabled: true });
    },
    /** As catch(), until `sign` came and `after` ms more have passed; fails when `sign` fails. */
    async catchUntil(session, some, sign, after = 0) {
      let till = Infinity;
      const seen = sign.then(
        () => (till = Date.now() + after),
        (error) => {
          till = 0;
          throw error;
        },
      );
      seen.catch(() => {}); // Thrown below, once the pictures are done.
      await this.catch(session, some, () => Date.now() < till);
      await seen;
    },
    /** The picture of a state that lasts until the person acts. */
    async take(session, kind) {
      if (taken.has(kind)) return;
      await d
        .until(
          `the window ${kinds[kind].words}`,
          async () => holds(kind, await says(d)),
          8_000,
          150,
        )
        .catch(() => {}); // Said below, with what the window shows instead.
      await d.windowShot(wanted[kind]);
      const said = await says(d);
      if (!holds(kind, said))
        d.defer(
          `${wanted[kind]}: not ${kinds[kind].words}; the window says ${JSON.stringify(said)}.`,
        );
      await keep(session, kind, said);
    },
    /** The page that names the pictures. */
    write(rel, more = []) {
      const rows = [];
      const pictures = [];
      for (const [kind, file] of Object.entries(wanted)) {
        const t = taken.get(kind);
        const name = path.basename(file);
        if (!t) {
          d.defer(`B02: the window was not seen ${kinds[kind].words}: ${file} is missing.`);
          rows.push([name, kinds[kind].words, "NOT TAKEN"]);
          continue;
        }
        const { said } = t;
        rows.push([
          `[${name}](${name})`,
          kinds[kind].words,
          t.at,
          `#${t.session}, episode ${t.episode ?? "none"}`,
          said.state.join(", "),
          said.doing,
          [
            said.editing ? `${said.editing} ${said.diff ? "with its diff" : "without a diff"}` : "",
            said.card ? `${said.card} (risk: ${said.risk ?? "none"})` : "",
          ]
            .filter(Boolean)
            .join("; "),
          `${said.mode.join(", ")}: "${said.asks}"`,
          said.buttons.join(", "),
        ]);
        pictures.push(
          F.section(
            `The window ${kinds[kind].words}`,
            `![The window ${kinds[kind].words}](${name})`,
          ),
        );
      }
      d.writeText(
        rel,
        [
          F.head(d, `The session window while ${tool} works`, "B02 (sections 6.2 to 6.6)"),
          F.section("The pictures", [
            "Each picture is the whole VS Code window. The columns after the session are what the session window itself said at that moment, read from its page and not from the picture. Follow files was off for the pictures of the edit and of the plan, because a followed file opens beside the window.",
            "",
            F.table(rows, [
              "Picture",
              "The window",
              "At (UTC)",
              "Session",
              "Beside the title",
              "DOING",
              "The edit or the request",
              "Composer",
              "Buttons",
            ]),
          ]),
          ...pictures,
          ...more,
        ].join("\n"),
      );
    },
  };
}

module.exports = { moments, says };
