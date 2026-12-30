/* LEMON 시연 데모: 화면 상태와 동작. 화면은 LM.vm()만 읽고, 바꿀 때는 LM.act의 함수만 부른다 */
(function () {
  const LM = window.LM; const E = LM.engine, SC = LM.sc; const { clamp } = LM.ui;
  const START = 41; /* 14:31 */ const EPS = 1e-6, INF = Infinity;
  const LS = { get(k, d) { try { const v = localStorage.getItem('lemon-demo.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('lemon-demo.' + k, JSON.stringify(v)); } catch (e) { /* 저장이 막힌 곳에서는 그냥 둔다 */ } } };
  const blankL = () => ({ zoom: 100, pan: null, sel: null, panel: true, sheet: true, page: null, focus: null, planSeen: false, big: null, hot: null, filter: 'all' });
  const blankP = () => ({ tab: 'time', page: null, left: 'files', right: 'ask', file: null, tree: 'work', open: null, group: 'feat', a: null, span: 50, big: false, sel: null, fn: 'readMonth', chg: null, pick: {}, topH: null, dec: null, treeOpen: false });
  const blankR = () => ({ allow: [], keep: [], gone: [] });
  const s = (LM.state = {
    mode: 'lite', theme: { lite: 'light', pro: 'dark' }, lang: LS.get('lang', null) || 'ko',
    clock: START, at: null, playing: true, speed: 1, rewPlay: false,
    world: E.freshWorld(), project: 'expense-cli', extra: [], win: 'open',
    L: blankL(), P: blankP(), req: {}, setup: null, set: null, menu: null, toast: null, notif: [], shop: { ans: null }, later: {}, replan: null,
    agents: { cc: true, cx: true, cu: true }, rules: blankR(), decide: {}, notify: { ask: true, done: true, plan: false },
    term: { open: false, tab: 't1', draft: {}, cleared: {}, x: null, y: null }, demo: { frame: 'fit', inspect: false, panel: null, scene: 'now', msg: null },
  });
  let subs = [], queued = false, cache = null;
  const flush = () => { queued = false; cache = null; subs.forEach((f) => f()); };
  const touch = () => { cache = null; if (!queued) { queued = true; requestAnimationFrame(flush); } };
  LM.subscribe = (f) => { subs.push(f); return () => (subs = subs.filter((x) => x !== f)); };
  const set = (o) => { Object.assign(s, typeof o === 'function' ? o(s) : o); touch(); };
  const setL = (o) => { s.L = { ...s.L, ...o }; touch(); }; const setP = (o) => { s.P = { ...s.P, ...o }; touch(); };
  const setReq = (id, o) => { s.req = { ...s.req, [id]: { ...(s.req[id] || {}), ...o } }; touch(); };
  LM.lang = () => s.lang;

  /* 시간 판은 세계(world)가 바뀔 때만 다시 만든다 */
  let tlKey = null, tl = null; const TL = () => { if (tlKey !== s.world) { tl = E.timeline(s.world); tlKey = s.world; } return tl; };
  /* 요청 가운데 LEMON이 지은 말만 화면 언어로 옮긴다. 에이전트의 이유와 단계 이름은 그대로 */
  const reqLang = LM.reqLang = (r) => (s.lang !== 'en' ? r : { ...r, q: LM.ts(r.q), body: r.body && LM.ts(r.body), undo: r.undo && LM.ts(r.undo), files: r.files && r.files.map(LM.ts), opts: r.opts && r.opts.map((o) => ({ ...o, t: LM.ts(o.t), s: LM.ts(o.s), long: LM.ts(o.long), other: LM.ts(o.other) })), rows: r.rows && r.rows.map((q) => q.map(LM.ts)) });
  const isBefore = () => !!(s.world.inc && s.world.inc.id === 'before');
  /* 창에서 답할 수 있는 요청: 미룬 적용, 다시 세우는 중인 계획, 연결이 끊긴 에이전트의 것은 뺀다 */
  const shown = (L) => L.filter((r) => !s.later[r.id] && !(s.replan && r.id === 'plan') && (r.id === 'apply' || r.ag.some((a) => s.agents[a])));
  /* 새 요청이 들어오거나 카드의 자리가 바뀐 뒤 0.42초 동안 답 단추를 끈다. 급히 누르는 실수를 막는다 */
  let armKey = null, armAt = 0; const arm = (key) => { if (armKey !== key) { if (armKey != null && key) { armAt = performance.now() + 420; setTimeout(touch, 430); } armKey = key; } return performance.now() >= armAt; };
  /* "확인했음"을 누른 바뀐 계획: 내려간 퍼센트의 표시와 새 단계의 굵은 테두리도 함께 거둔다 */
  const seen = (q) => { const c = s.L.chgSeen; if (c == null || q.plan.changeAt !== c) return {}; return { ...(q.dip && q.dip.at <= c + EPS ? { dip: null } : {}), steps: Object.fromEntries(Object.entries(q.steps).map(([k, x]) => [k, x.fresh && x.added <= c + EPS ? { ...x, fresh: false } : x])) }; };
  /* 화면이 읽는 모든 값 */
  LM.vm = () => {
    if (cache) return cache; const T = TL(), before = isBefore(), lang = (q) => { const r = before ? [] : q.req; return { ...q, req: s.lang === 'en' ? r.map(reqLang) : r, ...(before ? { fc: { ...q.fc, eta: null } } : {}), ...seen(q) }; }, live = lang(T.at(s.clock)), V = s.at == null ? live : lang(T.at(s.at)); const shop = shopView(); if (shop.req) shop.req = reqLang(shop.req);
    const reqs = shown(live.req), other = []; if (s.project !== 'shop-web' && shop.req) other.push({ ...shop.req, project: 'shop-web' }); if (s.project !== 'expense-cli') reqs.forEach((r) => other.push({ ...r, project: 'expense-cli' }));
    const ready = arm(s.project === 'shop-web' ? (shop.req ? 'migrate' : '') : s.project === 'expense-cli' ? reqs.map((r) => r.id).join() : '');
    return (cache = { s, T, V, live, real: LM.cutoff() ? lang(T.at(s.clock, true)) : live, before, t: s.at == null ? s.clock : s.at, rew: s.at != null, shop, other, reqs, ready, theme: themeOf(s.mode) });
  };
  /* 연결이 끊긴 동안에는 창에서 답을 전할 수 없다 */
  LM.cutoff = () => { const i = s.world.inc; return !!(i && i.id === 'offline' && !i.back); };
  function themeOf(mode) { const v = s.theme[mode]; if (v !== 'system') return v; return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  /* 연결이 끊긴 동안에는 마지막 소식까지만 센다 */
  const heard = LM.heard = () => (LM.cutoff() ? Math.min(s.clock, s.world.inc.t) : s.clock);
  function shopView() { const P = SC.SHOP, ans = s.shop.ans, now = heard(); const T = P.T.map((x) => { const min = x.from != null ? Math.max(0, Math.floor(now - x.from)) : null; if (x.t === '환불' && ans) return { ...x, st: 'run', min: Math.max(0, Math.floor(now - ans.t)), sub: ans.v === 'deny' ? '표 없이 저장하는 중' : 'refunds 표에 쓰는 중' }; return { ...x, min }; }); const done = T.filter((x) => x.st === 'done').length; const pct = Math.floor(T.reduce((a, x) => a + x.size * (x.st === 'done' ? 1 : (x.p || 0) / 100), 0) / T.reduce((a, x) => a + x.size, 0) * 100); const req = !ans && now >= P.req.at ? { ...P.req, since: P.req.at, min: Math.floor(now - P.req.at), n: 1 } : null; return { ...P, T, done, pct, req }; }

  /* 에이전트. 연결하지 않은 에이전트의 일은 연결한 첫째 에이전트가 맡는다 */
  LM.subFor = (ag) => { const on = ['cc', 'cx', 'cu'].filter((a) => ag[a]); if (!on.length || on.length === 3) return null; return Object.fromEntries(['cc', 'cx', 'cu'].filter((a) => !ag[a]).map((a) => [a, on[0]])); };
  LM.who = (a) => E.subOf(s.world, a); LM.conv = (c) => ({ ...SC.CONV[c], ag: LM.who(SC.CONV[c].ag) }); LM.convOf = (f) => Object.keys(SC.CONV).find((k) => SC.CONV[k].f === f) || 't1';
  /* 지금 따라가는 대화: 연결된 대화 가운데 첫째. 없으면 null */
  LM.follow = () => { const i = s.world.inc; return Object.keys(SC.CONV).find((c) => s.agents[LM.conv(c).ag] && !(i && i.id === 'ended' && !i.back && c === 't1')) || null; };
  /* 두 답의 사본 이름. 한 에이전트가 둘 다 했으면 대화 번호를 붙인다 */
  LM.copyName = (tree) => { const c = tree === 'cx' ? 't3' : 't4'; const a = LM.who(tree); return LM.ui.agName(a) + (LM.who('cx') === LM.who('cc') ? ' ' + SC.CONV[c].n : ''); };

  /* 지금 세계의 마지막 갈래를 고친다 */
  const mut = (f) => { const w = { ...s.world, epochs: s.world.epochs.map((e) => ({ ...e, ans: { ...e.ans }, holds: [...(e.holds || [])], undone: { ...(e.undone || {}) }, rules: { ...(e.rules || {}) } })) }; f(w.epochs[w.epochs.length - 1], w); s.world = w; };
  const lastE = () => s.world.epochs[s.world.epochs.length - 1]; const W = () => s.clock - lastE().off;
  const say = (conv, who, text, t = s.clock) => { s.extra = [...s.extra, { t, conv, who, text }]; };
  const limits = () => Object.values(LM.vm().live.steps).filter((x) => x.st === 'stop' && x.hold && x.hold.id === 'limit'), limited = () => limits()[0];
  let toastId = 0; const toast = (text, act) => { const id = ++toastId; s.toast = { id, text, act }; touch(); setTimeout(() => { if (s.toast && s.toast.id === id) { s.toast = null; touch(); } }, 4200); };

  /* main에 적용할 변경. list는 모든 변경, left는 아직 적용하지 않은 것, on은 그중 고른 것 */
  LM.picks = (vm) => { const list = vm.T.changes(vm.live.t).filter((c) => c.undone == null), z = vm.live.z, had = z.st === 'done' ? (z.pick === 'pick' ? z.only || [] : list.map((c) => c.id)) : [], left = list.filter((c) => !had.includes(c.id)), on = left.filter((c) => s.P.pick[c.id] !== false); return { list, had, left, on, all: on.length === left.length, rest: z.st === 'done' && z.pick === 'pick' && left.length > 0 }; };
  /* 적용을 묻는 요청. 일부만 적용했으면 남은 변경으로 다시 묻는다 */
  LM.applyAsk = (vm) => { const r = vm.live.req.find((q) => q.id === 'apply'); if (r) return r; const p = LM.picks(vm); return p.rest ? reqLang({ ...SC.REQ.apply, ag: [LM.who('cc')], id: 'apply', rest: true, n: 1, min: 0 }) : null; };
  /* 되돌려도 돌아오지 않는 파일의 수. 그 시각에 이미 지운 뒤였으면 0 */
  LM.lostAt = (t) => { const T = TL(), L = T.lost(s.clock); if (!L.length) return 0; const v = T.at(t), a = v.M.w.ans.danger; return a && a.v === 'once' && a.t <= v.W + EPS ? 0 : L[0].n; };
  /* 멈춘 단계를 다시 움직이는 길 */
  LM.fixOf = (x) => { if (!x) return null; if (x.undone != null || x.held === 'undone' || (x.hold && x.hold.id === 'undone')) return ['다시 적용', () => act.redoChange(x.f)]; if (x.st !== 'stop' || !x.hold) return null; return { stopped: ['다시 시작', () => act.resume(x.id)], cut: ['설정에서 연결', () => act.set({ set: 'agents' })], ended: ['대화로 가기', () => act.openTerm(x.conv)] }[x.hold.id] || null; };
  const ruleHits = (q, p) => q.scope === 'all' || q.project === p;
  LM.allowOf = (p) => [...SC.RULES.allow.filter((q) => !s.rules.gone.includes(q.id)), ...s.rules.allow.filter((q) => p == null || ruleHits(q, p))];
  const depRule = () => s.rules.allow.some((q) => q.code === SC.REQ.dep.rule && ruleHits(q, 'expense-cli'));
  const depSync = () => { const on = depRule(); mut((e) => { const r = e.rules, act0 = r.dep != null && !(r.depOff != null); if (on && !act0) { r.dep = W() + 1e-3; delete r.depOff; } if (!on && act0) r.depOff = W(); }); };

  const act = {
    set, setL, setP, setReq, toast, copy: (v) => LM.copy(v, () => toast('복사했습니다'), () => toast('복사하지 못했습니다. 글을 직접 골라 복사하세요')),
    /* 요청에 답한다. via는 app 또는 terminal. 먼저 답한 쪽만 적용한다 */
    answer(id, v, o = {}) {
      if (id === 'migrate') { if (s.shop.ans) return; if (LM.cutoff()) return toast('연결이 끊겨 답을 전할 수 없습니다. 터미널에서 답하세요'); s.shop = { ans: { v, t: s.clock, note: o.note } }; if (v === 'always') act.addRule(SC.SHOP.req.rule, o.scope || 'project', 'shop-web'); if (s.L.big === id) s.L.big = null; act.closeReq(id); toast(v === 'deny' ? '거부를 전했습니다' : v === 'always' ? '항상 허용으로 저장했습니다' : 'npm run migrate를 허용했습니다'); return; }
      const term = o.via === 'terminal', vm = LM.vm(); if (s.at != null && !term) return toast('지난 시각을 보는 중입니다. 지금으로 돌아와 답하세요'); const r = (term ? vm.real : vm.live).req.find((x) => x.id === id) || (id === 'apply' && LM.applyAsk(vm)); if (!r) return; if (LM.cutoff() && !term) return toast('연결이 끊겨 답을 전할 수 없습니다. 터미널에서 답하세요');
      const closePage = (k) => { if (s.L.page === k) s.L = { ...s.L, page: null }; if (s.P.page === k) s.P = { ...s.P, page: null }; };
      if (id === 'apply' && v === 'later') { s.later = { ...s.later, apply: true }; closePage('apply'); act.closeReq(id); say('t1', 'log', `${term ? '여기서' : 'LEMON에서'} 답함: 나중에`); toast(term ? '터미널에서 답했습니다. 창의 요청도 닫혔습니다' : s.mode === 'pro' ? '적용을 미뤘습니다. 변경에서 다시 열 수 있습니다' : '적용을 미뤘습니다. 맨 아래 블록에서 다시 열 수 있습니다'); return; }
      if (id === 'plan' && v === 'note') { const c0 = LM.conv('t1').ag, tok = (s.replan = {}); say('t1', 'me', o.note); s.term = { ...s.term, open: true, tab: 't1' }; act.closeReq(id); toast('적은 말을 대화에 보냈습니다'); setTimeout(() => { if (s.replan !== tok) return; s.replan = null; say('t1', c0, '계획을 고쳤습니다. 단계 이름과 순서는 그대로 두고, 적어 주신 말을 각 단계의 주의할 점에 더했습니다.'); touch(); }, 4000); return; }
      let only = null; if (id === 'apply') { const p = LM.picks(vm), L = term ? p.left : p.on; if (!L.length) return; v = L.length === p.left.length ? 'all' : 'pick'; only = [...p.had, ...L.map((c) => c.id)]; s.later = {}; if (r.rest) { mut((e) => { e.ans.apply = v === 'all' ? { ...e.ans.apply, rest: W() } : { ...e.ans.apply, only }; }); s.P = { ...s.P, pick: {} }; closePage('apply'); toast(v === 'all' ? '남은 변경도 main에 적용했습니다' : '고른 변경만 적용했습니다'); return; } s.P = { ...s.P, pick: {} }; }
      mut((e) => { e.ans[id] = { v, t: W(), note: o.note, via: o.via || 'app', conv: o.conv, scope: o.scope, ...(only ? { only } : {}) }; });
      if (v === 'always') act.addRule(r.rule, o.scope || 'project', 'expense-cli');
      const msg = { once: '이번만 허용했습니다', always: '항상 허용으로 저장했습니다', deny: '거부를 전했습니다', start: '계획대로 시작했습니다', cx: '4월 3일로 정했습니다', cc: '3월 4일로 정했습니다', other: '적은 답을 전했습니다', all: 'main에 적용했습니다', pick: '고른 변경만 적용했습니다', hint: '방법을 전했습니다', again: '한 번 더 해 보라고 전했습니다', stop: '이 단계를 멈췄습니다' }[v] || '답을 전했습니다';
      toast(term ? (LM.cutoff() ? '터미널에서 답했습니다. 다시 이어지면 맵에 나타납니다' : '터미널에서 답했습니다. 창의 요청도 닫혔습니다') : msg); if (!LM.cutoff()) act.closeReq(id); if (s.L.big === id || s.L.hot === id) s.L = { ...s.L, big: s.L.big === id ? null : s.L.big, hot: null }; if (id === 'date') closePage('two'); if (id === 'dep') closePage('ask'); if (id === 'apply') closePage('apply'); touch();
    },
    closeReq(id) { const q = { ...s.req }; delete q[id]; s.req = q; touch(); },
    /* 요청이 보이는 자리를 연다. 알림과 맵의 번호가 쓴다 */
    showReq(id) { const p = id === 'migrate' ? 'shop-web' : 'expense-cli'; if (s.project !== p) act.project(p); s.win = 'open'; s.set = null; s.menu = null; s.at = null; s.rewPlay = false; s.L = { ...s.L, page: null, sel: null, panel: true, sheet: true, big: id === 'plan' ? null : id }; s.P = { ...s.P, tab: 'time', right: 'ask', page: { dep: 'ask', date: 'two', apply: 'apply' }[id] || null }; touch(); },
    /* 묻지 않고 허용하는 명령. 처음부터 있던 규칙이면 되살리고, 같은 것은 하나만 둔다 */
    addRule(code, scope, project = 'expense-cli') { const b = SC.RULES.allow.find((x) => x.code === code); if (b) s.rules = { ...s.rules, gone: s.rules.gone.filter((g) => g !== b.id) }; else { const same = (x) => x.code === code && (scope === 'all' || x.project === project || x.scope === 'all'); s.rules = { ...s.rules, allow: [...s.rules.allow.filter((x) => !same(x)), { id: `u:${project}:${code}`, t: code, code, scope, project, mine: true, from: s.clock, at: [] }] }; } depSync(); touch(); },
    /* 지킬 결정. 이미 있으면 더하지 않는다 */
    addKeep(text, ag) { const b = SC.RULES.keep.find((x) => x.t === text); const has = b ? !s.rules.gone.includes(b.id) : s.rules.keep.some((x) => x.t === text); if (b) s.rules = { ...s.rules, gone: s.rules.gone.filter((g) => g !== b.id) }; else if (!has) s.rules = { ...s.rules, keep: [...s.rules.keep, { id: 'k:' + text, t: text, ag: [ag || LM.who('cc')], at: [], from: s.clock, mine: true }] }; touch(); return !has; },
    /* 규칙을 지운다. 사람이 더한 것은 목록에서 빼고, 처음부터 있던 것은 지운 것으로 적는다 */
    dropRule(q) { const kept = s.rules.keep.includes(q), dec = s.decide[q.t]; if (q.mine) s.rules = { ...s.rules, allow: s.rules.allow.filter((x) => x.id !== q.id), keep: s.rules.keep.filter((x) => x.id !== q.id) }; else s.rules = { ...s.rules, gone: [...s.rules.gone, q.id] }; if (dec) { s.decide = { ...s.decide }; delete s.decide[q.t]; } depSync(); toast(q.code ? '지웠습니다. 다음부터 다시 묻습니다' : '지웠습니다', { t: '되살리기', f: () => { if (q.mine) { const k = kept ? 'keep' : 'allow'; s.rules = { ...s.rules, [k]: [...s.rules[k].filter((x) => x.id !== q.id), q] }; } else s.rules = { ...s.rules, gone: s.rules.gone.filter((g) => g !== q.id) }; if (dec) s.decide = { ...s.decide, [q.t]: dec }; depSync(); touch(); } }); },
    /* 에이전트가 정한 것에 맞음 또는 아님 */
    judge(text, ok, conv) { s.decide = { ...s.decide, [text]: ok ? 'yes' : 'no' }; if (ok) { act.addKeep(text, LM.conv(conv || 't1').ag); toast('지킬 결정에 더했습니다'); } else { s.rules = { ...s.rules, keep: s.rules.keep.filter((x) => x.t !== text) }; act.attachText(conv || 't1', `"${text}"${LM.josa(text, '은')} 아닙니다. `); } touch(); },
    /* 고른 단계를 대화 입력칸에 붙인다. 보내는 것은 사람이 터미널에서 한다 */
    attach(id, conv) { const x = LM.vm().V.steps[id], st = SC.STEPS[id]; act.attachText(conv || (x ? x.conv : st.conv), `@${x ? x.t : st.t} `); },
    attachText(conv, text) { const d = s.term.draft[conv] || ''; s.term = { ...s.term, open: true, tab: conv, draft: { ...s.term.draft, [conv]: d + text }, focus: Date.now() }; toast('대화 입력칸에 붙였습니다'); touch(); },
    openTerm(conv) { s.term = { ...s.term, open: true, tab: conv || s.term.tab, focus: Date.now() }; touch(); },
    sendTerm(conv) { const tx = (s.term.draft[conv] || '').trim(); if (!tx) return; s.term = { ...s.term, draft: { ...s.term.draft, [conv]: '' } }; const me = LM.conv(conv).ag; const rq = LM.termReq(conv);
      if (rq && /^[1-4]$/.test(tx)) { const map = { plan: ['start'], dep: ['once', 'always', 'deny'], date: ['cx', 'cc'], apply: ['all', 'later'], danger: ['deny', 'once'], repeat: ['hint', 'again', 'stop'] }[rq.id]; const a = map && map[+tx - 1]; if (a) { say(conv, 'me', tx); act.answer(rq.id, a, { via: 'terminal', conv }); return; } }
      if (/^[/$@]lemon app/.test(tx)) { say(conv, 'me', tx); if (!s.agents[me]) { say(conv, 'app', `LEMON이 연결되어 있지 않습니다. LEMON의 설정에서 ${SC.AG[me].name}를 연결하세요.`); touch(); return; } say(conv, me, 'LEMON을 열었습니다. 이 대화를 계속 따라갑니다.'); act.call(); return; }
      if (tx === '/clear') { s.extra = s.extra.filter((x) => x.conv !== conv); s.term = { ...s.term, cleared: { ...s.term.cleared, [conv]: s.clock } }; say(conv, 'me', tx); toast('대화를 비웠습니다. 맵은 남아 있습니다'); touch(); return; }
      /* 한도에 닿은 Codex의 단계를 Claude 대화가 이어받는다 */
      const inc = s.world.inc; if (inc && inc.id === 'limit' && conv === 't1' && limits().some((x) => tx.startsWith('@' + x.t))) { say(conv, 'me', tx); touch(); setTimeout(() => { if (!limited()) return; mut((e, w) => { e.holds = e.holds.map((h) => (h.id === 'limit' && h.to > W() ? { ...h, to0: h.to, to: W() } : h)); w.inc = { ...w.inc, moved: true, take: { from: 'cx', to: 'cc', conv: 't1', t: W() } }; }); say(conv, 'cc', 'Codex가 하던 일을 이어서 하겠습니다. 바뀐 파일은 그대로 두고 멈춘 곳부터 합니다.'); toast('Codex의 남은 단계를 Claude가 이어서 합니다'); }, 900); return; }
      say(conv, 'me', tx); touch(); setTimeout(() => { say(conv, me, tx.startsWith('@') ? '붙인 단계를 확인했습니다. 지금 하는 일을 마치면 이어서 보겠습니다.' : '확인했습니다. 계획에 넣을 일이면 LEMON의 맵에도 나타납니다.'); touch(); }, 900); },
    /* 에이전트 연결과 해제. 끊으면 바꾼 파일을 되돌리고, 그 에이전트의 단계는 끊은 때의 모습으로 남는다 */
    agent(a, on, quiet) { s.agents = { ...s.agents, [a]: on }; if (isBefore()) s.world = { ...s.world, sub: LM.subFor(s.agents) }; else mut((e) => { e.holds = e.holds.map((h) => (h.id === 'cut' && h.ag === a && h.to === INF ? { ...h, to: W() } : h)); if (!on) e.holds.push({ ag: a, from: W(), to: INF, id: 'cut' }); }); if (!quiet) { const n = { a: SC.AG[a].name, n: SC.AG[a].files.length }; toast(on ? LM.t('{a}를 연결했습니다. 파일 {n}개에 LEMON을 더했습니다', n) : LM.t('{a} 연결을 끊었습니다. 파일 {n}개를 원래대로 돌려놓았습니다', n), { t: '되돌리기', f: () => act.agent(a, !on) }); } touch(); },
    /* 처음 설정을 마친다. ok가 거짓이면 "나중에". 설정에서 다시 연 것이면 하던 맵으로 돌아간다 */
    finishSetup(ok) { const q = s.setup;
      if (q.again) { if (ok) { act.mode(q.mode); s.setup = null; ['cc', 'cx', 'cu'].forEach((a) => { if (!!q.ag[a] !== !!s.agents[a]) act.agent(a, !!q.ag[a], true); }); toast('모드와 에이전트를 바꿨습니다'); } else { s.setup = null; s.set = 'about'; } touch(); return; }
      goScene('before'); const ag = ok ? { ...q.ag } : { cc: false, cx: false, cu: false }; Object.assign(s, { mode: q.mode, agents: ag, term: { ...s.term, open: ok, tab: 't1', focus: Date.now() } }); s.world = { ...s.world, sub: LM.subFor(ag) }; try { history.replaceState(null, '', '#' + s.mode + '-before'); } catch (x) { /* 주소를 못 바꾸는 곳 */ } toast(ok ? '연결했습니다. 이제 대화에서 부르면 됩니다' : '에이전트는 설정에서 연결할 수 있습니다'); touch(); },
    /* 대화에서 LEMON을 부른다: 창이 앞으로 나오고, 부른 프로젝트의 맵을 보인다 */
    call() { if (s.setup) return; if (s.project !== 'expense-cli') act.project('expense-cli'); s.win = 'open'; s.set = null; s.menu = null; s.at = null; s.rewPlay = false; s.L = { ...s.L, page: null }; s.P = { ...s.P, page: null }; if (isBefore()) { s.world = { ...E.freshWorld(), sub: LM.subFor(s.agents) }; mut((e) => { delete e.ans.plan; }); s.clock = 0.2; s.L = blankL(); s.P = blankP(); armKey = null; } if (s.world.inc && s.world.inc.id === 'ended' && !s.world.inc.back) { mut((e, w) => { e.holds = e.holds.map((h) => (h.id === 'ended' && h.to > W() ? { ...h, to: W() } : h)); w.inc = { ...w.inc, back: true }; }); toast('같은 맵에 이어 붙였습니다'); } s.notif = []; touch(); },
    /* 시간. 지금으로 돌아오면 끌거나 확대한 자리도 풀고 다시 따라간다 */
    live() { s.at = null; s.rewPlay = false; s.P = { ...s.P, a: null }; touch(); },
    seek(t) { const end = heard(), v = clamp(t, 0, end); if (v >= end - 0.02) return act.live(); s.P = { ...s.P, a: keepSeen(v) }; s.at = v; touch(); },
    step(dir) { const end = heard(), t = s.at == null ? end : s.at; const ev = [...new Set(TL().events().filter((e) => e.t <= end + EPS && ['start', 'end', 'save', 'test', 'fail', 'ask', 'answer', 'decide', 'gone', 'add', 'bench', 'rewind'].includes(e.k)).map((e) => +e.t.toFixed(3)))]; if (dir < 0) { const p = ev.filter((x) => x < t - 0.01).pop(); act.seek(p == null ? 0 : p + 0.001); } else { const n = ev.find((x) => x > t + 0.01); if (n == null) act.live(); else act.seek(n + 0.001); } },
    playRew() { if (s.at == null) return; s.rewPlay = !s.rewPlay; touch(); },
    /* 되돌리기: 파일과 계획만 그 시각으로 돌린다. 끝난 대화, 사용량 한도, 연결 해제는 지금 그대로 이어진다.
       버린 구간의 시각으로도 갈 수 있다. 어느 갈래에서 나왔는지는 parent에 남긴다 */
    revertTo(t, fwd) { if (LM.cutoff()) return toast('연결이 끊긴 동안에는 되돌릴 수 없습니다');
      const T = TL(), v = T.at(t), from = v.W, now = s.clock, off = now - from, eps = s.world.epochs, src = eps[v.epoch], cu = lastE(), wc = now - cu.off, lost = LM.lostAt(t), inc = s.world.inc, old = (h) => h.from < from - EPS;
      const ans = Object.fromEntries(Object.entries(src.ans).filter(([, a]) => a.t <= from + EPS).map(([k, a]) => { a = { ...a }; if (a.go > from) delete a.go; if (a.rest > from) delete a.rest; return [k, a]; }));
      const now2 = { ended: 1, limit: 1, cut: 1 }, holds = (src.holds || []).filter(old).map((h) => (now2[h.id] ? { ...h, to: Math.min(h.to, from) } : { ...h, to: h.to <= from ? h.to : INF }));
      const undone = Object.fromEntries(Object.entries(src.undone || {}).filter(([, u]) => u.t <= from + EPS).map(([k, u]) => [k, u.redo != null && u.redo <= from ? u : { t: u.t }]));
      /* 지금도 이어지는 것. 멈춘 시각은 처음 멈춘 벽시계 시각으로 적는다 */
      (cu.holds || []).filter((h) => (h.id === 'ended' || h.id === 'cut') && h.from <= wc + EPS && h.to > wc + EPS).forEach((h) => holds.push({ ...h, from, to: INF, at: h.at != null ? h.at : T.wall(eps.length - 1, h.from) }));
      let inc2 = inc; if (inc && inc.id === 'limit') { const h = (cu.holds || []).filter((q) => q.id === 'limit').pop(), end = h ? (h.to0 != null ? h.to0 : h.to) : -INF, stay = (inc.take && src === cu && inc.take.t <= from) || holds.some((q) => q.id === 'stopped' && q.to === INF); if (!stay) { inc2 = { ...inc, moved: false, take: null, back: !(end > wc + EPS) }; if (end > wc + EPS) holds.push({ ag: 'cx', from, to: from + end - wc, id: 'limit', at: h.at != null ? h.at : T.wall(eps.length - 1, h.from) }); } }
      if (inc && inc.id === 'danger' && T.lost(now).length && !(ans.danger && ans.danger.v === 'once')) { if (v.req.some((r) => r.id === 'danger')) ans.danger = { v: 'once', t: from, via: 'app' }; else inc2 = { ...inc, gone: true }; }
      const r0 = src.rules || {}, rules = {}; if (r0.dep <= from) rules.dep = r0.dep; if (r0.depOff <= from) rules.depOff = r0.depOff; const on0 = rules.dep != null && rules.depOff == null; if (depRule() && !on0) { rules.dep = from; delete rules.depOff; } if (!depRule() && on0) rules.depOff = from;
      s.world = { ...s.world, inc: inc2, epochs: [...eps.map((e, i) => (i === eps.length - 1 && e.inc === undefined ? { ...e, inc } : e)), { parent: v.epoch, off, from, ans, holds, undone, rules, saved: { inc, later: s.later, at: now } }] };
      s.later = {}; const hm = E.hm(fwd ? now : t); say('t1', 'app', (fwd ? 'LEMON에서 되돌리기를 취소했습니다. 파일을 되돌리기 전으로 바꿨습니다.' : `LEMON에서 ${LM.josaRo(hm)} 되돌렸습니다. 파일을 그때 모습으로 바꿨습니다.`) + (lost ? ` git에 없던 파일 ${lost}개는 돌아오지 않습니다.` : ''));
      if (fwd) toast('되돌리기를 취소했습니다'); else toast(lost ? LM.t('{t}의 모습으로 되돌렸습니다. 파일 {n}개는 돌아오지 않습니다', { t: hm, n: lost }) : LM.t('{t}의 모습으로 되돌렸습니다', { t: hm }), { t: '다시 앞으로', f: () => act.unrevert() }); s.P = { ...s.P, right: 'ask' }; act.live(); },
    /* 다시 앞으로: 되돌린 지 1분 안이면 되돌리기가 없던 것이 되고, 그 뒤에는 되돌리기 전의 끝에서 새 갈래로 이어진다. i는 돌아갈 갈래 */
    unrevert(i) { const eps = s.world.epochs, n = eps.length, L = eps[n - 1]; if (n < 2) return; if (i == null) i = n - 2; if (LM.cutoff()) return toast('연결이 끊긴 동안에는 되돌릴 수 없습니다'); const st = L.from + L.off; if (i === n - 2 && s.clock - st < 1 && L.saved) { s.world = { ...s.world, inc: L.saved.inc, epochs: eps.slice(0, -1).map((e, k) => { if (k !== n - 2) return e; const q = { ...e }; delete q.inc; return q; }) }; s.later = L.saved.later; depSync(); say('t1', 'app', 'LEMON에서 되돌리기를 취소했습니다. 파일을 되돌리기 전으로 바꿨습니다.'); toast('되돌리기를 취소했습니다'); act.live(); return; } const nx = eps[i + 1]; act.revertTo(nx.from + nx.off - 1e-3, true); },
    undoChange(f) { if (LM.cutoff()) return toast('연결이 끊긴 동안에는 되돌릴 수 없습니다'); mut((e) => { e.undone[f] = { t: W() }; e.holds.push({ f, from: W(), to: INF, id: 'undone' }); }); const T = TL(), c = T.changes(s.clock).find((x) => x.id === f), n = c ? c.t : SC.FEATS.find((x) => x.id === f).change; say(LM.convOf(f), 'app', `LEMON에서 "${n}" 변경을 되돌렸습니다.`); toast('변경 1개를 되돌렸습니다', { t: '다시 적용', f: () => act.redoChange(f) }); touch(); },
    redoChange(f) { if (LM.cutoff()) return toast('연결이 끊긴 동안에는 되돌릴 수 없습니다'); mut((e) => { if (e.undone[f]) e.undone[f] = { ...e.undone[f], redo: W() }; e.holds = e.holds.map((h) => (h.f === f && h.to === INF ? { ...h, to: W() } : h)); }); toast('변경을 다시 적용했습니다'); touch(); },
    fork(t) { const id = 'expense-cli-' + E.hm(t).replace(':', ''); s.forks = [...(s.forks || []).filter((x) => x.id !== id), { id, t, pct: TL().at(t).pct }]; toast(LM.t('{t}의 파일로 새 폴더 {id}을 만들었습니다. 그 폴더에서 대화를 열고 부르면 됩니다', { t: E.hm(t), id })); touch(); },
    /* 멈춘 단계를 다시 시작한다. 사용량 한도가 남아 있으면 풀릴 때까지 다시 쉰다 */
    resume(id) { const x = LM.vm().live.steps[id]; if (!x || x.st !== 'stop' || !x.hold || x.hold.id !== 'stopped') return; mut((e, w) => { const a = e.ans.repeat; if (id === 'c4' && a && a.v === 'stop' && a.go == null) { e.ans.repeat = { ...a, go: W() }; return; } e.holds = e.holds.map((h) => (h.id === 'stopped' && h.to > W() ? { ...h, to: W() } : h)); const h = e.holds.filter((q) => q.id === 'limit').pop(), end = h && (h.to0 != null ? h.to0 : h.to); if (h && end > W() + EPS) { e.holds.push({ ag: 'cx', from: W(), to: end, id: 'limit', at: h.at != null ? h.at : TL().wall(w.epochs.length - 1, h.from) }); w.inc = { ...w.inc, back: false }; } }); toast('단계를 다시 시작했습니다'); touch(); },
    /* 문제 상황에서 할 수 있는 일 */
    fixInc(how) { const inc = s.world.inc; if (!inc) return; if (inc.id === 'offline') { s.world = { ...s.world, inc: { ...inc, back: true } }; toast('다시 이었습니다. 빈 곳을 채웠습니다'); } if (inc.id === 'limit') { if (how === 'tell') { s.world = { ...s.world, inc: { ...inc, tell: true } }; toast('15:00에 풀리면 알립니다'); } if (how === 'move') { const x = limited(); if (x) act.attachText('t1', `@${x.t} Codex 대신 이어서 해 줘`); } if (how === 'stop') { mut((e, w) => { e.holds = e.holds.map((h) => (h.id === 'limit' && h.to > W() ? { ...h, to0: h.to, to: W() } : h)); e.holds.push({ ag: 'cx', from: W(), to: INF, id: 'stopped' }); w.inc = { ...w.inc, back: true }; }); toast('Codex의 단계를 멈췄습니다'); } } touch(); },
    /* 화면. 모드를 바꿔도 보던 단계와 화면을 이어 간다 */
    mode(m) { const was = s.mode; s.mode = m; s.menu = null; if (s.setup) s.setup = { ...s.setup, mode: m }; else if (was !== m) { const both = (p) => (p === 'two' || p === 'apply' ? p : null); if (m === 'lite') { act.live(); s.L = { ...s.L, page: both(s.P.page), sel: s.P.right === 'step' ? s.P.sel : null }; } else s.P = { ...s.P, page: both(s.L.page), ...(s.L.sel ? { sel: s.L.sel, right: 'step' } : { right: 'ask' }) }; } touch(); }, menu(k) { s.menu = s.menu === k ? null : k; touch(); },
    project(p) { s.project = p; s.menu = null; s.at = null; s.rewPlay = false; armKey = null; s.L = { ...blankL(), planSeen: s.L.planSeen, chgSeen: s.L.chgSeen }; s.P = { ...blankP() }; touch(); },
    theme(v) { s.theme = { ...s.theme, [s.mode]: v }; touch(); }, lang(v) { s.lang = v; LS.set('lang', v); LM.ui.forgetWidths(); touch(); },
    page(p) { if (s.mode === 'lite') setL({ page: p, sel: null, big: null }); else setP({ page: p }); },
    notify(n) { const id = Date.now() + Math.random(); s.notif = [...s.notif, { ...n, id }]; touch(); },
    /* Esc 한 번에 위에 떠 있는 것 하나를 닫는다. 닫을 것이 없으면 거짓 */
    esc() { if (s.menu) { act.menu(null); return true; } if (s.setup) { if (s.setup.again) act.finishSetup(false); return true; } if (s.set) { act.set({ set: null }); return true; }
      const P = s.P, L = s.L, pro = s.mode === 'pro'; if (pro && P.dec) { setP({ dec: null }); return true; } if (pro && P.treeOpen) { setP({ treeOpen: false }); return true; }
      const id = Object.keys(s.req).find((k) => s.req[k].view && LM.keyReq(true, k)); if (id) { setReq(id, { view: null }); return true; }
      if (!pro) { if (L.sel) setL({ sel: null }); else if (L.big) setL({ big: null }); else if (L.page) act.page(null); else return false; return true; }
      if (P.page) act.page(null); else if (s.at != null) act.live(); else if (P.big && P.tab === 'time') setP({ big: false }); else return false; return true; },
    reset() { goScene('now'); },
  };
  /* 되감은 시각이 늘 보이게 판의 왼쪽 끝을 정한다 */
  const keepSeen = (t) => { const P = s.P, a = P.a == null ? LM.time.view(LM.vm())[0] : P.a; if (t < a + 1) return Math.max(-2, t - P.span * 0.3); if (t > a + P.span - 1) return t - P.span * 0.7; return a; };
  /* 단축키가 답할 요청: 화면에 보이고 단추가 켜진 것만. any면 단추가 꺼져 있어도 보이는 것을 돌려준다. id를 주면 그것이 보이는지 */
  LM.keyReq = (any, id) => {
    const vm = LM.vm(), L = s.L, P = s.P; if (s.setup || s.set || s.menu || s.win === 'behind' || vm.before || (!any && (!vm.ready || LM.cutoff() || vm.rew))) return null; const nar = LM.size && LM.size.w < 720; let see = [];
    if (s.mode === 'pro' && P.page === 'day') return null; if (s.project === 'shop-web') see = vm.shop.req ? [vm.shop.req] : []; else if (s.project !== 'expense-cli') return null;
    else if (s.mode === 'lite') { if (L.page === 'two') return null; if (L.page === 'apply') see = [LM.applyAsk(vm)].filter(Boolean); else { const b = vm.reqs.find((r) => r.id === L.big); see = nar ? (L.sheet ? [b || vm.reqs[0]] : []) : L.panel ? (b ? [b] : vm.reqs) : []; } }
    else if (P.page) see = P.page === 'ask' ? vm.reqs.filter((r) => r.id === 'dep') : P.page === 'apply' ? [LM.applyAsk(vm)].filter(Boolean) : [];
    else if (P.tab !== 'time' || vm.rew) return null; else if (nar) see = vm.reqs; else if (P.big) see = vm.reqs.slice(0, 2); else see = P.right === 'ask' ? vm.reqs : [];
    see = see.filter(Boolean); return id ? see.find((r) => r.id === id) || null : see[0] || null;
  };
  /* 터미널에서 지금 묻는 것. 날짜는 두 대화가 함께 묻는다 */
  LM.termReq = (c) => { const vm = LM.vm(); if (vm.before) return null; return vm.real.req.find((r) => (r.conv === c || (r.id === 'date' && c === 't4')) && !(s.replan && r.id === 'plan') && !s.later[r.id]) || null; };

  /* 장면: 시연에서 바로 여는 순간들. id는 주소 뒤 #에도 쓴다 */
  const done42 = { dep: { v: 'once', t: 42, via: 'app' }, date: { v: 'cx', t: 42, via: 'app' } };
  const done47 = { dep: { v: 'once', t: 47, via: 'app' }, date: { v: 'cx', t: 42, via: 'app' } };
  const SCENES = [
    { g: '처음', id: 'setup', t: '처음 설정, 모드 고르기', f: () => ({ setup: { step: 0, mode: s.mode, ag: { cc: true, cx: true, cu: false }, login: false } }) },
    { g: '처음', id: 'setup-agents', t: '처음 설정, 에이전트', f: () => ({ setup: { step: 1, mode: s.mode, ag: { cc: true, cx: true, cu: false }, login: false } }) },
    { g: '처음', id: 'before', t: '부르기 전', clock: 0, inc: { id: 'before' } },
    { g: '처음', id: 'call', t: '부르기, 계획 도착 13:51', clock: 1, ans: { plan: null }, f: () => ({ term: { ...s.term, open: true, tab: 't1' } }) },
    { g: '진행', id: 'now', t: '14:31 요청 두 개', clock: 41 },
    { g: '진행', id: 'work', t: '14:18 일하는 중', clock: 28 },
    { g: '진행', id: 'two', t: '두 답 나란히 비교', clock: 41, page: 'two' },
    { g: '진행', id: 'change', t: '14:38 계획이 바뀜', clock: 48.05, ans: done42 },
    { g: '진행', id: 'apply', t: '14:56 main에 적용', clock: 66.05, ans: done42, page: 'apply' },
    { g: '진행', id: 'end', t: '14:58 끝남', clock: 68, ans: { ...done42, apply: { v: 'all', t: 67, via: 'app' } } },
    { g: 'Lite', id: 'zoom-25', t: '확대 25%, 기능', mode: 'lite', clock: 41, L: { zoom: 25 } },
    { g: 'Lite', id: 'zoom-60', t: '확대 60%, 단계', mode: 'lite', clock: 41, L: { zoom: 60 } },
    { g: 'Lite', id: 'zoom-200', t: '확대 200%, 속', mode: 'lite', clock: 41, L: { zoom: 200, focus: 'b2' } },
    { g: 'Lite', id: 'big', t: '큰 계획 shop-web', mode: 'lite', clock: 41, project: 'shop-web' },
    { g: 'Pro', id: 'ask', t: '답에 따라 달라지는 시간', mode: 'pro', clock: 41, P: { page: 'ask' } },
    { g: 'Pro', id: 'wide', t: '타임라인만 크게', mode: 'pro', clock: 41, P: { big: true } },
    { g: 'Pro', id: 'step', t: '단계 자세히', mode: 'pro', clock: 41, P: { page: 'step', sel: 'c2' } },
    { g: 'Pro', id: 'rewind', t: '14:18로 되감기', mode: 'pro', clock: 41, at: 28.02, P: { file: 'src/io/csv.mjs', tree: 'cc', a: 0 } },
    { g: 'Pro', id: 'flow', t: '코드 흐름', mode: 'pro', clock: 41, P: { tab: 'flow' } },
    { g: 'Pro', id: 'changes', t: '변경과 되돌리기', mode: 'pro', clock: 41, P: { tab: 'changes', chg: 'spd' } },
    { g: 'Pro', id: 'rules', t: '정해 둔 답', mode: 'pro', clock: 41, P: { tab: 'rules' } },
    { g: 'Pro', id: 'drift', t: '끝날 때가 바뀐 까닭', mode: 'pro', clock: 48.05, ans: done42, P: { page: 'drift' } },
    { g: 'Pro', id: 'day', t: '모든 프로젝트의 하루', mode: 'pro', clock: 41, P: { page: 'day' } },
    { g: '문제 상황', id: 'ended', t: '대화가 끝남', clock: 62.4, ans: done47, inc: { id: 'ended' }, holds: [{ conv: 't1', from: 62, to: INF, id: 'ended' }] },
    { g: '문제 상황', id: 'limit', t: '사용량 한도', clock: 41.2, inc: { id: 'limit' }, holds: [{ ag: 'cx', from: 41, to: 70, id: 'limit' }] },
    { g: '문제 상황', id: 'repeat', t: '같은 실패가 세 번', clock: 52, ans: done42, inc: { id: 'repeat' } },
    { g: '문제 상황', id: 'danger', t: '되돌릴 수 없는 명령', clock: 55, ans: done42, inc: { id: 'danger' } },
    { g: '문제 상황', id: 'offline', t: '연결이 끊김', clock: 44, inc: { id: 'offline', t: 41 } },
    { g: '그 밖', id: 'options', t: '설정', clock: 41, f: () => ({ set: 'mode' }) },
    { g: '그 밖', id: 'behind', t: '창이 뒤에 있을 때 알림', clock: 40.02, f: () => ({ win: 'behind', term: { ...s.term, open: true, tab: 't1' }, notif: [{ id: 1, rid: 'dep' }, { id: 2, rid: 'date' }] }) },
    { g: '그 밖', id: 'list', t: '좁은 창', clock: 41, f: () => ({ demo: { ...s.demo, frame: '424' } }) },
  ];
  function goScene(id, keepMode) {
    const q = SCENES.find((x) => x.id === id); if (!q) return; const world = E.freshWorld(); const e = world.epochs[0]; if (q.ans) Object.assign(e.ans, q.ans); Object.keys(e.ans).forEach((k) => e.ans[k] == null && delete e.ans[k]); if (q.holds) e.holds = q.holds; world.inc = q.inc || null; armKey = null; armAt = 0;
    Object.assign(s, { world, agents: { cc: true, cx: true, cu: true }, store: {}, clock: q.clock == null ? START : q.clock, at: q.at == null ? null : q.at, speed: 1, playing: true, rewPlay: false, project: q.project || 'expense-cli', extra: [], win: 'open', L: { ...blankL(), ...(q.L || {}) }, P: { ...blankP(), ...(q.P || {}) }, req: {}, setup: null, set: null, menu: null, toast: null, notif: [], shop: { ans: null }, later: {}, replan: null, decide: {}, rules: blankR(), forks: [], term: { ...s.term, open: false, draft: {}, cleared: {} } });
    if (q.mode && !keepMode) s.mode = q.mode; if (q.page) { s.L.page = q.page; s.P.page = q.page; } if (s.demo.scene === 'list' && id !== 'list') s.demo = { ...s.demo, frame: 'fit' }; if (q.f) Object.assign(s, q.f()); s.demo = { ...s.demo, scene: id, panel: s.demo.panel === 'scenes' ? null : s.demo.panel }; try { history.replaceState(null, '', '#' + s.mode + '-' + id); } catch (x) { /* 주소를 못 바꾸는 곳 */ } touch();
  }
  LM.scenes = SCENES; act.scene = goScene;

  /* 시계. 시연에서는 빠르게 돌릴 수 있고, 요청이 오면 실제 속도로 돌아온다. 무슨 일이 있었던 순간에는 바로 다시 그린다 */
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), dt = Math.min(1, (now - last) / 1000); last = now; if (s.setup || s.set) return; let ch = false;
    if (s.playing && !isBefore()) { const a = s.clock, T = TL(); let b = a + dt * s.speed / 60; const ev = T.events().filter((e) => e.t > a + EPS && e.t <= b), sr = SC.SHOP.req.at; if (s.speed > 1) { const q = ev.find((e) => e.k === 'ask' && shown(T.at(e.t + 0.001).req).some((r) => r.id === e.id)), at = Math.min(q ? q.t : INF, a < sr && b >= sr && !s.shop.ans && !LM.cutoff() ? sr : INF); if (at < INF) { b = at + 0.001; s.speed = 1; ch = true; s.demo = { ...s.demo, msg: '요청이 와서 실제 속도로 돌아왔습니다' }; setTimeout(() => { s.demo = { ...s.demo, msg: null }; touch(); }, 5000); } } s.clock = b; ch = ch || s.speed > 1 || ev.length > 0 || (a < sr && b >= sr) || Math.floor(a * 6) !== Math.floor(b * 6); }
    /* 한도가 풀리는 때 */
    const lim = s.world.inc; if (lim && lim.id === 'limit' && !lim.back && !lim.moved) { const h = lastE().holds.filter((q) => q.id === 'limit').pop(); if (h && W() >= h.to) { s.world = { ...s.world, inc: { ...lim, back: true } }; if (lim.tell) toast('사용량 한도가 풀렸습니다. Codex가 이어서 합니다'); ch = true; } }
    if (s.rewPlay && s.at != null) { const v = s.at + dt; if (v >= heard()) act.live(); else { s.P = { ...s.P, a: keepSeen(v) }; s.at = v; } ch = true; }
    if (ch) touch();
  }, 50);
  LM.act = act; LM.themeOf = themeOf; LM.touch = touch; LM.LS = LS; LM.sizes = {};
})();
