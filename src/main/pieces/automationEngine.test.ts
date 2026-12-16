// 맞춤 조각 ② 때맞춰 하는 일 실행 시험 (0.9.24)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AutomationProposal, AutomationView, RanoUiEvent } from '../../shared/types.js';
import { AutomationEngine, type AutomationDeps } from './automationEngine.js';
import { MAX_AUTOMATIONS, type AutoEvent } from './automationRules.js';
import { automationTools } from './automationTools.js';

const dir = () => mkdtempSync(path.join(tmpdir(), 'rano-automations-'));
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const at = (h: number, m: number, day = 5) => new Date(2026, 0, day, h, m, 0);

interface Made {
  root: string;
  engine: AutomationEngine;
  events: RanoUiEvent[];
  told: string[];
  phoned: string[];
  todos: { missionId: string | null; title: string }[];
  clock: { now: Date };
  folder: string;
  stateFile: string;
  again: () => Made;
}
function make(root = dir(), actions: Partial<AutomationDeps['actions']> = {}, clock = { now: at(10, 0) }): Made {
  const events: RanoUiEvent[] = [];
  const told: string[] = [];
  const phoned: string[] = [];
  const todos: { missionId: string | null; title: string }[] = [];
  const engine = new AutomationEngine({
    rootDir: root,
    runsDir: path.join(root, 'runs'),
    missionIds: () => ['alpha', 'beta'],
    missionName: (id) => (id === 'alpha' ? '알파' : id),
    emit: (e) => events.push(e),
    actions: {
      tellRano: (t) => void told.push(t),
      phone: (t) => {
        phoned.push(t);
        return true;
      },
      todo: (missionId, title) => void todos.push({ missionId, title }),
      ...actions,
    },
    now: () => clock.now,
  });
  return { root, engine, events, told, phoned, todos, clock, folder: path.join(root, 'automations'), stateFile: path.join(root, 'runs', 'automations-state.json'), again: () => make(root, actions, clock) };
}

const PHONE = { title: '보고 알림', trigger: 'report', action: 'phone', text: '보고가 왔어요' };
const TELL = { title: '보고 요약', trigger: 'report', action: 'tellRano', text: '보고를 요약해 줘' };
const TODO = { title: '끝난 업무 회고', trigger: 'workDone', action: 'todo', text: '회고 쓰기' };
const DAILY = { title: '아침 알림', trigger: 'daily', time: '09:00', action: 'phone', text: '좋은 아침이에요' };
const REPORT: AutoEvent = { kind: 'report', missionId: 'alpha', missionName: '알파', ok: true, firstLine: '다 끝냈어요' };

function proposed(engine: AutomationEngine, input: unknown = PHONE): AutomationProposal {
  const r = engine.propose(input, '자주 놓쳐서요');
  assert.equal(r.ok, true, r.ok ? '' : r.message);
  return (r as { ok: true; proposal: AutomationProposal }).proposal;
}
function installed(engine: AutomationEngine, input: unknown = PHONE): string {
  const p = proposed(engine, input);
  const r = engine.install(p.token);
  assert.equal(r.ok, true, r.message);
  return p.spec.id;
}
/** 같은 때에 만든 자동 일은 순서가 정해져 있지 않아서 이름으로 찾아 봐요 */
function byTitle<T>(engine: AutomationEngine, pick: (v: AutomationView) => T): Record<string, T> {
  return Object.fromEntries(engine.list().map((v) => [v.title, pick(v)]));
}
const lastItems = (events: RanoUiEvent[]) => {
  const e = [...events].reverse().find((x) => x.kind === 'automations');
  return e && e.kind === 'automations' ? e.items : [];
};

test('구성안은 카드만 만들고 아무것도 저장하지 않는다', () => {
  const { engine, events, folder, stateFile } = make();
  const p = proposed(engine, { ...PHONE, missionId: 'alpha' });
  assert.equal(p.view.when, "미션 '알파'의 리더 보고가 도착하면");
  assert.equal(p.view.does, '휴대폰으로 “보고가 왔어요” 알림을 보내요');
  assert.equal(p.view.todayCount, 0);
  assert.equal(p.why, '자주 놓쳐서요');
  assert.equal(existsSync(folder), false, '폴더도 만들지 않는다');
  assert.equal(existsSync(stateFile), false);
  assert.deepEqual(engine.list(), []);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'automationProposal');
  engine.onEvent(REPORT);
  assert.equal(events.length, 1, '넣기 전에는 실행되지 않는다');
});

