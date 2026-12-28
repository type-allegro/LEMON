// The other scenes of draft D.
window.MORE = (X) => {
  const { L, l, ko, esc, icon, lg, lgs, min, hm, num, tally, cnt, tt, hl, ln, title, tabs, status, tree, TREE, wire, W, C, MW, MH, node, grid, lines, calls, fn, tools, map, frame, SAY, NODES, CALLS, btn, itabs, rq, dl, insp, installAsk, callIt, foot, Q1, Q2, time, tracks, RUN, LATER, EV, nowSide, shell, ib, mark, SETS } = X;
  const code = (s) => `<code>${s}</code>`;
  const doc = (name, ic) => tabs("").replace("</nav>", `<span class="on">${icon(ic, 13)}${name}${icon("x", 11, 2)}</span></nav>`);
  const chip = (s) => `<code style="color:var(--f);font-size:11px">${s}</code>`;
  const bts = (s) => `<div class="bts">${s}</div>`;
  const obj = (h, p, b = "") => `<div class="obj"><h1>${h}</h1><p>${p}</p>${b ? bts(b) : ""}</div>`;
  const grp = (h, rows, n = "") => `<section class="grp"><h2>${h}${n ? `<em>${n}</em>` : ""}</h2><ul>${rows.map((r) => `<li>${r}</li>`).join("")}</ul></section>`;

  /* Four minutes later: the install was allowed, the CSV task is on main. */
  const CALM = { after: 1, "budget.mjs": { say: SAY.tests, t: min(1), cls: "cc" }, "csv.mjs": { g: "M", k: "csv:csv.mjs", say: "", who: null, t: "", cls: "" }, "dates.mjs": { g: "M", k: "csv:dates.mjs" },
    "package-lock.json": { g: "M", cls: "" }, "package.json": { g: "M", side: num(1, 0), cls: "" }, "README.md": { t: min(10) }, bench: { t: min(8) } };
  const lateTree = (sel) => tree({ sel, copies: 0, rows: TREE.map(([n, d, s, w]) => (n === "csv.mjs" ? [n, d, "M"] : n === "dates.mjs" || n.startsWith("package") ? [n, d, "M"] : [n, d, s, w])) });
  const LATE = { run: LATER, now: 875, order: ["budget", "bench", "readme", "csv"], side: { budget: { t: min(1) }, bench: { t: min(8) }, readme: { t: min(10) }, csv: { t: L("on main", "적용됨") } } };
  const lateTime = (o = {}) => time({ ...LATE, sel: "", ...o }).replace(">14:31<", ">14:35<");
  const LTAB = { sets: SETS + 1 };
  const LST = { waits: 0, tasks: 3, when: "14:33", checks: "53/53" };
  const lateMap = (over = "") => map(NODES(CALM) + over);
  const DONE = [["csv", ["cx"], "53/53", "14:33"], ["json", ["cc"], "52/52", "10:31"], ["rename", ["cc"], "", "09:48"], ["totals", ["cx"], L("2 failed", "2개 실패"), "12:02"]];
  const doneList = () => grp(L("Finished today", "오늘 끝남"), DONE.map(([k, w, c, t]) => `${lgs(w)}<span>${tt(k)}</span><em class="${k === "totals" ? "bad" : ""}">${c && k !== "totals" ? code(c) : c || L("no checks", "검사 없음")}</em>`));
  const quiet = () => itabs("ask", 0) + `<p class="none">${icon("check", 13, 2.2)}${L("Nothing to answer", "답할 요청이 없습니다")}</p>`;
  const idle = () => quiet() + doneList();
  // Work can also start here, from the menu: the project menu, the menu of a file and the finder lead to this window.
  const taskDlg = () => `<div class="veil"></div><div class="dlg task"><header>${icon("plus", 16)}<h1>${L("New task", "새 작업")}</h1>${icon("x", 15)}</header><div class="box2">${L("What should change?", "무엇을 바꿀까요?")}</div>
    ${dl([[L("Agent", "에이전트"), btn(lg("cc") + "Claude Code" + icon("down", 13, 1.75, "dn"))], [L("Works in", "작업할 곳"), `<div class="seg"><span class="on">${L("A copy", "사본")}</span><span>${L("This folder", "이 폴더")}</span></div>`]])}
    <footer><p>${L("main changes only after you apply the result", "결과를 보고 적용해야 main이 바뀝니다")}</p>${btn(L("Cancel", "취소"))}${btn(L("Start", "시작"), "main")}</footer></div>`;
  const calm = (over) => shell(lateTree(), tabs("map", LTAB) + tools() + lateMap(over), insp(idle()), lateTime(), { st: LST });

  /* Two answers in one table. The dates come from running each version. */
  const parts = (t) => t.split("/").map(Number), iso = (y, m, d) => [y, m, d].map((n) => String(n).padStart(2, "0")).join("-");
  const byCx = (t) => { const [d, m, y] = parts(t); return iso(y, m, d); }, byCc = (t) => { const [a, b, y] = parts(t); return a > 12 ? iso(y, b, a) : iso(y, a, b); };
  // What main prints today, in Seoul time (new Date(text).toISOString()).
  const MAIN = { "03/04/2026": "2026-03-03", "12/05/2026": "2026-12-04", "25/12/2025": "" };
  const src = (rows) => `<div class="src">${rows.map((s, i) => `<div class="ln"><s>${40 + i}</s><span>${hl(s)}</span></div>`).join("")}</div>`;
  const tr = (a, b, c, d, cls = "") => `<div class="${cls}"><span>${a}</span>${[b, c, d].map((x) => (String(x).startsWith("<div class=\"src\"") ? x : Array.isArray(x) ? `<span class="${x[1]}">${x[0]}</span>` : `<span>${x}</span>`)).join("")}</div>`;
  const cmp = () => `<div class="tools"><span class="crumb">${code("src/io/csv.mjs")}${icon("right", 12, 2)}${code("parseDate()")}</span><i class="sp"></i><span class="crumb">${L("Conflict 1 of 1", "겹친 곳 1/1")}</span>${ib("up", 0, 14)}${ib("down", 0, 14)}</div>
    <div class="cmp">${tr("", L("main now", "지금 main"), `${lg("cx")}<b>Codex</b><small>${L("day first", "일을 먼저")}</small>`, `${lg("cc")}<b>Claude Code</b><small>${L("month first", "월을 먼저")}</small>`, "top")}
    ${tr(L("Code", "코드"), code("new Date(text)"), src(["export function parseDate(text) {", "  const [d, m, y] = parts(text);", "  return isoDate(y, m, d);", "}"]), src(["export function parseDate(text) {", "  const [a, b, y] = parts(text);", "  return a > 12 ? isoDate(y, b, a)", "                : isoDate(y, a, b);", "}"]))}
    ${Object.keys(MAIN).map((t) => { const a = byCx(t), b = byCc(t), off = a !== b; return tr(code(t), MAIN[t] ? [`<code class="big">${MAIN[t]}</code>`, "quiet"] : [L("fails", "오류"), "bad"], [`<code class="big">${a}</code>`, off ? "off" : ""], [`<code class="big">${b}</code>`, off ? "off" : ""]); }).join("")}
    ${tr(L("Checks", "검사"), [icon("check", 13, 2.2) + code("52/52"), "ok"], [icon("check", 13, 2.2) + code("53/53"), "ok"], [icon("check", 13, 2.2) + code("53/53"), "ok"])}
    ${tr(L("Assumed", "가정"), "", L("skips rows with no amount", "금액 없는 행은 건너뜀"), L("none", "없음"))}
    ${tr(L("Attempts", "시도"), "", L("1", "1번"), L("2", "2번"))}
    ${tr(L("Time", "걸린 시간"), "", min(31), min(36))}</div>`;
  const pick = (w, d, why) => `<div>${lg(w)}<strong>${d}</strong><p>${why}</p>${btn(L("Choose", "선택"), "go")}</div>`;
  const twoAsk = () => `${itabs("ask")}<div class="rqs">${rq(["cx", "cc"], Q2, "Codex, Claude Code", 1, 1)}<div class="det"><div class="pick2">${pick("cx", L("3 April", "4월 3일"), L("Day first, as in the bank’s file", "은행 예시 파일처럼 일을 먼저"))}${pick("cc", L("4 March", "3월 4일"), L("Month first, as before", "예전 방식대로 월을 먼저"))}</div>
    ${dl([[L("Then", "고르면"), L("Merges, then runs 53 checks again", "병합하고 검사 53개를 다시 실행")]])}</div><div class="acts" style="padding-top:2px">${btn(L("Have them combined", "둘을 합치라고 하기"), "", "merge")}</div></div>${rq(["cc"], Q1, "Claude Code", 2)}<i class="sp"></i>${foot()}`;

  /* Who uses a file */
  const say = (s) => `<span style="color:var(--ink3)">${s}</span>`;
  const REACH = { plain: 1, dim: ["dates.mjs", "money.mjs", "csv.mjs", "table.mjs", "package-lock.json", "package.json", "README.md", "bench"], after: 1,
    "add.mjs": { side: chip("append") }, "import.mjs": { side: chip("append") }, "list.mjs": { side: chip("readMonth") }, "budget.mjs": { side: chip("readMonth") }, "totals.mjs": { side: chip("readMonth") }, "report.mjs": { side: say(L("indirect", "간접")) }, "cli.mjs": { side: say(L("indirect", "간접")) }, "store.mjs": { cls: "sel" } };
  const reachMap = () => { const y = 226 + 28 + 24 + 12, z = 664;
    return map(NODES(REACH) + calls([[[416, 192], [432, 192], [432, 216], [z, 216], [z, y], [680, y]]]) + `<svg class="over" width="${MW}" height="${MH}" aria-hidden="true"><g fill="none" stroke="var(--hot)" stroke-width="1.5">${[[[416, 240], [432, 240], [432, 216]], [[416, 216], [432, 216]], [[636, 73], [z, 73], [z, 216]], [[636, 316], [z, 316], [z, y]]].map((p) => `<path d="${wire(p)}"/><circle cx="${p[0][0]}" cy="${p[0][1]}" r="2.75" fill="var(--hot)" stroke="none"/>`).join("")}</g></svg>`); };
  const reachSide = () => itabs("props", 0) + obj(`${icon("file", 15, 1.6)}${code("store.mjs")}`, code("src/io"), btn(L("Open in editor", "편집기로 열기"), "", "open"))
    + grp(L("Used by", "쓰는 곳"), [`<span>${L("Directly", "직접")}</span><em>5</em>`, `<span>${L("Indirectly", "간접")}</span><em>2</em>`])
    + grp(L("Functions", "함수"), [["readMonth", 3], ["append", 2], ["readLimits", 1]].map(([n, c]) => `<code class="f">${n}()</code><em>${c}</em>`))
    + grp(L("Checks", "검사"), [`${icon("check", 13, 2.2, "ok")}<code>store.test.mjs</code><time>14:33</time>`])
    + grp(L("Decided", "정한 것"), [`${icon("lock", 13)}<span>${L("Amounts are whole cents", "금액은 센트 단위 정수")}</span>`])
    + grp(L("Changed by", "바꾼 작업"), [`${lg("cx")}<span>${tt("bench")}</span>${cnt("bench:store.mjs")}<time>14:22</time>`]);

  /* The menu of a file */
  const menu = (x, y, rows, w) => `<div class="menu" style="left:${x}px;top:${y}px${w ? `;width:${w}px` : ""}">${rows.map((r) => (r ? `<p class="${r[2] || ""}">${r[0]}${r[1]}${r[3] || ""}</p>` : "<hr>")).join("")}</div>`;
  const pointer = (x, y) => `<svg class="ptr" style="left:${x}px;top:${y}px" width="17" height="22" viewBox="0 0 17 22" aria-hidden="true"><path d="M1.5 1.5V17l4-3.6 2.6 6.2 2.9-1.2-2.6-6h5.4Z" fill="#fff" stroke="#000" stroke-width="1.3" stroke-linejoin="round"/></svg>`;
  const fileMenu = () => menu(330, 248, [[icon("plus"), L("Give a task", "작업 시키기"), "on", icon("right", 13, 2)], [icon("reach"), L("Show reach", "영향 보기")], [icon("history"), L("Change history", "바뀐 기록")], [icon("flask"), L("Run its checks", "이 파일 검사 실행")], 0, [icon("open"), L("Open in editor", "편집기로 열기"), "", "<kbd>Enter</kbd>"], [icon("copy"), L("Copy path", "경로 복사")]])
    + menu(540, 244, [[lg("cc"), "Claude Code", "on"], [lg("cx"), "Codex"], 0, [icon("split"), L("Both, a copy each", "둘 다, 각자 사본에서")]], 184) + pointer(652, 262);

  /* Code on the map */
  const side = (d, from) => { let o = from, n = from; return d.map((s) => { const no = s[0] === "-" ? (o++, "") : s[0] === "+" ? n++ : (o++, n++); return [no, s]; }); };
  const pickLines = (k, file, want) => { const f = CHANGES[k].files.find((x) => x.p.endsWith(file)); return side(f.d, f.from).filter(([, s], i) => want(i, s)); };
  const sheet = (x, y, w, name, counts, st, rows, cls = "", mk = []) => `<section class="sheet ${cls}" style="left:${x}px;top:${y}px;width:${w}px"><header>${code(name)}${counts}<span class="st">${st}</span></header><div class="body">${rows.map(([no, s]) => { let h = hl(s.slice(1)); for (const m of mk) h = h.replace(`<span class="tf">${m}</span>`, `<mark>${m}</mark>`); return `<div class="ln ${s[0] === "+" ? "p" : s[0] === "-" ? "m" : ""}"><u>${no}</u><s>${s[0] === "-" ? "−" : s[0]}</s><span>${h}</span></div>`; }).join("")}</div></section>`;
  const codeMap = () => { const ax = 16, ay = 148, aw = 404, bx = 444, bw = 416, by = 24, cy = 288, mid = (n) => 1 + 27 + 5 + 19 * n + 9.5;
    const a = pickLines("budget", "add.mjs", (i) => i >= 5 && i <= 9), b = pickLines("budget", "budget.mjs", (i) => i >= 4), c = pickLines("bench", "store.mjs", (i, s) => s[0] === "+" && i < 11);
    const ai = a.findIndex(([, s]) => s.includes("budgetLeft")), bi = b.findIndex(([, s]) => s.includes("readMonth")), ci = c.findIndex(([, s]) => s.includes("readMonth"));
    return map(`${sheet(ax, ay, aw, "add.mjs", cnt("budget:add.mjs"), "", a, "", ["budgetLeft"])}${sheet(bx, by, bw, "budget.mjs", cnt("budget:budget.mjs"), lg("cc") + L("Waiting", "대기") + " " + min(2), b, "wait", ["budgetLeft", "readMonth"])}${sheet(bx, cy, bw, "store.mjs", cnt("bench:store.mjs"), lg("cx") + "14:22", c, "", ["readMonth"])}${sheet(ax, 384, aw, "package.json", num(1, 0), `<span style="color:var(--wait-ink)">${L("if allowed", "허용하면 바뀜")}</span>`, [[14, '   "dependencies": {'], [15, '+    "date-fns": "^4.1.0"'], [16, "   }"]], "next")}`
      + calls([[[ax + aw, ay + mid(ai)], [432, ay + mid(ai)], [432, by + mid(0)], [bx, by + mid(0)]], [[bx + bw, by + mid(bi)], [868, by + mid(bi)], [868, cy + mid(ci)], [bx + bw, cy + mid(ci)]]])); };

  /* The map at an earlier minute */
  const AGO = { plain: 1, after: 0, checked: "10:30", from: X.base.filter((_, i) => i !== 4), "report.mjs": { who: ["cx"], say: L("Reading", "읽기"), t: min(2), cls: "cx" }, "dates.mjs": { who: ["cc"], say: L("Read", "읽음"), t: "14:08", cls: "cc" }, "csv.mjs": { who: ["cx", "cc"], say: L("A copy each", "각자 사본"), t: min(18), cls: "both" }, bench: {},
    ghost: `<section class="node ghost" style="left:${C[2]}px;top:60px;width:${W}px"><div class="r"><i class="g"></i><code>budget.mjs</code><time>${L("from 14:24", "14:24 생김")}</time></div></section>` };
  const agoMap = () => map(NODES(AGO));
  const agoSide = () => `<header class="ph">${L("Changed after 14:10", "14:10 이후에 바뀐 파일")}<small>9</small></header>` + `<section class="grp log"><ul>${[["14:22", "cx", "store.mjs", "bench:store.mjs"], ["14:24", "cc", "budget.mjs", "budget:budget.mjs"], ["14:27", "cc", "add.mjs", "budget:add.mjs"], ["14:30", "cu", "README.md", "readme:README.md"], ["14:32", "cc", "package.json", [1, 0]], ["14:32", "cc", "package-lock.json", ""], ["14:33", "cx", "csv.mjs", "csv:csv.mjs"], ["14:33", "cx", "dates.mjs", "csv:dates.mjs"], ["14:33", "cx", "csv.test.mjs", "csv:csv.test.mjs"]].map(([t, w, f, k]) => `<li><time>${t}</time>${lg(w)}<code>${f}</code>${Array.isArray(k) ? num(...k) : k ? cnt(k) : ""}</li>`).join("")}</ul></section><div class="acts">${btn(L("Play from here", "여기부터 재생"), "", "play")}${btn(L("Back to now", "지금으로"), "main")}</div>`;

  /* Changes: sets of files on the left, the lines in the middle, the reasons on the right */
  const sum = (c) => { let a = 0, d = 0; for (const f of c.files) { const t = tally(f.d); a += t[0]; d += t[1]; } return num(a, d); };
  const setRow = (k, on) => { const c = CHANGES[k]; return `<li class="${on ? "on" : ""}"><div>${c.mine ? icon("laptop", 13) : lgs(TASKS[k].who)}<b>${c.mine ? L("Your own edits", "직접 고친 것") : tt(k)}</b><time>${c.at}</time></div>${(on || c.files.length === 1 ? c.files.map((f) => [f.p.split("/").pop(), num(...tally(f.d))]) : [[L(`${c.files.length} files`, `파일 ${c.files.length}개`), sum(c)]]).map(([f, n]) => `<div class="f">${/ |개/.test(f) ? `<span>${f}</span>` : code(f)}${n}</div>`).join("")}</li>`; };
  const sets = (on) => `<aside class="pane sets"><header class="ph">${L("Changes today", "오늘 바뀐 것")}<i class="sp"></i>${ib("filter", 0, 14)}${ib("more", 0, 14)}</header><ul>${["readme", "budget", "bench", "mine", "json", "rename"].map((k) => setRow(k, k === on)).join("")}</ul></aside>`;
  const split = (a, b) => { let i = 0, j = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++; return [i, j]; };
  const diffOf = (f) => { let o = f.from, n = f.from; const [p, m] = tally(f.d), same = f.d.length - p - m;
    const mark2 = f.d.map((s, i) => { const t = f.d[i + 1], u = f.d[i - 1], q = s[0] === "-" && t?.[0] === "+" && u?.[0] !== "-" ? t : s[0] === "+" && u?.[0] === "-" && f.d[i - 2]?.[0] !== "-" ? u : null; if (!q) return null; const [x, y] = split(s.slice(1), q.slice(1)), len = s.length - 1; return x + y > len * .45 && len - x - y > 0 ? [x, len - y] : null; });
    return `<div class="hunk">@@ -${f.isNew ? "0,0" : `${f.from},${same + m}`} +${f.from},${same + p} @@</div>${f.d.map((s, i) => { const t = s[0], r = s.slice(1), a = t === "+" ? "" : o++, b = t === "-" ? "" : n++, w = mark2[i];
      return `<div class="ln ${t === "+" ? "p" : t === "-" ? "m" : ""}"><u>${a}</u><u>${b}</u><s>${t === "-" ? "−" : t}</s><span>${w ? hl(r.slice(0, w[0])) + `<em>${hl(r.slice(w[0], w[1]))}</em>` + hl(r.slice(w[1])) : hl(r)}</span></div>`; }).join("")}`; };
  const first = (s) => l(s).replace(/\[\[|\]\]/g, "").split(/(?<=\.) /)[0];
  const diffs = (k, order) => `<div class="diffs">${order.map((i) => CHANGES[k].files[i]).map((f) => `<header>${code(f.p)}${num(...tally(f.d))}<p>${first(f.why).replace(/\.$/, "")}</p><span class="btn">${icon("undo", 12)}${L("Undo", "되돌리기")}</span></header>${diffOf(f)}`).join("")}</div>`;
  const changeTools = () => `<div class="tools"><span class="crumb">${lg("cc")}<b style="color:var(--ink)">${tt("budget")}</b></span><i class="sp"></i><div class="seg"><span class="on">${L("Unified", "한 줄로")}</span><span>${L("Side by side", "나란히")}</span></div>${ib("up", 0, 14)}${ib("down", 0, 14)}${ib("open", 0, 14)}</div>`;
  const changeSide = () => itabs("props") + obj(tt("budget"), `${lg("cc")} Claude Code, 14:27`.replace(`${lg("cc")} `, ""), btn(L("Undo all…", "모두 되돌리기…"), "", "undo") + btn(L("Open in editor", "편집기로 열기"), "", "open"))
    + grp(L("Your instruction", "내 지시"), [`<p>${l(TASKS.budget.story[4].x).replace(/^[^:]*: /, "").replace(/\[\[(.*?)\]\]/g, "<code>$1</code>")}</p>`])
    + grp(L("Reaches", "영향"), [`${icon("terminal", 13)}<code>expense add</code>`])
    + grp(L("Checks", "검사"), [`${icon("warn", 13)}<span>${L("None since this change", "이 변경 뒤로 실행 안 함")}</span>`])
    + grp(L("Assumed", "가정"), [`${icon("ask", 13)}<span>${L("A month starts on the 1st", "한 달은 1일에 시작")}</span><em>${L("open", "확인 전")}</em>`]);

  /* Decisions and what agents may do */
  const plain = (s) => l(s).replace(/\[\[(.*?)\]\]/g, "<code>$1</code>").replace(/\.$/, "");
  const drow = (k, open, who, from, fs, at, on) => `<tr class="${on ? "on" : ""}"><td><span class="st${open ? " open" : ""}">${icon(open ? "radio" : "check", 13, open ? 2 : 2)}${open ? L("Open", "확인 전") : L("Settled", "확정")}</span></td><td>${plain(DECISIONS[k].text)}</td><td><span class="who">${who ? lg(who) : icon("pencil", 13)}${from}</span></td><td>${fs.map(code).join(" ")}</td><td><code>${at}</code></td></tr>`;
  const yes = () => `<span class="st y">${icon("check", 13, 2.2)}${L("Allowed", "허용")}</span>`, asks = () => `<span class="st n">${icon("hand", 13)}${L("Asks", "묻기")}</span>`;
  const decisions = () => `<div class="sheetpane"><div class="sect">${L("Decisions", "결정")}<small>4</small></div><table class="tbl"><tr><th style="width:92px">${L("State", "상태")}</th><th>${L("Decision", "내용")}</th><th style="width:158px">${L("From", "출처")}</th><th style="width:174px">${L("Used in", "쓰인 곳")}</th><th style="width:76px">${L("When", "시각")}</th></tr>
      ${drow("month", 1, "cc", L("Assumption", "가정"), ["budget.mjs"], "14:21", 1)}${drow("rows", 1, "cx", L("Assumption", "가정"), ["csv.mjs"], "14:11")}${drow("cents", 0, "", L("You", "직접 적음"), ["money.mjs", "store.mjs"], L("3 Dec", "12.03"))}${drow("columns", 0, "cc", L("Confirmed", "가정, 확인함"), ["table.mjs"], L("12 Dec", "12.12"))}</table>
      <div class="sect" style="margin-top:26px;border-top:1px solid var(--line)">${L("Permissions", "권한")}<small>${L("this project", "이 프로젝트")}</small></div><table class="tbl can"><tr><th></th>${["cc", "cx", "cu"].map((w) => `<th><span class="who">${lg(w)}${WHO[w].name}</span></th>`).join("")}</tr>
      ${[[L("Read files", "파일 읽기"), 1, 1], [L("Edit files", "파일 수정"), 1, 1], [code("npm test"), 1, 1], [code("npm run bench"), 0, 1], [L("Any other command", "다른 명령"), 0, 0], [L("Internet", "인터넷"), 0, 0]].map(([n, a, b], i) => `<tr><td>${n}</td><td>${a ? yes() : asks()}</td><td>${b ? yes() : asks()}</td>${i ? "" : `<td rowspan="6" style="vertical-align:top;padding-top:9px;color:var(--ink3)">${L("Set in Cursor", "Cursor에서 정함")}</td>`}</tr>`).join("")}</table></div>`;
  const decisionSide = () => itabs("props") + obj(L("A budget month starts on the 1st, in local time", "예산의 한 달은 현지 시간으로 1일에 시작한다"), L("Claude Code assumed this at 14:21", "Claude Code의 가정, 14:21"), btn(L("Right", "맞음"), "main", "check") + btn(L("Change…", "바꾸기…")))
    + grp(L("Why it had to assume", "가정한 이유"), [`<p>${L("Your instruction named no start day.", "지시에 시작일이 없었습니다.")}</p>`]) + grp(L("Used in", "쓰인 곳"), [`${icon("file", 13, 1.6)}<code>src/budget.mjs</code>`]) + grp(L("Task", "작업"), [`${lg("cc")}<span>${tt("budget")}</span>`]);

  /* A large project: 48 folders, every square a file */
  const SHOP = [
    ["catalog", [["list", 9], ["detail", 11], ["search", 7], ["category", 5], ["stock", 6], ["price", 8], ["reviews", 7], ["images", 4]]],
    ["orders", [["cart", 10], ["checkout", 12], ["history", 5], ["shipping", 8], ["returns", 6], ["exchange", 4], ["notices", 5], ["receipts", 3]]],
    ["payments", [["card", 9], ["transfer", 6], ["wallets", 8], ["refunds", 7], ["coupons", 6], ["points", 5], ["payouts", 9], ["tax", 4]]],
    ["members", [["sign-up", 7], ["sign-in", 9], ["profile", 6], ["addresses", 4], ["grades", 3], ["roles", 6], ["leaving", 2], ["consent", 3]]],
    ["admin", [["overview", 6], ["products", 11], ["orders", 10], ["inquiries", 5], ["statistics", 8], ["staff", 4], ["banners", 3], ["logs", 4]]],
    ["shared", [["dates", 3], ["money", 2], ["language", 6], ["errors", 4], ["cache", 3], ["settings", 5], ["mail", 4], ["files", 5]]],
  ];
  const OPEN = { "payments/refunds": ["refund.ts", 22, 4, "cc", L("Waiting", "대기"), 3, "wait", 2], "orders/shipping": ["tracking.ts", 31, 12, "cx", SAY.edit, 20, "cx", 5], "members/sign-in": ["session.ts", 6, 6, "cu", SAY.edit, 9, "cu", 6] };
  const squares = (n, at, c) => `<span>${Array.from({ length: n }, (_, i) => `<i${i === at ? ` style="background:var(--${c === "wait" ? "wait" : c})"` : ""}></i>`).join("")}</span>`;
  const pkg = ([name, ps], i) => { const x = 16 + (i % 3) * 284, y = 16 + Math.floor(i / 3) * 262;
    return `<section class="pkg" style="left:${x}px;top:${y}px;width:276px;height:250px"><code>${name}</code><div>${ps.map(([n, c]) => { const o = OPEN[name + "/" + n]; return o ? `<article class="box act ${o[6]}"><code>${o[0]}</code>${squares(c, o[7], o[6])}<p>${lg(o[3])}${o[4]}<time>${min(o[5])}</time></p></article>` : `<article class="box"><code>${n}</code>${squares(c)}</article>`; }).join("")}</div></section>`; };
  const shopTree = () => tree({ copies: 0, rows: [["apps", 0, "c"], ["src", 0, "o"], ["admin", 1, "c"], ["catalog", 1, "c"], ["members", 1, "o"], ["sign-in", 2, "o"], ["session.ts", 3, "M", ["cu"]], ["orders", 1, "o"], ["shipping", 2, "o"], ["tracking.ts", 3, "M", ["cx"]], ["payments", 1, "o"], ["refunds", 2, "o"], ["refund.ts", 3, "M", ["cc"]], ["shared", 1, "c"], ["test", 0, "c"], ["schema.sql", 0]], sel: "refund.ts" });
  const SHOPRUN = { refund: { who: ["cc"], h: 36, lanes: [["cc", [[846, 853, "read"], [853, 860, "plan"], [860, 868, "edit"], [868, 0, "wait"]]]] }, track: { who: ["cx"], h: 36, lanes: [["cx", [[838, 845, "read"], [845, 851, "bench"], [851, 0, "edit"]]]] }, session: { who: ["cu"], h: 36, lanes: [["cu", [[858, 862, "read"], [862, 0, "edit"]]]] }, coupon: { who: ["cx"], h: 36, lanes: [["cx", [[830, 836, "edit"], [836, 839, "tests", "check"]]]] } };
  Object.assign(EV, { refund: { cc: [846, 847, 849, 850, 852, 855, 858, 860, 863, 866] }, track: { cx: [838, 839, 841, 844, 845, 848, 851, 854, 857, 859, 862, 864, 867, 870] }, session: { cu: [858, 859, 861, 862, 865, 868, 870] }, coupon: { cx: [831, 833, 835, 836, 838] } });
  const SHOPN = { refund: L("Partial refunds", "부분 환불 추가"), track: L("Faster tracking", "배송 조회 속도 개선"), session: L("Stay signed in", "로그인 유지 시간"), coupon: L("No double coupons", "쿠폰 중복 사용 막기") };
  const shopAsk = () => `${itabs("ask", 1)}<div class="rqs">${rq(["cc"], L("Add a column to refunds?", "환불 표에 열을 추가할까요?"), "Claude Code", 3, 1)}<div class="det"><div class="cmd"><s>$</s>npm run migrate</div>${dl([[L("Reason", "이유"), L("“Partial amounts need a place of their own.”", "“나눠 환불한 금액을 적을 곳이 필요합니다.”")], [L("Reaches", "영향"), L("Only the database on this computer", "이 컴퓨터의 데이터베이스만")], [L("Undo", "되돌리기"), "<code>npm run migrate:down</code>"], [L("Changes", "바뀜"), "<code>schema.sql</code>"]])}</div><div class="acts">${btn(L("Allow once", "이번만 허용"), "go", "", "Alt A")}${btn(L("Always", "항상") + icon("down", 13, 1.75, "dn"))}${btn(L("Deny", "거부"), "", "", "Alt D")}</div></div><i class="sp"></i>${foot(5)}`;

  /* Finder */
  const hit = (s, w) => s.replace(w, `<mark>${w}</mark>`);
  const finder = () => `<div class="veil"></div><div class="pal"><div class="in">${icon("search", 16)}<span>store</span><i class="caret"></i></div>
    <h3>${L("Files", "파일")}</h3><p class="on">${icon("file", 14, 1.6)}<code>${hit("store.mjs", "store")}</code><small>src/io</small><kbd>Enter</kbd></p><p>${icon("file", 14, 1.6)}<code>${hit("store.test.mjs", "store")}</code><small>test</small></p>
    <h3>${L("Functions", "함수")}</h3><p>${icon("code", 14, 1.6)}<code>readMonth()</code><small>${hit("store.mjs", "store")}</small></p><p>${icon("code", 14, 1.6)}<code>append()</code><small>${hit("store.mjs", "store")}</small></p>
    <h3>${L("Tasks", "작업")}</h3><p>${lg("cx")}<span>${tt("bench")}</span><small>${hit("store.mjs", "store")} ${L("changed 14:22", "14:22 수정")}</small></p>
    <h3>${L("Commands", "명령")}</h3><p>${icon("reach")}<span>${L("Show reach of ", "영향 보기 ")}<code>${hit("store.mjs", "store")}</code></span></p><p>${icon("plus")}<span>${L("Give a task on ", "작업 시키기 ")}<code>${hit("store.mjs", "store")}</code></span></p><div></div></div>`;

  /* Dialogs: nothing changes before the last button */
  const frow = (f, k, note) => `<tr><td>${code(f)}</td><td style="color:var(--ink2)">${note}</td><td>${k}</td></tr>`;
  const applyDlg = () => `<div class="veil"></div><div class="dlg"><header>${icon("merge", 16)}<h1>${L("Apply to main", "main에 적용")}</h1>${icon("x", 15)}</header>
    <div class="flow"><div>${lg("cx")}<b>${tt("csv")}</b><p>${L("Codex, in the copy", "Codex의 사본")} <code>csv-codex</code></p></div>${icon("into", 18)}<div>${icon("branch", 14)}<b><code style="font-size:12.5px;font-weight:600">main</code></b><p>${L("your folder", "내 폴더")} <code>expense-cli</code></p></div></div>
    <table class="tbl">${frow("src/io/csv.mjs", cnt("csv:csv.mjs"), L("reads the day first", "일을 먼저 읽음"))}${frow("src/core/dates.mjs", cnt("csv:dates.mjs"), L("puts dates in one order", "날짜 순서를 한곳에서 정함"))}${frow("test/csv.test.mjs", cnt("csv:csv.test.mjs"), L("new check", "새 검사"))}</table>
    <ul class="oks"><li>${icon("check", 14, 2.2)}${L("53 checks passed on the merged result", "병합 결과에서 검사 53개 통과")}<time>14:33</time></li><li>${icon("check", 14, 2.2)}${L("main has not changed since the copy was made", "사본을 만든 뒤로 main이 그대로임")}<time>14:33</time></li><li>${icon("check", 14, 2.2)}${L("No other task touches these files", "다른 작업과 겹치는 파일 없음")}<time>14:33</time></li></ul>
    <footer><p>${L("Can be undone afterwards", "적용한 뒤에도 되돌릴 수 있음")}</p>${btn(L("Cancel", "취소"))}${btn(L("Apply 3 files", "파일 3개 적용"), "go")}</footer></div>`;
  const back = (d) => d.filter((s) => s[0] !== " ").map((s) => (s[0] === "+" ? "-" : "+") + s.slice(1));
  const undoDlg = () => { const f = CHANGES.json.files[0], t = CHANGES.json.files[1], flip = (x) => { const [a, d] = tally(x.d); return num(d, a); };
    return `<div class="veil"></div><div class="dlg"><header>${icon("undo", 16)}<h1>${L("Undo preview", "되돌리기 미리 보기")}</h1>${icon("x", 15)}</header>
    <table class="tbl"><tr class="on"><td>${code(f.p)}</td><td></td><td>${flip(f)}</td></tr><tr><td>${code(t.p)}</td><td></td><td>${flip(t)}</td></tr></table>
    <div class="mini">${[` ${f.d[2].slice(1)}`].length ? [back(f.d)[1], back(f.d)[0], f.d[2], back(f.d)[3], back(f.d)[2], f.d[5]].map(ln).join("") : ""}</div>
    <ul class="oks" style="border-top:1px solid var(--line)"><li>${icon("check", 14, 2.2)}${L("No later change touches these lines", "나중에 바뀐 줄과 겹치지 않음")}</li><li>${icon("check", 14, 2.2)}${L("Files are still as they were", "파일은 아직 그대로")}</li></ul>
    <footer><p>${lg("cc").replace('class="lg', 'style="display:inline-block;vertical-align:-2px;margin-right:6px" class="lg')}${tt("json")}, 10:24</p>${btn(L("Cancel", "취소"))}${btn(L("Undo 2 files", "파일 2개 되돌리기"), "main")}</footer></div>`; };

  Object.assign(X, { sheet, pickLines, finder, undoDlg, diffOf, sum, first, plain, DONE, pointer, SHOPRUN, SHOPN, more: { calm, grp, obj, menu, lateTree, lateMap, lateTime, idle, LTAB, LST, LATE, taskDlg, CALM } });
  return {
    two: () => shell(tree({ sel: "csv.mjs" }), doc("csv.mjs", "split") + cmp(), insp(twoAsk()), time({ side: nowSide, sel: "csv" })),
    first: () => shell(tree({ copies: 0, rows: [] }), tabs("map", { sets: "", open: "" }) + map(`<section class="node callin">${callIt()}</section>`).replace(/height="550"/g, 'height="590"'),
      insp(quiet()), time({ run: {}, order: [], now: 828, sel: "" }).replace(">14:31<", ">13:48<").replace('<div class="headline"', '<p style="position:absolute;left:252px;top:62px;color:var(--ink2)">' + L("Work shows up here as it happens", "일이 시작되면 여기에 쌓입니다") + '</p><div class="headline"'),
      { name: null, st: { tasks: 0, waits: 0, tokens: "" } }).replace(/<span>(?:(?!<span>)[\s\S])*?<code>52\/52<\/code> <code>14:24<\/code><\/span>/, ""),
    calm: () => calm(),
    reach: () => shell(lateTree("store.mjs"), tabs("map", LTAB) + tools({ layers: ["reach"] }) + reachMap(), insp(reachSide()), lateTime(), { st: LST }),
    menu: () => shell(lateTree("list.mjs"), tabs("map", LTAB) + tools() + map(NODES({ ...CALM, "list.mjs": { cls: "sel" } }) + fileMenu()), insp(idle()), lateTime(), { st: LST }),
    // The menu of the project: the projects whose conversations called LEMON, and the two things that start here.
    pmenu: () => calm() + menu(30, 35, [[icon("check"), "expense-cli"], [icon("folder"), "shop-web"], [icon("folder"), "notes-api"], 0, [icon("open"), L("Open a folder…", "폴더 열기…"), "", "<kbd>Ctrl O</kbd>"], [icon("plus"), L("New task…", "새 작업…"), "on", "<kbd>Ctrl N</kbd>"]], 224) + pointer(118, 170),
    task: () => calm() + taskDlg(),
    code: () => shell(tree({ sel: "budget.mjs" }), tabs("map") + tools({ level: "code", zoom: 220 }) + codeMap(), insp(installAsk()), time({ side: nowSide })),
    rewind: () => shell(tree({ copies: 0, rows: TREE.filter((r) => r[0] !== "budget.mjs").map(([n, d, s]) => (n === "report.mjs" ? [n, d, "", ["cx"]] : n === "csv.mjs" ? [n, d, "", ["cx", "cc"]] : [n, d, s === "o" || s === "c" ? s : ""])) }), tabs("map", { sets: 3, open: 0 }) + tools() + agoMap(), insp(agoSide()), lateTime({ at: 850, order: ["budget", "csv", "bench", "readme"], side: { budget: { t: min(1) }, csv: { t: min(18) }, bench: { t: min(2) } } }), { st: { ...LST, when: "10:30", checks: "52/52", tokens: L("Today 460k tokens", "오늘 46만 토큰") } }),
    changes: () => shell(sets("budget"), tabs("changes") + changeTools() + diffs("budget", [1, 0]), insp(changeSide()), time({ side: nowSide })),
    decisions: () => shell(tree({ sel: "budget.mjs" }), tabs("decisions") + decisions(), insp(decisionSide()), time({ side: nowSide })),
    far: () => shell(shopTree(), tabs("map", { sets: 14, open: 5 }) + tools({ zoom: 40 }) + map(SHOP.map(pkg).join("")), insp(shopAsk()), time({ run: SHOPRUN, order: ["refund", "track", "session", "coupon"], name: (k) => SHOPN[k], sel: "refund", side: { refund: { t: min(3), w: 1 }, track: { t: min(20) }, session: { t: min(9) }, coupon: { t: L("on main", "적용됨") } } }), { name: "shop-web", st: { waits: 1, tasks: 3, when: "14:02", checks: "318/318", tokens: L("Today 1.2M tokens", "오늘 120만 토큰") } }),
    find: () => calm() + finder(),
    apply: () => shell(tree({ sel: "csv.mjs", rows: TREE.map(([n, d, s, w]) => (n.startsWith("package") ? [n, d, "M"] : n === "csv.mjs" ? [n, d, "", ["cx"]] : [n, d, s, w])) }), tabs("map") + tools() + map(NODES({ ...CALM, checked: "14:33", "budget.mjs": { say: SAY.edit, t: min(2), cls: "cc" }, "csv.mjs": { say: L("Apply?", "적용 대기"), t: L("now", "방금"), who: ["cx"] }, "dates.mjs": {}, "README.md": { t: min(8) }, bench: { t: min(6) } })), insp(itabs("ask", 1) + `<div class="rqs">${rq(["cx"], L("Apply to main?", "main에 적용할까요?"), "Codex", 0, 1).replace(min(0), L("now", "방금"))}<div style="height:14px"></div></div><i class="sp"></i>${foot(3)}`), time({ run: { ...LATER, budget: { ...LATER.budget, lanes: [["cc", [[842, 849, "read"], [849, 864, "plan"], [864, 869, "edit"], [869, 871, "wait"], [871, 0, "edit"]]]] } }, now: 873, sel: "csv", side: { budget: { t: min(2) }, csv: { t: L("now", "방금"), w: 1 }, bench: { t: min(6) }, readme: { t: min(8) } } }).replace(">14:31<", ">14:33<"), { st: { waits: 1, tasks: 4, when: "14:33", checks: "53/53" } }) + applyDlg(),
    undo: () => calm() + undoDlg(),
    small: () => `<header class="title"><div class="l">${mark}<span class="pull">expense-cli${icon("down", 13)}</span></div><div class="r">${ib("search", 1)}${X.corner()}</div></header>`
      + itabs("ask").replace(`<span class="">${L("Properties", "속성")}</span>`, `<span>${icon("map", 13)}${L("Map", "맵")}</span><span>${icon("diff", 13)}${L("Changes", "변경")}<em>6</em></span><span>${icon("ledger", 13)}${L("Decisions", "결정")}<em>2</em></span>`)
      + insp(installAsk().replace(/<nav class="tabs">[\s\S]*?<\/nav>/, "")) + time({ hx: 186, wide: 480, span: 11.7, px: 22 }) + status({ tokens: "" }),
  };
};
