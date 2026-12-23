// @vitest-environment jsdom
// Risk signals in the webview (docs/extension.md section 16.4, check K8): the chips with icon, word
// and tooltip, and the `RISK` region of `session-live-*.png`, in English and in Korean.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RiskCount, RiskSignal } from "../../src/shared/session";
import { setCatalog } from "../l10n";
import { timeOfDay } from "../../src/shared/time";
import { sentence } from "../sentence";
import { RiskChips, RiskMark } from "./RiskChips";
import { RiskList, VISIBLE_ROWS } from "./RiskList";
import { countsOf } from "./counts";
import {
  KINDS,
  chipTooltip,
  chipsOf,
  clearText,
  knownOf,
  mostSevereFirst,
  newestFirst,
  rowText,
  timeOf,
} from "./model";

const catalog = (language: "en" | "ko") =>
  JSON.parse(
    readFileSync(join(process.cwd(), `extension/webview/l10n/risk.${language}.json`), "utf8"),
  ) as Record<string, string>;

const T0 = 1_797_000_000_000;
/** A moment as the RISK rows write it: its time of day (N5-P2-24), in the zone the test runs in. */
const en = (at: number) => timeOfDay(at, "en");
const ko = (at: number) => timeOfDay(at, "ko");

const TEXTS: Record<RiskSignal["kind"], RiskSignal["text"]> = {
  network: {
    code: "risk.network.url",
    args: { host: "example.invalid" },
    text: "Contacts example.invalid",
  },
  "outside-write": {
    code: "risk.outsideWrite",
    args: { path: "/tmp/notes.txt" },
    text: "Writes outside the repository: /tmp/notes.txt",
  },
  "mass-delete": { code: "risk.massDelete", args: { count: 42 }, text: "Deletes 42 files" },
  force: { code: "risk.force.push", args: {}, text: "Force push" },
  secret: { code: "risk.secret.read", args: { file: ".env" }, text: "Reads .env" },
  dependencies: {
    code: "risk.dependencies.two",
    args: { file: "package.json", other: "package-lock.json" },
    text: "Changes package.json and package-lock.json",
  },
};

function signal(
  kind: RiskSignal["kind"],
  over: Partial<RiskSignal> & { n?: number } = {},
): RiskSignal {
  const { n = 1, ...rest } = over;
  return {
    id: `r-${kind}-${n}`,
    kind,
    severity:
      kind === "network" || kind === "secret" || kind === "dependencies" ? "warn" : "danger",
    text: TEXTS[kind],
    event: n,
    approval: null,
    path: null,
    command: null,
    at: T0,
    ...rest,
  };
}

beforeEach(() => setCatalog("en", catalog("en")));
afterEach(cleanup);

