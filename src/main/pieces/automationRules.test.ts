// 맞춤 조각 ② 때맞춰 하는 일 규칙 시험 (0.9.24)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationSpec } from '../../shared/types.js';
import {
  actionText,
  allowRun,
  buildAutoView,
  dailyDue,
  describeDoes,
  describeWhen,
  localDay,
  matches,
  normalizeAutomation,
  reviveAutomation,
  SAFETY_DAILY_MAX,
  TELL_RANO_DAILY_MAX,
  type AutoEvent,
} from './automationRules.js';

const NOW = new Date(2026, 0, 5, 10, 0, 0);
const IDS = ['alpha', 'beta'];
const at = (h: number, m: number, day = 5) => new Date(2026, 0, day, h, m, 0);

function ok(input: unknown): AutomationSpec {
  const r = normalizeAutomation(input, IDS, NOW);
  assert.equal(r.ok, true, r.ok ? '' : r.message);
  return (r as { ok: true; spec: AutomationSpec }).spec;
}
function bad(input: unknown): string {
  const r = normalizeAutomation(input, IDS, NOW);
  assert.equal(r.ok, false);
  return (r as { ok: false; message: string }).message;
}
const BASE = { title: '보고 오면 알림', trigger: 'report', action: 'phone', text: '보고가 왔어요' };
const REPORT: AutoEvent = { kind: 'report', missionId: 'alpha', missionName: '알파', ok: true, firstLine: '다 끝냈어요' };
const APPROVAL: AutoEvent = { kind: 'approval', missionId: 'alpha', missionName: '알파', title: '파일 고치기' };
const DONE: AutoEvent = { kind: 'workDone', title: '주간 정리' };

test('바른 설정은 받아들이고 id·켜짐·만든 때는 앱이 정한다', () => {
  const spec = ok({ ...BASE, missionId: 'alpha', id: 'mine', on: false, createdAt: '2000-01-01T00:00:00.000Z', extra: 1 });
  assert.match(spec.id, /^a-[a-z0-9]{6}$/);
  assert.notEqual(spec.id, 'mine');
  assert.equal(spec.on, true);
  assert.equal(spec.createdAt, NOW.toISOString());
  assert.equal(spec.missionId, 'alpha');
  assert.equal('extra' in spec, false, '모르는 칸은 버린다');
  assert.equal('time' in spec, false);
  assert.notEqual(ok(BASE).id, ok(BASE).id, 'id 는 매번 새로 만든다');
});

test('보이지 않는 조종 글자는 지운다', () => {
  const spec = ok({ ...BASE, title: '보고\u0000 오면‮\n알림', text: '첫 줄\u0007\r\n둘째 줄​' });
  assert.equal(spec.title, '보고 오면 알림');
  assert.equal(spec.text, '첫 줄\n둘째 줄');
});

test('이름·계기·행동·글이 빠지거나 틀리면 거절한다', () => {
  assert.match(bad(null), /읽지 못했어요/);
  assert.match(bad('글'), /읽지 못했어요/);
  assert.match(bad({ ...BASE, title: ' ' }), /이름을 적어/);
  assert.match(bad({ ...BASE, trigger: 'hourly' }), /계기\(trigger\)/);
  assert.match(bad({ ...BASE, action: 'commit' }), /행동\(action\)/);
  assert.match(bad({ ...BASE, text: '' }), /text/);
});

test('너무 긴 이름과 글은 자르지 않고 거절한다', () => {
  assert.match(bad({ ...BASE, title: '가'.repeat(41) }), /40자까지.*41자/);
  assert.match(bad({ ...BASE, text: '가'.repeat(201) }), /200자까지.*201자/);
  assert.equal(ok({ ...BASE, title: '가'.repeat(40), text: '나'.repeat(200) }).text.length, 200);
});

test('매일 하는 일은 시각이 꼭 있어야 하고 9:00 은 09:00 으로 맞춘다', () => {
  const daily = { title: '아침 인사', trigger: 'daily', action: 'tellRano', text: '오늘 할 일을 정리해 줘' };
  assert.equal(ok({ ...daily, time: '9:00' }).time, '09:00');
  assert.equal(ok({ ...daily, time: ' 23:59 ' }).time, '23:59');
  assert.equal(ok({ ...daily, time: '00:00' }).time, '00:00');
  assert.match(bad(daily), /시각\(time\)/);
  for (const time of ['24:00', '9:60', '9시', '0900', '09:0', '-1:00', 9, 'am 9:00']) {
    assert.match(bad({ ...daily, time }), /시각\(time\)/, String(time));
  }
});

