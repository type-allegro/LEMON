/* LEMON 시연 데모: 상태 계산 (화면과 무관한 순수 함수)
   입력  world = { epochs:[{off, from, parent, ans, holds, undone, rules, inc}], sub, inc }
         parent는 갈라져 나온 갈래의 번호, inc는 문제 상황(지난 갈래는 그때의 것을 따로 지닌다),
         sub는 연결하지 않은 에이전트의 일을 대신 맡은 에이전트 {cu:'cc'}
   출력  timeline(world).at(분) -> 그 시각에 화면이 알아야 할 모든 것
   시간은 두 가지다. 벽시계 분(wall)은 화면에 적는 시각, 일한 분(W)은 되돌린 구간을 뺀 시각.
   되돌리기를 하면 새 epoch가 생기고 wall = W + off 로 잇는다. */
(function (root) {
  const LM = (root.LM = root.LM || {});
  const INF = Infinity, EPS = 1e-6;
  const SC = LM.sc, R = LM.repo;
  const hm = (m) => { if (!Number.isFinite(m)) return LM.t ? LM.t('알 수 없음') : '알 수 없음'; const t = Math.floor(SC.T0 + m + EPS); return `${Math.floor(t / 60)}:${String(((t % 60) + 60) % 60).padStart(2, '0')}`; };
  const hm0 = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
  const ORDER = Object.keys(SC.STEPS);
  const subOf = (w, a) => (w && w.sub && w.sub[a]) || a; const convAg = (w, c) => subOf(w, SC.CONV[c].ag);
  const lerpP = (prog, x) => { if (x <= 0) return 0; for (let i = 1; i < prog.length; i++) if (x <= prog[i][0]) { const [a, pa] = prog[i - 1], [b, pb] = prog[i]; return pa + (pb - pa) * (x - a) / (b - a || 1); } return prog[prog.length - 1][1]; };

  /* 이 세계에서 단계의 정의. 거부나 직접 적은 답에 따라 일이 바뀐다 */
  function defs(w) {
    const out = {};
    for (const id of ORDER) {
      let d = { id, order: [], hideAfter: [], says: [], check: [], ...SC.STEPS[id] };
      const a = w.ans;
      if (id === 'b3' && a.dep && a.dep.v === 'deny') d = { ...d, ...d.deny, denied: true };
      if (id === 'c4' && a.date && a.date.v === 'other') d = { ...d, ...d.other };
      if (w.sub) d = { ...d, ag: d.ag.map((q) => subOf(w, q)) };
      if (id === 'c4' && w.inc && w.inc.id === 'repeat') d = { ...d, prog: [[0, 0], [8, 0.35], [12, 1]], work: [['edit', 2, d.work[0][2]], ['fail', 1.4, { sub: '검사 실패', at: SC.REQ.repeat.at, want: SC.REQ.repeat.want, got: SC.REQ.repeat.got }], ['edit', 1.2, { sub: '하루 밀리는 곳 고치는 중' }], ['fail', 1.2, { sub: '검사 실패', at: SC.REQ.repeat.at, want: SC.REQ.repeat.want, got: SC.REQ.repeat.got }], ['edit', 1, { sub: '날짜 만드는 순서 바꾸는 중' }], ['fail', 1.2, { sub: '검사 실패', at: SC.REQ.repeat.at, want: SC.REQ.repeat.want, got: SC.REQ.repeat.got }], ['ask', 0, { id: 'repeat', sub: '같은 검사 3번 실패' }], ['edit', 2.4, { sub: '알려 준 방법으로 고치는 중' }], ['test', 1.6, { sub: '검사 53개 돌리는 중' }]] };
      if (id === 'b5' && w.inc && w.inc.id === 'danger') d = { ...d, work: [d.work[0], ['edit', 1.4, { ...d.work[1][2], saves: 1, f1: 0.3 }], ...(w.inc.gone ? [] : [['ask', 0, { id: 'danger', sub: '파일 지우기 요청' }]]), ['edit', 3, { ...d.work[1][2], saves: 4, f0: 0.3 }], d.work[2]] };
      d.len = d.work.reduce((s, x) => s + x[1], 0); d.prog = (!d.denied && d.prog) || [[0, 0], [d.len || 1, 1]];
      out[id] = d;
    }
    return out;
  }

  /* 한 번의 전체 진행을 계산한다. 답이 없는 요청은 INF로 남는다 */
  function sim(w) {
    const D = defs(w), S = {}, autos = []; const ansT = (id) => { const a = w.ans[id]; return a ? a.t : INF; };
    const tp = ansT('plan'), t0 = tp + 1;
    const holdsOf = (d) => (w.holds || []).filter((h) => (h.conv && h.conv === d.conv) || (h.ag && convAg(w, d.conv) === h.ag) || (h.f && h.f === d.f));
    /* 답을 기다리는 동안에도 일을 멈추는 것: 되돌린 변경, 끝난 대화, 그 단계의 에이전트를 모두 끊은 때 */
    const waitHolds = (d) => { const L = w.holds || []; const cuts = [...new Set(d.ag)].map((a) => L.filter((h) => h.id === 'cut' && h.ag === a)); const both = cuts.reduce((p, q) => p.flatMap((x) => q.map((y) => ({ ...x, from: Math.max(x.from, y.from), to: Math.min(x.to, y.to) })).filter((x) => x.from < x.to - EPS))); return [...L.filter((h) => (h.f && h.f === d.f) || (h.id === 'ended' && h.conv === d.conv)), ...both].sort((a, b) => a.from - b.from); };
    const waitSegs = (d, s, e, o, i, el) => { const out = []; let t = s; for (const h of waitHolds(d)) { if (h.to <= t + EPS || h.from >= e - EPS) continue; if (h.from > t + EPS) out.push({ s: t, e: h.from, k: 'wait' }); const q = Math.min(h.to, e); out.push({ s: Math.max(t, h.from), e: q, k: 'hold', h }); t = q; if (t === INF || t >= e - EPS) break; } if (t < e - EPS || !out.length) out.push({ s: t, e, k: 'wait' }); const W2 = out.filter((g) => g.k === 'wait'); return out.map((g) => ({ s: g.s, e: g.e, k: g.k, o: g.h || o, i, el, s0: s, head: g === W2[0], tail: g === out[out.length - 1] && g.k === 'wait' })); };
    const walk = (d, start, work) => {
      const H = holdsOf(d).sort((a, b) => a.from - b.from), segs = []; let t = start, el = 0, asked = null;
      const run = (k, dur, o, i) => { let left = dur; while (left > EPS || dur === 0) { const h = H.find((q) => q.from <= t + EPS && q.to > t + EPS); if (h) { segs.push({ s: t, e: h.to, k: 'hold', o: h, i, el }); t = h.to; if (t === INF) return false; continue; } if (dur === 0) return true; const nx = H.find((q) => q.from > t + EPS && q.from < t + left - EPS), dd = nx ? nx.from - t : left; segs.push({ s: t, e: t + dd, k, o, i, el, part: [(dur - left) / dur, (dur - left + dd) / dur] }); t += dd; el += dd; left -= dd; if (left <= EPS) return true; } return true; };
      for (let i = 0; i < work.length; i++) { const [k, dur, o = {}] = work[i];
        if (k === 'ask') { const ru = w.rules || {}; const auto = o.id === 'dep' && ru.dep != null && ru.dep <= t + EPS && !(ru.depOff != null && ru.depOff <= t); if (auto) { autos.push({ id: o.id, t, conv: d.conv }); continue; } if (!run('x', 0, o, i)) return { segs, end: INF, el, asked }; const a = Math.max(t, ansT(o.id)); segs.push(...waitSegs(d, t, a, o, i, el)); asked = { id: o.id, t, a }; if (a === INF) return { segs, end: INF, el, asked }; const v = w.ans[o.id].v; t = a; if (o.id === 'repeat' && v === 'stop') { const go = w.ans.repeat.go == null ? INF : w.ans.repeat.go; segs.push({ s: a, e: go, k: 'hold', o: { id: 'stopped', from: a, to: go }, i, el }); if (go === INF) return { segs, end: INF, el, asked }; t = go; } }
        else if (!run(k, dur, o, i)) return { segs, end: INF, el, asked }; }
      return { segs, end: t, el, asked };
    };
    for (const id of ORDER) {
      const d = D[id], dep = [...d.after, ...d.order, ...d.hideAfter]; const ready = dep.length ? Math.max(...dep.map((q) => (S[q].gone != null ? S[q].gone : S[q].end))) : t0;
      let known = 0; if (d.addedAfter === 'b1') known = S.b1.end; if (d.addedAfter === 's4') known = S.s4.gone;
      const s = { id, d, known, start: ready + d.delay, segs: [], end: INF, asked: null };
      if (s.start < INF) { const r = walk(d, s.start, d.work); Object.assign(s, { segs: r.segs, end: r.end, asked: r.asked }); if (s.segs[0]) s.start = s.segs[0].s; }
      if (d.dropAt != null) { s.gone = INF; if (s.start < INF) { let left = d.dropAt; for (const g of s.segs) { if (g.k === 'hold') continue; if (g.e - g.s >= left - EPS) { s.gone = g.s + left; break; } left -= g.e - g.s; } } s.segs = s.segs.filter((g) => g.s < s.gone).map((g) => ({ ...g, e: Math.min(g.e, s.gone) })); s.end = INF; }
      S[id] = s;
    }
    const leaves = ORDER.filter((id) => D[id].dropAt == null), fin = Math.max(...leaves.map((id) => S[id].end));
    const z = { id: 'z', start: fin, tested: fin + 0.6, applied: INF, pick: null }; if (fin < INF && w.ans.apply) { z.applied = Math.max(z.tested, w.ans.apply.t); z.pick = w.ans.apply.v; if (w.ans.apply.rest != null) z.rest = w.ans.apply.rest; }
    const planChange = S.s4.gone;
    return { w, D, S, z, tp, planChange, fin, autos };
  }

  /* 한도에 닿은 에이전트의 일을 다른 대화가 이어받으면(inc.take) 그때부터의 일은 그 대화의 것이 된다 */
  const takeOf = (M, id, t) => { const k = M.w.inc && M.w.inc.take, s = M.S[id]; return k && s && t >= k.t - EPS && s.end > k.t + EPS && s.d.ag.length === 1 && s.d.ag[0] === k.from ? k : null; };
  /* 답을 받기 전에는 처음 계획의 이름과 예상을 그대로 쓴다 */
  function defAt(M, id, W) {
    const d = M.S[id].d; if (id === 'b3' && d.denied && W < M.w.ans.dep.t - EPS) return { ...d, ...pickDef(SC.STEPS.b3), denied: false };
    if (id === 'c4' && M.w.ans.date && M.w.ans.date.v === 'other' && W < M.w.ans.date.t - EPS) return { ...d, est: SC.STEPS.c4.est }; return d;
  }
  const pickDef = (x) => ({ t: x.t, est: x.est, check: x.check, says: x.says });
  /* 단계의 그때 상태 */
  function stepAt(M, id, W) {
    const s = M.S[id], d = defAt(M, id, W); if (s.known > W + EPS) return null;
    const o = { id, t: d.t, f: d.f, size: d.size, ag: d.ag, conv: d.conv, after: d.after, est: d.est, d, s, st: 'todo', p: 0, start: s.start <= W ? s.start : null, end: s.end <= W + EPS ? s.end : null };
    const tk = takeOf(M, id, W); if (tk) { o.ag = [tk.to]; o.conv = tk.conv; }
    const und = M.w.undone && M.w.undone[d.f]; const isUndone = und && W >= und.t - EPS && !(und.redo != null && W >= und.redo - EPS);
    if (d.addedAfter) { o.added = s.known; o.why = d.why; o.fresh = W - s.known < 4 && s.known > 0; }
    if (s.gone != null && s.gone <= W + EPS) { o.st = 'gone'; o.why = d.dropWhy; o.goneAt = s.gone; return o; }
    if (s.end <= W + EPS) { o.st = 'done'; o.p = 1; if (isUndone) { o.st = 'todo'; o.p = 0; o.undone = und.t; } return o; }
    if (s.start > W + EPS) { if (isUndone) o.held = 'undone'; return o; }
    const g = s.segs.find((q) => W >= q.s - EPS && W < q.e - EPS) || s.segs[s.segs.length - 1]; o.seg = g;
    const el = g.k === 'wait' || g.k === 'hold' ? g.el : g.el + (W - g.s); o.el = el; o.p = Math.min(0.99, lerpP(d.prog, el));
    if (isUndone && M.S[id].start < und.t) { o.p = 0; o.undone = und.t; }
    if (g.k === 'wait') { o.st = 'wait'; o.req = g.o.id; o.since = g.s0; o.sub = g.o.sub; }
    else if (g.k === 'hold') { o.st = 'stop'; o.hold = g.o; o.since = g.s; }
    else { o.st = 'run'; o.kind = g.k; o.sub = g.o.sub; o.item = g.o; o.since = s.start; }
    return o;
  }

  /* 앞으로의 추정. 시작하지 않은 단계는 지금 곧바로 시작한다고 보고, 답은 지금부터 1분 뒤에 받는다고 본다 */
  function forecast(M, W, opt = {}) {
    const out = {}; let eta = 0, why = null; const planPending = M.tp > W + EPS;
    for (const id of ORDER) {
      const v = stepAt(M, id, W); if (!v || v.st === 'gone') continue; const d = v.d; let e = d.est, s0;
      const dep = [...d.after, ...d.order, ...d.hideAfter].filter((q) => out[q] || (stepAt(M, q, W) || {}).st === 'done'); const fd = dep.length ? Math.max(...dep.map((q) => (out[q] ? out[q].e : -INF))) : -INF;
      if (v.st === 'done') { out[id] = { s: v.start, e: v.end, done: true }; continue; }
      if (v.st === 'run') { const st = v.start; const wt = M.S[id].segs.filter((g) => (g.k === 'wait' || g.k === 'hold') && g.e <= W + EPS).reduce((a, g) => a + g.e - g.s, 0); e = Math.max(W, st + d.est + wt); out[id] = { s: st, e, run: true, over: st + d.est + wt < W - EPS }; }
      else if (v.st === 'wait') { const dn = opt.deny && id === 'b3'; const est = dn ? SC.STEPS.b3.deny.est : Math.max(0, d.est - (v.el || 0)); out[id] = { s: W + 1, e: W + 1 + est, wait: true, w0: v.since, deny: dn }; }
      else if (v.st === 'stop') { const rem = Math.max(1, d.est - (v.el || 0)); const to = v.hold.to; out[id] = to < INF ? { s: to, e: to + rem, hold: true } : { s: INF, e: INF, hold: true }; if (!(to < INF)) why = v.hold; }
      else { const hold = (M.w.holds || []).find((h) => W >= h.from - EPS && W < h.to && ((h.conv && h.conv === d.conv) || (h.ag && convAg(M.w, d.conv) === h.ag) || (h.f && h.f === d.f))); s0 = Math.max(planPending ? W + 1 : W < M.tp + 1 ? M.tp + 1 : W, fd); if (hold) { if (!(hold.to < INF)) { why = hold; s0 = INF; } else s0 = Math.max(s0, hold.to); } out[id] = { s: s0, e: s0 + d.est }; }
      out[id].from = dep.filter((q) => out[q] && Math.abs(out[q].e - out[id].s) < 0.01)[0]; if (out[id].e > eta) { eta = out[id].e; out.$last = id; }
    }
    for (const id of ORDER) if (out[id] && out[id].done && out[id].e > eta) eta = out[id].e;
    if (M.fin <= W + EPS && !undone(M, W).length) eta = M.z.tested; return { map: out, eta: eta < INF ? eta : null, why };
  }

  function percent(M, W) {
    const per = {}, tot = { a: 0, b: 0, n: 0, d: 0 };
    for (const id of ORDER) { const v = stepAt(M, id, W); if (!v || v.st === 'gone') continue; const q = (per[v.f] = per[v.f] || { a: 0, b: 0, n: 0, d: 0 }); for (const x of [q, tot]) { x.a += v.size * v.p; x.b += v.size; x.n++; if (v.st === 'done') x.d++; } }
    const f = (x) => (x && x.b ? Math.floor(x.a / x.b * 100 + 1e-6) : 0); return { all: f(tot), n: tot.n, done: tot.d, f: Object.fromEntries(SC.FEATS.map((x) => [x.id, f(per[x.id])])) };
  }

  /* 끝날 때 추정이 바뀐 자취와 까닭. W0은 이 갈래가 시작된 때 */
  function drift(M, W, W0 = null) {
    const pts = [], ch = []; const step = 0.25; let prev = null, prevPlan = W0 != null && M.planChange <= W0;
    const front = (fc) => { let id = fc.map.$last, g = 0; while (id && g++ < 20) { const x = fc.map[id]; if (x.run || x.wait || x.hold || x.done || !x.from || fc.map[x.from].done) break; id = x.from; } return id; };
    for (let m = Math.min(W, W0 == null ? Math.max(0, M.tp) : W0); m <= W + EPS; m += step) { const fc = forecast(M, m); if (fc.eta == null) { pts.push([m, prev]); continue; } const eta = Math.round(fc.eta * 100) / 100; pts.push([m, eta]); const plan = M.planChange <= m;
      if (prev != null && eta > prev + 0.02) { const id = front(fc, m), v = id && stepAt(M, id, m); let kind = 'late'; if (plan && !prevPlan) kind = 'plan'; else if (!v) kind = 'late'; else if (M.S.b3.d.denied && (id === 'b3' || M.S.b3.end > m) && M.S.b3.asked && m - M.S.b3.asked.a <= step + EPS && m >= M.S.b3.asked.a - EPS) kind = 'deny'; else if (v.st === 'wait') kind = 'wait'; else if (v.st === 'run') kind = m - v.start <= step + EPS ? 'late' : 'over'; else if (v.st === 'stop') kind = 'stop'; const last = ch[ch.length - 1]; if (last && last.kind === kind && last.id === id) { last.d += eta - prev; last.to = m; last.eta = eta; } else ch.push({ kind, id, d: eta - prev, from: m - step, to: m, eta }); }
      else if (prev != null && eta < prev - 0.02) { const last = ch[ch.length - 1]; if (last && (last.kind === 'less' || m - last.to <= 0.5 + EPS)) { last.d += eta - prev; last.to = m; last.eta = eta; } else ch.push({ kind: 'less', id: front(fc, m), d: eta - prev, from: m - step, to: m, eta }); }
      prev = eta; prevPlan = plan; }
    /* 여유 안에서 끝난 일: 끝날 때를 밀지 않았다 */
    const free = []; /* 내 답을 기다린 시간. 요청 둘이 겹친 동안은 한 번만 센다 */ let waited = 0, wEnd = -INF; Object.values(M.S).flatMap((s) => s.segs.filter((g) => g.k === 'wait' && g.s <= W)).sort((a, b) => a.s - b.s).forEach((g) => { const e = Math.min(g.e, W); waited += Math.max(0, e - Math.max(g.s, wEnd)); wEnd = Math.max(wEnd, e); }); const pushed = ch.filter((c) => c.kind === 'wait').reduce((a, c) => a + c.d, 0);
    const mg = []; ch.forEach((c) => { const l = mg[mg.length - 1]; if (l && Math.abs(c.d) < 0.45 && c.from - l.to <= 0.5 + EPS) { l.d += c.d; l.to = c.to; l.eta = c.eta; } else mg.push({ ...c }); });
    return { pts, ch: mg.filter((c) => Math.abs(c.d) >= 0.45), waited, pushed, first: pts[0] && pts[0][1], last: prev, free };
  }

  /* 파일. 단계의 고치기 조각마다 저장이 일어나고, 저장 때마다 파일이 조금씩 새 판에 가까워진다 */
  const DATES = SC.F.dates;
  function edits(M) {
    if (M._ed) return M._ed; const out = [];
    for (const id of ORDER) { const s = M.S[id]; const byI = {}; s.segs.forEach((g) => { if (g.k === 'edit' && g.o && g.o.v) (byI[g.i] = byI[g.i] || []).push(g); });
      for (const i of Object.keys(byI)) { const gs = byI[i], o = gs[0].o, pts = Array.isArray(o.saves) ? o.saves : Array.from({ length: o.saves || 1 }, (_, k) => [(k + 1) / (o.saves || 1), (k + 1) / (o.saves || 1)]), dur = s.d.work[i][1], f0 = o.f0 || 0, f1 = o.f1 || 1; const saves = [];
        for (const [x, y] of pts) { const g = gs.find((q) => x > q.part[0] + EPS && x <= q.part[1] + EPS); if (!g) continue; saves.push({ t: g.s + (x - g.part[0]) * dur, f: f0 + (f1 - f0) * y }); }
        const files = [[o.file, o.v], ...(o.also || [])]; const tk = takeOf(M, id, gs[0].s); files.forEach(([file, v]) => out.push({ id, f: s.d.f, ag: tk ? tk.to : s.d.ag[0], conv: tk ? tk.conv : s.d.conv, tree: s.d.tree || 'work', file, v, s: gs[0].s, e: gs[gs.length - 1].e, saves, main: file === o.file })); } }
    out.sort((a, b) => a.s - b.s); M._ed = out; return out;
  }
  const V = (M, v) => { const a = M.w.ans.date, cc = a && a.v === 'cc'; if (v === '@csv') return R.v[cc ? 'csv.cc2' : 'csv.cx']; if (v === '@test') return R.v[cc ? 'test.cc' : 'test.cx']; return R.v[v]; };
  const undone = (M, W) => Object.keys(M.w.undone || {}).filter((f) => undoneAt(M, f, W));
  const undoneAt = (M, f, W) => { const u = M.w.undone && M.w.undone[f]; return !!(u && W >= u.t - EPS && !(u.redo != null && W >= u.redo - EPS)); };
  function fileAt(M, file, W, tree = 'work') {
    const base = R.base[file] || null; let cur = base, by = null, last = null; const hist = [];
    const E = edits(M).filter((e) => e.file === file && e.tree === tree && e.s <= W + EPS && !undoneAt(M, e.f, W));
    if (file === DATES && tree === 'work') { let key = null, f1 = 0, f2 = 0; for (const e of E) { const sv = e.saves.filter((q) => q.t <= W + EPS); if (!sv.length) continue; const q = sv[sv.length - 1]; if (e.v === '@dates') f2 = q.f; else { key = e.v; f1 = q.f; } if (last == null || q.t >= last) { last = q.t; by = e; } hist.push({ e, saves: sv }); } const A = key ? R.partial(base, R.v[key], f1) : base; cur = f2 ? R.partial(A, f1 >= 1 || !key ? R.v[key ? key + '.iso' : 'dates.iso'] : A, f2) : A; if (f2 >= 1 && key && f1 < 1) cur = R.partial(R.v['dates.iso'], R.v[key + '.iso'], f1); return { file, tree, base, lines: cur, by, last, hist }; }
    for (const e of E) { const sv = e.saves.filter((q) => q.t <= W + EPS); if (!sv.length) continue; const q = sv[sv.length - 1], prev = cur; const f0 = 0; cur = R.partial(prev, V(M, e.v), q.f - f0); last = q.t; by = e; hist.push({ e, saves: sv, prev }); }
    return { file, tree, base, lines: cur, by, last, hist };
  }
  function filesAt(M, W) {
    const E = edits(M).filter((e) => e.saves.some((q) => q.t <= W + EPS) && !undoneAt(M, e.f, W)); const keys = [...new Set(E.map((e) => e.tree + '|' + e.file))]; const merged = E.some((e) => e.id === 'c4');
    /* 두 답을 합치기 전에는 에이전트마다 따로 고치는 사본이 있고, 합친 뒤에는 작업 폴더의 파일만 남는다 */
    return keys.map((k) => { const [tree, file] = k.split('|'); if (tree !== 'work' && merged) return null; const x = fileAt(M, file, W, tree), es = E.filter((e) => e.file === file && e.tree === tree); const c = R.count(R.diff(x.base || [], x.lines || [])); if (!c.add && !c.del) return null; return { file, tree, ...c, isNew: !x.base, ag: [...new Set(es.map((e) => e.ag))], f: [...new Set(es.map((e) => e.f))], steps: [...new Set(es.map((e) => e.id))], last: x.last, by: x.by }; }).filter(Boolean);
  }
  /* CSV 변경의 이름은 고른 답을 따른다. 고르기 전과 직접 적은 답은 어느 쪽도 아닌 이름 */
  const changeName = (M, f, W) => { if (f.id !== 'csv') return f.change; const a = M.w.ans.date; return (a && a.t <= W + EPS && { cx: 'CSV 날짜를 일 먼저 읽기', cc: 'CSV 날짜를 월 먼저 읽기' }[a.v]) || f.change; };
  /* 변경 = 기능 하나가 고친 파일 묶음 */
  function changesAt(M, W) {
    const out = []; for (const f of SC.FEATS) { const E = edits(M).filter((e) => e.f === f.id && e.saves.some((q) => q.t <= W + EPS)); if (!E.length) continue; const isUnd = undoneAt(M, f.id, W); const M2 = { ...M, w: { ...M.w, undone: null }, _ed: M._ed }; const trees = [...new Set(E.map((e) => e.tree))]; const inWork = trees.includes('work'); const use = inWork ? ['work'] : trees;
      const files = []; use.forEach((tree) => [...new Set(E.filter((e) => e.tree === tree).map((e) => e.file))].forEach((file) => { const mine = fileOnly(M2, file, W, f.id, tree); const c = R.count(R.diff(mine.base || [], mine.lines || [])); if (c.add || c.del) files.push({ file, tree, ...c, isNew: !R.base[file], last: mine.last }); }));
      if (!files.length) continue; const last = Math.max(...files.map((x) => x.last)); out.push({ id: f.id, t: changeName(M, f, W), f: f.id, ag: [...new Set(E.map((e) => M.S[e.id].d.ag[0]))], files, add: files.reduce((a, x) => a + x.add, 0), del: files.reduce((a, x) => a + x.del, 0), at: last, first: Math.min(...E.map((e) => e.saves[0].t)), copies: !inWork, undone: isUnd ? M.w.undone[f.id].t : null, steps: [...new Set(E.map((e) => e.id))] }); }
    return out;
  }
  /* 한 기능이 고친 것만 얹은 파일 */
  function fileOnly(M, file, W, f, tree) {
    if (file === DATES && tree === 'work') { const base = R.base[file]; const E = edits(M).filter((e) => e.file === file && e.tree === tree && e.f === f && e.saves.some((q) => q.t <= W + EPS)); if (!E.length) return { base, lines: base, last: 0 }; const e = E[E.length - 1], q = e.saves.filter((x) => x.t <= W + EPS).pop(); return { base, lines: R.partial(base, e.v === '@dates' ? R.v['dates.iso'] : R.v[e.v], q.f), last: q.t }; }
    const M3 = { ...M, _ed: edits(M).filter((e) => e.f === f) }; return fileAt(M3, file, W, tree);
  }

  /* 있었던 일. 되감기의 한 걸음, 보조 줄, 터미널, 단계 자세히가 모두 이 목록을 쓴다 */
  function events(M) {
    if (M._ev) return M._ev; const out = []; const push = (t, k, o = {}) => { if (t < INF) out.push({ t, k, ...o }); };
    push(0, 'plan', { conv: 't1' }); if (M.tp < INF) push(M.tp, 'answer', { id: 'plan', conv: 't1' }); M.autos.forEach((a) => push(a.t, 'auto', { id: a.id, conv: a.conv }));
    let n = { work: SC.TESTS.base, cx: SC.TESTS.base + 1, cc: SC.TESTS.base + 1 };
    for (const id of ORDER) { const s = M.S[id], d = s.d; if (!s.segs.length) continue; const lim = s.gone != null ? s.gone : INF;
      if (d.addedAfter && s.known < INF) push(s.known, 'add', { id, conv: d.conv });
      push(s.start, 'start', { id, conv: d.conv });
      s.segs.forEach((g, gi) => { const endOfItem = g.e < INF && (!g.part || g.part[1] >= 1 - EPS); if (g.k === 'test' && endOfItem) push(g.e, g.k, { id, conv: d.conv, seg: g }); if (g.k === 'fail' && endOfItem) push(g.s + Math.min(1, (g.e - g.s) / 2), g.k, { id, conv: d.conv, seg: g }); if (g.k === 'bench' && endOfItem) push(g.e, 'bench', { id, conv: d.conv }); if (g.k === 'read' && (!g.part || g.part[0] === 0)) push(g.s, 'read', { id, conv: d.conv, file: g.o.file }); if (g.k === 'wait') { if (g.head) push(g.s, 'ask', { id: g.o.id, step: id, conv: d.conv }); if (g.tail && g.e < INF) push(g.e, 'answer', { id: g.o.id, step: id, conv: d.conv }); } if (g.k === 'hold') push(g.s, 'stop', { id, conv: d.conv, hold: g.o }); });
      const wallOfEl = (el) => { for (const g of s.segs) { if (g.k === 'wait' || g.k === 'hold') continue; if (el >= g.el - EPS && el <= g.el + (g.e - g.s) + EPS) return g.s + (el - g.el); } return INF; };
      (d.says || []).forEach(([el, tx]) => { const t = wallOfEl(el); if (t <= lim) push(t, 'say', { id, conv: d.conv, text: tx }); });
      (d.decide || []).forEach(([el, tx]) => { const t = wallOfEl(el); if (t <= lim) push(t, 'decide', { id, conv: d.conv, text: tx, ag: d.ag[0] }); });
      if (s.end < INF) push(s.end, 'end', { id, conv: d.conv }); if (s.gone < INF && s.gone != null) push(s.gone, 'gone', { id, conv: d.conv }); }
    edits(M).forEach((e) => { if (e.main) e.saves.forEach((q, i) => push(q.t, 'save', { id: e.id, conv: e.conv, file: e.file, f: q.f, tree: e.tree, i })); });
    if (M.z.start < INF) { push(M.z.tested, 'test', { id: 'z', conv: 't1' }); push(M.z.tested, 'ask', { id: 'apply', conv: 't1' }); if (M.z.applied < INF) push(M.z.applied, 'answer', { id: 'apply', conv: 't1' }); }
    out.forEach((e) => { const tk = takeOf(M, e.step || e.id, e.t); if (tk) { e.conv = tk.conv; if (e.ag) e.ag = tk.to; } });
    const rank = { ask: 9, answer: 0, end: 5, start: 6 }; out.sort((a, b) => a.t - b.t || (rank[a.k] ?? 4) - (rank[b.k] ?? 4));
    /* 검사 개수 매기기 */
    let merged = false, bud = 0; out.forEach((e) => { if (e.k !== 'test' && e.k !== 'fail') return; let tot = SC.TESTS.base; if (e.id === 'c1' || e.id === 'c2') tot += 1; else { if (e.id === 'c4') merged = true; if (e.id === 'b5') bud = 5; tot += (merged ? 1 : 0) + bud; } e.total = tot; e.pass = e.k === 'fail' ? tot - 1 : tot; });
    M._ev = out; return out;
  }
  const testsAt = (M, W) => { const e = events(M).filter((x) => (x.k === 'test' || x.k === 'fail') && x.t <= W + EPS).pop(); let tot = SC.TESTS.base; if (M.S.c4.end <= W + EPS) tot += 1; if (M.S.b5.end <= W + EPS) tot += 5; return { last: e || null, total: tot }; };

  /* 지금 답을 기다리는 요청 */
  function requests(M, W) {
    const out = []; if (M.tp > W + EPS) out.push({ id: 'plan', since: 0 });
    for (const id of ORDER) { const v = stepAt(M, id, W); if (v && v.st === 'wait') out.push({ id: v.req, since: v.since, step: id }); }
    if (M.z.start < INF && M.z.tested <= W + EPS && !(M.z.applied <= W + EPS) && !undone(M, W).length) out.push({ id: 'apply', since: M.z.tested, step: 'z' });
    out.sort((a, b) => a.since - b.since); out.forEach((r, i) => { r.n = i + 1; r.min = Math.floor(W - r.since + EPS); const q = SC.REQ[r.id]; Object.assign(r, { ...q, ag: q.ag.map((a) => subOf(M.w, a)), id: r.id, step: r.step, blocks: blocked(M, W, r.step) }); });
    return out;
  }
  /* 이 단계에 묶여 기다리는 뒤 단계 */
  function blocked(M, W, id) {
    if (!id || id === 'z') return []; const vis = ORDER.filter((q) => { const v = stepAt(M, q, W); return v && v.st === 'todo'; }); const set = new Set(); let grow = true; const seen = new Set([id]);
    while (grow) { grow = false; for (const q of vis) if (!seen.has(q) && M.S[q].d.after.some((a) => seen.has(a))) { seen.add(q); set.add(q); grow = true; } } return [...set];
  }

  function timeline(world) {
    const E = world.epochs.map((e, i) => ({ ...e, i, parent: e.parent == null ? i - 1 : e.parent, M: sim({ ans: e.ans, holds: e.holds || [], undone: e.undone || null, rules: e.rules || null, sub: world.sub || null, inc: e.inc !== undefined ? e.inc : world.inc }) }));
    /* 지금 갈래까지 이어지는 길. 길에서 벗어난 구간은 되돌려서 버린 구간이다 */
    const pathOf = (i) => { const keep = {}; keep[i] = INF; while (i > 0) { const p = E[i].parent; keep[p] = E[i].from; i = p; } return keep; };
    const offAt = (i, W) => (i > 0 && W <= E[i].from + EPS ? offAt(E[i].parent, W) : E[i].off);
    const startWall = (e) => (e.i === 0 ? -INF : e.from + e.off);
    const pick = (t) => { let r = E[0]; for (const e of E) if (t >= startWall(e) - EPS) r = e; return r; };
    /* 일한 분 -> 화면 시각 */
    const wall = (i, W) => { if (W === INF || W == null) return W; return W + offAt(i, W); };
    const frozen = world.inc && world.inc.id === 'offline' && world.inc.t != null ? world.inc.t : null;
    /* raw이면 연결이 끊겨도 멈추지 않는다. 터미널은 LEMON과 상관없이 흐르기 때문 */
    function at(t, raw) {
      const real = t; if (!raw && frozen != null && t > frozen && !world.inc.back) t = frozen; const e = pick(t), W = t - e.off, M = e.M, w = (x) => wall(e.i, x);
      const steps = {}; for (const id of ORDER) { const v = stepAt(M, id, W); if (!v) continue; steps[id] = { ...v, start: w(v.start), end: w(v.end), since: w(v.since), goneAt: w(v.goneAt), added: w(v.added), min: v.since != null ? Math.floor(W - v.since + EPS) : null, undone: v.undone != null ? w(v.undone) : null, ...(v.hold ? { holdAt: v.hold.at != null ? v.hold.at : w(v.hold.from), holdTo: v.hold.to + e.off } : {}) }; }
      const pc = percent(M, W), fc = forecast(M, W), rq = requests(M, W).map((r) => ({ ...r, since: w(r.since) }));
      const changed = M.planChange <= W + EPS; let pcBefore = null; if (changed) pcBefore = percent(M, M.planChange - 0.01).all;
      const etaBefore = changed ? forecast(M, M.planChange - 0.01).eta : null, offC = changed ? offAt(e.i, M.planChange) : 0;
      /* 일이 늘어 퍼센트가 내려간 때. 5분 동안 앞의 값을 함께 적는다 */
      let dip = null; [...new Set(ORDER.map((id) => M.S[id].known))].filter((k) => k > 0 && k <= W + EPS && W - k < 5).sort((a, b) => b - a).some((k) => { const a = percent(M, k - 0.01).all, b = percent(M, k).all; if (b < a) dip = { at: w(k), from: a, to: b }; return dip; });
      const und = undone(M, W), z = M.z.applied <= W + EPS ? 'done' : und.length ? 'todo' : M.z.tested <= W + EPS ? 'wait' : M.fin <= W + EPS ? 'run' : 'todo';
      /* 추정도 화면 시각으로 옮긴다. 이미 지난 시각은 그 일이 있던 갈래의 시각으로 */
      const map = {}; Object.entries(fc.map).forEach(([k, v]) => { map[k] = k[0] === '$' ? v : { ...v, s: v.done || v.run ? w(v.s) : v.s + e.off, e: v.done ? w(v.e) : v.e + e.off, ...(v.w0 != null ? { w0: w(v.w0) } : {}) }; });
      return { t, real, W, epoch: e.i, M, steps, pct: pc.all, pf: pc.f, n: pc.n, done: pc.done, fc: { ...fc, map, eta: fc.eta == null ? null : M.fin <= W + EPS && !und.length ? w(fc.eta) : fc.eta + e.off }, req: rq, dip, und, stale: !raw && frozen != null && real > frozen && !world.inc.back ? frozen : null,
        plan: { pending: M.tp > W + EPS, at: w(M.tp), changed, changeAt: w(M.planChange), before: pcBefore, after: changed ? percent(M, M.planChange).all : null, etaBefore: etaBefore == null ? null : etaBefore + offC, etaAfter: changed ? (forecast(M, M.planChange).eta || 0) + offC : null },
        z: { st: z, at: w(M.z.rest <= W + EPS ? M.z.rest : M.z.applied), pick: M.z.rest <= W + EPS ? 'all' : M.z.pick, only: M.z.rest <= W + EPS ? null : M.w.ans.apply && M.w.ans.apply.only }, tests: testsAt(M, W), off: e.off, wall: w };
    }
    /* 시간 판에 그릴 조각들. 되돌린 뒤 버려진 구간은 cut */
    function clips(t) {
      const cur = pick(t), out = [], path = pathOf(cur.i); E.forEach((e) => { if (e.i > cur.i) return; const A = e.i === 0 ? 0 : e.from, nx = E[e.i + 1], B = e.i === cur.i ? t - e.off : nx.from + nx.off - e.off, keep = path[e.i] == null ? -INF : path[e.i];
        for (const id of ORDER) { const s = e.M.S[id]; s.segs.forEach((g, gi) => { const parts = keep > g.s && keep < g.e ? [[g.s, keep], [keep, g.e]] : [[g.s, g.e]]; parts.forEach(([p, q]) => { const a = Math.max(p, A), b = Math.min(q, B); if (b - a <= EPS) return; const tk = g.k !== 'hold' && takeOf(e.M, id, g.s); out.push({ id, conv: tk ? tk.conv : s.d.conv, f: s.d.f, ag: tk ? tk.to : s.d.ag[0], k: g.k, o: g.o, s: a + e.off, e: b + e.off, first: gi === 0 && a === g.s, open: e.i === cur.i && g.e > B + EPS, cut: a >= keep - EPS, epoch: e.i, seed: (id.charCodeAt(0) * 31 + id.charCodeAt(1) * 7 + g.i * 13 + gi) }); }); }); } });
      return out;
    }
    const evAll = () => { const out = [], lastPath = pathOf(E.length - 1); E.forEach((e) => { const nx = E[e.i + 1], lo = e.i === 0 ? -INF : e.from + EPS * 2, hi = nx ? nx.from + nx.off - e.off : INF; const keep = lastPath[e.i] == null ? -INF : lastPath[e.i]; events(e.M).forEach((x) => { if (x.t > lo && x.t <= hi) out.push({ ...x, W: x.t, t: x.t + e.off, epoch: e.i, M: e.M, cut: x.t > keep + EPS }); }); if (e.i > 0) out.push({ t: e.from + e.off, k: 'rewind', to: wall(e.i, e.from), conv: 't1' }); }); out.sort((a, b) => a.t - b.t); return out; };
    let evc = null; const evs = () => (evc = evc || evAll());
    return { E, at, clips, pick, wall, events: evs,       /* 그때그때 화면에 적혀 있던 추정을 잇는다. 되돌린 순간은 '되돌림'으로 적는다 */
      drift: (t) => { const cur = pick(t); let pts = [], ch = [], last = null, d; for (let i = 0; i <= cur.i; i++) { const e = E[i], nx = E[i + 1], mv = (x) => x + e.off; d = drift(e.M, i === cur.i ? t - e.off : nx.from + nx.off - e.off, i ? e.from : null); const f = d.first == null ? null : mv(d.first); if (i && last != null && f != null && Math.abs(f - last) >= 0.45) ch.push({ kind: 'back', id: null, d: f - last, from: mv(e.from), to: mv(e.from), eta: f, at: wall(i, e.from) }); pts = pts.concat(d.pts.map(([a, b]) => [mv(a), b == null ? null : mv(b)])); ch = ch.concat(d.ch.map((c) => ({ ...c, from: mv(c.from), to: mv(c.to), eta: mv(c.eta) }))); if (d.last != null) last = mv(d.last); } const p0 = pts.find((p) => p[1] != null); return { ...d, pts, ch, first: p0 ? p0[1] : null, last }; },
      /* 코드 흐름의 숫자: 그 값을 잰 단계가 지금 갈래에서 거기까지 갔을 때만 있다 */
      traces: (t) => { const e = pick(t), M = e.M, W = t - e.off; const out = {}; Object.entries(SC.TRACE).forEach(([k, tr]) => { if (tr.undo && undoneAt(M, 'spd', W)) return; let at = INF; for (const g of M.S[tr.step].segs) { if (g.k === 'wait' || g.k === 'hold') continue; if (tr.el <= g.el + (g.e - g.s) + EPS) { at = g.s + Math.max(0, tr.el - g.el); break; } } if (at <= W + EPS) out[k] = { ...tr, at: wall(e.i, at) }; }); return out; },
      /* git에 없어 되돌려도 돌아오지 않는 파일을 지운 때 */
      lost: (t) => evs().filter((x) => x.k === 'answer' && x.id === 'danger' && x.t <= t + EPS && x.M.w.ans.danger && x.M.w.ans.danger.v === 'once').map((x) => ({ t: x.t, n: SC.REQ.danger.total - SC.REQ.danger.tracked })),
      file: (f, t, tree) => { const e = pick(t), x = fileAt(e.M, f, t - e.off, tree); return { ...x, last: x.last == null ? null : wall(e.i, x.last) }; }, files: (t) => { const e = pick(t); return filesAt(e.M, t - e.off).map((x) => ({ ...x, last: wall(e.i, x.last) })); },
      changes: (t) => { const e = pick(t); return changesAt(e.M, t - e.off).map((c) => ({ ...c, at: wall(e.i, c.at), first: wall(e.i, c.first), undone: c.undone == null ? null : wall(e.i, c.undone), files: c.files.map((x) => ({ ...x, last: wall(e.i, x.last) })) })); },
      only: (f, file, t, tree = 'work') => { const e = pick(t); return fileOnly({ ...e.M, w: { ...e.M.w, undone: null } }, file, t - e.off, f, tree); },
      forecastIf: (t, opt) => { const e = pick(t); const x = forecast(e.M, t - e.off, opt); const mv = (q) => q + e.off; return { eta: x.eta == null ? null : mv(x.eta), map: Object.fromEntries(Object.entries(x.map).filter(([k]) => k[0] !== '$').map(([k, v]) => [k, { ...v, s: v.done ? wall(e.i, v.s) : mv(v.s), e: v.done ? wall(e.i, v.e) : mv(v.e) }])) }; } };
  }
  const freshWorld = (ans = {}) => ({ sub: null, inc: null, epochs: [{ off: 0, from: 0, ans: { plan: { v: 'start', t: 1 }, ...ans }, holds: [], undone: {}, rules: {} }] });
  LM.engine = { hm, hm0, convAg, subOf, sim, stepAt, forecast, percent, drift, timeline, freshWorld, events, edits, blocked, ORDER, INF };
})(typeof window !== 'undefined' ? window : globalThis);
