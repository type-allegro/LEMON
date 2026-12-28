// Every shared part. The first group says the same as a piece of an approved draft, to be compared
// with it (tests/ui/table.ts), the second shows the states no draft has.
import { useState, type ComponentType, type ReactNode } from "react";
import {
  AgentMark,
  AgentMarks,
  Button,
  Buttons,
  Checkbox,
  Checks,
  Chip,
  Command,
  ContextMenu,
  Counts,
  Cut,
  Dialog,
  DiffLine,
  Divider,
  Elapsed,
  Facts,
  Fold,
  GrowField,
  HowToCall,
  Icon,
  IconButton,
  Joined,
  Lines,
  List,
  ListRow,
  Menu,
  None,
  Notice,
  PaneHead,
  ProgressBar,
  ProgressRing,
  RadioList,
  Rule,
  Section,
  Segmented,
  Select,
  ShowLoaded,
  SlidePanel,
  SmallDiff,
  Subject,
  Switch,
  Table,
  Tabs,
  TextField,
  Toggle,
  ToolRow,
  VirtualList,
  Word,
} from "../../../ui/base/index.ts";
import { TitleBar } from "../../../ui/base/TitleBar.tsx";
import { currentLanguage } from "../../../ui/l10n/index.ts";
import { useCommand } from "../../../ui/state/keys.ts";
import { useLoaded } from "../../../ui/state/loaded.ts";

const L = (en: string, ko: string) => (currentLanguage() === "ko" ? ko : en);
const nothing = () => {};

interface Scene {
  width?: number;
  Draw: ComponentType;
}

/** A value that changes when the part is used. */
function Try<T>({
  first,
  children,
}: {
  first: T;
  children: (value: T, set: (value: T) => void) => ReactNode;
}) {
  const [value, set] = useState(first);
  return children(value, set);
}

// ---- as in the drafts -----------------------------------------------------------------------

/** The bar with the commands the screens will offer. */
function Bar({ setup = false }: { setup?: boolean }) {
  useCommand("find", { keys: "Ctrl K", run: nothing });
  useCommand("newTask", { keys: "Ctrl N", run: nothing });
  useCommand("openFolder", { keys: "Ctrl O", run: nothing });
  return <TitleBar setup={setup} />;
}

const checksOf = () => [
  L("53 checks passed", "검사 53개 통과"),
  L("main has not changed since", "그사이 main이 바뀌지 않음"),
  L("No file shared with another task", "다른 작업과 겹치는 파일 없음"),
];

