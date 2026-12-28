// The first start: a small window of its own that asks two things, one at a time, and then opens LEMON.
// It does not ask for a project: the folder of the conversation that calls LEMON is the project.
// The window takes on the look of the mode that is chosen. Lite: a light plan map, steps as blocks on a line, a sheet of paper.
// Pro: a dark workbench, steps as a list in a docked pane, tables with every detail. Heading, cards and buttons keep their place, so a second click undoes the first.
// ?mode=setup&view=mode|agents &pick=lite|pro &theme=light|dark (only when brightness was chosen by hand) &state=mixed|files
window.SETUP = (X) => {
  const { L, icon, lg, btn, mark } = X;
  const q = new URLSearchParams(location.search), pick = q.get("pick") === "pro" ? "pro" : "lite", pro_ = pick === "pro", hand = q.get("theme"), dark = hand ? hand === "dark" : pro_, state = q.get("state");
  const code = (s) => "<code>" + s + "</code>";
  const STEPS = [[L("Mode", "모드"), word(pick, "bar")], [L("Agents", "에이전트"), state === "mixed" ? "1" : L("3", "3개")], [L("Open LEMON", "LEMON 열기"), ""]];

  /* The way through: blocks on a line for Lite, rows of a list for Pro. The same three, so one can slide into the other. */
  const G = pro_ ? { x: 8, y: 41, w: 216, h: 32, step: 34 } : { x: 40, y: 36, w: 180, h: 44, step: 74 };
  const way = (now) => {
    const y = (i) => G.y + i * G.step, c = G.x + 28;
    const roads = pro_ ? '<div class="s-dock"><header>' + L("First setup", "처음 설정") + "</header></div>" : '<svg class="roads" width="1120" height="661" viewBox="0 0 1120 661" aria-hidden="true">' + [0, 1].map((i) => '<path class="' + (i < now ? "walked" : "ahead") + '" d="M' + c + " " + (y(i) + G.h) + "V" + y(i + 1) + '"/>').join("") + '<path class="walked" d="M' + (G.x + G.w) + " " + (y(now) + G.h / 2) + 'H264"/></svg>';
    return roads + STEPS.map(([t, a], i) => '<section class="step ' + (i < now ? "done" : i === now ? "doing" : "todo") + '" style="left:' + G.x + "px;top:" + y(i) + "px;width:" + G.w + "px;height:" + G.h + 'px"><b>' + t + "</b>" + (i < now ? "<em>" + a + "</em>" + icon("check", 14, 2.2) : "") + "</section>").join("");
  };
  const win = '<div class="win"><i>' + icon("min", 13, 1.5) + "</i><i>" + icon("x", 14, 1.5) + "</i></div>";
  const page = (now, h, inner, left, right, tools = "") => {
    document.querySelector(".app").classList.add("look-" + pick);
    return '<header class="title"><div class="l">' + mark + '<b class="lock">LEMON' + word(pick, "bar") + '</b></div><div class="r">' + win + '</div></header><main class="plan">' + way(now) + '<section class="s-box"><div class="s-h"><h1>' + h + "</h1>" + tools + "</div>" + inner + '<footer><div>' + left + "</div><div>" + right + "</div></footer></section></main>";
  };

  /* Lite and Pro as they are, small: the same window, the same moment. */
  const m = (x, y, w, h, cls, inner = "") => '<div class="' + cls + '" style="left:' + x + "px;top:" + y + "px;width:" + w + "px;height:" + h + 'px">' + inner + "</div>";
  const bar = (on) => m(0, 0, 640, 28, "m-bar", mark + "<b>expense-cli</b><span><i" + (on ? "" : ' class="on"') + ">" + word("lite", "mini") + "</i><i" + (on ? ' class="on"' : "") + ">" + word("pro", "mini") + "</i></span>");
  const roads = (d, w = "") => '<svg width="640" height="480" viewBox="0 0 640 480" aria-hidden="true"><g class="ahead">' + d.map((p) => '<path d="' + p + '"/>').join("") + '</g><g class="walked">' + [].concat(w || []).map((p) => '<path d="' + p + '"/>').join("") + "</g></svg>";
  const ask = (x, h) => m(x, 28, 640 - x, h, "m-ask", "<p>" + lg("cc") + "Claude Code</p><b>" + L("Install date-fns?", "date-fns를 설치할까요?") + "</b><code>npm install date-fns@4</code><div><u>" + L("Allow once", "이번만 허용") + "</u><s>" + L("Deny", "거부") + "</s></div>");
  const st = (x, y, w, t, cls, who = "") => m(x, y, w, who ? 46 : 28, "m-st " + cls, "<b>" + t + "</b>" + (cls === "done" ? icon("check", 12, 2.4) : who ? "<p>" + lg(who) + (cls === "wait" ? L("Waiting", "대기") : WHO[who].name) + "</p>" : ""));
  const lite = () => '<div class="mwin">' + m(0, 28, 640, 452, "m-map")
    + roads(["M288 150H312", "M288 219H300V150H312", "M288 316H312", "M288 410H312", "M424 150H452", "M424 316H452", "M424 410H452"], ["M22 88V410H36", "M22 150H36", "M22 316H36", "M148 150H164", "M156 150V219H164", "M148 316H164", "M148 410H164"])
    + m(22, 44, 120, 30, "m-pc", "54<i>%</i>") + m(22, 84, 118, 4, "m-pb", "<i></i>")
    + st(36, 136, 112, L("Money left", "남은 금액"), "done") + st(164, 136, 124, L("Warn over limit", "한도 알림"), "done") + st(164, 196, 124, L("Local months", "달 나누기"), "wait", "cc") + st(312, 136, 112, L("Set a limit", "한도 정하기"), "todo")
    + st(36, 302, 112, L("Read dates", "날짜 읽기"), "done") + st(164, 293, 124, L("Pick one", "하나 고르기"), "doing", "cx") + st(312, 302, 112, L("Merge", "합치기"), "todo")
    + st(36, 396, 112, L("Slow part", "느린 곳 찾기"), "done") + st(164, 387, 124, L("Time it", "속도 재기"), "doing", "cx") + st(312, 396, 112, L("Store sums", "합계 저장"), "todo")
    + ask(452, 452) + bar(0) + "</div>";
  const tree = [["src", 0], ["commands", 1], ["add.mjs", 2, "M"], ["import.mjs", 2], ["list.mjs", 2], ["core", 1], ["dates.mjs", 2], ["io", 1], ["csv.mjs", 2, "", "cx"], ["store.mjs", 2, "M"], ["budget.mjs", 1, "A", "cc"], ["test", 0], ["README.md", 0, "M"]];
  const nd = (x, y, w, name, rows) => m(x, y, w, (name ? 17 : 0) + rows.reduce((s, r) => s + (r[2] ? 34 : 17), 0) + 2, "m-nd", (name ? "<header>" + name + "</header>" : "") + rows.map(([f, n, who]) => "<p" + (who ? ' class="w"' : "") + ">" + f + (n ? "<em" + (n[0] === "−" ? ' class="d"' : "") + ">" + n + "</em>" : "") + (who ? "<span>" + lg(who) + L("Waiting", "대기") + "</span>" : "") + "</p>").join(""));
  const clip = (x, w, y, c, t = "") => m(x, y, w, 17, "m-cl " + c, t);
  const pro = () => '<div class="mwin">' + m(0, 28, 124, 326, "m-tree", tree.map(([n, d, g, who]) => '<p style="padding-left:' + (8 + d * 9) + 'px"' + (n.includes(".") ? "" : ' class="d"') + ">" + n + (who ? lg(who) : "") + (g ? '<i class="' + g + '">' + g + "</i>" : "") + "</p>").join(""))
    + m(125, 28, 326, 326, "m-map") + roads(["M232 122H340V76H350", "M340 122V244H350"], ["M232 99H244V72H254", "M332 72H340V210H350"])
    + nd(138, 72, 94, "commands", [["add.mjs", "+5"], ["import.mjs"], ["list.mjs"], ["report.mjs"]]) + nd(254, 54, 78, "", [["budget.mjs", "", "cc"]]) + nd(350, 50, 90, "core", [["dates.mjs"], ["money.mjs"]]) + nd(350, 184, 90, "io", [["csv.mjs", "", "cx"], ["store.mjs", "+9"]]) + nd(138, 268, 94, "test", [["52/52"]]) + nd(254, 268, 78, "", [["README", "−9"]])
    + ask(452, 326) + m(0, 355, 640, 125, "m-time", '<header><b>' + L("Timeline", "타임라인") + "</b><span>14:15</span><span>14:20</span><span>14:25</span></header>")
    + [[L("Monthly limits", "월 예산 한도"), "cc"], [L("CSV dates", "CSV 날짜"), "cx"], [L("Report speed", "보고서 속도"), "cx"], ["README", "cu"]].map(([t, w], i) => m(0, 377 + i * 26, 124, 26, "m-tn", lg(w) + t)).join("")
    + clip(190, 90, 381, "cc-lo") + clip(281, 210, 381, "cc") + clip(492, 60, 381, "w") + clip(126, 70, 407, "cx-lo") + clip(197, 250, 407, "cx") + clip(448, 50, 407, "cx-lo") + clip(499, 53, 407, "w") + clip(240, 80, 433, "cx-lo") + clip(321, 231, 433, "cx") + clip(430, 122, 459, "cu") + m(552, 371, 1.5, 109, "m-now") + bar(1) + "</div>";
  // Each card keeps the look of its own mode, until brightness is set by hand.
  const card = (k, say, pic) => '<div class="s-card k-' + k + (pick === k ? " on" : "") + '" data-theme="' + (hand || (k === "pro" ? "dark" : "light")) + '"><div class="s-pic">' + pic + '</div><div class="s-name">' + word(k, "card") + "<span>" + say + '</span><i class="s-tick">' + (pick === k ? icon("check", 14, 2.8) : "") + "</i></div></div>";
  const lights = [[L("Light", "밝게"), !dark], [L("Dark", "어둡게"), dark], [L("Match system", "시스템 설정대로"), 0]];

  const AG = {
    cc: { ver: "2.1.349", files: [["~/.claude/settings.json"], ["~/.claude.json"], ["~/.claude/skills/lemon/SKILL.md"]] },
    cx: { ver: "0.177.4", files: [["~/.codex/hooks.json"], ["~/.codex/config.toml"], ["~/.codex/skills/lemon/SKILL.md"]] },
    cu: { ver: "3.35.4", files: [["~/.cursor/hooks.json"], ["~/.cursor/mcp.json"], ["~/.cursor/cli-config.json"], [".cursor/rules/lemonade.mdc", 1], [".git/info/exclude", 1]] },
  };
  const box = (on) => '<i class="s-chk' + (on ? " on" : "") + '">' + (on ? icon("check", 13, 2.8) : "") + "</i>";
  const miss = state === "mixed" ? { cx: [L("signed out", "로그아웃됨"), btn(L("Sign in", "로그인"))], cu: [L("not on this computer", "이 컴퓨터에 없음"), btn(L("How to install", "설치 방법"))] } : {};
  const says = { "~/.codex/hooks.json": L("sends work and requests to LEMON", "한 일과 요청을 LEMON에 전달"), "~/.codex/config.toml": L("LEMON’s tools", "LEMON 도구"), "~/.codex/skills/lemon/SKILL.md": L("the $lemon command", "$lemon 명령") };
  const files = (w) => '<div class="s-tf">' + AG[w].files.map(([f, here]) => "<p>" + code(f) + (here ? "<small>" + L("in the project", "프로젝트 폴더") + "</small>" : "") + "</p>").join("") + "</div>";
  const agents = () => pro_
    ? '<div class="s-t ag"><div class="s-th"><i></i><span>' + L("Agent", "에이전트") + "</span><span>" + L("Version", "버전") + "</span><span>" + L("Login", "로그인") + "</span><span>" + L("Settings files that change", "바뀌는 설정 파일") + "</span></div>"
      + ["cc", "cx", "cu"].map((w) => '<div class="s-tr">' + box(!miss[w]) + "<b>" + lg(w) + WHO[w].name + "</b><span>" + (w === "cu" && miss.cu ? "" : AG[w].ver) + "</span><span>" + (miss[w] ? miss[w][0] : L("signed in", "로그인됨")) + "</span>" + (miss[w] ? "<div>" + miss[w][1] + "</div>" : files(w)) + "</div>").join("") + "</div>"
    : '<ul class="s-list">' + ["cc", "cx", "cu"].map((w) => { const open = state === "files" && w === "cx"; return '<li><div class="s-row">' + box(!miss[w]) + lg(w) + "<b>" + WHO[w].name + "</b><span>" + (miss[w] ? miss[w][0] : L("signed in", "로그인됨")) + "</span>" + (miss[w] ? miss[w][1] : "<u>" + L(AG[w].files.length + " settings files", "설정 파일 " + AG[w].files.length + "개") + icon(open ? "up" : "down", 13, 2) + "</u>") + "</div>"
      + (open ? '<dl class="s-files">' + AG[w].files.map(([f]) => "<div><dt>" + code(f) + "</dt><dd>" + says[f] + "</dd></div>").join("") + "</dl>" : "") + "</li>"; }).join("") + "</ul>";

  const note = (t) => '<p class="s-note">' + t + "</p>", back = btn(L("Back", "이전"), "bare");
  return {
    mode: () => page(0, L("How much do you want to see?", "어떤 화면으로 볼까요?"), '<div class="s-cards">' + card("lite", L("the plan and the requests", "계획과 요청만"), lite()) + card("pro", L("code, changes and timeline too", "코드, 변경, 타임라인까지"), pro()) + "</div>" + note(L("The title bar switches between them at any time.", "나중에도 제목 줄에서 바로 바꿀 수 있습니다.")),
      '<div class="seg">' + lights.map(([t, on]) => '<span class="' + (on ? "on" : "") + '">' + t + "</span>").join("") + "</div>", btn(L("Next", "다음"), "main")),
    agents: () => page(1, L("Which agents should LEMON connect?", "어떤 에이전트를 연결할까요?"), agents() + note(L("LEMON adds itself to these settings, and disconnecting puts them back. No API key is needed. Codex asks once whether to trust the LEMON hook.", "이 설정에 LEMON을 더하고, 연결을 끊으면 되돌립니다. API 키는 필요 없습니다. Codex는 처음 한 번 LEMON 훅을 신뢰할지 묻습니다.")), back, btn(L("Later", "나중에"), "bare") + btn(L("Connect and open", "연결하고 열기"), "main")),
  };
};
