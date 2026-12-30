/* LEMON 시연 데모: 두 화면이 함께 쓰는 작은 부품 */
(function () {
  const LM = window.LM; const P = window.htmPreact; const { html, useState, useRef, useEffect, useLayoutEffect, useMemo } = P;
  const cx = (...a) => a.filter(Boolean).join(' ');
  const at = (x, y, w, h) => ({ left: x + 'px', top: y + 'px', ...(w != null ? { width: w + 'px' } : {}), ...(h != null ? { height: h + 'px' } : {}) });
  const range = (n) => [...Array(Math.max(0, n)).keys()];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const Ico = ({ n, s = 16, w = 1.75, c = '' }) => html`<svg class=${cx('ico', c)} width=${s} height=${s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width=${w} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: LM.iconPaths[n] || '' }}></svg>`;
  /* 에이전트 표시. mono이면 글자색을 따른다. me는 사람 */
  const Ag = ({ id, s = 16, mono, c = '' }) => (id === 'me' ? html`<${Ico} n="user-round" s=${s} w=${1.9} c=${cx('ag', c)} />` : html`<svg class=${cx('ag', 'ag-' + id, c)} width=${s} height=${s} viewBox="0 0 24 24" fill=${id === 'cc' && !mono ? '#D97757' : 'currentColor'} fill-rule="evenodd" role="img" aria-label=${LM.sc.AG[id].short} dangerouslySetInnerHTML=${{ __html: LM.agentPaths[id] }}></svg>`);
  const Ags = ({ ids, s = 16, mono }) => html`<span class="ags">${ids.map((id) => html`<${Ag} id=${id} s=${s} mono=${mono} />`)}</span>`;
  const agName = (id, long) => (id === 'me' ? LM.t('나') : long ? LM.sc.AG[id].name : LM.sc.AG[id].short);

  const L1 = 'M0 7.5V81.5A18.5 18.5 0 0 0 18.5 100H92.5A7.5 7.5 0 0 0 92.5 85H18.5A3.5 3.5 0 0 1 15 81.5V7.5A7.5 7.5 0 0 0 0 7.5Z';
  const L2 = 'M22 56.072L22 4.108A4 4 0 0 1 26.216 0.114A78 78 0 0 1 53.953 6.845A4 4 0 0 1 55.778 12.494L29.464 58.072A4 4 0 0 1 22 56.072ZM39.026 55.51L61.841 15.994A4 4 0 0 1 67.645 14.751A78 78 0 0 1 85.249 32.355A4 4 0 0 1 84.006 38.159L44.49 60.974A4 4 0 0 1 39.026 55.51ZM41.928 70.536L87.506 44.222A4 4 0 0 1 93.155 46.047A78 78 0 0 1 99.886 73.784A4 4 0 0 1 95.892 78L43.928 78A4 4 0 0 1 41.928 70.536Z';
  const Logo = ({ s = 18 }) => html`<svg class="logo" width=${s} height=${s} viewBox="0 0 100 100" aria-label="LEMON"><path fill="currentColor" d=${L1} /><path fill="#F2C230" d=${L2} /></svg>`;
  /* Lite, Pro 표시. 이 두 글자에만 쓰는 글꼴 */
  const Mark = ({ k, s }) => html`<span class=${'mark mark-' + k} style=${{ fontSize: (s || (k === 'lite' ? 20 : 17)) + 'px' }}>${k === 'lite' ? 'Lite' : 'Pro'}</span>`;

  /* 꺾은선: 모서리를 r만큼 둥글린다 */
  function rpoly(pts, r = 12) {
    const p = pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 0.01); const f = (v) => +v.toFixed(2);
    if (p.length < 3) return 'M' + p.map((q) => q.map(f).join(' ')).join('L'); let d = `M${p[0].map(f).join(' ')}`;
    for (let i = 1; i < p.length - 1; i++) { const [a, b, c] = [p[i - 1], p[i], p[i + 1]], l1 = Math.hypot(b[0] - a[0], b[1] - a[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]), q = Math.min(r, l1 / 2, l2 / 2); const s = [b[0] - (b[0] - a[0]) / l1 * q, b[1] - (b[1] - a[1]) / l1 * q], e = [b[0] + (c[0] - b[0]) / l2 * q, b[1] + (c[1] - b[1]) / l2 * q]; d += `L${s.map(f).join(' ')}Q${b.map(f).join(' ')} ${e.map(f).join(' ')}`; }
    return d + `L${p[p.length - 1].map(f).join(' ')}`;
  }

  /* 코드 색 */
  const KW = /^(import|from|export|async|await|function|const|let|return|if|else|new|null|undefined|true|false|for|of|throw)$/;
  const hlMemo = new Map();
  function hl(src) {
    if (hlMemo.has(src)) return hlMemo.get(src); const re = /(\/\/.*$)|("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(?=(\()?)|([\s\S])/g; const out = []; let m, plain = ''; const push = (c, t) => { if (plain) { out.push(plain); plain = ''; } out.push(html`<i class=${c}>${t}</i>`); };
    while ((m = re.exec(src))) { if (m[1]) push('hc', m[1]); else if (m[2]) push('hs', m[2]); else if (m[3]) push('hn', m[3]); else if (m[4]) { if (KW.test(m[4])) push('hk', m[4]); else if (m[5]) push('hf', m[4]); else plain += m[4]; } else plain += m[6]; }
    if (plain) out.push(plain); hlMemo.set(src, out); return out;
  }
  /* 줄 비교를 그린다. rows = LM.repo.diff 결과. ctx를 주면 바뀐 곳 둘레만 */
  const Code = ({ rows, ctx, max, md, c = '', num = true, sign = true }) => {
    let r = LM.repo.hunk(rows, ctx); const more = max && r.length > max ? r.length - max : 0; if (more) r = r.slice(0, max);
    return html`<div class=${cx('code', c)}>${r.map(([k, o, n, t]) => (k === '@' ? html`<div class="cl gap"></div>` : html`<div class=${cx('cl', k === '+' && 'add', k === '-' && 'del')}>${num && html`<span class="n">${k === '-' ? '' : n}</span>`}${sign && html`<span class="m">${k === '-' ? '−' : k === '+' ? '+' : ''}</span>`}<span class="tx">${md ? t : hl(t)}${t ? '' : ' '}</span></div>`))}${more ? html`<div class="cl more">${LM.t('{n}줄 더', { n: more })}</div>` : ''}</div>`;
  };
  /* 함수 하나만 남긴다: 이름이 있는 줄부터 닫는 괄호까지 */
  LM.fnRows = (rows, name) => { const i = rows.findIndex((r) => r[3].includes('function ' + name + '(')); if (i < 0) return rows; let j = i; while (j < rows.length - 1 && !(rows[j][3] === '}' && rows[j][0] !== '-')) j++; return rows.slice(i, j + 1); };
  /* 복사. 된 뒤에만 되었다고 알린다. 막힌 곳에서는 숨은 글상자로 한 번 더 해 본다 */
  LM.copy = (v, done, fail) => { const ok = () => done && done(), no = () => { const el = document.createElement('textarea'), was = document.activeElement; el.value = v; el.style.cssText = 'position:fixed;left:-99px;top:0;opacity:0'; document.body.appendChild(el); el.select(); let r = false; try { r = document.execCommand('copy'); } catch (e) { /* 막힌 곳 */ } el.remove(); if (was && was.focus) was.focus({ preventScroll: true }); r ? ok() : fail && fail(); }; try { navigator.clipboard.writeText(v).then(ok, no); } catch (e) { no(); } };
  const PM = ({ a, d }) => html`<span class="pm">${a ? html`<span class="pa">+${a}</span>` : ''}${d ? html`<span class="pd">−${d}</span>` : ''}</span>`;
  const Cal = ({ y = 2026, m, d }) => { const f = new Date(y, m - 1, 1).getDay(), n = new Date(y, m, 0).getDate(); const wd = LM.lang() === 'en' ? ['S', 'M', 'T', 'W', 'T', 'F', 'S'] : ['일', '월', '화', '수', '목', '금', '토']; return html`<div class="cal"><div class="cal-m">${LM.lang() === 'en' ? new Date(y, m - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' }) : `${y}년 ${m}월`}</div><div class="cal-g">${wd.map((x) => html`<i>${x}</i>`)}${range(f).map(() => html`<span></span>`)}${range(n).map((x) => html`<span class=${x + 1 === d ? 'on' : ''}>${x + 1}</span>`)}</div></div>`; };

  /* 글자 너비를 재어 줄 수를 미리 안다 (블록 높이 계산용) */
  let cvs; const mw = new Map();
  function textW(t, font) { const k = font + '|' + t; if (mw.has(k)) return mw.get(k); cvs = cvs || document.createElement('canvas').getContext('2d'); cvs.font = font; const w = cvs.measureText(t).width; mw.set(k, w); return w; }
  function lines(t, font, width, sp = 0) { let n = 1, cur = 0; const space = textW(' ', font); for (const w of t.split(' ')) { const l = textW(w, font) + sp * w.length; if (cur && cur + space + l > width) { n++; cur = l; } else cur += (cur ? space : 0) + l; } return n; }
  const forgetWidths = () => mw.clear();

  /* 끌기. onMove(dx, dy, e)의 dx, dy는 화면 배율을 뺀 값 */
  function drag(e, { move, end, scale = 1 }) { const x0 = e.clientX, y0 = e.clientY; let moved = false; const m = (q) => { const dx = (q.clientX - x0) / scale, dy = (q.clientY - y0) / scale; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true; if (moved) move(dx, dy, q); }; const u = (q) => { window.removeEventListener('pointermove', m); window.removeEventListener('pointerup', u); window.removeEventListener('pointercancel', u); end && end(moved, q); }; window.addEventListener('pointermove', m); window.addEventListener('pointerup', u); window.addEventListener('pointercancel', u); }
  const useSize = () => { const ref = useRef(null); const [z, set] = useState(null); useLayoutEffect(() => { const el = ref.current; if (!el) return; const f = () => { const w = el.offsetWidth, h = el.offsetHeight; set((q) => (q && q.w === w && q.h === h ? q : { w, h })); }; f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect(); }, []); return [ref, z]; };
  const rng = (seed = 1) => { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); };
  /* 단추. k: p 주된 답, d 진한 단추, o 테두리, g 빨간 위험 */
  const Btn = ({ k = '', key2, children, onClick, off, title, c = '', sm, ...o }) => html`<button type="button" class=${cx('btn', k && 'btn-' + k, sm && 'btn-sm', c)} disabled=${!!off} title=${title} onClick=${onClick} ...${o}>${children}${key2 ? html`<kbd>${key2}</kbd>` : ''}</button>`;
  /* 숫자의 출처 표시 */
  const Src = ({ k }) => html`<em class=${'src src-' + k}>${LM.t({ est: '추정', say: '에이전트 말', ok: '확인됨' }[k])}</em>`;
  const Toggle = ({ on, set, label }) => html`<button type="button" class=${cx('toggle', on && 'on')} role="switch" aria-checked=${on} aria-label=${label} onClick=${() => set(!on)}></button>`;
  const Pv = P.createContext(null); /* 미리보기 안에서 보일 모드 */
  LM.ui = { ...P, Pv, html, cx, at, range, clamp, Ico, Ag, Ags, agName, Logo, Mark, rpoly, hl, Code, PM, Cal, textW, lines, forgetWidths, drag, useSize, rng, Btn, Src, Toggle };
})();