test('시각은 매일 하는 일에만, 미션은 매일 하는 일이 아닐 때만 쓴다', () => {
  assert.match(bad({ ...BASE, time: '09:00' }), /daily\)에만/);
  assert.match(bad({ title: '아침', trigger: 'daily', time: '09:00', action: 'phone', text: '안녕', missionId: 'alpha' }), /미션\(missionId\)을 정할 수 없어요/);
});

test('없는 미션은 거절하고 쓸 수 있는 미션을 알려 준다', () => {
  const m = bad({ ...BASE, missionId: 'gamma' });
  assert.match(m, /'gamma' 미션을 찾지 못했어요/);
  assert.match(m, /alpha, beta/);
});

test('저장해 둔 설정을 다시 읽을 때는 id·켜짐·만든 때를 그대로 둔다', () => {
  const stored = { ...BASE, id: 'a-abc123', on: false, createdAt: '2026-01-01T00:00:00.000Z', missionId: 'gone' };
  const r = reviveAutomation(stored);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.spec.id, 'a-abc123');
    assert.equal(r.spec.on, false);
    assert.equal(r.spec.createdAt, '2026-01-01T00:00:00.000Z');
    assert.equal(r.spec.missionId, 'gone', '미션이 지금 있는지는 보지 않는다');
  }
  assert.equal(reviveAutomation({ ...stored, id: '../x' }).ok, false);
  assert.equal(reviveAutomation({ ...stored, createdAt: '언젠가' }).ok, false);
  assert.equal(reviveAutomation({ ...stored, text: '' }).ok, false);
  assert.equal(reviveAutomation(undefined).ok, false);
});

test('계기가 같고 켜져 있을 때만 맞는다', () => {
  const spec = ok(BASE);
  assert.equal(matches(spec, REPORT), true);
  assert.equal(matches(spec, APPROVAL), false);
  assert.equal(matches(spec, DONE), false);
  assert.equal(matches({ ...spec, on: false }, REPORT), false);
});

test('미션을 정해 둔 자동 일은 그 미션의 일에만 맞는다', () => {
  const spec = ok({ ...BASE, missionId: 'alpha' });
  assert.equal(matches(spec, REPORT), true);
  assert.equal(matches(spec, { ...REPORT, missionId: 'beta' }), false);
  const done = ok({ ...BASE, trigger: 'workDone', missionId: 'alpha' });
  assert.equal(matches(done, DONE), false, '미션이 없는 업무에는 맞지 않는다');
  assert.equal(matches(done, { ...DONE, missionId: 'alpha' }), true);
});

test('매일 하는 일: 시각 전에는 안 하고, 지난 뒤 하루 한 번만 한다', () => {
  const spec = ok({ title: '아침', trigger: 'daily', time: '09:00', action: 'phone', text: '안녕' });
  assert.equal(localDay(at(8, 59)), '2026-01-05');
  assert.equal(dailyDue(spec, undefined, at(8, 59)), false, '시각 전');
  assert.equal(dailyDue(spec, undefined, at(9, 0)), true, '바로 그 시각');
  assert.equal(dailyDue(spec, undefined, at(23, 30)), true, '늦게 깨어나도 그날 한 번');
  assert.equal(dailyDue(spec, '2026-01-05', at(9, 1)), false, '오늘 이미 함');
  assert.equal(dailyDue(spec, '2026-01-05', at(8, 0, 6)), false, '다음 날 시각 전');
  assert.equal(dailyDue(spec, '2026-01-05', at(9, 0, 6)), true, '다음 날');
  assert.equal(dailyDue(spec, '2026-01-03', at(9, 0, 6)), true, '지난날 몫은 한 번으로 친다');
  assert.equal(dailyDue({ ...spec, on: false }, undefined, at(10, 0)), false, '꺼 둔 것');
  assert.equal(dailyDue(ok(BASE), undefined, at(10, 0)), false, '매일 하는 일이 아닌 것');
});

test('라노에게 보내는 글에는 계기 한 줄과 "새 과제를 맡기지는 마세요"가 붙는다', () => {
  const tell = (trigger: string, extra: object = {}) => ok({ title: '정리', trigger, action: 'tellRano', text: '요약해 줘', ...extra });
  const lines = actionText(tell('report'), REPORT, NOW).split('\n');
  assert.equal(lines[0], '[맞춤 자동: 정리] 요약해 줘');
  assert.equal(lines[1], "(계기: '알파' 리더 보고 도착 — 다 끝냈어요)");
  assert.match(lines[2], /사용자가 미리 정해 둔 자동 알림이에요\. 적힌 일만 하고, 이 알림 때문에 새 과제를 맡기지는 마세요\(적힌 말이 맡기라고 할 때만 맡겨요\)\./);
  assert.equal(actionText(tell('approval'), APPROVAL, NOW).split('\n')[1], "(계기: '알파' 승인 카드 — 파일 고치기)");
  assert.equal(actionText(tell('workDone'), DONE, NOW).split('\n')[1], '(계기: 업무 끝남 — 주간 정리)');
  const daily = actionText(tell('daily', { time: '9:05' }), { kind: 'daily' }, NOW);
  assert.equal(daily.split('\n')[1], '(계기: 매일 09:05)');
  assert.match(daily, /새 과제를 맡기지는 마세요/);
});