test('틀린 설정은 구성안을 만들지 않고 이유를 알려 준다', () => {
  const { engine, events } = make();
  const r = engine.propose({ ...PHONE, missionId: 'gamma' }, '');
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.message, /'gamma' 미션을 찾지 못했어요/);
  assert.equal(events.length, 0);
});

test('넣기를 눌러야 저장되고, 같은 구성안은 한 번만 넣는다', () => {
  const { engine, events, folder } = make();
  const p = proposed(engine);
  assert.deepEqual(engine.install(p.token), { ok: true, message: "'보고 알림' 자동 일을 넣었어요." });
  assert.deepEqual(readdirSync(folder), [`${p.spec.id}.json`], '임시 파일이 남지 않는다');
  assert.equal(JSON.parse(readFileSync(path.join(folder, `${p.spec.id}.json`), 'utf-8')).text, '보고가 왔어요');
  assert.equal(engine.list().length, 1);
  assert.equal(lastItems(events).length, 1);
  assert.equal(engine.install(p.token).ok, false);
  assert.equal(engine.install('없는-구성안').ok, false);
  assert.equal(engine.install(undefined as unknown as string).ok, false);
});

test('끄면 실행하지 않고, 켜면 다시 하고, 지우면 파일이 없어진다', () => {
  const { engine, phoned, folder, events } = make();
  const id = installed(engine);
  assert.equal(engine.setOn(id, false).ok, true);
  assert.equal(engine.list()[0].on, false);
  engine.onEvent(REPORT);
  assert.equal(phoned.length, 0);
  assert.equal(engine.setOn(id, true).message, "'보고 알림' 자동 일을 켰어요.");
  engine.onEvent(REPORT);
  assert.equal(phoned.length, 1);
  assert.equal(engine.setOn('a-none00', true).ok, false);
  assert.equal(engine.remove('../x').ok, false);
  assert.equal(engine.remove('a-none00').ok, false);
  assert.deepEqual(engine.remove(id), { ok: true, message: '자동 일을 지웠어요.' });
  assert.deepEqual(readdirSync(folder), []);
  assert.deepEqual(lastItems(events), []);
  engine.onEvent(REPORT);
  assert.equal(phoned.length, 1);
});

test(`${MAX_AUTOMATIONS}개까지만 넣을 수 있다`, () => {
  const { engine } = make();
  for (let i = 0; i < MAX_AUTOMATIONS; i++) installed(engine, { ...PHONE, title: `알림 ${i}` });
  const r = engine.install(proposed(engine).token);
  assert.equal(r.ok, false);
  assert.match(r.message, /12개까지/);
  assert.equal(engine.list().length, MAX_AUTOMATIONS);
});

test('계기가 오면 맞는 자동 일만 정해진 글로 실행한다', () => {
  const { engine, told, phoned, todos, events } = make();
  const phoneId = installed(engine, { ...PHONE, missionId: 'alpha' });
  installed(engine, TELL);
  installed(engine, TODO);
  installed(engine, { ...PHONE, title: '베타 알림', missionId: 'beta' });

  engine.onEvent(REPORT);
  assert.deepEqual(phoned, ["보고 알림\n보고가 왔어요\n(계기: '알파' 리더 보고 도착 — 다 끝냈어요)"]);
  assert.equal(told.length, 1);
  assert.match(told[0], /^\[맞춤 자동: 보고 요약\] 보고를 요약해 줘\n\(계기: '알파' 리더 보고 도착 — 다 끝냈어요\)\n.*새 과제를 맡기지는 마세요/);
  assert.equal(todos.length, 0);

  engine.onEvent({ kind: 'workDone', missionId: 'beta', missionName: 'beta', title: '주간 정리' });
  engine.onEvent({ kind: 'workDone', title: '미션 밖 업무' });
  assert.deepEqual(todos, [
    { missionId: 'beta', title: '회고 쓰기' },
    { missionId: null, title: '회고 쓰기' },
  ]);
  engine.onEvent({ kind: 'approval', missionId: 'alpha', missionName: '알파', title: '파일 고치기' });
  assert.equal(phoned.length + told.length + todos.length, 4, '맞는 자동 일이 없으면 아무것도 하지 않는다');

  const view = lastItems(events).find((v) => v.id === phoneId);
  assert.equal(view?.todayCount, 1);
  assert.equal(view?.lastNote, '휴대폰으로 알렸어요');
  assert.equal(view?.lastRunAt, at(10, 0).toISOString());
  assert.deepEqual(byTitle(engine, (v) => v.lastNote), { '보고 알림': '휴대폰으로 알렸어요', '보고 요약': '라노에게 말했어요', '끝난 업무 회고': '할 일을 만들었어요', '베타 알림': undefined });
});

