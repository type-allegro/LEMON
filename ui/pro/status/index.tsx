// The bar at the bottom (docs/desktop.md section 12.11): the host, the last checks, and what goes on
// today. While an earlier time is shown everything but the host is of that time.
import { useEffect, useMemo, useRef, useState } from "react";
import { STOPPED_AFTER_MS } from "../../base/HostNotice.tsx";
import { Cut, Icon, useNow } from "../../base/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useAbout } from "../../settings/about/about.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useNarrow } from "../../state/narrow.ts";
import { useShell } from "../../state/shell.ts";
import { usePast, useRecorded } from "../data/index.ts";
import { usePro } from "../state.ts";
import { dayStart, dayText, momentText } from "../timeline/calc/index.ts";
import { lastChecks, shortNumber, tasksAt } from "./numbers.ts";
import "./Status.css";

/** It is on screen while the host is away: a moment later it says that the host stopped. */
function Away() {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), STOPPED_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return t(long ? "pro.status.stopped" : "pro.status.connecting");
}

function Host() {
  const state = useShell((shell) => shell.host.state);
  return (
    <span>
      <i className="status-dot" data-on={state === "ready" || undefined} />
      {state === "ready" ? (
        t("pro.status.connected")
      ) : state === "failed" ? (
        t("pro.status.stopped")
      ) : (
        <Away />
      )}
    </span>
  );
}

/** What the system does not allow is said for as long as LEMON runs without it (decision 005). */
function Sandbox() {
  const { about } = useAbout();
  if (about?.sandbox !== false) return null;
  const text = t("settings.about.sandbox");
  return (
    <span className="status-sandbox" tabIndex={0} role="note" aria-label={text} data-tip-cut="">
      <Icon name="warn" size={13} />
      <Cut>{text}</Cut>
    </span>
  );
}

function Checks() {
  const at = usePro((pro) => pro.at);
  const last = useRecorded(({ model }) => lastChecks(model, at));
  const time = useNow((now) =>
    last === null ? "" : momentText(last.until ?? last.at, currentLanguage(), now),
  );
  if (last === null) return null;
  const { ok, tests } = last;
  return (
    <span className="status-checks" data-ok={ok}>
      <Icon name={ok ? "check" : "x"} size={13} weight={2.2} />
      <span className="ui-unseen">{t(ok ? "pro.check.passed" : "pro.check.failed")}</span>
      {t("pro.status.checks")}
      {tests && <code>{`${tests.passed}/${tests.total}`}</code>}
      <code>{time}</code>
    </span>
  );
}

function Tasks() {
  const at = usePro((pro) => pro.at);
  const model = useRecorded((recorded) => recorded.model);
  const count = useMemo(() => tasksAt(model, Date.now(), at), [model, at]);
  return <span>{t("pro.status.tasks", { count })}</span>;
}

/** Those of every project, like the panel; of an earlier time only this one is known. */
function Requests() {
  const past = usePast();
  const waiting = useData((data) => openRequests(data).length);
  return <span>{t("pro.status.requests", { count: past ? past.waiting.length : waiting })}</span>;
}

/** Tokens change with every answer of an agent. The bar follows them this often. */
const TOKENS_MS = 10_000;

/** `value` as it is at first, then the newest one, at most once in `ms`. */
function useEvery<T>(value: T, ms: number): T {
  const [kept, keep] = useState(value);
  const newest = useRef(value);
  useEffect(() => {
    newest.current = value;
  });
  const isOld = value !== kept;
  useEffect(() => {
    if (!isOld) return;
    const timer = setTimeout(() => keep(newest.current), ms);
    return () => clearTimeout(timer);
  }, [isOld, ms]);
  return kept;
}

function Tokens({ workspace }: { workspace: string }) {
  const at = usePro((pro) => pro.at);
  const today = useNow(dayStart);
  const since = at === null ? today : dayStart(at);
  const events = useRecorded(({ model }) => model.events.length);
  const { data } = useLoaded(
    "usage.show",
    { workspace, since, ...(at !== null && { until: at }) },
    { changed: useEvery(events, TOKENS_MS) },
  );
  const total = data?.usage.total ?? 0;
  if (total === 0) return null;
  const tokens = shortNumber(total);
  return (
    <span>
      {since === today
        ? t("pro.status.tokens", { tokens })
        : t("pro.status.tokensOf", { day: dayText(since, currentLanguage(), today), tokens })}
    </span>
  );
}

export function Status() {
  useLanguage();
  const narrow = useNarrow();
  const workspace = useRecorded(({ project, state }) => (state === "loading" ? null : project));
  return (
    <footer className="pro-status status" role="group" aria-label={t("pro.status")}>
      <Host />
      <Checks />
      <Sandbox />
      <i className="ui-space" />
      <Tasks />
      <Requests />
      {workspace !== null && !narrow && <Tokens workspace={workspace} />}
    </footer>
  );
}
