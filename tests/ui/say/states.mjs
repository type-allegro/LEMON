// The conversation of the story in every way it can stand for a message (docs/inside.md section 3),
// for the tests and for the pictures.

const REFUSED = {
  code: "session.refused.cursor",
  args: {},
  text: "Cursor takes messages in its own chat.",
};
const reach = (by, send, hold = null) => ({
  ...{ by, send, hold },
  why: send === "never" ? REFUSED : null,
});
const ended = ({ at }) => ({ at, how: "closed" });

/** What a state changes of a conversation. `now` is the time of the window. */
export const STATES = {
  now: () => ({ state: "working", reach: reach("lemon", "now") }),
  tool: () => ({ agent: "codex", state: "working", reach: reach("hooks", "tool") }),
  turn: () => ({ state: "working", reach: reach("hooks", "turn") }),
  takes: () => ({ state: "idle", reach: reach("hooks", "takes") }),
  never: () => ({ agent: "cursor", state: "working", reach: reach("hooks", "never") }),
  apart: () => ({ state: "working", reach: reach("none", "turn") }),
  waiting: () => ({ state: "waiting", reach: reach("daemon", "now") }),
  paused: () => ({ state: "working", reach: reach("hooks", "turn", "pause") }),
  stopping: () => ({ state: "working", reach: reach("hooks", "turn", "stop") }),
  ended: (now) => ({
    ...{ state: "ended", ended: ended({ at: now }), resume: "claude --resume 1" },
    reach: reach("hooks", "takes"),
  }),
  unread: () => ({ session: null, state: "idle", reach: reach("hooks", "takes") }),
};

/** For `change`: the conversations of the project on screen, one for each of these states. */
export const inStates = (names) => (sample) => {
  const { state, now } = sample;
  const [first] = state.calls;
  state.requests = [];
  state.calls = names.map((name, i) => ({
    ...first,
    ...{ id: name === "never" ? "cursor/never" : `claude-code/${name}`, conversation: name },
    ...{ origin: "called", run: null, session: i + 1, title: `Work ${name}`, called: now + i },
    ...{ ended: null, resume: null, agent: "claude-code" },
    ...STATES[name](now),
  }));
};

/** For `change`: the conversation the canvas follows stands so, and the others are gone. */
export const alone =
  (name, more = {}) =>
  (sample) => {
    const { state, now } = sample;
    const here = state.calls[0];
    state.calls = [
      { ...here, origin: "called", run: null, ...STATES[name](now), ...more },
      ...state.calls.filter(({ project }) => project !== here.project),
    ];
  };

/** For `change`: the project on screen has no other conversation than this one of a terminal. */
export const called = (name) => (sample) => {
  const { state, now, settings } = sample;
  state.calls = [
    {
      ...{ id: `claude-code/${name}`, project: settings.project, origin: "called", run: null },
      ...{ agent: "claude-code", conversation: name, session: 1, title: `Work ${name}` },
      ...{ called: now, ended: null, resume: null, reading: null },
      ...STATES[name](now),
    },
    ...state.calls.filter(({ project }) => project !== settings.project),
  ];
};

/** Longer than six lines at every width. */
export const LONG = [
  "I read the date code of the three commands before I changed anything. Two of them build a month from the local time and one from UTC.",
  "",
  "- `add` keeps the day as it was typed",
  "- `list` cuts the month at midnight UTC, so the first hours of a month fall into the one before",
  "- `report` asks `list`, and has the same days",
  "",
  "With `date-fns` the three would share one way to cut a month. Without it I would write about 40 lines and the tests for them.",
  "",
  "Which of the two do you want? I go on with the tests of the limit until then.",
].join("\n");
export const LONG_KO = [
  "바꾸기 전에 명령 세 개의 날짜 코드를 읽었습니다. 두 개는 현지 시간으로 달을 만들고 하나는 UTC로 만듭니다.",
  "",
  "- `add`는 입력한 날짜를 그대로 둡니다",
  "- `list`는 UTC 자정에 달을 나누므로 매달 첫 몇 시간이 앞 달에 들어갑니다",
  "- `report`는 `list`를 부르므로 날짜가 같습니다",
  "",
  "`date-fns`를 쓰면 세 명령이 같은 방법으로 달을 나눕니다. 쓰지 않으면 코드 40줄쯤과 그 검사를 새로 씁니다.",
  "",
  "둘 중 어느 쪽으로 할까요? 그동안 한도 검사를 계속합니다.",
].join("\n");

/** The whole of the last words, whatever event is asked for. */
export const said = (text) => ({
  "app.words": {
    result: { words: Array.from({ length: 3000 }, (_, event) => ({ event, text })) },
  },
});