test('행동이 실패해도 던지지 않고 다른 자동 일은 그대로 실행한다', async () => {
  const todos: string[] = [];
  const m = make(dir(), {
    tellRano: () => {
      throw new Error('boom');
    },
    phone: () => Promise.reject(new Error('boom')),
    todo: (_id, title) => void todos.push(title),
  });
  installed(m.engine, TELL);
  installed(m.engine, PHONE);
  installed(m.engine, { ...TODO, trigger: 'report' });
  assert.doesNotThrow(() => m.engine.onEvent(REPORT));
  await wait();
  assert.deepEqual(todos, ['회고 쓰기']);
  assert.deepEqual(byTitle(m.engine, (v) => v.lastNote), { '보고 요약': '실행하지 못했어요', '보고 알림': '실행하지 못했어요', '끝난 업무 회고': '할 일을 만들었어요' });
  assert.deepEqual(byTitle(m.engine, (v) => v.todayCount), { '보고 요약': 0, '보고 알림': 0, '끝난 업무 회고': 1 }, '하지 못한 것은 횟수에 넣지 않는다');
  assert.doesNotThrow(() => m.engine.onEvent(null as unknown as AutoEvent));
});

test('할 일 만들기가 실패해도 던지지 않는다', () => {
  const m = make(dir(), {
    todo: () => {
      throw new Error('boom');
    },
  });
  installed(m.engine, TODO);
  assert.doesNotThrow(() => m.engine.onEvent({ kind: 'workDone', title: '정리' }));
  assert.equal(m.engine.list()[0].lastNote, '실행하지 못했어요');
});

test('휴대폰이 연결돼 있지 않으면 그렇게 적는다', async () => {
  const m = make(dir(), { phone: async () => false });
  installed(m.engine);
  m.engine.onEvent(REPORT);
  await wait();
  const v = m.engine.list()[0];
  assert.equal(v.lastNote, '휴대폰이 연결돼 있지 않아 보내지 못했어요');
  assert.equal(v.todayCount, 0);
});

test('라노에게 말하기는 하루 20번까지 하고, 날이 바뀌면 다시 센다', () => {
  const m = make();
  installed(m.engine, TELL);
  for (let i = 0; i < 25; i++) m.engine.onEvent(REPORT);
  assert.equal(m.told.length, 20);
  let v = m.engine.list()[0];
  assert.equal(v.todayCount, 20);
  assert.equal(v.lastNote, '오늘 한도 20번을 다 써서 건너뛰었어요');
  assert.equal(lastItems(m.events)[0].lastNote, '오늘 한도 20번을 다 써서 건너뛰었어요');

  m.clock.now = at(0, 5, 6);
  assert.equal(m.engine.list()[0].todayCount, 0, '다음 날에는 0부터');
  m.engine.onEvent(REPORT);
  assert.equal(m.told.length, 21);
  v = m.engine.list()[0];
  assert.equal(v.todayCount, 1);
  assert.equal(v.lastNote, '라노에게 말했어요');
});

test('휴대폰 알림은 안전 한도 100번에서 조용히 멈춘다', () => {
  const m = make();
  installed(m.engine);
  for (let i = 0; i < 103; i++) m.engine.onEvent(REPORT);
  assert.equal(m.phoned.length, 100);
  assert.match(m.engine.list()[0].lastNote ?? '', /100번/);
});

test('매일 하는 일은 시각이 되면 하루에 한 번만 실행한다', () => {
  const m = make(dir(), {}, { now: at(8, 0) });
  installed(m.engine, DAILY);
  m.engine.tick();
  assert.equal(m.phoned.length, 0, '시각 전');
  m.clock.now = at(9, 0);
  m.engine.tick();
  m.engine.tick();
  m.clock.now = at(15, 0);
  m.engine.tick();
  assert.deepEqual(m.phoned, ['아침 알림\n좋은 아침이에요\n(계기: 매일 09:00)']);
  m.clock.now = at(8, 59, 6);
  m.engine.tick();
  assert.equal(m.phoned.length, 1, '다음 날 시각 전');
  m.clock.now = at(11, 0, 6);
  m.engine.tick();
  assert.equal(m.phoned.length, 2, '다음 날 늦게 깨어나도 한 번');
  m.clock.now = at(11, 0, 9);
  m.engine.tick();
  m.engine.tick();
  assert.equal(m.phoned.length, 3, '지난날 몫을 몰아서 하지 않는다');
});

