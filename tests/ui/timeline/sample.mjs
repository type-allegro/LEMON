// The sample of the drafts as events of the host: the clips and ticks that docs/design/app/screens/pro.js
// places by hand become what `app.events` would answer for them.
export const MINUTE = 60_000;
/** Minutes since midnight, as the drafts count, on a fixed day. */
export const clock = (minutes) => new Date(2026, 11, 25).getTime() + Math.round(minutes * MINUTE);

const AGENT = { cc: "claude-code", cx: "codex", cu: "cursor" };
const KIND = { tests: "check", bench: "run" };
const NOTHING = {
  subagent: null,
  files: [],
  created: [],
  deleted: [],
  lines: null,
  tests: null,
  ok: null,
};

/** `run`, `ev`: the tracks and ticks of the draft; the first two tasks are steps of a plan. */
export function eventsOf({ run, ev, now, names, done = [], asks = [] }) {
  const events = [];
  const steps = [];
  const calls = [];
  let id = 0;
  const put = (event) => events.push({ ...NOTHING, id: ++id, ...event });
  Object.entries(run).forEach(([key, task], place) => {
    const planned = place < 2;
    const start = Math.min(...task.lanes.flatMap(([, clips]) => clips.map(([from]) => from)));
    const owners = task.who.map((who) => `${AGENT[who]}/${key}`);
    const of = { step: planned ? key : null, prompt: null };
    if (!planned) {
      const text = { code: "", args: {}, text: names[key] };
      const [call] = owners;
      const at = clock(start);
      put({ ...of, kind: "prompt", at, until: at, call, actor: call.split("/")[0], text });
      of.prompt = id;
    }
    const lay = (who, clips) => {
      for (const [from, to, did, sign] of clips) {
        const end = to && to <= now ? to : null;
        if (from > now) continue;
        const inside = (ev[key]?.[who] ?? []).filter((t) => t > from && t < (end ?? now));
        // The drafts have a tick here and there where minutes lie between two events: each lasts
        // until the next one, so that the clip is as long as it is drawn.
        const times = [from, ...inside, end];
        for (let i = 0; i + 1 < times.length; i++) {
          const until = times[i + 1] === null ? null : clock(times[i + 1]);
          const kind = KIND[did] ?? did;
          const check = kind === "check" && end !== null ? sign !== "x" : null;
          const text = did === "bench" ? "npm run bench" : kind;
          put({
            ...of,
            kind,
            at: clock(times[i]),
            until,
            ok: kind === "merge" ? true : check,
            call: who === "both" ? null : `${AGENT[who]}/${key}`,
            actor: AGENT[who] ?? "other",
            text: { code: "event.line", args: { text }, text },
          });
        }
      }
    };
    for (const [who, clips] of task.lanes) lay(who, clips);
    lay("both", task.join ?? []);
    if (asks.includes(key)) lay("both", [[now, 0, "wait"]]);
    if (planned)
      steps.push({
        id: key,
        name: names[key],
        owners,
        started: clock(start),
        ended: done.includes(key) ? clock(now) : null,
        state: done.includes(key) ? "done" : "doing",
        reason: null,
      });
    for (const call of owners)
      calls.push({ id: call, title: names[key], state: "idle", ended: null });
  });
  return { events, plan: { steps, created: clock(0) }, calls, now: clock(now) };
}