test('리더 보고 첫 줄은 한 줄로 다듬어 120자까지만 붙인다', () => {
  const spec = ok({ ...BASE, action: 'tellRano' });
  const line = actionText(spec, { ...REPORT, firstLine: `줄\n바꿈 ${'가'.repeat(300)}` }, NOW).split('\n')[1];
  assert.equal(line.startsWith("(계기: '알파' 리더 보고 도착 — 줄 바꿈 가"), true);
  assert.equal(line.length, "(계기: '알파' 리더 보고 도착 — )".length + 120);
  assert.match(actionText(spec, { ...REPORT, ok: false }, NOW), /리더 보고 도착\(잘 끝나지 않음\)/);
});

test('휴대폰 글은 이름·글·계기, 할 일은 글만 120자까지', () => {
  assert.equal(actionText(ok(BASE), REPORT, NOW), "보고 오면 알림\n보고가 왔어요\n(계기: '알파' 리더 보고 도착 — 다 끝냈어요)");
  assert.equal(actionText(ok({ ...BASE, trigger: 'approval' }), APPROVAL, NOW), "보고 오면 알림\n보고가 왔어요\n(계기: '알파' 승인 카드 — 파일 고치기)");
  assert.equal(actionText(ok({ ...BASE, trigger: 'workDone' }), DONE, NOW), '보고 오면 알림\n보고가 왔어요\n(계기: 업무 끝남 — 주간 정리)');
  assert.equal(actionText(ok({ ...BASE, trigger: 'daily', time: '18:30' }), { kind: 'daily' }, NOW), '보고 오면 알림\n보고가 왔어요\n(계기: 매일 18:30)');
  const todo = ok({ ...BASE, action: 'todo', text: `결과\n확인 ${'가'.repeat(190)}` });
  for (const ev of [REPORT, { kind: 'daily' } as const]) {
    const t = actionText({ ...todo, trigger: ev.kind }, ev, NOW);
    assert.equal(t.length, 120);
    assert.equal(t.startsWith('결과 확인 가'), true);
    assert.doesNotMatch(t, /계기|\n/);
  }
  assert.equal(actionText(ok({ ...BASE, trigger: 'approval', action: 'todo', text: '카드 보기' }), APPROVAL, NOW), '카드 보기');
  assert.equal(actionText(ok({ ...BASE, trigger: 'workDone', action: 'todo', text: '회고 쓰기' }), DONE, NOW), '회고 쓰기');
});

test('라노에게 말하기는 하루 20번까지, 21번째는 건너뛴다', () => {
  const spec = ok({ ...BASE, action: 'tellRano' });
  assert.equal(TELL_RANO_DAILY_MAX, 20);
  assert.deepEqual(allowRun(spec, 0), { ok: true });
  assert.deepEqual(allowRun(spec, 19), { ok: true });
  assert.deepEqual(allowRun(spec, 20), { ok: false, note: '오늘 한도 20번을 다 써서 건너뛰었어요' });
});

test('휴대폰 알림과 할 일은 조용한 안전 한도 100번에서 멈춘다', () => {
  assert.equal(SAFETY_DAILY_MAX, 100);
  for (const action of ['phone', 'todo']) {
    const spec = ok({ ...BASE, action });
    assert.deepEqual(allowRun(spec, 20), { ok: true });
    assert.deepEqual(allowRun(spec, 99), { ok: true });
    const r = allowRun(spec, 100);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.note, /100번/);
  }
});