test('매일 하는 일은 실패해도 그날 다시 하지 않는다', () => {
  let calls = 0;
  const m = make(dir(), {
    tellRano: () => {
      calls += 1;
      throw new Error('boom');
    },
  }, { now: at(8, 0) });
  installed(m.engine, { ...DAILY, action: 'tellRano' });
  m.clock.now = at(9, 30);
  assert.doesNotThrow(() => m.engine.tick());
  m.engine.tick();
  assert.equal(calls, 1);
});

test('오늘 시각이 지난 뒤에 넣거나 켠 매일 하는 일은 오늘 실행하지 않는다', () => {
  const m = make(dir(), {}, { now: at(10, 0) });
  const id = installed(m.engine, DAILY);
  m.engine.tick();
  assert.equal(m.phoned.length, 0, '넣은 날에는 하지 않는다');
  m.clock.now = at(9, 0, 6);
  m.engine.tick();
  assert.equal(m.phoned.length, 1, '다음 날부터 한다');

  m.clock.now = at(8, 0, 7);
  m.engine.setOn(id, false);
  m.clock.now = at(12, 0, 7);
  m.engine.tick();
  m.engine.setOn(id, true);
  m.engine.tick();
  assert.equal(m.phoned.length, 1, '시각이 지난 뒤에 켜면 그날은 하지 않는다');
  m.clock.now = at(9, 0, 8);
  m.engine.tick();
  assert.equal(m.phoned.length, 2);
});

test('실행 기록은 앱을 다시 켜도 남는다', () => {
  const m = make(dir(), {}, { now: at(8, 0) });
  installed(m.engine, DAILY);
  installed(m.engine, TELL);
  m.clock.now = at(9, 0);
  m.engine.tick();
  m.engine.onEvent(REPORT);
  m.engine.onEvent(REPORT);
  assert.deepEqual(readdirSync(path.join(m.root, 'runs')), ['automations-state.json'], '임시 파일이 남지 않는다');

  const again = m.again();
  again.engine.tick();
  assert.equal(again.phoned.length, 0, '오늘 이미 한 매일 하는 일은 다시 하지 않는다');
  assert.deepEqual(byTitle(again.engine, (v) => v.todayCount), { '아침 알림': 1, '보고 요약': 2 });
  assert.deepEqual(byTitle(again.engine, (v) => v.lastNote), { '아침 알림': '휴대폰으로 알렸어요', '보고 요약': '라노에게 말했어요' });
  assert.deepEqual(byTitle(again.engine, (v) => v.lastRunAt), { '아침 알림': at(9, 0).toISOString(), '보고 요약': at(9, 0).toISOString() });
});

test('깨진 파일과 이름이 맞지 않는 파일은 건너뛰고, 깨진 기록은 빈 기록으로 시작한다', () => {
  const m = make();
  const id = installed(m.engine);
  const good = readFileSync(path.join(m.folder, `${id}.json`), 'utf-8');
  writeFileSync(path.join(m.folder, 'a-broken.json'), '{ 깨진 글', 'utf-8');
  writeFileSync(path.join(m.folder, 'a-other.json'), good, 'utf-8'); // 파일 이름과 안의 id 가 다름
  writeFileSync(path.join(m.folder, 'Bad Name.json'), good, 'utf-8');
  writeFileSync(path.join(m.folder, 'a-notext.json'), JSON.stringify({ ...JSON.parse(good), id: 'a-notext', text: '' }), 'utf-8');
  mkdirSync(path.join(m.root, 'runs'), { recursive: true });
  writeFileSync(m.stateFile, '깨진 기록', 'utf-8');

  const again = m.again();
  assert.deepEqual(again.engine.list().map((v) => v.id), [id]);
  assert.equal(again.engine.list()[0].todayCount, 0);
  again.engine.onEvent(REPORT);
  assert.equal(again.phoned.length, 1);
  assert.equal(JSON.parse(readFileSync(m.stateFile, 'utf-8'))[id].count, 1, '기록을 새로 쓴다');
});

