// The start screens of the session window (docs/extension.md section 6.6, `start-first-run-*.png`
// and `start-no-session-*.png`): the first run with its three steps, and the screen with no session
// that shows the composer, the connected agents and what the window shows once a session starts.
import { Fragment, type ReactNode } from "react";
import { keyLabel, t, tc } from "../l10n";
import { keep } from "../words";
import { Control, Icon, ToolMark } from "./Parts";
import { toolName, type Send, type Start } from "./presentation";

const connectCommands = {
  "claude-code": "lemon.connectClaudeCode",
  codex: "lemon.connectCodex",
  cursor: "lemon.connectCursor",
};
const tiles = { doing: "pulse", approvals: "shield", map: "type-hierarchy", undo: "discard" };

/** The commands a person runs in a terminal; the sentences write them as code. */
const COMMANDS = ["cursor-agent", "claude", "codex"];

/**
 * A translated sentence with some of its words drawn as elements (a command as code, a key as a
 * key): the words are found in the finished sentence, so the translation keeps its own order.
 */
export function marked(
  text: string,
  words: readonly string[],
  draw: (word: string, index: number) => ReactNode,
): ReactNode[] {
  const found = words.filter((word) => word !== "");
  if (found.length === 0) return [keep(text)];
  const escaped = [...found]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![\\w-])(${escaped.join("|")})(?![\\w-])`);
  const out: ReactNode[] = [];
  let rest = text;
  let index = 0;
  for (let match = pattern.exec(rest); match; match = pattern.exec(rest)) {
    if (match.index > 0) out.push(keep(rest.slice(0, match.index)));
    out.push(<Fragment key={index}>{draw(match[0], index)}</Fragment>);
    index += 1;
    rest = rest.slice(match.index + match[0].length);
  }
  if (rest) out.push(keep(rest));
  return out;
}

/** What a person runs to sign a tool in, as the host's refusal of a start says it (section 7.6). */
function signInSteps(tool: Start["tools"][number]["tool"]): ReactNode[] {
  return tool === "codex"
    ? marked(t("session.signedOutCodex"), ["codex login"], (word) => <code>{word}</code>)
    : marked(t("session.signedOutClaude"), ["claude"], (word) => <code>{word}</code>);
}

/**
 * The tools of the no-session screen in at most three groups: the connected ones under
 * `Connected`, the installed ones that are not under `Not connected`, each with its own Connect
 * (the command of the first run's row), and the ones not on this computer, which say so. The row
 * breaks between tools: a tool keeps its Connect, and the first of a group the group's name.
 */
function ToolGroups({ tools, send }: { tools: Start["tools"]; send: Send }) {
  type Tool = Start["tools"][number];
  const group = (members: Tool[], name: string | null, show: (tool: Tool) => ReactNode) =>
    members.length > 0 && (
      <span className="session-start-group">
        {members.map((tool, i) => (
          <span className="session-start-tool" key={tool.tool}>
            {name && i === 0 && <span className="session-meta">{name}</span>}
            {show(tool)}
          </span>
        ))}
      </span>
    );
  const chip = (tool: Tool, title: string, words: string) => (
    <span className="session-tool-chip" title={t(title)}>
      <ToolMark tool={tool.tool} />
      {words}
    </span>
  );
  return (
    <>
      {/* A connected tool needs no command here: Cursor's hooks work from its editor alone. */}
      {group(
        tools.filter((tool) => tool.connected && !tool.attention),
        t("session.connected"),
        (tool) => chip(tool, "session.connected", toolName(tool.tool)),
      )}
      {group(
        tools.filter((tool) => tool.connected && tool.attention),
        null,
        (tool) => (
          <>
            {chip(tool, tc(tool.attention!), toolName(tool.tool))}
            <span className="session-meta">{tc(tool.attention!)}</span>
          </>
        ),
      )}
      {group(
        tools.filter((tool) => !tool.connected && tool.version),
        t("session.notConnectedTools"),
        (tool) => (
          <>
            {chip(tool, "session.notConnected", toolName(tool.tool))}
            <Control
              className="link"
              aria-label={t("session.connectTool", { tool: toolName(tool.tool) })}
              onClick={() => send({ type: "command", command: connectCommands[tool.tool] })}
            >
              {t("session.connect")}
            </Control>
          </>
        ),
      )}
      {group(
        tools.filter((tool) => !tool.connected && !tool.version),
        null,
        (tool) =>
          chip(tool, "session.notFound", t("session.toolNotFound", { tool: toolName(tool.tool) })),
      )}
    </>
  );
}

/** The start page above the composer: what it is for, and on the first run its three steps. */
export function StartIntro({ start, send }: { start: Start; send: Send }) {
  // The first agent that can connect gets the primary button (start-first-run-*.png).
  const primary = start.tools.find((tool) => tool.version && !tool.connected)?.tool;
  return (
    <>
      <h1>
        {t(start.firstRun ? "session.firstTitle" : "session.noSession", {
          workspace: start.workspace,
        })}
      </h1>
      <p className="session-meta">
        {start.firstRun
          ? t("session.firstIntro")
          : marked(t("session.noSessionIntro"), COMMANDS, (word) => <code>{word}</code>)}
      </p>
      {start.firstRun && (
        <ol className="session-start-steps">
          <li>
            <h2>{t("session.connectAgents")}</h2>
            <p className="session-meta">{t("session.connectIntro")}</p>
            <ul className="session-connect-list">
              {start.tools.map((tool) => (
                <li key={tool.tool}>
                  <span>
                    <ToolMark tool={tool.tool} />
                    <strong>{toolName(tool.tool)}</strong>
                  </span>
                  <span className="session-meta">
                    {tool.version ? (
                      <>
                        {tool.version}
                        {tool.signedIn === true && <> · {t("session.signedIn")}</>}
                        {tool.signedIn === false && <> · {signInSteps(tool.tool)}</>}
                      </>
                    ) : (
                      t("session.notFound")
                    )}
                  </span>
                  {tool.connected ? (
                    <span>{tool.attention ? tc(tool.attention) : t("session.connected")}</span>
                  ) : tool.version ? (
                    <Control
                      className={tool.tool === primary ? "session-primary" : undefined}
                      onClick={() => send({ type: "command", command: connectCommands[tool.tool] })}
                    >
                      {t("session.connect")}
                    </Control>
                  ) : (
                    <Control
                      className="link"
                      onClick={() => send({ type: "command", command: "lemon.connectAgent" })}
                    >
                      {t("session.install")}
                    </Control>
                  )}
                </li>
              ))}
            </ul>
          </li>
          <li>
            <h2>{t("session.lookMap")}</h2>
            {/* What the map in the rail holds, with or without an entry point (N3-P2-20): a map of
                files with no entry said it would appear here beside the map the rail drew. */}
            <p className="session-meta">
              {!start.mapSummary.entry && start.mapSummary.files > 0 ? (
                <>
                  {keep(
                    t("session.startMapNoEntry", {
                      modules: t("session.mapModules", { count: start.mapSummary.modules }),
                      files: t("session.mapFiles", { count: start.mapSummary.files }),
                    }),
                  )}{" "}
                  {t("session.mapLights")}
                </>
              ) : start.mapSummary.entry ? (
                <>
                  {marked(
                    t("session.mapSummary", {
                      entry: start.mapSummary.entry,
                      modules: t("session.mapModules", { count: start.mapSummary.modules }),
                      files: t("session.mapFiles", { count: start.mapSummary.files }),
                    }),
                    [start.mapSummary.entry],
                    (word) => (
                      <code>{word}</code>
                    ),
                  )}{" "}
                  {t("session.mapLights")}
                </>
              ) : (
                t("session.noMap")
              )}
            </p>
          </li>
          <li>
            {/* The composer follows the list, in line with this heading (SessionPage). */}
            <h2>{t("session.startTask")}</h2>
          </li>
        </ol>
      )}
    </>
  );
}

/** The start page under the composer, once the first run is over. */
export function StartMore({ start, send }: { start: Start; send: Send }) {
  const keys = [keyLabel("approve"), keyLabel("deny")].filter(Boolean);
  if (start.firstRun) return null;
  return (
    <>
      <div className="session-start-connected">
        <ToolGroups tools={start.tools} send={send} />
        <Control
          className="link"
          onClick={() => send({ type: "command", command: "lemon.connectAgent" })}
        >
          {t("session.manage")}
        </Control>
      </div>
      <h2>{t("session.whatSee")}</h2>
      <ul className="session-start-tiles">
        {Object.entries(tiles).map(([key, icon]) => (
          <li key={key}>
            <Icon name={icon} />
            <div>
              <strong>{t(`session.tile.${key}`)}</strong>
              <p className="session-meta">
                {t(`session.tile.${key}Text`)}
                {key === "approvals" && keys.length === 2 && (
                  <>
                    {" "}
                    {marked(
                      t("session.tile.approvalsKeys", {
                        approve: keyLabel("approve"),
                        deny: keyLabel("deny"),
                      }),
                      keys,
                      (word) => (
                        <kbd>{word}</kbd>
                      ),
                    )}
                  </>
                )}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