const drafts: Record<string, Scene> = {
  titleBar: { Draw: () => <Bar /> },
  titleBarSetup: { Draw: () => <Bar setup /> },
  tabs: {
    width: 874,
    Draw: () => (
      <Try first="map">
        {(value, set) => (
          <Tabs
            name="views"
            label={L("Views", "보기")}
            value={value}
            onChoose={set}
            tabs={[
              { id: "map", text: L("Map", "맵"), icon: "map" },
              { id: "changes", text: L("Changes", "변경"), icon: "diff", count: 6 },
              { id: "decisions", text: L("Decisions", "결정"), icon: "ledger", count: 2 },
            ]}
          />
        )}
      </Try>
    ),
  },
  tabsWaiting: {
    width: 328,
    Draw: () => (
      <Try first="requests">
        {(value, set) => (
          <Tabs
            name="side"
            label={L("Side", "옆")}
            value={value}
            onChoose={set}
            tabs={[
              { id: "requests", text: L("Requests", "요청"), waiting: 2 },
              { id: "properties", text: L("Properties", "속성") },
            ]}
          />
        )}
      </Try>
    ),
  },
  toolRow: {
    width: 874,
    Draw: () => (
      <ToolRow label={L("Map", "맵")}>
        <Try first="files">
          {(value, set) => (
            <Segmented
              label={L("Detail", "자세히")}
              value={value}
              onChoose={set}
              choices={[
                { id: "names", text: L("Names", "이름") },
                { id: "files", text: L("Files", "파일") },
                { id: "code", text: L("Code", "코드") },
              ]}
            />
          )}
        </Try>
        <Rule />
        {(
          [
            ["activity", L("Activity", "활동"), true],
            ["diff", L("Changes", "변경"), true],
            ["reach", L("Reach", "영향"), false],
            ["flask", L("Checks", "검사"), false],
          ] as const
        ).map(([icon, text, first]) => (
          <Try key={icon} first={first as boolean}>
            {(on, set) => (
              <Toggle icon={icon} on={on} onChange={set}>
                {text}
              </Toggle>
            )}
          </Try>
        ))}
        <span className="ui-space" />
        <Joined
          label={L("Size of the map", "맵 크기")}
          buttons={[
            {
              id: "less",
              text: <Icon name="min" size={12} />,
              label: L("Smaller", "작게"),
              onPress: nothing,
            },
            { id: "now", text: <code>100%</code>, onPress: nothing },
            {
              id: "more",
              text: <Icon name="plus" size={12} />,
              label: L("Larger", "크게"),
              onPress: nothing,
            },
          ]}
        />
        <IconButton icon="fit" label={L("Show all", "모두 보기")} />
      </ToolRow>
    ),
  },
  paneHead: {
    width: 236,
    Draw: () => (
      <PaneHead title={L("Files", "파일")}>
        <IconButton icon="filter" label={L("Filter", "거르기")} />
        <IconButton icon="more" label={L("More", "더 보기")} />
      </PaneHead>
    ),
  },
  commandPro: { width: 304, Draw: () => <Command text="npm install date-fns@4" /> },
  commandLite: { width: 313, Draw: () => <Command text="npm install date-fns@4" /> },
  factsPro: {
    width: 304,
    Draw: () => (
      <Facts
        rows={[
          {
            name: L("Reason", "이유"),
            value: L(
              "“Month boundaries in local time are easier with it.”",
              "“현지 시간으로 월 경계를 다루기가 더 간단합니다.”",
            ),
          },
          { name: L("Connects to", "연결"), value: <code>registry.npmjs.org</code> },
          {
            name: L("Undo", "되돌리기"),
            value: L("Files yes, the package stays", "파일은 가능, 패키지는 남음"),
          },
          { name: L("Rule", "규칙"), value: L("None matches", "해당 없음") },
        ]}
      />
    ),
  },
  factsLite: {
    width: 313,
    Draw: () => (
      <Facts
        rows={[
          { name: L("Connects to", "연결"), value: <code>registry.npmjs.org</code> },
          {
            name: L("Changes", "바뀜"),
            value: (
              <>
                <code>package.json</code>
                <br />
                <code>package-lock.json</code>
              </>
            ),
          },
          {
            name: L("Undo", "되돌리기"),
            value: L("Files yes, the package stays", "파일은 가능, 패키지는 남음"),
          },
        ]}
      />
    ),
  },
  smallDiff: {
    width: 304,
    Draw: () => (
      <SmallDiff
        file="package.json"
        added={1}
        removed={0}
        lines={[
          { sign: " ", text: '  "dependencies": {' },
          { sign: "+", text: '    "date-fns": "^4.1.0"' },
          { sign: " ", text: "  }" },
        ]}
      />
    ),
  },
  answerPro: {
    width: 304,
    Draw: () => (
      <Buttons>
        <Button kind="answer" size="card" keys="Alt A">
          {L("Allow once", "이번만 허용")}
        </Button>
        <Button size="card" menu>
          {L("Always", "항상")}
        </Button>
        <Button size="card" keys="Alt D">
          {L("Deny", "거부")}
        </Button>
      </Buttons>
    ),
  },
  answerLite: {
    width: 313,
    Draw: () => (
      <Buttons>
        <Button kind="answer" size="card">
          {L("Allow once", "이번만 허용")}
        </Button>
        <Button size="card" menu>
          {L("Always", "항상")}
        </Button>
        <Button size="card">{L("Deny", "거부")}</Button>
      </Buttons>
    ),
  },
  fold: {
    width: 328,
    Draw: () => (
      <Try first={false}>
        {(open, set) => (
          <Fold title={L("Finished today", "오늘 끝남")} end={3} open={open} onOpen={set} />
        )}
      </Try>
    ),
  },
  none: {
    width: 328,
    Draw: () => <None icon="check">{L("Nothing to answer", "답할 요청이 없습니다")}</None>,
  },
  subject: {
    width: 328,
    Draw: () => (
      <Subject
        title={L("Add monthly budget limits", "월 예산 한도 추가")}
        note="Claude Code, 14:27"
      >
        <Button icon="undo">{L("Undo all…", "모두 되돌리기…")}</Button>
        <Button icon="open">{L("Open in editor", "편집기로 열기")}</Button>
      </Subject>
    ),
  },
  sectionLines: {
    width: 328,
    Draw: () => (
      <Section title={L("Used by", "쓰는 곳")}>
        <Lines
          rows={[
            { id: "direct", text: L("Directly", "직접"), end: 5 },
            { id: "indirect", text: L("Indirectly", "간접"), end: 2 },
          ]}
        />
      </Section>
    ),
  },
  checksLite: {
    width: 313,
    Draw: () => (
      <Checks
        rows={checksOf().map((text) => ({ id: text, text, ok: true, state: L("Passed", "통과") }))}
      />
    ),
  },
  howToCall: {
    width: 440,
    Draw: () => (
      <HowToCall
        rows={[
          { agent: "claude-code", text: "/lemon app" },
          { agent: "codex", text: "$lemon app" },
        ]}
        onConnect={() => undefined}
      />
    ),
  },
  dialog: {
    width: 660,
    Draw: () => (
      // Alone it is open at once. Between the other parts it would cover them.
      <Try first={location.hash === "#dialog"}>
        {(open, set) => (
          <>
            <Button onClick={() => set(true)}>{L("New task…", "새 작업…")}</Button>
            <Dialog
              open={open}
              onClose={() => set(false)}
              title={L("New task", "새 작업")}
              icon="plus"
              footnote={L(
                "main changes only after you apply the result",
                "결과를 보고 적용해야 main이 바뀝니다",
              )}
              footer={
                <>
                  <Button onClick={() => set(false)}>{L("Cancel", "취소")}</Button>
                  <Button kind="main">{L("Start", "시작")}</Button>
                </>
              }
            >
              <div style={{ height: 210 }} />
            </Dialog>
          </>
        )}
      </Try>
    ),
  },
  growField: {
    width: 313,
    Draw: () => (
      <Try first="">
        {(value, set) => (
          <GrowField
            label={L("Or answer in your own words", "다른 답을 직접 쓰기")}
            value={value}
            onType={set}
            onSend={nothing}
          />
        )}
      </Try>
    ),
  },
  progressBar: {
    width: 200,
    Draw: () => <ProgressBar label={L("Version 0.4", "0.4 버전")} part={0.54} />,
  },
  wordLite: { width: 90, Draw: () => <Word mode="lite" height={29} /> },
  wordPro: { width: 90, Draw: () => <Word mode="pro" height={29} /> },
  diffLines: {
    width: 874,
    Draw: () => (
      <DiffLine sign=" " text={'import { append } from "../io/store.mjs";'} numbers={[1, 1]} />
    ),
  },
  codeLine: {
    width: 402,
    Draw: () => (
      <DiffLine sign=" " text="  await append({ cents, category, date });" numbers={[6]} />
    ),
  },
};

