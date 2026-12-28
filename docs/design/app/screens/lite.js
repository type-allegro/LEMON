// Lite: the way to the finished work as one map, and the request an agent is waiting with. Nothing else is on the screen.
// See-through grey is still to do, solid is done, a block in progress fills from the left, yellow waits for the person.
window.LITE = (X) => {
  const { L, l, ko, icon, lg, lgs, min, hm, num, cnt, wire, btn, dl, mark, corner, Q1, Q2 } = X;
  const q = new URLSearchParams(location.search), T = +(q.get("t") ?? 1);
  const code = (s) => "<code>" + s + "</code>";
  const W = 180, X0 = 60, TRUNK = 40, SMALL = 40, LIVE = 80, GOAL = 100;

  /* The plan. w is the size of a step as the agent estimated it; the percentage is nothing but these sizes added up. */
  const ROWS = { a: ["Monthly limits", "월 예산 한도"], d: ["Usage guide", "사용 설명"], b: ["CSV import", "CSV 가져오기"], c: ["Report speed", "보고서 속도"] };
  const S = {
    a1: { at: [0, 180], w: 3, t: ["Work out what is left", "남은 금액 계산"] },
    a2: { at: [1, 180], w: 2, t: ["Warn over the limit", "한도를 넘으면 알림"], from: ["a1"] },
    ax: { at: [1, 280], w: 2, t: ["Months in local time", "현지 시간으로 달 나누기"], from: ["a1"], why: ["Added: month end was wrong", "월말 지출이 다음 달로 잡혀 추가"] },
    a3: { at: [2, 180], w: 3, t: ["Command to set a limit", "한도 정하는 명령"], from: ["a2", "ax"] },
    a4: { at: [3, 180], w: 2, t: ["Test the limits", "예산 검사"], from: ["a3"] },
    d1: { at: [0, 380], w: 2, t: ["Shorten the examples", "예제 줄이기"] },
    d2: { at: [3, 380], w: 1, t: ["Describe the limits", "예산 명령 설명"], from: ["d1"], under: "a3" },
    b1: { at: [0, 480], w: 2, t: ["Read the dates", "날짜 순서 읽기"] },
    b2: { at: [0, 560], w: 2, t: ["Read the dates", "날짜 순서 읽기"] },
    b3: { at: [1, 520], w: 1, t: ["Pick one of the two", "둘 중 하나 고르기"], from: ["b1", "b2"] },
    b4: { at: [2, 520], w: 2, t: ["Merge and test", "합치고 검사"], from: ["b3"] },
    c1: { at: [0, 660], w: 2, t: ["Find the slow part", "느린 곳 찾기"] },
    c2: { at: [1, 660], w: 3, t: ["Read months once", "달마다 한 번만 읽기"], from: ["c1"] },
    c3: { at: [2, 660], w: 2, t: ["Time five years", "5년 치로 속도 재기"], from: ["c2"] },
    c4: { at: [3, 660], w: 3, t: ["Store monthly sums", "월별 합계 저장"], from: ["c3"] },
    cx: { at: [3, 660], w: 3, t: ["Print the table at once", "표를 한 번에 출력"], from: ["c3"], why: ["Added: printing is slow now", "이제 출력이 느려서 추가"] },
    cy: { at: [4, 660], w: 2, t: ["Time it again", "다시 재기"], from: ["cx"] },
  };
  const UP = { d: 60, b: 40, c: 20 };
  const FIRST = ["a1", "a2", "a3", "a4", "d1", "d2", "b1", "b2", "b3", "b4", "c1", "c2", "c3", "c4"];
  const TWIN = { b1: "cx", b2: "cc" };
  const done = 1, go = (p, who, n, now, o) => ({ p, who, n, now, ...o });
  const wait = (who, n, now) => ({ p: 0.3, who, n, now, wait: 1 });
  // One project at six moments. Pro shows the same project at 14:31 and 14:35.
  const M = {
    830: { ids: FIRST, st: {} },
    850: { ids: FIRST, move: { b1: -10, b2: 10, c: 20 }, st: { a1: go(0.15, ["cc"], 8, ["Reading past spending", "지난달 지출 읽는 중"]), b1: go(0.7, ["cx"], 18, ["Trying day first", "일을 먼저 읽게 고치는 중"]), b2: go(0.5, ["cc"], 18, ["Trying month first", "월을 먼저 읽게 고치는 중"]), c1: go(0.4, ["cx"], 2, ["Following the report", "보고서가 여는 파일 확인 중"]) } },
    867: { ids: FIRST, st: { a1: done, a2: go(0.6, ["cc"], 3, ["Building the warning", "초과 금액 표시 구현 중"]), b1: done, b2: go(0.9, ["cc"], 35, ["Running 53 checks", "검사 53개 돌리는 중"]), c1: done, c2: done, c3: go(0.15, ["cx"], 1, ["Comparing both ways", "예전 방식과 비교 중"]), d1: go(0.35, ["cu"], 2, ["One command each", "명령 하나씩만 남기는 중"]) } },
    871: { ids: [...FIRST, "ax"], fresh: ["ax"], st: { a1: done, a2: done, ax: wait(["cc"], 2, ["Asks to install a package", "패키지 설치 요청"]), b1: done, b2: done, b3: wait(["cx", "cc"], 1, ["Asks what day it is", "날짜 확인 요청"]), c1: done, c2: done, c3: go(0.6, ["cx"], 4, ["Comparing both ways", "예전 방식과 비교 중"]), d1: go(0.65, ["cu"], 6, ["One command each", "명령 하나씩만 남기는 중"]) } },
    873: { ids: [...FIRST, "ax"], st: { a1: done, a2: done, ax: go(0.6, ["cc"], 1, ["Building month limits", "달 경계 계산 구현 중"]), b1: done, b2: done, b3: done, b4: wait(["cx"], 0, ["Asks to apply to main", "main 적용 요청"]), c1: done, c2: done, c3: go(0.75, ["cx"], 6, ["Comparing both ways", "예전 방식과 비교 중"]), d1: go(0.8, ["cu"], 8, ["One command each", "명령 하나씩만 남기는 중"]) } },
    878: { ids: [...FIRST.filter((k) => k !== "c4"), "ax", "cx", "cy"], fresh: ["cx"], gone: "c4", was: 4, st: { a1: done, a2: done, ax: done, a3: go(0.65, ["cc"], 4, ["Refusing negatives", "음수 금액 막기 구현 중"]), b1: done, b2: done, b3: done, b4: done, c1: done, c2: done, c3: done, cx: go(0.2, ["cx"], 1, ["Joining the rows", "줄 모아 쓰기 구현 중"]), d1: done } },
    904: { ids: [...FIRST.filter((k) => k !== "c4"), "ax", "cx", "cy"], all: 1, st: {} },
  };
  const share = (m, k) => { const s = m.all ? 1 : m.st[k]; return !s ? 0 : s === 1 ? 1 : s.p; };
  const pct = (m, ids = m.ids) => Math.round(ids.reduce((s, k) => s + S[k].w * share(m, k), 0) / ids.reduce((s, k) => s + S[k].w, 0) * 100);

  /* Drawing */
  const kind = (m, k) => { const s = m.all ? 1 : m.st[k]; return !s ? "todo" : s === 1 ? "done" : s.wait ? "wait" : "doing"; };
  const tall = (m, k) => (["doing", "wait"].includes(kind(m, k)) ? LIVE : SMALL);
  // A name that does not fit in one line takes two, a little closer to each other.
  const long = (t) => [...t].reduce((w, c) => w + (c > "\u1100" ? 12.4 : 6.6), 0) > 154;
  const body = (t, s, extra = "") => "<b>" + t + "</b>" + (s && s !== 1 ? "<p>" + l(s.now) + "</p>" + extra + '<p class="who">' + lgs(s.who) + (s.wait ? L("Waiting", "대기") : s.who.length > 1 ? "" : WHO[s.who[0]].name) + "<time>" + (s.off ? L("Stopped", "멈춤") : s.n ? min(s.n) : L("now", "방금")) + "</time></p>" : "");
  const blk = (x, y, w, h, cls, inner, p) => '<section class="step ' + cls + '" style="left:' + x + "px;top:" + (y - h / 2) + "px;width:" + w + "px;height:" + h + "px" + (p ? ";--p:" + p * 100 + "%" : "") + '">' + inner + "</section>";
  const svg = (w, h, s) => '<svg class="roads" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '" aria-hidden="true">' + s + "</svg>";
  const paint = (list) => ["", "walked"].map((c) => '<g class="' + (c || "ahead") + '">' + list.filter((e) => !!e.on === !!c).map((e) => '<path d="' + wire(e.p, 8) + '"/>').join("") + "</g>").join("");

  // The map of one moment. gap is the length of the lines between two blocks: it shrinks when the request slides in.
  function plan(m, { gap = 120, now, hide, over = "", name = L("Version 0.4", "0.4 버전") } = {}) {
    const cx = (c) => X0 + c * (W + gap), last = Math.max(...m.ids.map((k) => S[k].at[0])), gx = cx(last + 1), gy = m.ids.includes("ax") ? 420 : 400, join = gx - 20, all = m.all;
    const only = q.get("only"); if (only) m = { ...m, ids: m.ids.filter((k) => only.includes(k[0])) };
    const on = (k) => kind(m, k) !== "todo", E = [], Y = (k) => S[k].at[1] - (m.ids.includes("ax") ? 0 : UP[k[0]] || 0) + ((m.move || {})[k] || (m.move || {})[k[0]] || 0);
    for (const k of m.ids) {
      const [c] = S[k].at, y = Y(k), x = cx(c), pre = (S[k].from || []).filter((f) => m.ids.includes(f));
      if (!pre.length) E.push({ p: [[TRUNK, 96], [TRUNK, y], [x, y]], on: on(k) });
      for (const f of pre) { const [fc] = S[f].at, fy = Y(f), fx = cx(fc) + W, mid = fy === y ? 0 : k === "ax" ? fx + 20 : x - 20; E.push({ p: mid ? [[fx, fy], [mid, fy], [mid, y], [x, y]] : [[fx, fy], [x, y]], on: on(k) }); }
      if (S[k].under && m.ids.includes(S[k].under)) { const [uc] = S[S[k].under].at, uy = Y(S[k].under) + tall(m, S[k].under) / 2, ux = cx(uc) + W / 2; E.push({ p: [[ux, uy], [ux, y], [x, y]], on: on(k) }); }
      if (!m.ids.some((n) => (S[n].from || []).includes(k))) E.push({ p: y === gy ? [[x + W, y], [gx, gy]] : [[x + W, y], [join, y], [join, gy], [gx, gy]], on: all });
    }
    const blocks = m.ids.filter((k) => k !== hide).map((k) => { const [c] = S[k].at, y = Y(k), s = m.all ? 1 : m.st[k], d = kind(m, k), h = tall(m, k);
      const tag = (m.fresh || []).includes(k) ? '<p class="why2" style="left:' + cx(c) + "px;top:" + (y - h / 2 - 22) + 'px">' + icon("plus", 12, 2.2) + l(S[k].why) + "</p>" : "";
      return tag + blk(cx(c), y, W, h, d + (s && s.off ? " off" : "") + (long(l(S[k].t)) ? " lines" : "") + ((m.fresh || []).includes(k) ? " fresh" : "") + (m.st[k] && m.st[k].wait && now && now !== k ? " later" : ""), body(l(S[k].t), s) + (d === "done" ? (TWIN[k] ? '<span class="by">' + lg(TWIN[k]) + "</span>" : "") + icon("check", 14, 2.2) : ""), s && s.p); }).join("");
    const names = Object.entries(ROWS).filter(([r]) => m.ids.some((k) => k[0] === r)).map(([r, t]) => { const mine = m.ids.filter((k) => k[0] === r), k = mine.find((n) => S[n].at[0] === 0); return '<h2 style="left:' + X0 + "px;top:" + (Y(k) - tall(m, k) / 2 - 24) + 'px">' + l(t) + (pct(m, mine) === 100 ? icon("check", 13, 2.2) : pct(m, mine) ? "<em>" + pct(m, mine) + "%</em>" : "") + "</h2>"; }).join("").replace(/(<h2 style="[^"]*)">([^<]*)/g, (_, s, t) => s + ";max-width:" + (W + gap - 12) + 'px"><span>' + t + "</span>");
    const gone = m.gone ? blk(cx(S[m.gone].at[0]), 760, W, SMALL, "gone", "<b>" + l(S[m.gone].t) + "</b>") + '<p class="why2 off" style="left:' + cx(S[m.gone].at[0]) + 'px;top:784px">' + L("Dropped, reading is fast now", "읽기가 빨라져 뺌") + "</p>" : "";
    const goal = blk(gx, gy, GOAL, 60, "goal " + (all ? "done" : "todo"), "<b>" + L("0.4 ready", "0.4 완성") + "</b>");
    return svg(1440, 862, paint(E)) + names + blocks + gone + (only ? "" : goal) + over + head(name, m);
  }
  // A block opened in place: the parts of this step, and the way to its code.
  const opened = (k, x, y, parts, s) => '<section class="step doing open" style="left:' + x + "px;top:" + (y - LIVE / 2) + 'px;width:264px"><b>' + l(S[k].t) + "</b><ul>" + parts.map(([t, st]) => '<li class="' + (st || "") + '">' + (st === "ok" ? icon("check", 13, 2.2) : "<i></i>") + "<span>" + l(t) + "</span>" + (st === "now" ? "<em>" + L("building", "구현 중") + "</em>" : "") + "</li>").join("") + '</ul><p class="who">' + lgs(s.who) + s.who.map((w) => WHO[w].name).join(", ") + "<time>" + min(s.n) + '</time></p><p class="topro">' + L("See the code in Pro", "Pro에서 코드 보기") + icon("right", 13, 2) + "</p></section>";

  /* A large plan: one block for a feature, filled as far as its steps are done. */
  const BIG = {
    items: [0, 1, 1, ["Add products", "상품 등록"]], list: [1, 1, 1, ["Product list", "상품 목록"], "items"], find: [2, 1, 0, ["Search", "검색"], "list"], picks: [3, 1, 0, ["For you", "추천"], "find"],
    item: [1, 2, 1, ["Product page", "상품 상세"], "items"], review: [2, 2, 0, ["Reviews", "리뷰"], "item"],
    cart: [2, 3, 1, ["Cart", "장바구니"], "item"], order: [3, 3, 1, ["Checkout", "주문서"], "cart"], card: [4, 3, 1, ["Card", "카드 결제"], "order"], refund: [5, 3, 0.45, ["Refunds", "환불"], "card", "cc"],
    wallet: [4, 4, 0, ["Wallets", "간편 결제"], "order"], payout: [5, 4, 0, ["Payouts", "정산"], "wallet"],
    ship: [4, 5, 0.6, ["Tracking", "배송 조회"], "order", "cx"], notice: [5, 5, 0, ["Notices", "주문 알림"], "ship"],
    desk: [4, 6, 0, ["Order desk", "주문 처리"], "order"], stats: [5, 6, 0, ["Statistics", "매출 통계"], "desk"],
    join: [0, 0, 1, ["Sign-up", "가입"]], login: [1, 0, 0.85, ["Sign-in", "로그인"], "join", "cu"], addr: [2, 0, 0, ["Addresses", "주소록"], "login"], grade: [3, 0, 0, ["Points", "포인트"], "addr"],
  };
  const big = () => { const w = 160, g = 48, h = 44, x = (c) => X0 + c * (w + g), y = (r) => 180 + r * 88, gx = x(6), gy = y(3), E = [], ids = Object.keys(BIG), n = Math.round(ids.reduce((s, k) => s + BIG[k][2], 0) / ids.length * 100);
    for (const k of ids) { const [c, r, p, , f] = BIG[k];
      if (!f) E.push({ p: [[TRUNK, 96], [TRUNK, y(r)], [x(c), y(r)]], on: p > 0 }); else { const [fc, fr] = BIG[f], a = x(fc) + w; E.push({ p: fr === r ? [[a, y(r)], [x(c), y(r)]] : [[a, y(fr)], [a + g / 2, y(fr)], [a + g / 2, y(r)], [x(c), y(r)]], on: p > 0 }); }
      if (!ids.some((i) => BIG[i][4] === k)) E.push({ p: y(r) === gy ? [[x(c) + w, gy], [gx, gy]] : [[x(c) + w, y(r)], [gx - 24, y(r)], [gx - 24, gy], [gx, gy]] }); }
    return svg(1440, 862, paint(E)) + ids.map((k) => { const [c, r, p, t, , who] = BIG[k]; return blk(x(c), y(r), w, h, "feat " + (p === 1 ? "done" : p ? "doing" : "todo"), "<b>" + l(t) + "</b>" + (p === 1 ? icon("check", 14, 2.2) : p ? '<span class="at">' + lg(who) + Math.round(p * 100) + "%</span>" : ""), p); }).join("")
      + blk(gx, gy, 92, 60, "goal todo", "<b>" + L("1.0 ready", "1.0 완성") + "</b>") + head(L("Version 1.0", "1.0 버전"), {}, n); };

  /* No plan: only the way so far, and no percentage. */
  const free = (st = go(0.5, ["cc"], 5, ["Finding the total line", "합계 줄 찾기 구현 중"])) => { const x = (c) => X0 + c * (st.wait ? 220 : 300);
    return svg(1440, 862, paint([{ p: [[TRUNK, 96], [TRUNK, 180], [x(0), 180]], on: 1 }, { p: [[x(0) + W, 180], [x(1), 180]], on: 1 }, { p: [[x(1) + W, 180], [x(2), 180]], on: 1 }]))
      + blk(x(0), 180, W, SMALL, "done", "<b>" + L("Open the photo", "사진 열기") + "</b>" + icon("check", 14, 2.2)) + blk(x(1), 180, W, SMALL, "done", "<b>" + L("Read the text", "글자 읽기") + "</b>" + icon("check", 14, 2.2)) + blk(x(2), 180, W, LIVE, st.wait ? "wait" : "doing", body(L("Find the amount", "금액 찾기"), st), st.p)
      + '<header class="far"><h1>' + L("Read receipts", "영수증 읽기") + "</h1><p><strong class=\"no\">" + L("No plan", "계획 없음") + "</strong></p></header>"; };
  // Nothing starts here: a conversation calls LEMON, and the folder of that conversation is the project.
  const empty = () => svg(1440, 862, paint([{ p: [[TRUNK, 0], [TRUNK, 122], [X0, 122]], on: 1 }])) + '<section class="step first" style="left:' + X0 + 'px;top:100px">' + X.callIt() + "</section>";
  const narrow = () => { const m = M[871], rows = [["a", 1, "ax"], ["d", 0, "d1"], ["b", 2, "b3"], ["c", 0, "c3"]];
    return '<main class="plan tiny">' + head(L("Version 0.4", "0.4 버전"), m) + "<ul>" + rows.map(([r, w, k]) => { const n = pct(m, m.ids.filter((i) => i[0] === r)); return '<li class="step ' + (w ? "wait" + (w === 2 ? " later" : "") : "doing") + '" style="--p:' + n + '%"><b>' + l(ROWS[r]) + "</b><span>" + lgs(m.st[k].who) + (w ? L("Waiting", "대기") : l(S[k].t)) + "</span><em>" + n + "%</em></li>"; }).join("") + "</ul></main>"; };
  const head = (name, m, n = pct(m)) => '<header class="far"><h1>' + name + '</h1><p><strong>' + n + "<i>%</i></strong>" + (m.all ? L("done", "완성") : L("estimate", "추정")) + '</p><div class="bar2"><i style="width:' + n + '%"></i></div>' + (m.was ? '<p class="fell">' + icon("branch", 12, 2) + L("Was " + (n + m.was) + "%, the plan grew", "계획이 늘어 " + (n + m.was) + "%에서 내려감") + "</p>" : "") + "</header>";
  const top = (name = "expense-cli") => '<header class="title"><div class="l">' + mark + (name ? '<span class="pull">' + name + icon("down", 13) + "</span>" : '<b class="lock">LEMON</b>') + "</div><span></span><div class=\"r\">" + corner() + "</div></header>";
  const page = (map, side = "", name) => top(name) + '<div class="work"><main class="plan">' + map + '<span class="fit">' + icon("fit", 15) + "</span></main>" + (side ? '<aside class="side" style="transform:translateX(' + ((1 - T) * 360).toFixed(1) + 'px)">' + side + "</aside>" : "") + "</div>";
  const GAP = 120 - 80 * T;

  /* The request */
  const dn = icon("down", 13, 1.75, "dn");
  const ask = (who, t, n, h, inner, acts) => '<section class="quest"><p class="from">' + lgs(who) + "<span>" + t + '</span><time class="w">' + n + "</time></p><h1>" + h + "</h1>" + inner + '<div class="acts">' + acts + "</div></section>";
  const next = (who, t, n, h) => '<div class="nx"><b>' + h + '</b><time class="w">' + min(n) + "</time><p>" + lgs(who) + t + "</p></div>";
  const name = (k) => l(S[k].t);
  const install = () => ask(["cc"], name("ax"), min(2), Q1, '<div class="cmd"><s>$</s>npm install date-fns@4</div><p class="why">' + L("“Month boundaries in local time are easier with it.”", "“현지 시간으로 월 경계를 다루기가 더 간단합니다.”") + "</p>"
    + dl([[L("Connects to", "연결"), code("registry.npmjs.org")], [L("Changes", "바뀜"), code("package.json") + "<br>" + code("package-lock.json")], [L("Undo", "되돌리기"), L("Files yes, the package stays", "파일은 가능, 패키지는 남음")]]), btn(L("Allow once", "이번만 허용"), "go") + btn(L("Always", "항상") + dn) + btn(L("Deny", "거부")));
  const choice = (w, d, why) => "<li>" + lg(w) + "<strong>" + d + "</strong><p>" + why + "</p>" + btn(L("Choose", "선택"), "go") + "</li>";
  const which = () => ask(["cx", "cc"], name("b3"), min(1), Q2, '<ul class="two">' + choice("cx", L("3 April", "4월 3일"), L("Day first, as in the bank’s sample file", "은행 예시 파일처럼 일을 먼저")) + choice("cc", L("4 March", "3월 4일"), L("Month first, as before", "예전 방식대로 월을 먼저")) + '</ul><div class="say">' + L("Or answer in your own words", "다른 답을 직접 쓰기") + icon("send", 14) + "</div>", "");
  const start = () => ask(["cc"], L("Plan for 0.4", "0.4 버전 계획"), L("now", "방금"), L("Start with this plan?", "이 계획대로 시작할까요?"),
    dl([[L("Size", "크기"), L("4 features, 14 steps", "기능 4개, 단계 14개")], [L("Agents", "에이전트"), '<span class="team">' + ["cc", "cx", "cu"].map((w) => "<span>" + lg(w) + WHO[w].name + "</span>").join("") + "</span>"], [L("Kept", "지킬 결정"), L("Amounts are whole cents", "금액은 센트 단위 정수") + "<br>" + L("Column order of " + code("expense list"), code("expense list") + "의 열 순서")]]), btn(L("Start", "시작"), "go") + btn(L("Ask for changes", "고쳐 달라고 하기")));
  const file = (f, k, why) => "<li>" + code(f) + cnt(k) + "<small>" + why + "</small></li>";
  const apply = () => ask(["cx"], name("b4"), L("now", "방금"), L("Apply to main?", "main에 적용할까요?"), '<ul class="files">' + file("csv.mjs", "csv:csv.mjs", L("Reads the day first", "일을 먼저 읽음")) + file("dates.mjs", "csv:dates.mjs", L("Date order in one place", "날짜 순서를 한곳에서 정함")) + file("csv.test.mjs", "csv:csv.test.mjs", L("New check", "새 검사")) + '</ul><ul class="oks">' + [L("53 checks passed", "검사 53개 통과"), L("main has not changed since", "그사이 main이 바뀌지 않음"), L("No file shared with another task", "다른 작업과 겹치는 파일 없음")].map((t) => "<li>" + icon("check", 14, 2.2, "ok") + t + "</li>").join("") + "</ul>", btn(L("Apply 3 files", "파일 3개 적용"), "go") + btn(L("Later", "나중에")));

  const nextDate = () => next(["cx", "cc"], name("b3"), 1, Q2), nextInstall = () => next(["cc"], name("ax"), 2, Q1);
  X.lite = { page, plan, M, GAP, ask, next, name, wait, go, done, free, S, ROWS };
  return {
    run: () => page(plan(M[867])),
    ask: () => page(plan(M[871], { gap: GAP, now: "ax" }), install() + nextDate()),
    pick: () => page(plan(M[871], { gap: GAP, now: "b3" }), which() + nextInstall()),
    plan: () => page(plan(M[830], { gap: GAP }), start()),
    apply: () => page(plan(M[873], { gap: GAP, now: "b4" }), apply()),
    grow: () => page(plan(M[878], { gap: 64 })),
    open: () => page(plan(M[867], { hide: "a2", over: opened("a2", X0 + W + 120, 180, [[["Check what is left", "남은 금액 확인"], "ok"], [["Show the overspend", "초과 금액 표시"], "now"], [["Stay silent without a limit", "한도가 없으면 지나가기"], ""]], M[867].st.a2) })),
    far: () => page(big(), "", "shop-web"),
    free: () => page(free()),
    start: () => page(empty(), "", null),
    done: () => page(plan(M[904], { gap: 64 })),
    small: () => top() + '<div class="work">' + narrow() + '<aside class="side">' + install() + nextDate() + "</aside></div>",
    at: () => page(plan(M[+q.get("m")], { gap: +q.get("m") >= 878 ? 64 : 120 })),
  };
};
