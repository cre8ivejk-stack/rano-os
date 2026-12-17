// 맞춤 조각 ① 화면 조각: 설정 검사와 화면 모습 만들기 시험 (0.9.24)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalRequest, MissionStatus, TaskOutput, TodoItem, UsageSummary, WidgetSpec, WidgetView, Work } from '../../shared/types.js';
import { buildView, normalizeSpec, relativeDate, reviveSpec, viewAsText, WIDGET_SOURCES, WIDGET_STATUSES, type WidgetSources } from './widgetData.js';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const H = 3_600_000;
const D = 24 * H;
const IDS = ['alpha', 'beta'];
const name = (id: string) => (id === 'alpha' ? '알파' : id === 'beta' ? '베타' : id);

function ok(input: unknown): WidgetSpec {
  const r = normalizeSpec(input, IDS, NOW);
  assert.equal(r.ok, true, r.ok ? '' : r.message);
  return (r as { ok: true; spec: WidgetSpec }).spec;
}
function bad(input: unknown): string {
  const r = normalizeSpec(input, IDS, NOW);
  assert.equal(r.ok, false);
  return (r as { ok: false; message: string }).message;
}

const todo = (id: string, missionId: string | null, title: string, status: TodoItem['status'], updatedAt: string): TodoItem => ({ id, missionId, title, status, createdAt: updatedAt, updatedAt });
const work = (id: string, n: string, missionId: string, updatedAt: string, archived = false): Work => ({ id, name: n, missionId, color: 0, createdAt: updatedAt, updatedAt, archived, taskIds: [], msgIds: [] });
const approval = (id: string, missionId: string, title: string, status: ApprovalRequest['status'], createdAt: string): ApprovalRequest => ({ id, missionId, who: '리더', kind: 'other' as ApprovalRequest['kind'], title, what: '', why: '', recommendation: '', status, createdAt });
const output = (taskId: string, missionId: string, title: string, status: TaskOutput['status'], startedAt: string): TaskOutput => ({ taskId, missionId, title, from: 'rano', status, startedAt, reviewReports: [], changedFiles: [] });
const mission = (missionId: string, n: string, working: boolean, pendingApprovals = 0): MissionStatus => ({
  missionId,
  name: n,
  leaderState: working ? 'working' : 'idle',
  currentTask: working ? { id: 't', title: '문서 고치기', from: 'rano', status: 'running', startedAt: ago(H) } : null,
  members: [],
  pendingApprovals,
  recent: [],
});
const usage: UsageSummary = {
  weekStart: ago(3 * D),
  rows: [
    { who: 'rano', name: '라노', weekRuns: 4, weekTokens: 1000, weekCost: 0, todayRuns: 1, todayTokens: 100, todayCost: 0 },
    { who: 'alpha', name: '알파', weekRuns: 2, weekTokens: 2500, weekCost: 0, todayRuns: 0, todayTokens: 0, todayCost: 0 },
  ],
  days: [],
  limits: [],
};

const SRC: WidgetSources = {
  works: [work('w_1', '메뉴 정리', 'alpha', ago(2 * H)), work('w_2', '옛 업무', 'alpha', ago(20 * D), true), work('w_3', '보고서', 'beta', ago(30 * 60_000))],
  todos: [
    todo('a', 'alpha', '첫째 일', 'review', ago(H)),
    todo('b', 'alpha', '둘째 일', 'active', ago(3 * D)),
    todo('c', 'beta', '셋째 일', 'review', ago(10 * D)),
    todo('d', null, '넷째 일', 'done', ago(40 * D)),
    todo('e', 'alpha', '다섯째 일', 'review', ago(26 * H)),
  ],
  approvals: [approval('p1', 'alpha', '기록 남기기', 'pending', ago(5 * 60_000)), approval('p2', 'beta', '파일 고치기', 'approved', ago(2 * D)), approval('p3', 'alpha', '보내기', 'rejected', ago(8 * D))],
  outputs: [output('t1', 'alpha', '화면 고치기', 'done', ago(D)), output('t2', 'beta', '자료 모으기', 'running', ago(H)), output('t3', 'alpha', '시험 돌리기', 'failed', ago(5 * D))],
  missions: [mission('alpha', '알파', true, 2), mission('beta', '베타', false)],
  usage,
};