// ---- states no draft has --------------------------------------------------------------------

const LONG =
  "a-project-with-a-name-of-eighty-characters-which-no-one-would-type-but-someone-has-it";

const KINDS = ["answer", "main", "plain", "quiet", "danger"] as const;
/** A folder that is open, with its files, and one that is closed. */
const TREE = [
  { name: "src", level: 1, open: true, place: 1, of: 2 },
  ...Array.from({ length: 400 }, (_, i) => ({
    ...{ name: `file ${i + 1}`, level: 2, place: i + 1, of: 400 },
  })),
  { name: "test", level: 1, open: false, place: 2, of: 2 },
];
const EVENTS = Array.from(
  { length: 5000 },
  (_, i) => `14:${String(i % 60).padStart(2, "0")} #${i}`,
);

function LoadedStates() {
  const failed = useLoaded("changes.file", {
    workspace: "w",
    scope: { paths: ["a"] },
    path: "a",
  });
  return (
    <ShowLoaded of={failed} empty={L("No changes", "변경 없음")}>
      {() => null}
    </ShowLoaded>
  );
}

const states: Record<string, Scene> = {
  buttons: {
    Draw: () => (
      <div className="states">
        {(["small", "normal", "card", "page"] as const).map((size) => (
          <div key={size} className="line">
            {KINDS.map((kind) => (
              <Button key={kind} kind={kind} size={size}>
                {L("Allow", "허용")}
              </Button>
            ))}
            <Button size={size} icon="undo" keys="Alt U">
              {L("Undo", "되돌리기")}
            </Button>
          </div>
        ))}
        <div className="line">
          {KINDS.map((kind) => (
            <Button key={kind} kind={kind} busy>
              {L("Sending", "보내는 중")}
            </Button>
          ))}
        </div>
        <div className="line">
          {KINDS.map((kind) => (
            <Button key={kind} kind={kind} off>
              {L("Off", "꺼짐")}
            </Button>
          ))}
        </div>
        <div className="line">
          <IconButton icon="gear" label={L("Settings", "설정")} />
          <IconButton icon="pleft" label={L("Files", "파일")} keys="Ctrl B" on />
          <IconButton icon="pleft" label={L("Timeline", "타임라인")} on={false} />
          <IconButton icon="undo" label={L("Undo", "되돌리기")} busy />
          <IconButton icon="undo" label={L("Redo", "다시 하기")} off />
        </div>
      </div>
    ),
  },
  choices: {
    width: 360,
    Draw: () => (
      <div className="states">
        <Try first={true}>
          {(on, set) => (
            <Checkbox on={on} onChange={set}>
              Claude Code
            </Checkbox>
          )}
        </Try>
        <Try first={false}>
          {(on, set) => (
            <Checkbox on={on} onChange={set}>
              Codex
            </Checkbox>
          )}
        </Try>
        <Checkbox on={false} off onChange={nothing}>
          Cursor
        </Checkbox>
        <Try first={true}>
          {(on, set) => (
            <Switch on={on} onChange={set}>
              {L("Tell me about requests", "요청을 알리기")}
            </Switch>
          )}
        </Try>
        <Try first={false}>
          {(on, set) => (
            <Switch on={on} onChange={set}>
              {L("Tell me when work is finished", "작업이 끝나면 알리기")}
            </Switch>
          )}
        </Try>
        <Try first="one">
          {(value, set) => (
            <RadioList
              label={L("How long Codex waits", "Codex가 기다리는 시간")}
              value={value}
              onChoose={set}
              choices={[
                { id: "one", text: L("1 minute", "1분") },
                {
                  id: "two",
                  text: L("2 minutes", "2분"),
                  note: L("For slow answers", "답이 늦을 때"),
                },
                { id: "five", text: L("5 minutes", "5분"), off: true },
              ]}
            />
          )}
        </Try>
        <Try first="code">
          {(value, set) => (
            <Select
              label={L("Editor", "편집기")}
              value={value}
              onChoose={set}
              choices={[
                { id: "code", text: "VS Code" },
                { id: "zed", text: "Zed" },
              ]}
            />
          )}
        </Try>
      </div>
    ),
  },
  fields: {
    width: 360,
    Draw: () => (
      <div className="states" style={{ justifyItems: "stretch" }}>
        <Try first="store">
          {(value, set) => (
            <TextField
              icon="search"
              label={L("Find", "찾기")}
              value={value}
              onType={set}
              end={<kbd>Ctrl F</kbd>}
            />
          )}
        </Try>
        <TextField
          label={L("Name", "이름")}
          value="a/b"
          onType={nothing}
          problem={L("A name has no slash.", "이름에는 빗금을 쓸 수 없습니다.")}
        />
        <Try first={L("Two lines\nof an answer", "두 줄로 쓴\n답")}>
          {(value, set) => (
            <GrowField
              label={L("Answer", "답")}
              value={value}
              onType={set}
              onSend={nothing}
              lines={2}
            />
          )}
        </Try>
        <GrowField label={L("Sent", "보냄")} value="…" onType={nothing} onSend={nothing} busy />
      </div>
    ),
  },
  menus: {
    width: 360,
    Draw: () => {
      const rows = [
        {
          id: "edit",
          text: L("Open in editor", "편집기에서 열기"),
          icon: "open",
          onChoose: nothing,
        },
        {
          id: "copy",
          text: L("Copy path", "경로 복사"),
          icon: "copy",
          keys: "Ctrl C",
          onChoose: nothing,
        },
        { kind: "line", id: "line" },
        {
          id: "claude",
          text: "Claude Code",
          agent: "claude-code",
          chosen: true,
          onChoose: nothing,
        },
        {
          id: "codex",
          text: "Codex",
          agent: "codex",
          chosen: false,
          waiting: 2,
          onChoose: nothing,
        },
        { id: "off", text: L("Off", "꺼짐"), icon: "lock", off: true, onChoose: nothing },
        { id: "remove", text: L("Remove", "빼기"), icon: "x", danger: true, onChoose: nothing },
        {
          kind: "more",
          id: "more",
          text: L("More", "더 보기"),
          icon: "more",
          rows: [{ id: "deep", text: LONG, onChoose: nothing }],
        },
      ] as const;
      return (
        <div className="states">
          <Menu rows={rows}>
            <Button menu>{L("Menu", "메뉴")}</Button>
          </Menu>
          <Menu
            title={L("Always allow in expense-cli", "expense-cli에서 항상 허용")}
            rows={[{ id: "words", text: "npm install …", code: true, onChoose: nothing }]}
            align="end"
            width={268}
          >
            <Button menu>{L("Always", "항상")}</Button>
          </Menu>
          <ContextMenu rows={rows} label={L("File", "파일")}>
            <button type="button" className="ui-row">
              store.mjs
            </button>
          </ContextMenu>
        </div>
      );
    },
  },
  marks: {
    width: 360,
    Draw: () => (
      <div className="states">
        <div className="line">
          <AgentMarks agents={["claude-code", "codex", "cursor"]} />
          <AgentMark agent="codex" size={24} />
          <Chip>budgetLeft()</Chip>
          <Chip onRemove={nothing} removeLabel={L("Remove the filter", "거르기 빼기")}>
            Codex
          </Chip>
          <Counts added={12} removed={3} />
          <Counts added={0} removed={9} />
        </div>
        <div className="line">
          <ProgressRing label={L("CSV import", "CSV 가져오기")} part={0.6} />
          <ProgressRing label={L("Report", "보고서")} part={0} size={24} />
          <ProgressRing label={L("Guide", "설명")} part={1} size={24} />
        </div>
        <div className="line">
          <Elapsed since={Date.now() - 20_000} />
          <Elapsed since={Date.now() - 4 * 60_000} waiting />
          <Elapsed since={Date.now() - 65 * 60_000} />
          <Elapsed since={Date.now() - 50 * 3_600_000} />
        </div>
        <Cut>{LONG}</Cut>
      </div>
    ),
  },
  notices: {
    width: 480,
    Draw: () => (
      <>
        <Notice turning>{L("Reconnecting…", "다시 연결하는 중…")}</Notice>
        <Notice icon="warn" actions={<Button>{L("Start again", "다시 시작")}</Button>}>
          {L("It stopped", "멈췄습니다")}
        </Notice>
        <LoadedStates />
      </>
    ),
  },
  checkRows: {
    width: 360,
    Draw: () => (
      <Checks
        rows={[
          { id: "a", text: L("Passed", "통과"), ok: true, state: L("Yes", "예"), end: "14:33" },
          { id: "b", text: L("Failed", "실패"), ok: false, state: L("No", "아니요"), end: "14:20" },
          { id: "c", text: L("Not run", "실행 안 함"), ok: null, state: L("Unknown", "모름") },
        ]}
      />
    ),
  },
  table: {
    width: 480,
    Draw: () => (
      <Table
        label={L("Decisions", "결정")}
        rows={["a", "b"]}
        rowKey={(row) => row}
        chosen="a"
        columns={[
          {
            id: "what",
            title: L("Decision", "내용"),
            cell: (row) => `${L("Decision", "결정")} ${row}`,
          },
          { id: "file", title: L("Used in", "쓰인 곳"), cell: () => <code>src/budget.mjs</code> },
          { id: "when", title: L("When", "시각"), cell: () => "14:21", end: true, width: 76 },
        ]}
      />
    ),
  },
  list: {
    width: 240,
    Draw: () => (
      <Try first="store.mjs">
        {(chosen, set) => (
          <List label={L("Files", "파일")}>
            {["add.mjs", "store.mjs", "csv.mjs", LONG].map((name) => (
              <ListRow key={name} on={name === chosen} onOpen={() => set(name)}>
                <Icon name="file" size={13} />
                <Cut>{name}</Cut>
              </ListRow>
            ))}
          </List>
        )}
      </Try>
    ),
  },
  virtualList: {
    width: 240,
    Draw: () => (
      <div className="rows">
        <Try first={2 as number}>
          {(active, set) => (
            <VirtualList
              label={L("Events", "이벤트")}
              count={EVENTS.length}
              height={24}
              row={(index) => EVENTS[index]}
              active={active}
              onActive={set}
            />
          )}
        </Try>
      </div>
    ),
  },
  virtualTree: {
    width: 240,
    Draw: () => (
      <div className="rows">
        <Try first={{ at: 1, chosen: 1, said: "" }}>
          {({ at, chosen, said }, set) => (
            <>
              <VirtualList
                label={L("Files", "파일")}
                count={TREE.length}
                height={24}
                rowKey={(index) => TREE[index]!.name}
                row={(index) => TREE[index]!.name}
                tree={(index) => TREE[index]!}
                active={at}
                chosen={chosen}
                onActive={(next) => set({ at: next, chosen, said })}
                onOpen={(index) => set({ at, chosen, said: `open ${TREE[index]!.name}` })}
                onPress={(index, times) =>
                  set({ at: index, chosen: index, said: `press ${times}` })
                }
                onKey={({ key }) => {
                  if (key !== "ArrowLeft") return false;
                  set({ at: 0, chosen, said });
                  return true;
                }}
              />
              <button type="button" onClick={() => set({ at: 300, chosen: 300, said })}>
                {L("Mark a file", "파일 표시")}
              </button>
              <output>{said}</output>
            </>
          )}
        </Try>
      </div>
    ),
  },
  diff: {
    width: 480,
    Draw: () => (
      <div>
        <DiffLine sign=" " text="export function fmt(cents) { // as text" numbers={[12, 12]} />
        <DiffLine sign="-" text='  return "0.00";' numbers={[13, null]} mark={[9, 15]} />
        <DiffLine sign="+" text="  return money(cents, 2);" numbers={[null, 13]} mark={[9, 24]} />
      </div>
    ),
  },
  divider: {
    width: 480,
    Draw: () => (
      <div className="stage">
        <Try first={200}>
          {(size, set) => (
            <div className="panel" style={{ width: size }}>
              <Divider
                label={L("Width of the files", "파일 너비")}
                side="right"
                size={size}
                least={120}
                most={400}
                first={200}
                onResize={set}
              />
            </div>
          )}
        </Try>
      </div>
    ),
  },
  slidePanel: {
    width: 480,
    Draw: () => (
      <div className="stage">
        <Try first={true}>
          {(open, set) => (
            <>
              <Button onClick={() => set(!open)}>{L("Slide", "밀기")}</Button>
              <SlidePanel open={open} label={L("Request", "요청")}>
                <None>{L("Install date-fns?", "date-fns를 설치할까요?")}</None>
                <Button onClick={() => set(false)}>{L("Deny", "거부")}</Button>
              </SlidePanel>
            </>
          )}
        </Try>
      </div>
    ),
  },
};

export const SCENES: Record<string, Scene> = { ...drafts, ...states };
