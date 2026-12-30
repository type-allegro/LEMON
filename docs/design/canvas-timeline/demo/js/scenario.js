/* LEMON 시연 데모: 시나리오 (expense-cli 0.4). 시각은 분, 13:50이 0이다.
   에이전트가 보내는 계획과 소식을 그대로 흉내 낸 원본이고, 화면의 숫자는 engine.js가 여기서 계산한다. */
(function (root) {
  const LM = (root.LM = root.LM || {});
  const F = { add: 'src/commands/add.mjs', limit: 'src/commands/limit.mjs', cli: 'bin/cli.mjs', dates: 'src/core/dates.mjs', csv: 'src/io/csv.mjs', store: 'src/io/store.mjs', table: 'src/report/table.mjs', totals: 'src/report/totals.mjs', budget: 'src/budget.mjs', readme: 'README.md', pkg: 'package.json', lock: 'package-lock.json', tcsv: 'test/csv.test.mjs', tbud: 'test/budget.test.mjs', bench: 'bench/report.mjs' };
  const T0 = 13 * 60 + 50;

  const AG = {
    cc: { name: 'Claude Code', short: 'Claude', ver: '2.1.349', call: '/lemon app', files: ['~/.claude/settings.json', '~/.claude.json', '~/.claude/skills/lemon/SKILL.md'] },
    cx: { name: 'Codex', short: 'Codex', ver: '0.177.4', call: '$lemon app', files: ['~/.codex/hooks.json', '~/.codex/config.toml', '~/.codex/skills/lemon/SKILL.md'] },
    cu: { name: 'Cursor', short: 'Cursor', ver: '3.35.4', call: '/lemon app', files: ['~/.cursor/hooks.json', '~/.cursor/mcp.json', '~/.cursor/cli-config.json', '~/.cursor/rules/lemonade.mdc'] },
  };
  /* 대화. LEMON은 대화를 만들지 않고 열려 있는 대화를 따라간다 */
  const CONV = {
    t1: { ag: 'cc', n: 1, f: 'bud' }, t2: { ag: 'cx', n: 2, f: 'spd' }, t3: { ag: 'cx', n: 3, f: 'csv' }, t4: { ag: 'cc', n: 4, f: 'csv' }, t5: { ag: 'cu', n: 5, f: 'doc' },
  };
  const FEATS = [
    { id: 'bud', name: '월 예산 한도', change: '월 예산 한도 추가', colW: 300, single: 200 },
    { id: 'doc', name: '사용 설명', change: 'README 예제 줄이기', colW: 220 },
    { id: 'csv', name: 'CSV 가져오기', change: 'CSV 날짜 읽는 순서', colW: 232 },
    { id: 'spd', name: '보고서 속도', change: '5년 치 보고서 속도 개선', colW: 224 },
  ];
  /* 일(work): [종류, 분, {file, v(파일 판), sub(지금 하는 일 한 줄), saves}]
     종류: read 읽기, plan 계획, edit 고치기, test 검사 통과, fail 검사 실패, bench 재기, ask 내 답을 기다림
     prog: 에이전트가 알린 진행 몫 [일한 분, 0~1]. 사이는 직선으로 잇는다.
     delay: 앞 단계가 끝난 뒤 실제로 시작하기까지 걸린 분. 추정에는 들어가지 않는다. */
  const STEPS = {
    b1: { f: 'bud', t: '남은 금액 계산', size: 5, conv: 't1', ag: ['cc'], est: 12, after: [], delay: 10, prog: [[0, 0], [16, 0.6], [22, 1]],
      work: [['read', 3, { file: F.store, sub: '기록 읽는 방식 확인 중' }], ['read', 4, { file: F.dates, sub: '달을 나누는 방식 확인 중' }], ['plan', 9.2, { sub: '계획 세우는 중' }], ['edit', 5.8, { file: F.budget, v: 'budget', sub: '분류마다 남은 금액 구하는 중', saves: 3 }]],
      check: ['달별 지출 읽기', '분류별로 더하기', '한도에서 빼기'],
      says: [[16.5, '한도는 limits.json에 이미 자리가 있어 그대로 씁니다. 새 파일 하나로 끝납니다.']], decide: [[19, '한 달은 1일에 시작']], out: [['node -e "budgetLeft(\'food\', \'2026-11-24\')"', '-1240']] },
    b2: { f: 'bud', t: '한도를 넘으면 알림', size: 3, conv: 't1', ag: ['cc'], est: 7, after: ['b1'], delay: 0,
      work: [['read', 0.7, { file: F.add, sub: 'add가 찍는 말 확인 중' }], ['edit', 2.9, { file: F.add, v: 'add', sub: '초과 금액 표시 구현 중', saves: 3 }], ['test', 1.4, { sub: '검사 돌리는 중' }]],
      check: ['남은 금액 확인', '초과 금액 표시', '한도가 없으면 지나가기'],
      says: [[2, '한도가 없는 분류는 지금처럼 Added.만 찍습니다.']], pv: 'out', out: [['expense add 12.50 food', 'Added. food is 12.40 over its limit.']] },
    b3: { f: 'bud', t: '현지 시간으로 달 나누기', size: 3, conv: 't1', ag: ['cc'], est: 3, after: ['b1'], order: ['b2'], delay: 0, addedAfter: 'b1', why: '월말 지출이 다음 달로 잡혀 추가',
      ask: 'dep', work: [['ask', 0, { id: 'dep', sub: '패키지 설치 요청' }], ['edit', 1, { file: F.pkg, v: 'pkg.fns', also: [[F.lock, 'lock.fns']], sub: 'date-fns 설치 중', saves: 1 }], ['edit', 2.2, { file: F.dates, v: 'dates.fns', sub: '달 나누는 함수 바꾸는 중', saves: 2 }], ['test', 1.2, { sub: '검사 돌리는 중' }]],
      check: ['date-fns 설치', '현지 시간으로 달 구하기', '월말 23시 지출 확인'],
      says: [[2.4, '11월 30일 23시 10분 지출이 이제 11월로 잡힙니다.']],
      deny: { t: '달 계산을 직접 만들기', est: 13, work: [['ask', 0, { id: 'dep', sub: '패키지 설치 요청' }], ['read', 1.5, { file: F.dates, sub: '날짜 함수 다시 읽는 중' }], ['edit', 8.5, { file: F.dates, v: 'dates.own', sub: 'dates.mjs에 함수 만드는 중', saves: 4 }], ['test', 3, { sub: '달이 바뀌는 때를 검사하는 중' }]], check: ['현지 연도와 달 구하기', '한 자리 달에 0 붙이기', '월말 23시 지출 확인'], says: [[4, '패키지 없이 만들겠습니다. 달이 바뀌는 때를 검사로 확인합니다.']] } },
    b4: { f: 'bud', t: '한도 정하는 명령', size: 3, conv: 't1', ag: ['cc'], est: 5, after: ['b2', 'b3'], delay: 0.1, prog: [[0, 0], [1.5, 0.25], [6, 1]],
      work: [['read', 0.8, { file: F.cli, sub: '명령 나누는 곳 읽는 중' }], ['edit', 2.7, { file: F.limit, v: 'limit', sub: '음수 금액 막기 구현 중', saves: 2 }], ['edit', 1.3, { file: F.cli, v: 'cli.limit', sub: 'limit 명령 잇는 중', saves: 1 }], ['test', 1.2, { sub: '검사 돌리는 중' }]],
      check: ['한도 저장', '음수 금액 막기', 'limit 명령 잇기'], says: [[3, '한도도 금액이라 센트 단위 정수로 저장합니다.']], out: [['expense limit food 300', 'food is limited to 300.00 a month.']] },
    b5: { f: 'bud', t: '예산 검사', size: 3, conv: 't1', ag: ['cc'], est: 7, after: ['b4'], delay: 0.1,
      work: [['read', 0.6, { file: F.add, sub: '넘은 금액이 나오는 곳 읽는 중' }], ['edit', 4.4, { file: F.tbud, v: 'test.budget', sub: '검사 5개 적는 중', saves: 5 }], ['test', 1.4, { sub: '검사 돌리는 중' }]],
      check: ['넘은 금액 말하기', '한도 안에서는 조용히', '한도 없는 분류', '음수 한도 막기', '월말 23시 지출'], pv: 'dots', says: [[3, '검사 5개를 더해 모두 58개가 됩니다.']] },
    d1: { f: 'doc', t: '예제 줄이기', size: 2, conv: 't5', ag: ['cu'], est: 9, after: [], delay: 33, prog: [[0, 0], [6, 0.65], [9, 1]],
      work: [['read', 1.2, { file: F.readme, sub: 'README 읽는 중' }], ['edit', 7.8, { file: F.readme, v: 'readme.short', sub: '명령 하나씩만 남기는 중', saves: [[0.1, 1 / 6], [0.28, 0.5], [0.49, 5 / 6], [1, 1]] }]],
      check: ['add 예제', 'list 예제', 'report 예제'], pv: 'doc', says: [[1.4, '명령마다 가장 짧은 예제 하나만 남깁니다.']] },
    d2: { f: 'doc', t: '예산 명령 설명', size: 1, conv: 't5', ag: ['cu'], est: 6, after: ['d1', 'b4'], delay: 0.1,
      work: [['read', 1, { file: F.limit, sub: 'limit 명령 읽는 중' }], ['edit', 4.4, { file: F.readme, v: 'readme.limit', sub: '새 명령 적는 중', saves: 3 }]],
      check: ['limit 예제', '넘었을 때 나오는 말'], pv: 'doc', says: [[1.2, '예제 두 줄과 설명 한 줄로 적습니다.']] },
    c1: { f: 'csv', t: '날짜 순서 읽기', size: 4, conv: 't3', ag: ['cx'], est: 22, after: [], delay: 0, tree: 'cx', prog: [[0, 0], [6, 0.08], [26, 0.45], [28, 0.8], [31, 1]],
      work: [['read', 2.5, { file: F.csv, sub: 'CSV 읽는 곳 확인 중' }], ['read', 3.5, { file: F.tcsv, sub: '지금 있는 검사 읽는 중' }], ['edit', 5, { file: F.dates, v: 'dates.iso', sub: '날짜를 글자로 만드는 중', saves: 2 }], ['edit', 11, { file: F.csv, v: 'csv.cx', sub: '날짜 읽는 함수 고치는 중', saves: 4 }], ['edit', 6, { file: F.tcsv, v: 'test.cx', sub: '날짜 검사 적는 중', saves: 2 }], ['test', 3, { sub: '검사 53개 돌리는 중' }]],
      check: ['일, 달, 연도로 나누기', '두 자리로 채우기', '날짜 검사 더하기'],
      says: [[6.5, '은행 예시 파일이 25/12/2025로 되어 있어 일을 먼저 읽습니다.']], decide: [[19, '금액 없는 행은 건너뜀']] },
    c2: { f: 'csv', t: '날짜 순서 읽기', size: 4, conv: 't4', ag: ['cc'], est: 22, after: [], delay: 0, tree: 'cc', prog: [[0, 0], [10, 0.1], [26, 0.3], [34, 0.8], [36, 1]],
      work: [['read', 2.8, { file: F.csv, sub: 'CSV 읽는 곳 확인 중' }], ['read', 4, { file: F.tcsv, sub: '지금 있는 검사 읽는 중' }], ['read', 3.2, { file: F.dates, sub: '날짜 함수 읽는 중' }], ['edit', 7, { file: F.csv, v: 'csv.cc1', sub: '날짜 읽는 함수 고치는 중', saves: 3 }], ['edit', 4, { file: F.dates, v: 'dates.iso', sub: '날짜를 글자로 만드는 중', saves: 1 }], ['edit', 4, { file: F.tcsv, v: 'test.cc', sub: '날짜 검사 적는 중', saves: 1 }], ['fail', 2, { sub: '검사 실패', at: 'test/csv.test.mjs:29', want: '2026-03-04', got: '2026-03-03' }], ['edit', 7, { file: F.csv, v: 'csv.cc2', sub: '하루 밀리는 곳 고치는 중', saves: 3 }], ['test', 2, { sub: '검사 53개 돌리는 중' }]],
      check: ['달, 일, 연도로 나누기', '13보다 크면 일로 보기', '하루 밀리지 않게 하기'],
      says: [[10.2, '미국 은행 파일이 많아서 월을 먼저 읽겠습니다. 13보다 크면 일로 봅니다.'], [27.4, '시간대 때문에 하루 밀렸습니다. 날짜를 UTC로 바꾸지 않게 고칩니다.']] },
    c3: { f: 'csv', t: '둘 중 하나 고르기', size: 1, conv: 't3', ag: ['cx', 'cc'], est: 0, after: ['c1', 'c2'], delay: 2, ask: 'date', pv: 'date',
      work: [['ask', 0, { id: 'date', sub: '날짜 확인 요청' }]], check: [], says: [] },
    c4: { f: 'csv', t: '합치고 검사', size: 4, conv: 't3', ag: ['cx'], est: 4, after: ['c3'], delay: 1,
      work: [['edit', 2.4, { file: F.csv, v: '@csv', also: [[F.dates, '@dates'], [F.tcsv, '@test']], sub: '고른 답을 합치는 중', saves: 2 }], ['test', 1.6, { sub: '검사 53개 돌리는 중' }]],
      check: ['고른 답 합치기', '두 작업이 고친 dates.mjs 맞추기', '검사 53개'], says: [[1.2, 'dates.mjs는 두 작업이 함께 고쳐 한 줄씩 맞췄습니다.']],
      other: { est: 8, work: [['edit', 6, { file: F.csv, v: '@csv', also: [[F.dates, '@dates'], [F.tcsv, '@test']], sub: '적어 준 방법으로 고치는 중', saves: 3 }], ['test', 2, { sub: '검사 53개 돌리는 중' }]] } },
    s1: { f: 'spd', t: '느린 곳 찾기', size: 2, conv: 't2', ag: ['cx'], est: 7, after: [], delay: 16,
      work: [['read', 4, { file: F.totals, sub: '보고서 시간 재는 중' }], ['read', 3, { file: F.store, sub: '파일 읽는 횟수 세는 중' }]],
      check: ['5년 치 한 번 재기', '함수마다 걸린 시간 나누기'], says: [[6.4, '4.8초 가운데 4.1초를 readMonth가 씁니다. 같은 달을 여덟 번씩 읽습니다.']] },
    s2: { f: 'spd', t: '달마다 한 번만 읽기', size: 3, conv: 't2', ag: ['cx'], est: 11, after: ['s1'], delay: 0, prog: [[0, 0], [3, 0.4], [8, 0.8], [11, 1]],
      work: [['edit', 8, { file: F.store, v: 'store', sub: 'store.mjs 고치는 중', saves: 4 }], ['test', 3, { sub: '검사 52개 돌리는 중' }]],
      check: ['읽은 달 기억하기', '새 기록을 쓰면 다시 읽기'], says: [[1, '한 번 읽은 달은 기억해 두고, 새 기록을 쓰면 그 달만 다시 읽습니다.']] },
    s3: { f: 'spd', t: '5년 치로 속도 재기', size: 3, conv: 't2', ag: ['cx'], est: 8, after: ['s2'], delay: 1, prog: [[0, 0], [4, 0.62], [9, 1]],
      work: [['edit', 1.6, { file: F.bench, v: 'bench', sub: '재는 파일 만드는 중', saves: 1 }], ['bench', 7.4, { sub: '예전 방식과 비교 중' }]],
      check: ['재는 파일 만들기', '예전 방식 3번', '지금 방식 3번'], pv: 'bars', says: [[8.4, '4.8초에서 1.1초로 줄었습니다. 남은 1.1초의 절반은 table()입니다.']] },
    s4: { f: 'spd', t: '월별 합계 저장', size: 3, conv: 't2', ag: ['cx'], est: 17, after: ['s3'], delay: 0, prog: [[0, 0], [2, 0.12]], dropAt: 2, dropWhy: '합계 계산은 이미 충분히 빠름',
      work: [['read', 17, { file: F.totals, sub: '합계 저장할 곳 찾는 중' }]], check: ['저장할 파일 정하기', '새 기록이 오면 합계 고치기'], says: [[1.9, '재 보니 표 그리기가 시간의 절반을 씁니다. 계획을 바꾸겠습니다.']] },
    s5: { f: 'spd', t: '표를 한 번에 출력', size: 3, conv: 't2', ag: ['cx'], est: 12, after: ['s4'], hideAfter: ['s3'], delay: 0, addedAfter: 's4', why: '재 보니 표 그리기가 절반을 씀',
      work: [['read', 1.5, { file: F.table, sub: '표 그리는 곳 읽는 중' }], ['edit', 8, { file: F.table, v: 'table', sub: '줄 모아 쓰기 구현 중', saves: 4 }], ['test', 2.5, { sub: '검사 돌리는 중' }]],
      check: ['줄 만드는 함수 나누기', '한 번에 쓰기'], says: [[2, '줄마다 찍지 않고 모아서 한 번에 씁니다.']] },
    s6: { f: 'spd', t: '다시 재기', size: 2, conv: 't2', ag: ['cx'], est: 6, after: ['s5'], delay: 0, addedAfter: 's4', why: '고친 뒤 숫자로 확인', pv: 'bars2',
      work: [['bench', 5.4, { sub: '지금 방식 다시 재는 중' }]], check: ['지금 방식 3번'], says: [[5, '1.1초에서 0.6초가 되었습니다.']] },
  };
  /* 검사 개수: 단계가 끝날 때의 전체 개수. +는 그 단계가 더한 개수 */
  const TESTS = { base: 52, add: { c1: 1, c2: 1, c4: 1, b5: 5 } };

  const REQ = {
    plan: { kind: 'plan', ag: ['cc'], conv: 't1', q: '이 계획대로 시작할까요?', body: '처음 받은 계획이라 한 번만 묻습니다.', keep: ['금액은 센트 단위 정수', 'expense list의 열 순서'], blocks: null },
    dep: { kind: 'allow', ag: ['cc'], conv: 't1', step: 'b3', q: 'date-fns@4를 설치할까요?', why: '현지 시간으로 월 경계를 다루기가 더 간단합니다.', cmd: 'npm install date-fns@4', net: 'registry.npmjs.org', files: ['package.json', 'package-lock.json'], undo: '두 파일은 돌아오고 받은 패키지는 node_modules에 남음', rule: 'npm install *', denyHint: '새 패키지 없이 dates.mjs에 함수로 만들어 줘' },
    date: { kind: 'pick', ag: ['cx', 'cc'], conv: 't3', step: 'c3', q: '03/04/2026은 며칠인가요?', opts: [{ v: 'cx', t: '4월 3일', s: '일을 먼저', long: '일을 먼저 읽음', other: '12/05/2026 = 5월 12일', m: 4, d: 3 }, { v: 'cc', t: '3월 4일', s: '월을 먼저', long: '월을 먼저 읽음', other: '12/05/2026 = 12월 5일', m: 3, d: 4 }], rows: [['03/04/2026', '4월 3일', '3월 4일'], ['12/05/2026', '5월 12일', '12월 5일'], ['25/12/2025', '12월 25일', '12월 25일']] },
    apply: { kind: 'apply', ag: ['cc'], conv: 't1', q: 'main에 적용할까요?' },
    danger: { kind: 'danger', ag: ['cc'], conv: 't1', step: 'b5', q: '파일 42개를 지울까요?', cmd: 'rm -rf data/fixtures', total: 42, tracked: 4 },
    repeat: { kind: 'repeat', ag: ['cx'], conv: 't3', step: 'c4', q: '같은 검사가 3번 실패했습니다', at: 'csv.test.mjs:29', want: '2026-04-03', got: '2026-04-02' },
  };
  /* 정해 둔 답이 쓰인 때 */
  const RULES = {
    allow: [{ id: 'test', t: 'npm test 실행', code: 'npm test', ag: ['cc', 'cx', 'cu'], at: [27, 29, 30, 33, 36, 38, 39] }, { id: 'read', t: '프로젝트 파일 읽기', code: 'Read(*)', ag: ['cc', 'cx', 'cu'], every: 1.1 }, { id: 'diff', t: 'git diff 보기', code: 'git diff *', ag: ['cc', 'cx'], at: [6, 11, 15.5, 20, 24, 28.5, 31.5, 35, 39.5] }],
    ask: [{ id: 'rm', t: 'git에 없는 파일 지우기', code: 'rm *' }, { id: 'apply', t: 'main에 적용', code: 'lemon apply' }],
    keep: [{ id: 'cents', t: '금액은 센트 단위 정수', ag: ['cc', 'cx'], at: [9, 17, 22, 30.6, 32, 37] }, { id: 'cols', t: 'expense list의 열 순서', ag: ['cu'], at: [36, 38.4, 40] }],
  };
  /* 오늘 이 계획 전에 있던 변경. at은 시각(분, 0시 기준) */
  const EARLIER = [
    { id: 'e1', t: '금액 함수 이름 정리', ag: 'cc', at: 9 * 60 + 46, files: ['src/core/money.mjs', 'src/report/table.mjs', 'src/commands/report.mjs'] },
    { id: 'e2', t: 'list에 --json 추가', ag: 'cc', at: 10 * 60 + 24, files: ['src/commands/list.mjs', 'test/list.test.mjs'] },
    { id: 'e3', t: '직접 고친 것', ag: 'me', at: 11 * 60 + 15, files: ['package.json'] },
  ];
  /* 다른 프로젝트 */
  const SHOP = { id: 'shop-web', v: '1.0', T: [
    ['가입', 'done'], ['로그인', 'run', 'cu', 85, '가입', 32], ['주소록', 'todo', , , '로그인'], ['포인트', 'todo', , , '주소록'],
    ['상품 등록', 'done'], ['상품 목록', 'done', , , '상품 등록'], ['검색', 'todo', , , '상품 목록'], ['추천', 'todo', , , '검색'],
    ['상품 상세', 'done', , , '상품 등록'], ['리뷰', 'todo', , , '상품 상세'], ['장바구니', 'done', , , '상품 상세'], ['주문서', 'done', , , '장바구니', , 4],
    ['카드 결제', 'done', , , '주문서'], ['환불', 'wait', 'cc', 45, '카드 결제', 38], ['간편 결제', 'todo', , , '주문서'], ['정산', 'todo', , , '간편 결제'],
    ['배송 조회', 'run', 'cx', 60, '주문서', 21], ['주문 알림', 'todo', , , '배송 조회'], ['주문 처리', 'todo', , , '주문서'], ['매출 통계', 'todo', , , '주문 처리'],
  ].map(([t, st, ag, p, after, from, size = 3]) => ({ t, st, ag, p, after, from, size })),
    req: { id: 'migrate', kind: 'allow', ag: ['cc'], at: 38, step: '환불', q: '표를 바꾸는 명령을 돌릴까요?', cmd: 'npm run migrate', why: '개발용 데이터베이스에 refunds 표를 더합니다.', net: '없음', filesT: '바뀌는 것', files: ['개발용 데이터베이스의 refunds 표'], undo: 'npm run migrate:down으로 되돌림', rule: 'npm run migrate', blocks: 0 } };
  const NOTES = { id: 'notes-api', v: '0.2', ended: 22, T: [
    ['글 저장', 'done', 'cc'], ['글 고치기', 'done', 'cc', , '글 저장'], ['고친 기록', 'todo', , , '글 고치기'],
    ['태그 검색', 'stop', 'cu', 50, '글 저장'], ['검색 순서', 'todo', , , '태그 검색'], ['함께 쓰기', 'todo', , , '글 저장'], ['알림', 'todo', , , '함께 쓰기'],
  ].map(([t, st, ag, p, after, from, size = 3]) => ({ t, st, ag, p, after, from, size })) };
  /* 하루 보기: [프로젝트, 버전, 줄[에이전트, 기능, [시작, 끝](시)...]]. expense-cli의 오후는 엔진에서 잇는다 */
  const DAY = [
    { id: 'shop-web', v: '1.0', L: [['cc', '환불', [[9.2, 10.4], [11, 12.1], [13.1, 14.467]], 14.467], ['cx', '배송 조회', [[9.6, 11.7], [13.4, 24]]], ['cu', '로그인', [[10.1, 11.2], [13.7, 24]]], ['cc', '장바구니', [[9.1, 10.9]]], ['cx', '카드 결제', [[10.2, 12.2]]]] },
    { id: 'expense-cli', v: '0.4', L: [['cc', '월 예산 한도', [[9.4, 9.9], [10.1, 10.6]], 't1'], ['cu', '사용 설명', [], 't5'], ['cx', 'CSV 가져오기', [], 't3'], ['cc', 'CSV 가져오기', [], 't4'], ['cx', '보고서 속도', [], 't2']] },
    { id: 'notes-api', v: '0.2', L: [['cu', '태그 검색', [[11.3, 12.3], [13.2, 13.9]]], ['cc', '글 저장', [[9.8, 11.1], [13.5, 14.2]]]] },
  ];
  /* 코드 흐름(실행 추적): 고치기 전과 고친 뒤 [이름, 시작 초, 끝 초, 줄, 덧글].
     step과 el은 이 값을 잰 단계와 그 단계에서 일한 분. undo가 있으면 보고서 속도를 되돌렸을 때 사라진다 */
  const TRACE = {
    before: { step: 's1', el: 6, total: 4.8, note: '달마다 여러 번 읽음', bars: [['report()', 0, 4.8, 0, 'report.mjs'], ['totals()', 0.05, 4.24, 1, 'totals.mjs'], ['table()', 4.26, 4.78, 1, 'table.mjs'], ['readMonth()', 0.07, 4.2, 2, '같은 달을 여덟 번씩, 480번']], reads: [0.07, 4.2, 480, 120] },
    after: { step: 's3', el: 2, undo: true, total: 1.1, note: '달마다 한 번만 읽음', bars: [['report()', 0, 1.09, 0, 'report.mjs'], ['totals()', 0.03, 0.52, 1, 'totals.mjs'], ['table()', 0.54, 1.07, 1, 'table.mjs'], ['readMonth()', 0.04, 0.5, 2, '60번']], reads: [0.05, 0.5, 60, 15] },
    last: { step: 's6', el: 5.4, undo: true, total: 0.6, note: '표를 한 번에 출력', bars: [['report()', 0, 0.6, 0, 'report.mjs'], ['totals()', 0.03, 0.52, 1, 'totals.mjs'], ['table()', 0.53, 0.59, 1, 'table.mjs'], ['readMonth()', 0.04, 0.5, 2, '60번']], reads: [0.05, 0.5, 60, 15] },
  };
  /* 함수 사이의 관계: 고친 함수가 어디까지 번지는지 */
  const GRAPH = {
    readMonth: { file: F.store, by: 's2', to: ['totals', 'budgetLeft', 'list'], say: '달 하나의 기록을 읽습니다. 한 번 읽은 달은 다시 읽지 않습니다.' },
    totals: { file: F.totals, to: ['report'], say: '기간 안의 달마다 분류별로 더합니다.' }, budgetLeft: { file: F.budget, by: 'b1', to: ['add'], say: '그 달에 남은 금액을 센트로 돌려줍니다.' },
    list: { file: 'src/commands/list.mjs', to: ['$expense list'], say: '한 달의 기록을 표나 JSON으로 찍습니다.' }, report: { file: 'src/commands/report.mjs', to: ['$expense report'], say: '달마다 쓴 돈을 표로 찍습니다.' },
    add: { file: F.add, by: 'b2', to: ['$expense add'], say: '지출 하나를 적고, 한도를 넘었으면 알립니다.' },
    table: { file: F.table, by: 's5', to: ['report', 'list'], say: '기록을 줄 맞춰 찍습니다.' }, parseDate: { file: F.csv, by: 'c4', to: ['importCsv'], say: 'CSV의 날짜 한 칸을 읽습니다.' },
    importCsv: { file: 'src/commands/import.mjs', to: ['$expense import'], say: '은행 파일의 줄을 기록으로 옮깁니다.' }, monthKey: { file: F.dates, by: 'b3', to: ['budgetLeft', 'append'], say: '날짜가 속한 달을 구합니다.' },
    append: { file: F.store, by: 's2', to: ['add', 'importCsv'], say: '기록 한 줄을 그 달의 파일 끝에 씁니다.' },
  };
  const FIRST = { user: '0.4 버전 만들어 줘. 월 예산 한도, CSV 날짜, 보고서 속도, README 예제', reply: '계획을 세웠습니다. 기능 4개, 단계 14개입니다.', opened: 'LEMON을 열었습니다. 이 대화를 계속 따라갑니다.' };
  LM.sc = { T0, F, AG, CONV, FEATS, STEPS, TESTS, REQ, RULES, EARLIER, SHOP, NOTES, DAY, TRACE, GRAPH, FIRST, project: { id: 'expense-cli', v: '0.4', prev: '0.3', dir: '~/expense-cli' } };
})(typeof window !== 'undefined' ? window : globalThis);
