// LEMON standalone, one window with two modes. Pro is draft D. Lite is draft C, redrawn with the parts of D (lite.js).
// Still pictures of sample data: ?mode=lite|pro &view=… &lang=ko|en &theme=light|dark
(() => {
  const q = new URLSearchParams(location.search);
  const ko = (q.get("lang") || "ko") === "ko", view = q.get("view") || "ask", mode = q.get("mode") === "pro" ? "pro" : "lite";
  const L = (en, k) => (ko ? k : en), l = (v) => (Array.isArray(v) ? v[ko ? 1 : 0] : v);
  document.documentElement.lang = ko ? "ko" : "en";
  document.documentElement.dataset.theme = q.get("theme") || (q.get("mode") === "setup" && q.get("pick") === "pro" ? "dark" : "light");
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const icon = (n, s = 14, w = 1.75, c = "") => `<svg class="${c}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
  const lg = (w) => `<img class="lg${WHO[w].flip ? " flip" : ""}" src="../icons/${WHO[w].pic}.svg" alt="${WHO[w].name}">`;
  const lgs = (ws) => `<span class="lgs">${ws.map(lg).join("")}</span>`;
  const min = (n) => L(`${n} min`, `${n}분`), hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  const num = (a, d) => `<span class="num">${a ? `<span class="add">+${a}</span>` : ""}${a && d ? " " : ""}${d ? `<span class="del">−${d}</span>` : ""}</span>`;
  const tally = (d) => [d.filter((x) => x[0] === "+").length, d.filter((x) => x[0] === "-").length];
  // Counts come from the lines of the change itself.
  const D = {}; for (const [k, c] of Object.entries(CHANGES)) for (const f of c.files) D[k + ":" + f.p.split("/").pop()] = tally(f.d);
  const cnt = (k) => num(...D[k]);
  const tt = (k) => l(TASKS[k].title);

  // Colours for the words of a program.
  const KEY = /^(import|from|export|async|function|const|let|return|if|await|new|of|for|null|undefined)$/;
  const hl = (s) => s.replace(/(\/\/.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(?=(\(?))|([\s\S])/g, (all, c, str, n, id, call) =>
    c ? `<span class="tc">${esc(c)}</span>` : str ? `<span class="ts">${esc(str)}</span>` : n ? `<span class="tn">${n}</span>` : id ? (KEY.test(id) ? `<span class="tk">${id}</span>` : call ? `<span class="tf">${id}</span>` : id) : esc(all));
  const ln = (s) => `<div class="ln ${s[0] === "+" ? "p" : s[0] === "-" ? "m" : ""}"><s>${s[0] === "-" ? "−" : s[0]}</s><span>${hl(s.slice(1))}</span></div>`;

  /* Title bar, tabs, status */
  const mark = `<svg class="mark" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="var(--ink)" d="M2 3.6V18.2A3.8 3.8 0 0 0 5.8 22H20.4A1.6 1.6 0 0 0 20.4 18.8H5.8A0.6 0.6 0 0 1 5.2 18.2V3.6A1.6 1.6 0 0 0 2 3.6Z"/><path fill="#f2c530" d="M7 12.961L7 2.613A0.6 0.6 0 0 1 7.625 2.013A15 15 0 0 1 13.106 3.299A0.6 0.6 0 0 1 13.381 4.147L8.12 13.261A0.6 0.6 0 0 1 7 12.961ZM10.578 12.602L14.94 5.047A0.6 0.6 0 0 1 15.812 4.862A15 15 0 0 1 19.138 8.188A0.6 0.6 0 0 1 18.953 9.06L11.398 13.422A0.6 0.6 0 0 1 10.578 12.602ZM10.739 15.88L19.853 10.619A0.6 0.6 0 0 1 20.701 10.894A15 15 0 0 1 21.987 16.375A0.6 0.6 0 0 1 21.387 17L11.039 17A0.6 0.6 0 0 1 10.739 15.88Z"/></svg>`;
  const ib = (n, on, s = 15) => `<span class="ib${on ? " on" : ""}">${icon(n, s)}</span>`;
  // The same corner in both modes, so the switch never moves.
  const corner = (m = mode) => `<i class="vr"></i><div class="seg mode">${["lite", "pro"].map((t) => `<span class="${t === m ? "on" : ""}">${word(t, "seg")}</span>`).join("")}</div>${ib("gear")}<div class="win"><i>${icon("min", 13, 1.5)}</i><i>${icon("max", 11, 1.5)}</i><i>${icon("x", 14, 1.5)}</i></div>`;
  const title = ({ name = "expense-cli", left = 1, right = 1 } = {}) => `<header class="title"><div class="l">${mark}${name ? `<span class="pull">${name}${icon("down", 13)}</span><i class="vr"></i><span class="pull q">${icon("branch", 13)}<code>main</code>${icon("down", 13)}</span>` : `<b class="lock">LEMON</b>`}</div>
    <div class="find">${icon("search", 13)}${L("Find files, tasks, commands", "파일, 작업, 명령 찾기")}<kbd>Ctrl K</kbd></div>
    <div class="r">${ib("pleft", left)}${ib("pbottom", 1)}${ib("pright", right)}${corner()}</div></header>`;
  const SETS = Object.values(CHANGES).filter((c) => !c.hidden).length;
  const tabs = (on, { sets = SETS, open = 2 } = {}) => `<nav class="tabs">${[["map", "map", L("Map", "맵"), ""], ["changes", "diff", L("Changes", "변경"), sets], ["decisions", "ledger", L("Decisions", "결정"), open]].map(([k, i, t, c]) => `<span class="${on === k ? "on" : ""}">${icon(i, 13)}${t}${c ? `<em>${c}</em>` : ""}</span>`).join("")}</nav>`;
  const status = ({ tasks = 4, waits = 2, when = "14:24", checks = "52/52", tokens = L("Today 830k tokens", "오늘 83만 토큰") } = {}) => `<footer class="status"><span><i class="dot"></i>${L("Host connected", "호스트 연결됨")}</span><span>${icon("check", 13, 2.2, "ok")}${L("Checks", "검사")} <code>${checks}</code> <code>${when}</code></span><i class="sp"></i><span>${L("Tasks", "작업")} ${tasks}</span><span>${L("Requests", "요청")} ${waits}</span>${tokens ? `<span>${tokens}</span>` : ""}</footer>`;

  /* File tree: the same files as on the map, in a list. */
  const TREE = [["bench", 0, "c"], ["bin", 0, "o"], ["cli.mjs", 1], ["src", 0, "o"], ["commands", 1, "o"], ["add.mjs", 2, "M", ["cc"]], ["import.mjs", 2], ["list.mjs", 2], ["report.mjs", 2], ["core", 1, "o"], ["dates.mjs", 2], ["money.mjs", 2], ["io", 1, "o"], ["csv.mjs", 2, "", ["cx", "cc"]], ["store.mjs", 2, "M", ["cx"]], ["report", 1, "o"], ["table.mjs", 2], ["totals.mjs", 2], ["budget.mjs", 1, "A", ["cc"]], ["test", 0, "c"], ["package-lock.json", 0], ["package.json", 0], ["README.md", 0, "M", ["cu"]]];
  const tree = ({ sel, rows = TREE, copies = 1 } = {}) => `<aside class="pane tree"><header class="ph">${L("Files", "파일")}<i class="sp"></i>${ib("filter", 0, 14)}${ib("more", 0, 14)}</header><ul style="flex:1">${rows.map(([n, d, s, who]) => { const dir = s === "o" || s === "c";
    return `<li class="${dir ? "dir" : ""}${sel === n ? " on" : ""}" style="--d:${d}">${dir ? icon(s === "o" ? "down" : "right", 12, 2, "tw") : `<i class="tw"></i>`}${icon(dir ? "folder" : "file", 13, 1.6)}<span>${n}</span>${who ? lgs(who) : ""}${!dir && s ? `<i class="g ${s}">${s}</i>` : ""}</li>`; }).join("")}</ul>${copies ? `<header class="ph">${L("Copies", "사본")}<small>2</small></header><ul>${[["csv-codex", "cx"], ["csv-claude", "cc"]].map(([n, w]) => `<li style="--d:0">${icon("copy", 13, 1.6)}<span>${n}</span>${lg(w)}</li>`).join("")}</ul>` : ""}</aside>`;

  /* Map */
  const wire = (p, r = 5) => p.map(([x, y], i) => {
    if (!i) return `M${x} ${y}`;
    if (i === p.length - 1) return `L${x} ${y}`;
    const [ax, ay] = p[i - 1], [bx, by] = p[i + 1], a = Math.min(r, Math.hypot(x - ax, y - ay) / 2), b = Math.min(r, Math.hypot(bx - x, by - y) / 2);
    const u = [Math.sign(ax - x), Math.sign(ay - y)], v = [Math.sign(bx - x), Math.sign(by - y)];
    return `L${x + u[0] * a} ${y + u[1] * a}Q${x} ${y} ${x + v[0] * b} ${y + v[1] * b}`;
  }).join("");
  const W = 176, C = [20, 240, 460, 680], MW = 874, MH = 550;
  const row = (x) => {
    const say = x.say ? `<p>${x.who ? lgs(x.who) : ""}${x.say}${x.t ? `<time>${x.t}</time>` : ""}</p>` : "";
    return `<div class="r ${x.say ? "act " : ""}${x.cls || ""}"${x.id ? ` data-id="${x.id}"` : ""}><i class="g ${x.g || ""}">${x.g || ""}</i><code>${x.f}</code>${x.k ? cnt(x.k) : x.side || ""}${say}</div>`;
  };
  const node = (x, y, name, rows, { n, cls = "", w = W, hot } = {}) => { if (rows.every((r) => / dim$|^dim$/.test(r.cls || ""))) { cls += " dim"; rows = rows.map((r) => ({ ...r, cls: "" })); } return `<section class="node ${cls}" style="left:${x}px;top:${y}px;width:${w}px">${name ? `<header><code>${name}</code>${n ? `<em class="${hot ? "w" : ""}">${n}</em>` : ""}</header>` : ""}${rows.map(row).join("")}</section>`; };
  const grid = `<svg width="${MW}" height="${MH}" aria-hidden="true"><defs><pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20 .5H.5V20" fill="none" stroke="var(--grid)"/></pattern></defs><rect width="${MW}" height="${MH}" fill="url(#g)"/></svg>`;
  const tip = (x, y, d = 1) => `<path d="M${x - 6 * d} ${y - 3.6}L${x} ${y}L${x - 6 * d} ${y + 3.6}Z" fill="var(--hot)" stroke="none"/>`;
  // Grey lines: which folder uses which. White lines: the calls of the task in question.
  const base = [[[196, 216], [240, 216]], [[416, 216], [648, 216]], [[430, 216], [430, 266], [460, 266]], [[680, 58], [648, 58], [648, 266], [636, 266]], [[636, 70], [648, 70]], [[648, 240], [680, 240]]];
  const lines = ({ quiet, from = base } = {}) => `<svg width="${MW}" height="${MH}" viewBox="0 0 ${MW} ${MH}" aria-hidden="true"><g fill="none" stroke="var(--wire)" stroke-width="1.25"${quiet ? ' opacity=".55"' : ""}>${from.map((p) => `<path d="${wire(p)}"/>`).join("")}</g></svg>`;
  const calls = (on) => `<svg class="over" width="${MW}" height="${MH}" viewBox="0 0 ${MW} ${MH}" aria-hidden="true"><g fill="none" stroke="var(--hot)" stroke-width="1.5">${on.map((p) => { const e = p[p.length - 1], b = p[p.length - 2], d = e[0] >= b[0] ? 1 : -1, z = p.map((v) => [...v]); z[z.length - 1][0] -= 5 * d; return `<path d="${wire(z)}"/>${tip(e[0], e[1], d)}<circle cx="${p[0][0]}" cy="${p[0][1]}" r="2.75" fill="var(--hot)" stroke="none"/>`; }).join("")}</g></svg>`;
  const fn = (x, y, t) => `<span class="fn" style="left:${x}px;top:${y}px">${t}</span>`;
  const LEVEL = [["names", ["Names", "이름"]], ["files", ["Files", "파일"]], ["code", ["Code", "코드"]]];
  const LAYER = [["who", "activity", ["Activity", "활동"]], ["diff", "diff", ["Changes", "변경"]], ["reach", "reach", ["Reach", "영향"]], ["checks", "flask", ["Checks", "검사"]]];
  const tools = ({ level = "files", layers = ["who", "diff"], zoom = 100 } = {}) => `<div class="tools"><div class="seg">${LEVEL.map(([k, t]) => `<span class="${k === level ? "on" : ""}">${l(t)}</span>`).join("")}</div><i class="vr"></i>${LAYER.map(([k, i, t]) => `<span class="tog${layers.includes(k) ? " on" : ""}">${icon(i, 13)}${l(t)}</span>`).join("")}<i class="sp"></i><div class="seg"><span style="padding:0 7px">${icon("min", 12)}</span><span style="padding:0 6px"><code>${zoom}%</code></span><span style="padding:0 7px">${icon("plus", 12)}</span></div>${ib("fit", 0, 14)}</div>`;
  const map = (inner) => `<div class="map">${grid}${inner}</div>`;
  const frame = (x, y, w, h, n) => `<div class="frame" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"><code>${n}</code></div>`;

  const wait = (n) => ({ say: L("Waiting", "대기"), t: min(n), cls: "wait" });
  const SAY = { bench: L("Benchmark", "벤치마크"), edit: L("Editing", "수정"), tests: L("Checks", "검사") };
  // One picture of the project; o changes single files.
  const NODES = (o = {}) => {
    const f = (n, x, id = n) => ({ f: n, id, ...(o.plain ? {} : x), ...o[id], cls: `${(o[id] && "cls" in o[id] ? o[id].cls : !o.plain && x && x.cls) || ""}${o.dim && o.dim.includes(id) ? " dim" : ""}` });
    const root = o.plain || o.after ? {} : { n: L("if allowed", "허용하면 바뀜"), hot: 1 };
    return frame(228, 28, 640, 318, "src") + lines(o)
      + node(C[0], 188, "bin", [f("cli.mjs")])
      + node(C[1], 152, "commands", [f("add.mjs", { g: "M", k: "budget:add.mjs" }), f("import.mjs"), f("list.mjs"), f("report.mjs")])
      + (o.ghost || node(C[2], 60, "", [f("budget.mjs", { g: "A", k: "budget:budget.mjs", who: ["cc"], ...wait(2) })]))
      + node(C[2], 252, "report", [f("table.mjs"), f("totals.mjs")])
      + node(C[3], 44, "core", [f("dates.mjs"), f("money.mjs")])
      + node(C[3], 226, "io", [f("csv.mjs", { who: ["cx", "cc"], ...wait(1) }), f("store.mjs", { g: "M", k: "bench:store.mjs" })])
      + node(C[0], 380, "expense-cli", [f("package-lock.json", { cls: "next" }), f("package.json", { cls: "next" }), f("README.md", { g: "M", k: "readme:README.md", who: ["cu"], say: SAY.edit, t: min(6), cls: "cu" })], root)
      + node(C[1], 380, "test", [{ f: `<span style="color:var(--add);display:inline-block;vertical-align:-2px;margin-left:-19px;margin-right:7px">${icon("check", 12, 2.4)}</span>${o.after ? "53/53" : "52/52"}`, side: `<code style="color:var(--ink3)">${o.checked || (o.after ? "14:33" : "14:24")}</code>`, cls: o.dim ? "dim" : "" }], { n: 8 })
      + node(C[2], 380, "bench", [f("report.mjs", { who: ["cx"], say: SAY.bench, t: min(4), cls: "cx" }, "bench")]);
  };
  const CALLS = { add: [[416, 192], [444, 192], [444, 81], [460, 81]], month: [[636, 81], [664, 81], [664, 308], [680, 308]] };
  // How a conversation calls LEMON, said the same way in both modes.
  const callIt = () => `<h1>${L("Call LEMON from your conversation", "쓰던 대화에서 LEMON을 부르세요")}</h1><ul>${[["cc", "/lemon app"], ["cx", "$lemon app"]].map(([w, c]) => `<li>${lg(w)}<b>${WHO[w].name}</b><code>${c}</code>${ib("copy", 0, 14)}</li>`).join("")}</ul><p>${L("Its plan and requests appear here.", "그 대화의 계획과 요청이 여기에 나타납니다.")}</p>`;
  const nowMap = () => map(NODES() + calls([CALLS.add, CALLS.month]) + fn(444, 128, "budgetLeft()") + fn(664, 172, "readMonth()"));

  /* Requests */
  const btn = (t, c = "", ic, key) => `<span class="btn ${c}">${ic ? icon(ic, 13) : ""}${t}${key ? `<kbd>${key}</kbd>` : ""}</span>`;
  const itabs = (on, n = 2) => `<nav class="tabs"><span class="${on === "ask" ? "on" : ""}">${L("Requests", "요청")}${n ? `<em class="w">${n}</em>` : ""}</span><span class="${on === "props" ? "on" : ""}">${L("Properties", "속성")}</span></nav>`;
  const rq = (who, t, sub, n, on) => `<div class="rq${on ? " on" : ""}">${icon(on ? "down" : "right", 12, 2)}<b>${t}</b><time>${min(n)}</time><p>${lgs(who)}${sub}</p></div>`;
  const dl = (rows) => `<dl class="props">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  const Q1 = L("Install date-fns?", "date-fns를 설치할까요?"), Q2 = L("What day is 03/04/2026?", "03/04/2026은 며칠인가요?");
  const foot = (n = 3) => `<div class="foot">${icon("right", 12, 2)}${L("Finished today", "오늘 끝남")}<em>${n}</em></div>`;
  const installAsk = () => `${itabs("ask")}<div class="rqs">${rq(["cc"], Q1, "Claude Code", 2, 1)}
    <div class="det"><div class="cmd"><s>$</s>npm install date-fns@4</div>
    ${dl([[L("Reason", "이유"), L("“Month boundaries in local time are easier with it.”", "“현지 시간으로 월 경계를 다루기가 더 간단합니다.”")], [L("Connects to", "연결"), "<code>registry.npmjs.org</code>"], [L("Undo", "되돌리기"), L("Files yes, the package stays", "파일은 가능, 패키지는 남음")], [L("Rule", "규칙"), L("None matches", "해당 없음")]])}
    <div class="mini"><p><code>package.json</code>${num(1, 0)}</p>${['   "dependencies": {', '+    "date-fns": "^4.1.0"', "   }"].map(ln).join("")}</div><p style="margin:8px 1px 0;color:var(--ink3)">${L("and <code>package-lock.json</code>", "<code>package-lock.json</code>도 바뀜")}</p></div>
    <div class="acts">${btn(L("Allow once", "이번만 허용"), "go", "", "Alt A")}${btn(L("Always", "항상") + icon("down", 13, 1.75, "dn"))}${btn(L("Deny", "거부"), "", "", "Alt D")}</div></div>${rq(["cx", "cc"], Q2, "Codex, Claude Code", 1)}<i class="sp"></i>${foot()}`;
  const insp = (s) => `<aside class="pane insp">${s}</aside>`;

  /* Time tracks: a clip is a stretch of work, a tick is a recorded event. */
  const DID = { read: L("Read", "읽기"), plan: L("Plan", "계획"), edit: L("Edit", "수정"), tests: L("Checks", "검사"), bench: L("Benchmark", "벤치마크"), merge: L("Merge", "병합"), wait: L("Wait", "대기") };
  const EV = { budget: { cc: [842, 843, 844, 845, 846, 847, 848, 852, 859, 861, 864, 866, 867, 869, 871.4, 872, 873, 874.2] },
    csv: { cx: [832, 833, 834.5, 836, 838, 841, 844, 849, 851, 855, 858, 860, 862, 863], cc: [832, 834, 836, 839, 841, 842, 846, 850, 853, 857, 858, 860, 863, 865, 866, 867.5], both: [868, 869.5, 872, 873] },
    bench: { cx: [848, 849, 850, 852, 853, 855, 858, 861, 862, 864, 867, 869, 871, 873] }, readme: { cu: [864, 865, 866.5, 868, 870, 871.5, 873] } };
  const RUN = {
    budget: { who: ["cc"], h: 36, lanes: [["cc", [[842, 849, "read"], [849, 864, "plan"], [864, 869, "edit"], [869, 0, "wait"]]]] },
    csv: { who: ["cx", "cc"], h: 52, lanes: [["cx", [[832, 838, "read"], [838, 860, "edit"], [860, 863, "tests", "check"]]], ["cc", [[832, 842, "read"], [842, 857, "edit"], [857, 859, "tests", "x"], [859, 866, "edit"], [866, 868, "tests", "check"]]]], join: [[868, 870, "merge"], [870, 0, "wait"]] },
    bench: { who: ["cx"], h: 36, lanes: [["cx", [[848, 855, "read"], [855, 862, "edit"], [862, 865, "tests", "check"], [867, 0, "bench"]]]] },
    readme: { who: ["cu"], h: 36, lanes: [["cu", [[864, 865, "read"], [865, 0, "edit"]]]] },
  };
  const LATER = { ...RUN,
    budget: { ...RUN.budget, lanes: [["cc", [[842, 849, "read"], [849, 864, "plan"], [864, 869, "edit"], [869, 871, "wait"], [871, 874, "edit"], [874, 0, "tests"]]]] },
    csv: { ...RUN.csv, join: [[868, 870, "merge"], [870, 872, "wait"], [872, 873, "tests", "check"]] } };
    function tracks({ run = RUN, now = 871, at, sel = "budget", side = {}, px = 26, order = ["budget", "csv", "bench", "readme"], name = tt, hx: HX = 236, wide = 1440, span = 42 } = {}) {
    const from = now - span, X = (m) => (m - from) * px, end = X(now), cut = at ? X(at) : 1e9;
    let rule = ""; for (let m = Math.ceil(from); X(m) < wide - HX; m++) rule += `<i class="${m % 5 ? "" : "big"}" style="left:${X(m)}px"></i>${m % 5 || Math.abs(X(m) - X(at || now)) < 44 || X(m) + 40 > wide - HX ? "" : `<span style="left:${X(m)}px">${hm(m)}</span>`}`;
    let y = 22;
    const clip = (w, k, [a, b, d, ok], top, h) => (at && a < at && (b || now) > at ? part(w, k, [a, at, d], top, h) + part(w, k, [at, b, d, ok], top, h, 1) : part(w, k, [a, b, d, ok], top, h));
    const part = (w, k, [a, b, d, ok], top, h, rest) => { const x0 = Math.max(X(a), 0), x1 = X(b || now), wd = x1 - x0 - 1.5, late = at && a >= at, ev = (EV[k]?.[w] || []).filter((t) => t >= a && t < (b || now) && t < (at || 1e9) + (late ? 1e9 : 0));
      const lab = `${DID[d]}${ok ? icon(ok, 11, 2.6) : ""}`, room = DID[d].length * (ko ? 11 : 6.2) + (ok ? 14 : 0) + 9;
      return x1 <= 0 ? "" : `<span class="clip ${h < 24 ? "low " : ""}${d === "wait" ? "wait" : w}${d === "edit" || d === "bench" ? " hi" : ""}${late ? " late" : ""}" style="left:${(HX + x0).toFixed(1)}px;top:${top}px;width:${wd.toFixed(1)}px;height:${h}px">${rest ? "" : wd > room ? `<b>${lab}</b>` : ok && wd > 18 ? `<b>${icon(ok, 11, 2.6)}</b>` : ""}${d === "wait" ? "" : ev.map((t) => `<i style="left:${(X(t) - x0 + 2).toFixed(1)}px"></i>`).join("")}</span>`; };
    const body = order.map((k) => { const r = run[k], two = r.lanes.length > 1, s = side[k] || {}, top = y; y += r.h;
      const mine = r.lanes.map(([w, cs], i) => cs.map((c) => clip(w, k, c, two ? 4 + i * 23 : 5, two ? 21 : 26)).join("")).join("") + (r.join || []).map((c) => clip("both", k, c, 4, 44)).join("");
      return `<div class="track${sel === k ? " on" : ""}" style="top:${top}px;height:${r.h}px"><div class="h">${lgs(r.who)}<span>${name(k)}</span><time class="${s.w ? "w" : ""}">${s.t || ""}</time></div>${mine}</div>`; }).join("");
    const p = HX + X(at || now);
    return `<div class="tracks"><div class="ahead" style="left:${HX + end}px"></div><div class="rule0"></div><div class="rule">${rule}</div>${body}<div class="headline" style="left:${p}px"><span>${hm(at || now)}</span></div></div>`;
  }
  const time = (o = {}) => `<section class="time"><div class="bar"><nav class="tabs"><span class="on">${L("Timeline", "타임라인")}</span><span>${L("Events", "이벤트")}</span></nav><div class="trans">${ib("back", 0, 13)}${ib(o.at ? "play" : "pause", 0, 13)}${ib("next", 0, 13)}<span class="clock">${o.at ? hm(o.at) : "14:31"}</span><span class="live">${o.at ? L("Past", "지난 시각") : `<i></i>${L("Live", "실시간")}`}</span></div><div class="slide">${icon("min", 12)}<i></i>${icon("plus", 12)}</div></div>${tracks(o)}</section>`;
  const nowSide = { budget: { t: min(2), w: 1 }, csv: { t: min(1), w: 1 }, bench: { t: min(4) }, readme: { t: min(6) } };

  const shell = (left, mid, right, bottom, o = {}) => title(o) + `<div class="work">${left}<section class="pane">${mid}</section>${right}</div>` + bottom + status(o.st);
  const V = {
    ask: () => shell(tree({ sel: "budget.mjs" }), tabs("map") + tools() + nowMap(), insp(installAsk()), time({ side: nowSide })),
  };
  const X = { mode, corner, L, l, ko, esc, icon, lg, lgs, min, hm, num, tally, cnt, tt, hl, ln, title, tabs, status, tree, TREE, wire, W, C, MW, MH, row, node, grid, tip, base, lines, calls, fn, tools, map, frame, wait, SAY, NODES, CALLS, nowMap, btn, itabs, rq, dl, insp, installAsk, callIt, foot, Q1, Q2, tracks, time, RUN, LATER, EV, DID, nowSide, shell, ib, mark, SETS };
  Object.assign(V, window.MORE(X));
  const setup = q.get("mode") === "setup", R = setup ? window.SETUP(X) : mode === "lite" ? window.LITE(X) : V;
  if (!setup) Object.assign(R, window.EXTRA(X, R));
  const app = document.querySelector(".app");
  app.dataset.view = q.has("narrow") ? "small" : view;
  app.classList.add(mode);
  if (setup) app.classList.add("setup");
  app.innerHTML = (R[view] || R.ask || R.mode)();
})();