test('켜 둔 자동 일을 글로 알려 준다', () => {
  const m = make();
  assert.equal(m.engine.describe(), '켜 둔 자동 일이 없어요');
  const id = installed(m.engine, { ...PHONE, missionId: 'alpha' });
  m.clock.now = at(10, 1); // 만든 순서대로 보이는지 보려고 시각을 다르게 해요
  installed(m.engine, DAILY);
  m.engine.onEvent(REPORT);
  assert.equal(
    m.engine.describe(),
    [
      '켜 둔 자동 일 2개',
      "- 보고 알림: 미션 '알파'의 리더 보고가 도착하면 휴대폰으로 “보고가 왔어요” 알림을 보내요 (오늘 1번, 마지막: 휴대폰으로 알렸어요)",
      '- 아침 알림: 매일 09:00 에 휴대폰으로 “좋은 아침이에요” 알림을 보내요 (오늘 0번)',
    ].join('\n'),
  );
  m.engine.setOn(id, false);
  assert.match(m.engine.describe(), /^켜 둔 자동 일 1개 \(꺼 둔 것 1개\)\n- 아침 알림/);
});

test('시계를 켜고 끌 수 있고, 켜면 바로 한 번 본다', () => {
  const m = make(dir(), {}, { now: at(8, 0) });
  installed(m.engine, DAILY);
  m.clock.now = at(9, 0);
  m.engine.start();
  m.engine.start();
  assert.equal(m.phoned.length, 1);
  m.engine.stop();
  m.engine.stop();
});

test('라노 도구: 구성안 카드만 만들고, 켜 둔 자동 일을 글로 보여 준다', async () => {
  const m = make();
  const tools = automationTools(m.engine);
  assert.deepEqual(tools.map((t) => t.name), ['propose_automation', 'automations_show']);
  assert.match(tools[0].description, /\[넣기\]/);
  assert.match(tools[0].description, /하루 20번까지/);
  assert.match(tools[0].description, /승인은 언제나 사용자가/);
  const textOf = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;

  const made = await tools[0].handler({ ...DAILY, time: '9:00', action: 'tellRano', why: '아침마다 챙기려고요' }, {});
  assert.match(textOf(made), /아직 저장하지 않았고/);
  assert.match(textOf(made), /- 언제: 매일 09:00 에/);
  assert.match(textOf(made), /하루 20번까지/);
  assert.equal(existsSync(m.folder), false);
  assert.equal(m.events[0].kind, 'automationProposal');

  const refused = await tools[0].handler({ ...PHONE, time: '09:00', why: '' }, {});
  assert.equal((refused as { isError?: boolean }).isError, true);
  assert.match(textOf(refused), /구성안을 만들지 못했어요.*daily/);

  assert.equal(textOf(await tools[1].handler({}, {})), '켜 둔 자동 일이 없어요');
});

test('준비된 자동 일: 단추로 넣으면 하루 세 번 시각마다 한 번씩 라노에게 말한다 (0.9.27)', async () => {
  const m = make(undefined, {}, { now: at(10, 0) });
  assert.equal(m.engine.presets().length, 2);
  const r = m.engine.installPreset('watch');
  assert.equal(r.ok, true, r.message);
  assert.equal(m.engine.installPreset('watch').ok, false, '같은 것을 두 번 넣지 않는다');
  assert.equal(m.engine.presets().find((p) => p.key === 'watch')?.added, true);
  m.engine.tick();
  assert.equal(m.told.length, 0, '첫 시각 전');
  m.clock.now = at(11, 0);
  m.engine.tick();
  m.engine.tick();
  await wait();
  assert.equal(m.told.length, 1, '11시 몫 한 번');
  m.clock.now = at(13, 59);
  m.engine.tick();
  assert.equal(m.told.length, 1);
  m.clock.now = at(17, 30);
  m.engine.tick();
  await wait();
  assert.equal(m.told.length, 2, '14시·17시가 함께 지났으면 가장 늦은 것 한 번만');
  const again = m.again();
  again.engine.tick();
  assert.equal(again.told.length, 0, '앱을 다시 켜도 같은 시각 몫을 또 하지 않는다');
  m.clock.now = at(11, 0, 6);
  m.engine.tick();
  await wait();
  assert.equal(m.told.length, 3, '다음 날 다시');
});

test('준비된 자동 일: 시각이 지난 뒤에 넣으면 지나간 몫은 건너뛴다', () => {
  const m = make(undefined, {}, { now: at(12, 0) });
  assert.equal(m.engine.installPreset('brief').ok, true);
  m.engine.tick();
  assert.equal(m.told.length, 0);
});