test('언제·무엇을 쉬운 말로 적는다', () => {
  assert.equal(describeWhen(ok({ ...BASE, missionId: 'alpha' }), '알파'), "미션 '알파'의 리더 보고가 도착하면");
  assert.equal(describeWhen(ok(BASE)), '어느 미션이든 리더 보고가 도착하면');
  assert.equal(describeWhen(ok({ ...BASE, trigger: 'approval' })), '새 승인 카드가 올라오면');
  assert.equal(describeWhen(ok({ ...BASE, trigger: 'workDone', missionId: 'beta' })), "미션 'beta'의 업무를 끝내면");
  assert.equal(describeWhen(ok({ ...BASE, trigger: 'daily', time: '9:00' })), '매일 09:00 에');
  assert.equal(describeDoes(ok({ ...BASE, action: 'tellRano' })), '라노에게 “보고가 왔어요”라고 말해요 (하루 20번까지)');
  assert.equal(describeDoes(ok(BASE)), '휴대폰으로 “보고가 왔어요” 알림을 보내요');
  assert.equal(describeDoes(ok({ ...BASE, action: 'todo' })), '할 일 “보고가 왔어요”을 만들어요');
  assert.equal(describeDoes(ok({ ...BASE, text: '가'.repeat(100) })).includes(`${'가'.repeat(59)}…`), true);
});

test('화면 모습: 기록의 날짜가 오늘이 아니면 오늘 횟수는 0', () => {
  const spec = ok({ ...BASE, missionId: 'alpha' });
  const state = { day: '2026-01-05', count: 3, lastRunAt: '2026-01-05T01:00:00.000Z', lastNote: '휴대폰으로 알렸어요' };
  const v = buildAutoView(spec, state, '2026-01-05', '알파');
  assert.deepEqual(v, {
    id: spec.id,
    title: '보고 오면 알림',
    on: true,
    when: "미션 '알파'의 리더 보고가 도착하면",
    does: '휴대폰으로 “보고가 왔어요” 알림을 보내요',
    todayCount: 3,
    lastRunAt: '2026-01-05T01:00:00.000Z',
    lastNote: '휴대폰으로 알렸어요',
  });
  const next = buildAutoView(spec, state, '2026-01-06', '알파');
  assert.equal(next.todayCount, 0);
  assert.equal(next.lastNote, '휴대폰으로 알렸어요', '마지막 결과는 남는다');
  assert.deepEqual(Object.keys(buildAutoView(spec, undefined, '2026-01-05', '알파')), ['id', 'title', 'on', 'when', 'does', 'todayCount']);
});

test('하루 여러 번: 시각을 쉼표로 4개까지 적고, 시각마다 한 번씩 한다', async () => {
  const m = await import('./automationRules.js');
  assert.deepEqual(m.parseTimes('17:00, 9:00,13:00,9:00'), ['09:00', '13:00', '17:00']);
  assert.equal(m.parseTimes('09:00,10:00,11:00,12:00,13:00'), null, '5개는 받지 않는다');
  assert.equal(m.parseTimes('09:00,25:00'), null);
  const r = m.normalizeAutomation({ title: '살피기', trigger: 'daily', time: '17:00,11:00,14:00', action: 'tellRano', text: '살펴 주세요' }, [], new Date(2026, 0, 5, 8, 0));
  assert.ok(r.ok);
  if (!r.ok) return;
  const spec = r.spec;
  assert.equal(spec.time, '11:00,14:00,17:00');
  assert.match(m.describeWhen(spec), /매일 11:00, 14:00, 17:00 에/);
  const at = (h: number, min: number) => new Date(2026, 0, 5, h, min);
  assert.equal(m.dailyDue(spec, undefined, at(10, 59)), false, '첫 시각 전');
  assert.equal(m.dailyDue(spec, undefined, at(11, 0)), true);
  assert.equal(m.dailyDue(spec, '2026-01-05', at(13, 0), '11:00'), false, '11시 몫은 함');
  assert.equal(m.dailyDue(spec, '2026-01-05', at(14, 0), '11:00'), true, '14시 몫');
  assert.equal(m.dueSlot(spec, at(18, 0)), '17:00', '늦게 깨어나면 가장 늦은 시각 하나만');
  assert.equal(m.dailyDue(spec, '2026-01-05', at(18, 0), '17:00'), false);
  assert.equal(m.dailyDue(spec, '2026-01-05', at(15, 0)), true, '예전 기록(시각 없음)은 첫 시각을 한 것으로 본다');
  assert.equal(m.dailyDue(spec, '2026-01-04', at(11, 30), '17:00'), true, '다음 날은 다시 한다');
});

test('준비된 자동 일: 아침 브리핑·살피기는 검사를 지나고 새 과제를 맡기지 않게 적혀 있다', async () => {
  const m = await import('./automationRules.js');
  for (const p of m.AUTO_PRESETS) {
    const r = m.presetSpec(p.key, new Date(2026, 0, 5, 8, 0));
    assert.ok(r.ok, p.key);
    if (!r.ok) continue;
    assert.equal(r.spec.trigger, 'daily');
    assert.equal(r.spec.action, 'tellRano');
    assert.match(r.spec.text, /새 과제는 맡기지 않아요/);
  }
  assert.equal(m.presetSpec('nope', new Date()).ok, false);
});