test('설정 검사: 맞는 설정은 다듬어서 받는다', () => {
  const s = ok({ title: '  확인할\n일  ', part: 'list', source: 'todos', missionId: 'alpha', status: ['review', 'review'], days: 7, limit: 3, button: { label: '정리해 줘', say: '확인할 일을 정리해 주세요' } });
  assert.equal(s.title, '확인할 일');
  assert.deepEqual(s.status, ['review']);
  assert.equal(s.days, 7);
  assert.equal(s.limit, 3);
  assert.equal(s.on, true);
  assert.equal(s.createdAt, NOW.toISOString());
  assert.deepEqual(s.button, { label: '정리해 줘', say: '확인할 일을 정리해 주세요' });
  assert.equal(ok({ title: '목록', part: 'list', source: 'works' }).limit, 5, '줄 수 기본값은 5');
  assert.equal(ok({ title: '숫자', part: 'count', source: 'approvals', limit: 3 }).limit, undefined, '숫자 칸에는 줄 수가 없다');
  const t = ok({ title: '메모', part: 'text', text: '첫 줄\u0007\n둘째 줄', source: 'todos', status: ['nope'] });
  assert.equal(t.text, '첫 줄\n둘째 줄', '조종 글자는 지우고 줄바꿈은 남긴다');
  assert.equal(t.source, undefined, '고정 글 칸은 자료를 읽지 않는다');
  assert.equal(t.status, undefined);
});

test('설정 검사: id 는 앱이 만들고 모르는 칸은 버린다', () => {
  const s = ok({ id: '../../evil', title: '칸', part: 'count', source: 'todos', on: false, createdAt: '2000-01-01T00:00:00.000Z', script: 'alert(1)', html: '<b>x</b>' }) as unknown as Record<string, unknown>;
  assert.match(String(s.id), /^w-[a-z0-9]{6}$/);
  assert.equal(s.on, true);
  assert.equal(s.createdAt, NOW.toISOString());
  assert.deepEqual(Object.keys(s).sort(), ['createdAt', 'id', 'on', 'part', 'source', 'title']);
  assert.notEqual(ok({ title: '칸', part: 'count', source: 'todos' }).id, s.id, '만들 때마다 다른 id');
});

test('설정 검사: 틀린 설정은 쉬운 말로 거절한다', () => {
  assert.match(bad(null), /읽지 못했어요/);
  assert.match(bad('글'), /읽지 못했어요/);
  assert.match(bad([]), /읽지 못했어요/);
  assert.match(bad({ part: 'count', source: 'todos' }), /제목/);
  assert.match(bad({ title: '\u0000 ', part: 'count', source: 'todos' }), /제목/);
  assert.match(bad({ title: '가'.repeat(41), part: 'count', source: 'todos' }), /40자/);
  assert.match(bad({ title: '칸', part: 'chart', source: 'todos' }), /부품/);
  assert.match(bad({ title: '칸', part: 'count' }), /자료/);
  assert.match(bad({ title: '칸', part: 'list', source: 'files' }), /자료/);
  assert.match(bad({ title: '칸', part: 'text' }), /글/);
  assert.match(bad({ title: '칸', part: 'text', text: '가'.repeat(401) }), /400자/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', missionId: 'gamma' }), /gamma.*찾지 못했어요.*alpha, beta/);
  const m = bad({ title: '칸', part: 'count', source: 'todos', status: ['review', 'pending'] });
  assert.match(m, /pending/);
  for (const s of WIDGET_STATUSES.todos) assert.ok(m.includes(s.value), `쓸 수 있는 상태 ${s.value} 를 알려 준다`);
  assert.match(bad({ title: '칸', part: 'count', source: 'usage', status: ['done'] }), /상태로 거를 수 없어요/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', days: 0 }), /1부터 90/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', days: 91 }), /1부터 90/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', days: 1.5 }), /1부터 90/);
  assert.match(bad({ title: '칸', part: 'count', source: 'missions', days: 7 }), /거를 수 없어요/);
  assert.match(bad({ title: '칸', part: 'list', source: 'todos', limit: 11 }), /1부터 10/);
  assert.match(bad({ title: '칸', part: 'list', source: 'todos', limit: 'many' }), /1부터 10/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', button: { label: '눌러요' } }), /단추/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', button: { label: '가'.repeat(21), say: '말' } }), /20자/);
  assert.match(bad({ title: '칸', part: 'count', source: 'todos', button: { label: '단추', say: '가'.repeat(201) } }), /200자/);
  assert.doesNotThrow(() => normalizeSpec({ get title(): string { throw new Error('x'); } }, IDS, NOW));
  assert.doesNotThrow(() => normalizeSpec({ title: '칸', part: 'count', source: 'todos' }, null as unknown as string[], new Date('nope')));
});