describe("RiskChips", () => {
  it("draws nothing without signals", () => {
    const { container } = render(<RiskChips signals={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("draws a chip for each kind with its icon, its words and the rule in the tooltip", () => {
    render(
      <RiskChips
        signals={[
          signal("network"),
          signal("outside-write"),
          signal("mass-delete"),
          signal("force"),
          signal("secret"),
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "Risk signals" });
    const chips = within(list).getAllByRole("img");
    // The kind order of section 16.1, the RISK rows' order too, whatever order they came in
    // (N5-P2-31).
    expect(chips.map((c) => c.textContent)).toEqual([
      "Outside the repository",
      "Deletes 42 files",
      "Network",
      "Reads .env",
      "Force push",
    ]);
    const icons = chips.map((c) => c.querySelector(".codicon")?.className);
    expect(icons).toEqual([
      "codicon codicon-warning",
      "codicon codicon-error",
      "codicon codicon-globe",
      "codicon codicon-key",
      "codicon codicon-error",
    ]);
    const network = screen.getByLabelText("Warning: Network");
    expect(network.getAttribute("title")).toBe(
      "Contacts example.invalid\n" +
        "A network call: curl, wget, ssh, git push or pull, npm install, a URL a command uses, a web tool.\n" +
        "Warning",
    );
    const force = screen.getByLabelText("Danger: Force push");
    expect(force.className).toContain("rk-danger");
    expect(force.getAttribute("title")).toContain("A command that cannot be taken back");
    expect(force.getAttribute("title")?.endsWith("Danger")).toBe(true);
    expect(screen.getByLabelText("Danger: Outside the repository").getAttribute("title")).toContain(
      "Writes outside the repository: /tmp/notes.txt",
    );
  });

  it("draws one chip for the signals of one kind, with their number and every sentence", () => {
    render(
      <RiskChips
        signals={[
          signal("network", { n: 1, at: T0 }),
          signal("network", {
            n: 2,
            at: T0 + 1000,
            text: {
              code: "risk.network.url",
              args: { host: "two.invalid" },
              text: "Contacts two.invalid",
            },
          }),
          signal("network", { n: 2 }),
        ]}
      />,
    );
    const chips = screen.getAllByRole("img");
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe("Network ×2");
    const title = chips[0]?.getAttribute("title") ?? "";
    expect(title).toContain("Contacts two.invalid");
    expect(title).toContain("Contacts example.invalid");
  });

  it("keeps a warn and a danger signal of one kind apart", () => {
    render(
      <RiskChips
        signals={[
          signal("secret", { n: 1 }),
          signal("secret", {
            n: 2,
            severity: "danger",
            text: { code: "risk.secret.send", args: { file: ".env" }, text: "Sends .env" },
          }),
        ]}
      />,
    );
    expect(screen.getAllByRole("img").map((c) => c.textContent)).toEqual([
      "Sends .env",
      "Reads .env",
    ]);
  });

  it("makes the chips buttons when a click is handled", () => {
    const onSelect = vi.fn();
    render(
      <RiskChips signals={[signal("force"), signal("force", { n: 2 })]} onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Danger: Force push ×2" }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it("writes the chips in Korean", () => {
    setCatalog("ko", catalog("ko"));
    render(
      <RiskChips
        signals={[
          signal("network"),
          signal("outside-write"),
          signal("secret", {
            text: {
              code: "risk.secret.read",
              args: { file: "server.pem" },
              text: "Reads server.pem",
            },
          }),
          signal("secret", {
            n: 2,
            severity: "danger",
            text: { code: "risk.secret.write", args: { file: ".env" }, text: "Writes .env" },
          }),
        ]}
      />,
    );
    expect(screen.getAllByRole("img").map((c) => c.textContent)).toEqual([
      "저장소 밖",
      "네트워크",
      ".env 쓰기",
      "server.pem 읽기",
    ]);
    expect(screen.getByLabelText("위험: 저장소 밖").getAttribute("title")).toContain("위험");
  });
});

describe("RiskList (the RISK region)", () => {
  it("writes the rows of session-live: a waiting network command and a read at its time of day", () => {
    render(
      <RiskList
        known="all"
        signals={[
          signal("secret", { n: 2, at: T0 + 52_000 }),
          signal("network", { n: 1, approval: "a-0000000000000001", at: T0 + 400_000 }),
        ]}
        pendingApprovals={["a-0000000000000001"]}
      />,
    );
    const region = screen.getByRole("region", { name: "RISK" });
    expect(within(region).getByText("2 signals")).toBeTruthy();
    const rows = within(region).getAllByRole("listitem");
    // A clock time, as the header writes one: `05:30` since the episode began read as a time of
    // day (N5-P2-24).
    expect(rows.map((r) => r.textContent)).toEqual([
      "Network command waits for youWarning",
      `Read .env at ${en(T0 + 52_000)}Warning`,
    ]);
    expect(en(T0 + 52_000)).toMatch(/^\d{1,2}:\d{2}\s?[AP]M$/);
    // What no row raised is said as well.
    expect(
      within(region).getByText("None seen: writes outside the repo, mass delete, push"),
    ).toBeTruthy();
  });

  it("says what nothing raised, and drops what a signal did raise", () => {
    const { rerender } = render(<RiskList known="all" signals={[]} />);
    expect(screen.getByText("None seen: writes outside the repo, mass delete, push")).toBeTruthy();
    expect(screen.queryByText(/signals?$/)).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();

    rerender(<RiskList known="all" signals={[signal("force")]} />);
    expect(screen.getByText("None seen: writes outside the repo, mass delete")).toBeTruthy();
    rerender(
      <RiskList
        known="all"
        signals={[signal("force"), signal("mass-delete"), signal("outside-write")]}
      />,
    );
    expect(screen.queryByText(/^None seen/)).toBeNull();
    rerender(<RiskList known="all" signals={[signal("outside-write")]} />);
    expect(screen.getByText("None seen: mass delete, push")).toBeTruthy();
    rerender(<RiskList known="all" signals={[signal("mass-delete"), signal("force")]} />);
    expect(screen.getByText("None seen: writes outside the repo")).toBeTruthy();
    expect(screen.getByText("2 signals")).toBeTruthy();
  });

  it("K12 says what nothing raised, and how many there are, of a whole session only", () => {
    const many = Array.from({ length: VISIBLE_ROWS + 2 }, (_, n) => signal("network", { n }));
    const { container, rerender } = render(<RiskList known="reading" signals={[]} />);
    const said = () => Array.from(container.querySelectorAll("p"), (p) => p.textContent);
    // While the host still looks at its events, and of an older host, which looks at no whole one.
    expect(said()).toEqual(["LEMON is still reading the events of this session."]);
    rerender(<RiskList known="newest" signals={[]} />);
    const older = "The LEMON host of this session is older: only the newest events were checked.";
    expect(said()).toEqual([older]);
    // The risks that are known are listed all the same.
    rerender(<RiskList known="newest" signals={many} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(VISIBLE_ROWS);
    expect(said()).toEqual([older]);
    expect(container.querySelector(".rk-count")).toBeNull();
    expect(screen.getByRole("button", { name: "Show 2 more" })).toBeTruthy();
    rerender(<RiskList known="all" signals={many} />);
    expect(said()).toEqual(["None seen: writes outside the repo, mass delete, push"]);
    expect(container.querySelector(".rk-count")?.textContent).toBe(`${many.length} signals`);
  });

  it("counts one signal in the singular", () => {
    render(<RiskList known="all" signals={[signal("secret")]} />);
    expect(screen.getByText("1 signal")).toBeTruthy();
  });

  it("writes each signal once, in the kind order of section 16.1, whatever order they came in", () => {
    render(
      <RiskList
        known="all"
        signals={[
          signal("network", { at: T0 + 5000 }),
          signal("secret", { at: T0 + 4000 }),
          signal("force", { at: T0 + 3000 }),
          signal("mass-delete", { at: T0 + 2000 }),
          signal("outside-write", { at: T0 + 1000 }),
          signal("network", { at: T0 + 5000 }),
        ]}
      />,
    );
    expect(
      screen.getAllByRole("listitem").map((r) => r.querySelector(".rk-text")?.textContent),
    ).toEqual([
      `Wrote outside the repo at ${en(T0 + 1000)}: /tmp/notes.txt`,
      `Deleted 42 files at ${en(T0 + 2000)}`,
      `Contacted example.invalid at ${en(T0 + 5000)}`,
      `Read .env at ${en(T0 + 4000)}`,
      `Force push at ${en(T0 + 3000)}`,
    ]);
    expect(screen.getByText("5 signals")).toBeTruthy();
  });

  it("writes the rows of one kind newest first, after the kinds before it (N5-P2-31)", () => {
    const { container } = render(
      <RiskList
        known="all"
        signals={[
          signal("secret", { n: 1, at: T0 + 60_000 }),
          signal("network", { n: 2, at: T0 + 1_000 }),
          signal("secret", {
            n: 3,
            at: T0 + 120_000,
            text: { code: "risk.secret.read", args: { file: "id_rsa" }, text: "Reads id_rsa" },
          }),
          signal("network", {
            n: 4,
            at: T0 + 180_000,
            text: { code: "risk.network.url", args: { host: "b.invalid" }, text: "Contacts b" },
          }),
        ]}
      />,
    );
    expect(
      Array.from(container.querySelectorAll(".rk-row .rk-text")).map((r) => r.textContent),
    ).toEqual([
      `Contacted b.invalid at ${en(T0 + 180_000)}`,
      `Contacted example.invalid at ${en(T0 + 1_000)}`,
      `Read id_rsa at ${en(T0 + 120_000)}`,
      `Read .env at ${en(T0 + 60_000)}`,
    ]);
  });

  it("marks danger rows and writes the severity for a reader that has no color", () => {
    render(<RiskList known="all" signals={[signal("force"), signal("secret", { n: 2 })]} />);
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("Read .env");
    expect(rows[0]?.textContent).toContain("Warning");
    expect(rows[1]?.className).toContain("rk-danger");
    expect(rows[1]?.textContent).toContain("Danger");
  });

  it("reads an approval's signal as waiting only while the approval waits", () => {
    const s = signal("force", { approval: "a-0000000000000002", at: T0 + 9000 });
    const { rerender } = render(
      <RiskList known="all" signals={[s]} pendingApprovals={["a-0000000000000002"]} />,
    );
    expect(screen.getByText("Force command waits for you")).toBeTruthy();
    rerender(<RiskList known="all" signals={[s]} pendingApprovals={[]} />);
    expect(screen.getByText(sentence(`Force push at ${en(T0 + 9000)}`))).toBeTruthy();
  });

  it("folds a long list behind Show all", () => {
    const many = Array.from({ length: VISIBLE_ROWS + 4 }, (_, n) =>
      signal("network", { n, at: T0 + n * 1000 }),
    );
    render(<RiskList known="all" signals={many} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(VISIBLE_ROWS);
    fireEvent.click(screen.getByRole("button", { name: `Show all ${many.length}` }));
    expect(screen.getAllByRole("listitem")).toHaveLength(many.length);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(VISIBLE_ROWS);
  });

  it("shows the event of a row that is clicked", () => {
    const onSelect = vi.fn();
    const s = signal("secret");
    render(<RiskList known="all" signals={[s]} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: /Read \.env/ }));
    expect(onSelect).toHaveBeenCalledWith(s);
  });

  it("writes the region in Korean", () => {
    setCatalog("ko", catalog("ko"));
    render(
      <RiskList
        known="all"
        signals={[
          signal("network", { n: 1, approval: "a-0000000000000001", at: T0 + 400_000 }),
          signal("secret", { n: 2, at: T0 + 52_000 }),
          signal("mass-delete", { n: 3, at: T0 + 10_000 }),
        ]}
        pendingApprovals={["a-0000000000000001"]}
      />,
    );
    const region = screen.getByRole("region", { name: "위험" });
    expect(within(region).getByText("신호 3개")).toBeTruthy();
    expect(
      screen.getAllByRole("listitem").map((r) => r.querySelector(".rk-text")?.textContent),
    ).toEqual([
      `${ko(T0 + 10_000)}에 파일 42개를 삭제했습니다`,
      "네트워크 명령이 승인을 기다립니다",
      `${ko(T0 + 52_000)}에 .env를 읽었습니다`,
    ]);
    expect(ko(T0 + 52_000)).toMatch(/^(오전|오후) \d{1,2}:\d{2}$/);
    expect(screen.getByText("발견된 것 없음: 저장소 밖 쓰기, 푸시")).toBeTruthy();
  });
});

describe("the model", () => {
  it("writes a time as the time of day in the display language, as the header does (N5-P2-24)", () => {
    expect(timeOf(T0 + 52_000)).toBe(en(T0 + 52_000));
    expect(timeOf(T0 + 52_000)).not.toMatch(/^\d{2}:\d{2}$/);
    setCatalog("ko", catalog("ko"));
    expect(timeOf(T0 + 52_000)).toBe(ko(T0 + 52_000));
  });

  it("puts the kinds in the order of the section 16.1 table", () => {
    const docs = readFileSync(join(process.cwd(), "docs/extension.md"), "utf8");
    const table = docs.slice(docs.indexOf("### 16.1"), docs.indexOf("### 16.2"));
    const kinds = Array.from(table.matchAll(/^\| `([a-z-]+)`/gm), (m) => m[1]);
    expect(kinds).toEqual([...KINDS]);
  });

  it("orders signals", () => {
    const a = signal("network", { n: 1, at: T0 });
    const b = signal("secret", { n: 2, at: T0 + 1 });
    const c = signal("force", { n: 3, at: T0 - 5 });
    expect(newestFirst([a, b, c]).map((s) => s.id)).toEqual([b.id, a.id, c.id]);
    expect(mostSevereFirst([a, b, c]).map((s) => s.id)).toEqual([c.id, b.id, a.id]);
  });

  it("makes one chip per kind and severity", () => {
    const chips = chipsOf([
      signal("network", { n: 1 }),
      signal("network", { n: 2 }),
      signal("force"),
    ]);
    expect(chips.map((c) => [c.key, c.signals.length])).toEqual([
      ["network/warn", 2],
      ["force/danger", 1],
    ]);
  });

  it("gives the row mark the worst chip's border, not the first chip's", () => {
    const { container } = render(
      <RiskMark risks={countsOf([signal("network"), signal("force")])} />,
    );
    const mark = container.querySelector(".rk-mark");
    expect(mark?.className).toBe("rk-mark rk-danger rk-kind-force");
    expect(mark?.getAttribute("aria-label")).toBe(
      "2 risk signals: Warning: Network, Danger: Force push",
    );
  });

  it("K12 shows no mark of a session the host does not know the whole of", () => {
    for (const risks of [[], null, undefined]) {
      const { container } = render(<RiskMark risks={risks} />);
      expect(container.innerHTML).toBe("");
    }
    expect([[], null, undefined].map(knownOf)).toEqual(["all", "reading", "newest"]);
  });

  it("K12 has the rows the host counts", () => {
    const cases = JSON.parse(
      readFileSync(join(process.cwd(), "host/tests/risk/counts.json"), "utf8"),
    ) as { name: string; signals: RiskSignal[]; counts: RiskCount[] }[];
    expect(cases.length).toBeGreaterThan(0);
    for (const { name, signals, counts } of cases)
      expect({ name, counts: countsOf(signals) }).toEqual({ name, counts });
  });

  it("names the sentence of a code this build does not know after its own text and time", () => {
    const odd = signal("network", {
      text: { code: "risk.network.somethingNew", args: {}, text: "Something new" },
    });
    expect(rowText(odd, { pending: new Set() })).toBe(`Something new at ${en(T0)}`);
  });

  it("writes the clear sentence for the kinds that raised nothing", () => {
    expect(clearText([])).toBe("None seen: writes outside the repo, mass delete, push");
    expect(clearText([signal("network"), signal("secret")])).toBe(
      "None seen: writes outside the repo, mass delete, push",
    );
    expect(clearText([signal("force"), signal("mass-delete"), signal("outside-write")])).toBe("");
  });

  it("K17 does not say that no push was seen of a session that pushed", () => {
    const pushed = (command: string) => clearText([signal("network", { command })]);
    const rest = "None seen: writes outside the repo, mass delete";
    expect(pushed("git push")).toBe(rest);
    expect(pushed("git -C . push origin main")).toBe(rest);
    // Another network command is no push.
    expect(pushed("npm install && echo push")).toBe(`${rest}, push`);
    expect(pushed("curl https://example.invalid/push")).toBe(`${rest}, push`);
  });

  it("K17 draws what was not seen as a note, never as a check that passed", () => {
    const { container } = render(<RiskList known="all" signals={[]} />);
    const clear = container.querySelector(".rk-clear")!;
    expect(clear.querySelector(".codicon-check, .codicon-pass, .codicon-verified")).toBeNull();
    expect(clear.querySelector(".codicon")?.className).toContain("codicon-eye");
    expect(clear.textContent).not.toMatch(/\bNo writes\b|\bno mass\b|Fact/);
  });

  it("K17 says what a look after the command saw, with its time", () => {
    const seen = (what: string) =>
      signal("outside-write", {
        at: T0 + 52_000,
        text: {
          code: `risk.outsideWrite.${what}`,
          args: { path: "/srv/a.txt", time: T0 + 52_000 },
          text: "Changed outside the repository while the command ran: /srv/a.txt (05:30 UTC)",
        },
      });
    const row = (what: string) => rowText(seen(what), { pending: new Set() });
    const at = en(T0 + 52_000);
    expect(row("changed")).toBe(
      `Changed outside the repo at ${at} while a command ran: /srv/a.txt`,
    );
    expect(row("made")).toBe(`Made outside the repo at ${at} while a command ran: /srv/a.txt`);
    expect(row("deleted")).toBe(
      `Deleted outside the repo by ${at} while a command ran: /srv/a.txt`,
    );
    expect(chipTooltip(seen("changed"))).toContain(
      `Changed outside the repository while the command ran: /srv/a.txt (${at})`,
    );
  });
});

describe("a dependency change (section 16.1)", () => {
  const request = { approval: "a-1", event: null, command: "npm install date-fns@4" };
  const pair = () => [
    signal("network", {
      ...request,
      id: "r-a",
      text: {
        code: "risk.network.command",
        args: { command: "npm install" },
        text: "Network command: npm install",
      },
    }),
    signal("dependencies", { ...request, id: "r-b" }),
  ];
  const chipWords = (label = "Risk signals") =>
    within(screen.getByRole("list", { name: label }))
      .getAllByRole("img")
      .map((c) => c.textContent);

  it("is a chip with the file icon, the files it changes and a warn border, beside Network", () => {
    render(<RiskChips signals={pair()} />);
    expect(chipWords()).toEqual(["Network", "Changes package.json and package-lock.json"]);
    const chip = screen.getByLabelText("Warning: Changes package.json and package-lock.json");
    expect(chip.querySelector(".codicon")?.className).toBe("codicon codicon-file");
    expect(chip.className).toContain("rk-warn");
    expect(chip.className).toContain("rk-kind-dependencies");
    expect(chip.getAttribute("title")).toBe(
      "Changes package.json and package-lock.json\n" +
        "A change to a dependency manifest or lock file (package.json, a lock file, Cargo.toml, go.mod, requirements.txt, pyproject.toml, Gemfile), or a package manager command that changes them, such as npm install or cargo add.\n" +
        "Warning",
    );
    cleanup();
    setCatalog("ko", catalog("ko"));
    render(<RiskChips signals={pair()} />);
    expect(chipWords("위험 신호")).toEqual(["네트워크", "package.json과 package-lock.json 변경"]);
    cleanup();
    render(
      <RiskChips
        signals={[
          signal("dependencies", {
            text: {
              code: "risk.dependencies.one",
              args: { file: "Cargo.toml" },
              text: "Changes Cargo.toml",
            },
          }),
        ]}
      />,
    );
    expect(chipWords("위험 신호")).toEqual(["Cargo.toml 변경"]);
  });

  it("is a RISK line: it waits while its request waits, and says the files and the time once stored", () => {
    const { container } = render(
      <RiskList
        known="all"
        signals={[...pair(), signal("secret", { at: T0 - 60_000 })]}
        pendingApprovals={["a-1"]}
      />,
    );
    const rows = () =>
      Array.from(container.querySelectorAll(".rk-row .rk-text")).map((r) => r.textContent);
    expect(rows()).toEqual([
      "Network command waits for you",
      `Read .env at ${en(T0 - 60_000)}`,
      "Dependency change waits for you",
    ]);
    expect(container.querySelector(".rk-count")?.textContent).toBe("3 signals");
    expect(
      container.querySelectorAll(".rk-row .codicon-file.rk-warn"),
      "the row's file icon in the warn color",
    ).toHaveLength(1);
    const options = { pending: new Set<string>() };
    const stored = (text: RiskSignal["text"]) =>
      rowText(signal("dependencies", { at: T0 + 52_000, text }), options);
    const at = en(T0 + 52_000);
    expect(stored(TEXTS.dependencies)).toBe(`Changed package.json and package-lock.json at ${at}`);
    const cargo = {
      code: "risk.dependencies.one",
      args: { file: "Cargo.toml" },
      text: "Changes Cargo.toml",
    };
    const more = {
      code: "risk.dependencies.more",
      args: { file: "Cargo.toml", count: 2 },
      text: "Changes Cargo.toml and 2 more files",
    };
    expect(stored(cargo)).toBe(`Changed Cargo.toml at ${at}`);
    expect(stored(more)).toBe(`Changed Cargo.toml and 2 more files at ${at}`);
    // Declined: the files and when, like every request the person declined.
    cleanup();
    const declined = render(
      <RiskList known="all" signals={pair()} declinedApprovals={new Map([["a-1", T0 + 42_000]])} />,
    );
    expect(
      Array.from(declined.container.querySelectorAll(".rk-row .rk-text")).map((r) => r.textContent),
    ).toEqual([
      `Network command: npm install, declined at ${en(T0 + 42_000)}`,
      `Changes package.json and package-lock.json, declined at ${en(T0 + 42_000)}`,
    ]);
    setCatalog("ko", catalog("ko"));
    const atKo = ko(T0 + 52_000);
    expect(stored(TEXTS.dependencies)).toBe(
      `${atKo}에 package.json과 package-lock.json을 변경했습니다`,
    );
    expect(stored(cargo)).toBe(`${atKo}에 Cargo.toml을 변경했습니다`);
    expect(stored(more)).toBe(`${atKo}에 Cargo.toml 외 파일 2개를 변경했습니다`);
    expect(rowText(pair()[1]!, { pending: new Set(["a-1"]) })).toBe(
      "의존성 변경이 승인을 기다립니다",
    );
  });

  it("is no kind the clear sentence speaks for, and comes last in the kind order of 16.1", () => {
    expect(clearText([signal("dependencies")])).toBe(
      "None seen: writes outside the repo, mass delete, push",
    );
    expect(
      chipsOf([signal("dependencies"), signal("network"), signal("secret")]).map(
        (c) => c.head.kind,
      ),
    ).toEqual(["network", "secret", "dependencies"]);
  });
});
