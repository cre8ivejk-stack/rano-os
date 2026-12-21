// 0.9.33 시험: 때맞춰 하는 일에 요일 고르기 (2026-12-21 사용자 결정)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationSpec } from '../../shared/types.js';
import { actionText, dailyDue, describeWhen, dueSlot, normalizeAutomation, onDay, parseDays, reviveAutomation } from './automationRules.js';

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 0);
const MON = at(2026, 12, 21, 9, 5); // 2026-12-21 은 월요일
const TUE = at(2026, 12, 22, 9, 5);

test('요일 글 읽기', () => {
  assert.deepEqual(parseDays('mon'), ['mon']);
  assert.deepEqual(parseDays('thu, mon,mon'), ['mon', 'thu']);
  assert.deepEqual(parseDays('월,목'), ['mon', 'thu']);
  assert.deepEqual(parseDays('월요일'), ['mon']);
  assert.deepEqual(parseDays('Monday'), ['mon']);
  for (const bad of ['', 'xyz', 'mon;rm', '8', 'mo', 'monx1']) assert.equal(parseDays(bad), null, bad);
});

test('요일을 정한 자동 일은 그 요일에만 한다', () => {
  const r = normalizeAutomation({ title: '주간 살피기', trigger: 'daily', time: '09:00', days: 'mon', action: 'tellRano', text: '살펴 주세요' }, [], MON);
  assert.equal(r.ok, true);
  const spec = (r as { spec: AutomationSpec }).spec;
  assert.equal(spec.days, 'mon');
  assert.equal(describeWhen(spec), '매주 월요일 09:00 에');
  assert.match(actionText(spec, { kind: 'daily' }, MON), /\(계기: 매주 월요일 09:00\)/);
  assert.equal(onDay(spec, MON), true);
  assert.equal(onDay(spec, TUE), false);
  assert.equal(dueSlot(spec, MON), '09:00');
  assert.equal(dueSlot(spec, TUE), null);
  assert.equal(dailyDue(spec, undefined, MON), true);
  assert.equal(dailyDue(spec, '2026-12-21', MON, '09:00'), false); // 오늘 몫은 이미 함
  assert.equal(dailyDue(spec, '2026-12-14', TUE), false); // 화요일에는 하지 않음(지난 월요일 몫을 뒤늦게 하지 않음)
  assert.equal(dailyDue(spec, '2026-12-21', at(2026, 12, 28, 9, 1), '09:00'), true); // 다음 월요일
  assert.equal(dailyDue(spec, undefined, at(2026, 12, 21, 8, 59)), false); // 아직 시각 전
});

test('요일을 적지 않으면 예전처럼 매일, 다른 계기에는 요일을 못 쓴다', () => {
  const daily = normalizeAutomation({ title: '아침', trigger: 'daily', time: '09:00', action: 'phone', text: '알림' }, [], MON) as { ok: true; spec: AutomationSpec };
  assert.equal(daily.spec.days, undefined);
  assert.equal(describeWhen(daily.spec), '매일 09:00 에');
  assert.equal(dailyDue(daily.spec, undefined, TUE), true);
  const all = normalizeAutomation({ title: '아침', trigger: 'daily', time: '09:00', days: 'sun,mon,tue,wed,thu,fri,sat', action: 'phone', text: '알림' }, [], MON) as { ok: true; spec: AutomationSpec };
  assert.equal(all.spec.days, undefined); // 일곱 요일 모두면 매일
  assert.equal(normalizeAutomation({ title: 'x', trigger: 'report', days: 'mon', action: 'phone', text: 't' }, [], MON).ok, false);
  assert.equal(normalizeAutomation({ title: 'x', trigger: 'daily', time: '09:00', days: 'someday', action: 'phone', text: 't' }, [], MON).ok, false);
  const two = normalizeAutomation({ title: 'x', trigger: 'daily', time: '09:00', days: '목,월', action: 'phone', text: 't' }, [], MON) as { ok: true; spec: AutomationSpec };
  assert.equal(describeWhen(two.spec), '매주 월·목요일 09:00 에');
  const back = reviveAutomation({ ...two.spec }) as { ok: true; spec: AutomationSpec };
  assert.equal(back.spec.days, 'mon,thu'); // 저장했다 다시 읽어도 그대로
});