test('자료마다 상태 목록이 있고 사용량은 비어 있다', () => {
  for (const s of WIDGET_SOURCES) assert.ok(Array.isArray(WIDGET_STATUSES[s]));
  assert.deepEqual(WIDGET_STATUSES.usage, []);
  assert.deepEqual(WIDGET_STATUSES.todos.map((x) => x.value), ['waiting', 'active', 'review', 'hold', 'done']);
});

test('저장된 설정 다시 읽기: id·켜짐·만든 때를 그대로 둔다', () => {
  const stored = { id: 'w-abc123', title: '칸', part: 'count', source: 'todos', missionId: 'gone', on: false, createdAt: '2026-01-01T00:00:00.000Z', extra: 1 };
  const r = reviveSpec(stored);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.spec, { id: 'w-abc123', title: '칸', part: 'count', source: 'todos', missionId: 'gone', on: false, createdAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(reviveSpec({ ...stored, id: '../x' }).ok, false);
  assert.equal(reviveSpec({ ...stored, id: 'UPPER' }).ok, false);
  assert.equal(reviveSpec({ ...stored, createdAt: '언젠가' }).ok, false);
  assert.equal(reviveSpec({ ...stored, status: ['nope'] }).ok, false);
  assert.equal(reviveSpec(undefined).ok, false);
});

test('숫자 칸: 미션·상태·기간으로 걸러 센다', () => {
  const count = (o: object) => buildView(ok({ title: '칸', part: 'count', ...o }), SRC, NOW, name).count;
  assert.equal(count({ source: 'todos' }), 5);
  assert.equal(count({ source: 'todos', status: ['review'] }), 3);
  assert.equal(count({ source: 'todos', status: ['review'], missionId: 'alpha' }), 2);
  assert.equal(count({ source: 'todos', status: ['review'], missionId: 'alpha', days: 1 }), 1);
  assert.equal(count({ source: 'todos', days: 7 }), 3);
  assert.equal(count({ source: 'approvals', status: ['pending'] }), 1);
  assert.equal(count({ source: 'approvals', status: ['approved', 'rejected'] }), 2);
  assert.equal(count({ source: 'works', status: ['open'] }), 2);
  assert.equal(count({ source: 'works', status: ['archived'] }), 1);
  assert.equal(count({ source: 'outputs', missionId: 'alpha', days: 3 }), 1);
  assert.equal(count({ source: 'missions', status: ['working'] }), 1);
  assert.equal(count({ source: 'missions', status: ['waiting'] }), 1);
  assert.equal(count({ source: 'missions', status: ['idle'] }), 1);
  assert.equal(count({ source: 'usage' }), 3500);
  assert.equal(count({ source: 'usage', missionId: 'alpha' }), 2500);
});

test('목록 칸: 새것부터, 줄 수만큼, 남은 수와 덧붙임 글', () => {
  const v = buildView(ok({ title: '확인할 일', part: 'list', source: 'todos', status: ['review'], limit: 2 }), SRC, NOW, name);
  assert.deepEqual(v.rows, [
    { text: '첫째 일', sub: '알파 · 확인 요청 · 1시간 전' },
    { text: '다섯째 일', sub: '알파 · 확인 요청 · 어제' },
  ]);
  assert.equal(v.more, 1);
  assert.equal(v.count, undefined);
  assert.equal(v.reads, '모든 미션의 할 일 가운데 확인 요청');

  const one = buildView(ok({ title: '알파 승인', part: 'list', source: 'approvals', missionId: 'alpha', days: 7 }), SRC, NOW, name);
  assert.deepEqual(one.rows, [{ text: '기록 남기기', sub: '답을 기다리는 중 · 5분 전' }]);
  assert.equal(one.more, 0);
  assert.equal(one.reads, "미션 '알파'의 승인 요청, 최근 7일");

  const w = buildView(ok({ title: '업무', part: 'list', source: 'works', status: ['open'] }), SRC, NOW, name);
  assert.deepEqual(w.rows?.map((r) => r.text), ['보고서', '메뉴 정리']);

  const o = buildView(ok({ title: '결과', part: 'list', source: 'outputs', limit: 1 }), SRC, NOW, name);
  assert.deepEqual(o.rows, [{ text: '자료 모으기', sub: '베타 · 진행 중 · 1시간 전' }]);
  assert.equal(o.more, 2);

  const m = buildView(ok({ title: '미션', part: 'list', source: 'missions' }), SRC, NOW, name);
  assert.deepEqual(m.rows, [
    { text: '알파', sub: '일하는 중·승인을 기다리는 중 · 문서 고치기' },
    { text: '베타', sub: '쉬는 중' },
  ]);
  assert.equal(m.reads, '미션들의 지금 상태');

  const u = buildView(ok({ title: '사용량', part: 'list', source: 'usage' }), SRC, NOW, name);
  assert.deepEqual(u.rows, [
    { text: '알파', sub: '이번 주 2,500 토큰 · 2번' },
    { text: '라노', sub: '이번 주 1,000 토큰 · 4번' },
  ]);
  assert.match(u.reads, /이번 주 사용량/);
});

test('목록 글은 80자로 줄이고 가리개를 거친다', () => {
  const src: WidgetSources = { ...SRC, todos: [todo('x', 'alpha', `${'가'.repeat(100)}\n둘째 줄`, 'active', ago(H)), todo('y', 'alpha', 'token=abcd 넣기', 'active', ago(2 * H))] };
  const v = buildView(ok({ title: '칸', part: 'list', source: 'todos' }), src, NOW, name, (s) => s.replace(/token=\S+/, 'token=(가림)'));
  assert.equal(v.rows?.[0].text.length, 80);
  assert.ok(v.rows?.[0].text.endsWith('…'));
  assert.equal(v.rows?.[1].text, 'token=(가림) 넣기');
  const broken = buildView(ok({ title: '칸', part: 'list', source: 'todos' }), src, NOW, name, () => {
    throw new Error('x');
  });
  assert.equal(broken.rows?.[1].text, '(가림)', '가리개가 고장 나면 통째로 가린다');
});

test('고정 글 칸과 단추, 사용 기록이 없을 때', () => {
  const t = buildView(ok({ title: '메모', part: 'text', text: '오늘도 힘내요', button: { label: '정리', say: '정리해 주세요' } }), SRC, NOW, name);
  assert.equal(t.text, '오늘도 힘내요');
  assert.deepEqual(t.button, { label: '정리', say: '정리해 주세요' });
  assert.match(t.reads, /자료를 읽지 않아요/);
  assert.equal(t.note, undefined);
  const u = buildView(ok({ title: '사용량', part: 'count', source: 'usage' }), { ...SRC, usage: null }, NOW, name);
  assert.equal(u.note, '아직 사용 기록이 없어요');
  assert.equal(u.count, undefined);
});

test('이상한 자료가 와도 던지지 않고 안내를 담는다', () => {
  const spec = ok({ title: '칸', part: 'list', source: 'todos', missionId: 'alpha' });
  const garbage: unknown[] = [null, undefined, {}, { todos: 'x' }, { todos: [null, 1, 'a'] }, 42];
  for (const g of garbage) {
    let v: WidgetView | undefined;
    assert.doesNotThrow(() => (v = buildView(spec, g as WidgetSources, NOW, name)));
    assert.equal(v?.note, '자료를 읽지 못했어요');
    assert.equal(v?.id, spec.id);
    assert.equal(v?.title, '칸');
    assert.ok(v?.reads);
  }
  const thrower = () => {
    throw new Error('x');
  };
  const v = buildView(spec, SRC, NOW, thrower);
  assert.equal(v.reads, "미션 'alpha'의 할 일", '미션 이름을 못 얻으면 id 를 쓴다');
  assert.equal(v.rows?.length, 3);
  assert.doesNotThrow(() => buildView(null as unknown as WidgetSpec, SRC, NOW, name));
  assert.doesNotThrow(() => buildView({ ...spec, source: 'nope' as 'todos' }, SRC, NOW, name));
  assert.equal(buildView(spec, SRC, new Date('nope'), name).note, undefined);
});

test('지난 때를 쉬운 말로', () => {
  assert.equal(relativeDate(ago(10_000), NOW), '방금');
  assert.equal(relativeDate(ago(5 * 60_000), NOW), '5분 전');
  assert.equal(relativeDate(ago(3 * H), NOW), '3시간 전');
  assert.equal(relativeDate(ago(30 * H), NOW), '어제');
  assert.equal(relativeDate(ago(6 * D), NOW), '6일 전');
  assert.match(relativeDate(ago(60 * D), NOW), /^\d{1,2}\/\d{1,2}$/);
  assert.equal(relativeDate('언젠가', NOW), '');
  assert.equal(relativeDate(undefined, NOW), '');
});

test('글로 풀기: 켜 둔 칸만, 없으면 안내', () => {
  assert.equal(viewAsText([]), '켜 둔 맞춤 칸이 없어요');
  const views = [
    buildView(ok({ title: '확인할 일', part: 'count', source: 'todos', status: ['review'] }), SRC, NOW, name),
    buildView(ok({ title: '승인', part: 'list', source: 'approvals', limit: 1 }), SRC, NOW, name),
    buildView(ok({ title: '메모', part: 'text', text: '첫 줄\n둘째 줄' }), SRC, NOW, name),
    { ...buildView(ok({ title: '꺼 둔 칸', part: 'count', source: 'works' }), SRC, NOW, name), on: false },
    buildView(ok({ title: '빈 목록', part: 'list', source: 'todos', status: ['hold'] }), SRC, NOW, name),
    buildView(ok({ title: '사용량', part: 'count', source: 'usage' }), { ...SRC, usage: null }, NOW, name),
  ];
  const t = viewAsText(views);
  assert.equal(
    t,
    [
      '■ 확인할 일',
      '  3',
      '  읽는 것: 모든 미션의 할 일 가운데 확인 요청',
      '',
      '■ 승인',
      '  - 기록 남기기 (알파 · 답을 기다리는 중 · 5분 전)',
      '  - 그 밖에 2개 더',
      '  읽는 것: 모든 미션의 승인 요청',
      '',
      '■ 메모',
      '  첫 줄',
      '  둘째 줄',
      '',
      '■ 빈 목록',
      '  (없어요)',
      '  읽는 것: 모든 미션의 할 일 가운데 기다리는 중',
      '',
      '■ 사용량',
      '  아직 사용 기록이 없어요',
      '  읽는 것: 라노와 모든 미션의 이번 주 사용량(Claude 가 읽고 쓴 양, 토큰)',
    ].join('\n'),
  );
  assert.equal(viewAsText([views[3]]), '켜 둔 맞춤 칸이 없어요');
  assert.doesNotThrow(() => viewAsText(null as unknown as WidgetView[]));
});

test('혼자 끝내기 단추(0.9.28): 맡길 미션이 있어야 하고, 저장한 뒤에도 그대로 읽힌다', async () => {
  const m = await import('./widgetData.js');
  const base = { title: '새 일 보기', part: 'text', text: '눌러 두세요', button: { label: '보기', say: '살펴 주세요', alone: true, missionId: 'alpha' } };
  const r = m.normalizeSpec(base, ['alpha'], new Date());
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.spec.button, { label: '보기', say: '살펴 주세요', alone: true, missionId: 'alpha' });
  assert.equal(m.normalizeSpec({ ...base, button: { ...base.button, missionId: 'nope' } }, ['alpha'], new Date()).ok, false);
  assert.equal(m.normalizeSpec({ ...base, button: { label: '보기', say: '살펴 주세요', alone: true } }, ['alpha'], new Date()).ok, false);
  const back = m.reviveSpec(JSON.parse(JSON.stringify(r.spec)));
  assert.ok(back.ok && back.spec.button?.alone === true);
  const plain = m.normalizeSpec({ ...base, button: { label: '보기', say: '살펴 주세요' } }, ['alpha'], new Date());
  assert.ok(plain.ok && plain.spec.button?.alone === undefined);
});
