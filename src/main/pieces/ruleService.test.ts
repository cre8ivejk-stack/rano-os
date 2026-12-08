// 맞춤 조각 ③ 승인 규칙 보관 시험 (0.9.24)
// 구성안은 조이는 것만 할 수 있고, 넣기 전에는 아무것도 저장하지 않는다. 실행: npm test
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AdminResult, MissionApprovalRules, RanoUiEvent, RuleProposal, UserRule } from '../../shared/types.js';
import { createOrgAdmin } from '../admin/orgAdmin.js';
import { loadConfig } from '../config.js';
import { MAX_RULES, normalizeRules, TRUST_SHAPES } from '../mission/userRules.js';
import { RuleService } from './ruleService.js';
import { ruleTools, shapeGuide } from './ruleTools.js';

/** 메모리에만 두는 가짜 조직 관리: 저장한 횟수와 마지막 값을 본다 */
function make(how: 'applied' | 'waiting' | 'no' = 'applied') {
  const events: RanoUiEvent[] = [];
  const store = new Map<string, MissionApprovalRules>([
    ['alpha', { ask: [], deny: [], off: [] }],
    ['beta', { ask: [], deny: [], off: [] }],
  ]);
  const saves: { id: string; rules: MissionApprovalRules }[] = [];
  const state = { how, fail: false };
  const service = new RuleService({
    org: {
      getApprovalRules: (id) => (store.has(id) ? normalizeRules(store.get(id)) : null),
      setApprovalRules: async (id, rules): Promise<AdminResult> => {
        if (state.fail) return { ok: false, message: '설정 파일(rano.json)을 저장하지 못했어요. 잠시 뒤 다시 해 주세요' };
        if (!store.has(id)) return { ok: false, message: '그 미션을 찾을 수 없어요' };
        store.set(id, normalizeRules(rules));
        saves.push({ id, rules: normalizeRules(rules) });
        if (state.how === 'applied') return { ok: true, id, needsRestart: false, message: '「미션」의 승인 규칙을 고쳤고 바로 반영했어요. 지금부터 새 규칙으로 일해요' };
        if (state.how === 'waiting') return { ok: true, id, needsRestart: false, message: '「미션」의 승인 규칙을 고쳤어요. 지금 진행 중인 과제는 그대로 가고, 끝나면 앱을 다시 켜지 않아도 반영돼요' };
        return { ok: true, id, needsRestart: true, message: '「미션」의 승인 규칙을 고쳤어요. 앱을 다시 시작하면 반영돼요' };
      },
    },
    missions: () => [
      { id: 'alpha', name: '알파', trusted: true },
      { id: 'beta', name: '베타', trusted: false },
    ],
    emit: (e) => events.push(e),
  });
  return { service, events, store, saves, state };
}
const RULE: UserRule = { name: '배포 전 확인', tool: 'bash', pattern: 'npm publish' };
const rulesEvents = (events: RanoUiEvent[]) => events.filter((e) => e.kind === 'rules');
function proposed(r: ReturnType<RuleService['propose']>): RuleProposal {
  assert.equal(r.ok, true, r.ok ? '' : r.message);
  return (r as { ok: true; proposal: RuleProposal }).proposal;
}

test('목록: 모든 미션이 나오고, 꼴 스위치는 믿는 미션에만 채운다', () => {
  const { service, store } = make();
  store.set('alpha', { ask: [{ name: 'a', tool: 'bash', pattern: 'x' }], deny: [], off: ['git-fetch'] });
  const list = service.list();
  assert.deepEqual(list.map((m) => [m.missionId, m.missionName, m.trusted]), [['alpha', '알파', true], ['beta', '베타', false]]);
  assert.deepEqual(list[0].ask, [{ name: 'a', tool: 'bash', pattern: 'x' }]);
  assert.deepEqual(list[0].shapes.map((s) => s.key), TRUST_SHAPES.map((s) => s.key));
  assert.deepEqual(list[0].shapes.filter((s) => !s.on).map((s) => s.key), ['git-fetch']);
  assert.ok(list[0].shapes.every((s) => s.label && s.hint));
  assert.deepEqual(list[1].shapes, []);
  assert.equal(list[0].pending, undefined);
});

test('더하기·빼기: 저장하고, 화면에 알리고, 언제 반영되는지 말해 준다', async () => {
  const { service, events, store, saves } = make();
  const a = await service.add('alpha', 'ask', { ...RULE, name: '  배포  전 확인 ' });
  assert.equal(a.ok, true, a.message);
  assert.match(a.message, /꼭 묻기 규칙 「배포 전 확인」을 넣었어요\. .*바로 반영했어요/);
  assert.deepEqual(store.get('alpha'), { ask: [RULE], deny: [], off: [] });
  assert.equal(rulesEvents(events).length, 1);
  const ev = rulesEvents(events)[0];
  assert.deepEqual(ev.kind === 'rules' ? ev.items[0].ask : null, [RULE]);
  // 같은 이름은 같은 종류 안에서만 겹친다
  assert.equal((await service.add('alpha', 'ask', RULE)).ok, false);
  assert.equal((await service.add('alpha', 'deny', RULE)).ok, true);
  // 잘못된 규칙·미션·종류
  for (const bad of [{ name: '', tool: 'bash', pattern: 'x' }, { name: 'n', tool: 'shell', pattern: 'x' }, { name: 'n', tool: 'bash', pattern: '' }, null, 'x'])
    assert.equal((await service.add('alpha', 'ask', bad)).ok, false);
  assert.equal((await service.add('nope', 'ask', RULE)).ok, false);
  assert.equal((await service.add('alpha', 'allow' as never, RULE)).ok, false);
  assert.equal((await service.add('alpha', 'off' as never, RULE)).ok, false);
  // 모든 것을 막는 꼴은 막기로 받지 않는다(꼭 묻기로는 된다)
  for (const p of ['*', '**', '**/**', ' * * ']) assert.equal((await service.add('alpha', 'deny', { name: `모두${p}`, tool: 'bash', pattern: p })).ok, false, p);
  assert.equal((await service.add('alpha', 'ask', { name: '모두 묻기', tool: 'bash', pattern: '*' })).ok, true);
  const n = saves.length;
  // 빼기
  const r = await service.remove('alpha', 'deny', '배포 전 확인');
  assert.equal(r.ok, true);
  assert.match(r.message, /막기 규칙 「배포 전 확인」을 뺐어요/);
  assert.deepEqual(store.get('alpha')!.deny, []);
  assert.equal(store.get('alpha')!.ask.length, 2);
  assert.equal(saves.length, n + 1);
  assert.equal((await service.remove('alpha', 'deny', '배포 전 확인')).ok, false);
  assert.equal((await service.remove('nope', 'ask', '배포 전 확인')).ok, false);
  assert.equal((await service.remove('alpha', 'x' as never, '배포 전 확인')).ok, false);
  assert.equal(saves.length, n + 1, '거절한 일은 저장하지 않는다');
  assert.equal(rulesEvents(events).length, saves.length, '저장할 때마다 한 번씩 알린다');
  // 믿는 미션이 아니어도 규칙은 넣을 수 있다
  assert.equal((await service.add('beta', 'deny', RULE)).ok, true);
});

test('반영 안내: 과제가 도는 중이면 끝난 뒤, 반영할 수 없으면 다시 시작 뒤라고 알린다', async () => {
  const w = make('waiting');
  const a = await w.service.add('alpha', 'ask', RULE);
  assert.match(a.message, /진행 중인 과제는 그대로 가고, 끝나면/);
  assert.equal(w.service.list()[0].pending, '진행 중인 과제가 끝나면 반영돼요');
  w.service.applied('alpha'); // 본체가 반영됐다고 알리면 안내를 지운다
  assert.equal(w.service.list()[0].pending, undefined);
  assert.equal(rulesEvents(w.events).length, 2);
  w.service.applied('alpha');
  assert.equal(rulesEvents(w.events).length, 2, '지울 안내가 없으면 알리지 않는다');
  const n = make('no');
  assert.match((await n.service.add('alpha', 'ask', RULE)).message, /앱을 다시 시작하면 반영돼요/);
  assert.equal(n.service.list()[0].pending, '앱을 다시 시작하면 반영돼요');
  // 저장하지 못하면 그대로 알리고, 화면에도 알리지 않는다
  const f = make();
  f.state.fail = true;
  const bad = await f.service.add('alpha', 'ask', RULE);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /저장하지 못했어요/);
  assert.equal(rulesEvents(f.events).length, 0);
});

test('규칙은 종류마다 MAX_RULES 개까지', async () => {
  const { service, store } = make();
  for (let i = 0; i < MAX_RULES; i++) assert.equal((await service.add('alpha', 'ask', { name: `r${i}`, tool: 'bash', pattern: `p${i}` })).ok, true);
  const over = await service.add('alpha', 'ask', { name: 'over', tool: 'bash', pattern: 'x' });
  assert.equal(over.ok, false);
  assert.match(over.message, /30개까지/);
  assert.equal(store.get('alpha')!.ask.length, MAX_RULES);
  assert.equal(service.propose({ missionId: 'alpha', kind: 'ask', tool: 'bash', pattern: 'x', name: 'over' }, '').ok, false);
  assert.equal((await service.add('alpha', 'deny', { name: 'over', tool: 'bash', pattern: 'x' })).ok, true); // 다른 종류는 따로 센다
  // 한꺼번에 불러도 차례로 처리해 넘치지 않는다
  const b = make();
  const all = await Promise.all(Array.from({ length: MAX_RULES + 10 }, (_, i) => b.service.add('alpha', 'deny', { name: `d${i}`, tool: 'write', pattern: `f${i}.txt` })));
  assert.equal(all.filter((r) => r.ok).length, MAX_RULES);
  assert.equal(b.store.get('alpha')!.deny.length, MAX_RULES);
});

test('꼴 스위치: 믿는 미션에서만, 아는 열쇠만', async () => {
  const { service, store, saves } = make();
  const off = await service.setShape('alpha', 'git-fetch', false);
  assert.equal(off.ok, true);
  assert.match(off.message, /다시 묻게 했어요/);
  assert.deepEqual(store.get('alpha')!.off, ['git-fetch']);
  assert.equal(service.list()[0].shapes.find((s) => s.key === 'git-fetch')!.on, false);
  assert.equal((await service.setShape('alpha', 'git-fetch', false)).ok, true); // 이미 꺼져 있으면 그대로
  assert.equal(saves.length, 1);
  const on = await service.setShape('alpha', 'git-fetch', true);
  assert.equal(on.ok, true);
  assert.match(on.message, /다시 묻지 않게 했어요/);
  assert.deepEqual(store.get('alpha')!.off, []);
  for (const key of ['nope', '', 'toString', '*', 3 as never, null as never]) assert.equal((await service.setShape('alpha', key, false)).ok, false, String(key));
  assert.equal((await service.setShape('beta', 'git-fetch', false)).ok, false, '믿는 미션이 아니면 스위치가 없다');
  assert.equal((await service.setShape('nope', 'git-fetch', false)).ok, false);
  assert.equal((await service.setShape('alpha', 'git-fetch', 'yes' as never)).ok, false);
  assert.equal(saves.length, 2);
});

test('구성안: 카드만 만들고 아무것도 저장하지 않는다. 넣기를 눌러야 들어간다', async () => {
  const { service, events, store, saves } = make();
  const p = proposed(service.propose({ missionId: 'alpha', kind: 'ask', ...RULE }, '  배포는 늘\n확인하고 싶어서요 '));
  assert.equal(p.missionName, '알파');
  assert.equal(p.kind, 'ask');
  assert.deepEqual(p.rule, RULE);
  assert.equal(p.summary, '명령에 ‘npm publish’가 들면 꼭 물어요');
  assert.equal(p.why, '배포는 늘 확인하고 싶어서요');
  assert.equal(saves.length, 0, '구성안은 저장하지 않는다');
  assert.deepEqual(store.get('alpha'), { ask: [], deny: [], off: [] });
  assert.equal(events.filter((e) => e.kind === 'ruleProposal').length, 1);
  assert.equal(rulesEvents(events).length, 0);
  // 넣기
  const r = await service.install(p.token);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(store.get('alpha'), { ask: [RULE], deny: [], off: [] });
  assert.equal(rulesEvents(events).length, 1);
  assert.equal((await service.install(p.token)).ok, false, '한 번 넣은 구성안은 다시 쓸 수 없다');
  for (const t of ['nope', '', undefined as never, null as never, {} as never]) assert.equal((await service.install(t)).ok, false);
  // 막기·꼴 끄기 구성안
  const d = proposed(service.propose({ missionId: 'alpha', kind: 'deny', tool: 'write', pattern: '**/migrations/**', name: '이관 파일 보호' }, '이유'));
  assert.equal(d.summary, '경로가 ‘**/migrations/**’ 꼴인 파일은 쓰지 못하게 막아요');
  const s = proposed(service.propose({ missionId: 'alpha', kind: 'shapeOff', shapeKey: 'git-fetch' }, '이유'));
  assert.equal(s.shapeKey, 'git-fetch');
  assert.equal(s.summary, `‘${TRUST_SHAPES.find((x) => x.key === 'git-fetch')!.label}’을(를) 다시 물어요`);
  assert.equal(s.rule, undefined);
  assert.equal(saves.length, 1);
  assert.equal((await service.install(s.token)).ok, true);
  assert.equal((await service.install(d.token)).ok, true);
  assert.deepEqual(store.get('alpha'), { ask: [RULE], deny: [{ name: '이관 파일 보호', tool: 'write', pattern: '**/migrations/**' }], off: ['git-fetch'] });
  // 이름을 안 적으면 꼴로 이름을 삼는다
  assert.equal(proposed(service.propose({ missionId: 'beta', kind: 'ask', tool: 'connector', pattern: '*delete*' }, '')).rule!.name, '*delete*');
  // 넣는 사이에 같은 이름이 생겼으면 넣기에서 거절하고, 구성안은 남는다
  const q = proposed(service.propose({ missionId: 'beta', kind: 'ask', tool: 'bash', pattern: 'x', name: '겹침' }, ''));
  await service.add('beta', 'ask', { name: '겹침', tool: 'bash', pattern: 'y' });
  assert.equal((await service.install(q.token)).ok, false);
});

test('구성안은 조이는 세 가지뿐이다: 빼기·다시 켜기·풀기로 가는 길이 없다', async () => {
  const { service, store, saves } = make();
  store.set('alpha', { ask: [RULE], deny: [{ name: '막기', tool: 'bash', pattern: 'rm -rf' }], off: ['git-fetch', 'repo-write'] });
  const before = JSON.stringify(store.get('alpha'));
  for (const kind of ['remove', 'shapeOn', 'allow', 'on', 'off', 'delete', 'unask', 'undeny', '', undefined, null, 5, 'ASK', 'shapeoff', ['ask']]) {
    const r = service.propose({ missionId: 'alpha', kind, tool: 'bash', pattern: 'npm publish', name: '배포 전 확인', shapeKey: 'git-fetch', on: true, remove: true }, '풀어 주세요');
    assert.equal(r.ok, false, String(kind));
  }
  // 꼴 구성안은 끄기만: 이미 꺼진 꼴·모르는 꼴·믿는 미션이 아닌 곳은 거절
  assert.equal(service.propose({ missionId: 'alpha', kind: 'shapeOff', shapeKey: 'git-fetch', on: true }, '').ok, false);
  assert.equal(service.propose({ missionId: 'alpha', kind: 'shapeOff', shapeKey: 'nope' }, '').ok, false);
  assert.equal(service.propose({ missionId: 'beta', kind: 'shapeOff', shapeKey: 'git-fetch' }, '').ok, false);
  assert.equal(service.propose({ missionId: 'nope', kind: 'ask', ...RULE }, '').ok, false);
  for (const g of [undefined, null, 'x', 5, [], () => 1]) assert.equal(service.propose(g, '').ok, false);
  assert.equal(saves.length, 0);
  // 구성안을 여러 개 넣어도 규칙 수는 줄지 않고, 꺼 둔 꼴은 다시 켜지지 않는다
  const tokens = [
    proposed(service.propose({ missionId: 'alpha', kind: 'ask', tool: 'read', pattern: '*.pem', name: 'a', remove: ['배포 전 확인'], off: [] }, '')).token,
    proposed(service.propose({ missionId: 'alpha', kind: 'deny', tool: 'connector', pattern: '*delete*', name: 'b', ask: [], deny: [] }, '')).token,
    proposed(service.propose({ missionId: 'alpha', kind: 'shapeOff', shapeKey: 'db-read', on: true }, '')).token,
  ];
  for (const t of tokens) assert.equal((await service.install(t)).ok, true);
  const after = store.get('alpha')!;
  const was = JSON.parse(before) as MissionApprovalRules;
  for (const r of was.ask) assert.ok(after.ask.some((x) => JSON.stringify(x) === JSON.stringify(r)), '있던 꼭 묻기 규칙이 그대로');
  for (const r of was.deny) assert.ok(after.deny.some((x) => JSON.stringify(x) === JSON.stringify(r)), '있던 막기 규칙이 그대로');
  for (const k of was.off) assert.ok(after.off.includes(k), '꺼 둔 꼴이 그대로');
  assert.equal(after.ask.length, was.ask.length + 1);
  assert.equal(after.deny.length, was.deny.length + 1);
  assert.deepEqual(after.off, [...was.off, 'db-read']);
  // 저장할 때마다 앞의 값보다 줄어든 것이 없다
  let prev = was;
  for (const s of saves) {
    assert.ok(s.rules.ask.length >= prev.ask.length && s.rules.deny.length >= prev.deny.length && s.rules.off.length >= prev.off.length);
    prev = s.rules;
  }
});

test('구성안은 스무 개까지만 기억한다', async () => {
  const { service } = make();
  const first = proposed(service.propose({ missionId: 'alpha', kind: 'ask', tool: 'bash', pattern: 'p0', name: 'n0' }, ''));
  for (let i = 1; i <= 20; i++) proposed(service.propose({ missionId: 'alpha', kind: 'ask', tool: 'bash', pattern: `p${i}`, name: `n${i}` }, ''));
  assert.equal((await service.install(first.token)).ok, false);
});

test('라노 도구: 구성안 만들기와 글로 보기', async () => {
  const { service, events, saves } = make();
  const tools = ruleTools(service);
  assert.deepEqual(tools.map((t) => t.name), ['propose_rule', 'rules_show']);
  const desc = tools[0].description;
  assert.ok(desc.includes(shapeGuide()));
  for (const s of TRUST_SHAPES) assert.ok(desc.includes(`- ${s.key}: ${s.label}`), s.key);
  assert.match(desc, /\[넣기\]/);
  assert.match(desc, /조직 › 맞춤/);
  for (const t of ['bash', 'write', 'read', 'connector']) assert.ok(desc.includes(`- ${t}(`), t);
  const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('');
  const made = await tools[0].handler({ missionId: 'alpha', kind: 'ask', ...RULE, why: '배포는 확인하고 싶어서요' }, {});
  assert.equal(made.isError, undefined);
  assert.match(textOf(made), /아직 저장하지 않았고/);
  assert.match(textOf(made), /명령에 ‘npm publish’가 들면 꼭 물어요/);
  assert.equal(events.filter((e) => e.kind === 'ruleProposal').length, 1);
  assert.equal(saves.length, 0, '도구는 저장하지 않는다');
  const refused = await tools[0].handler({ missionId: 'alpha', kind: 'shapeOff', shapeKey: 'nope', why: '' }, {});
  assert.equal(refused.isError, true);
  const none = textOf(await tools[1].handler({}, {}));
  assert.match(none, /■ 알파 \(alpha\) · 믿는 미션\n {2}맞춤 규칙 없음\n {2}묻지 않는 꼴은 모두 켜져 있어요/);
  await service.add('alpha', 'deny', { name: '막기', tool: 'write', pattern: '*.lock' });
  await service.setShape('alpha', 'git-fetch', false);
  const shown = textOf(await tools[1].handler({}, {}));
  assert.match(shown, /막기 「막기」: 파일 쓰기·고치기 · \*\.lock/);
  assert.match(shown, /다시 묻게 끈 꼴: .*\(git-fetch\)/);
  assert.match(shown, /■ 베타 \(beta\)\n {2}맞춤 규칙 없음$/);
});

// ---- 실제 설정 파일(rano.json)로: 조직 관리와 설정 읽기 ----
function realRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'rano-rules-org-'));
  mkdirSync(path.join(root, 'config'), { recursive: true });
  mkdirSync(path.join(root, 'repo'), { recursive: true });
  const raw = {
    blocked: ['**/.env'],
    extraTop: { keep: true },
    missions: [
      { id: 'alpha', name: '알파', home: 'missions/alpha', targets: [path.join(root, 'repo')], stagePolicy: 'approval', trustRepo: true, roles: ['w'], extra: { keep: 1 } },
      {
        id: 'beta',
        name: '베타',
        home: 'missions/beta',
        targets: [path.join(root, 'repo')],
        stagePolicy: 'approval',
        approvalRules: { ask: [{ name: 'a', tool: 'bash', pattern: 'x' }, { name: '', tool: 'bash', pattern: 'y' }, 7], deny: 'nope', off: ['git-fetch', 'nope'], allow: [{ name: 'z', tool: 'bash', pattern: '*' }] },
      },
    ],
  };
  const file = path.join(root, 'config', 'rano.json');
  writeFileSync(file, JSON.stringify(raw, null, 2));
  return { root, file, read: () => JSON.parse(readFileSync(file, 'utf-8')) };
}

test('설정 읽기: 미션마다 승인 규칙을 다듬어 늘 채워 둔다', () => {
  const { root } = realRoot();
  const config = loadConfig(root);
  assert.deepEqual(config.missions[0].approvalRules, { ask: [], deny: [], off: [] });
  assert.deepEqual(config.missions[1].approvalRules, { ask: [{ name: 'a', tool: 'bash', pattern: 'x' }], deny: [], off: ['git-fetch'] });
});

test('조직 관리: 그 미션의 승인 규칙만 바꿔 저장하고, 켜 둔 앱에 반영해 본다', async () => {
  const { root, read } = realRoot();
  const config = loadConfig(root);
  const applied: string[] = [];
  let how: 'applied' | 'waiting' | 'no' = 'applied';
  const org = createOrgAdmin({ config, memory: {} as never, activeMissionIds: ['alpha', 'beta'], hotApply: (id) => (applied.push(id), how) });
  assert.deepEqual(org.getApprovalRules('alpha'), { ask: [], deny: [], off: [] });
  assert.deepEqual(org.getApprovalRules('beta'), { ask: [{ name: 'a', tool: 'bash', pattern: 'x' }], deny: [], off: ['git-fetch'] });
  assert.equal(org.getApprovalRules('nope'), null);
  const before = read();
  const next = { ask: [{ name: '배포', tool: 'bash', pattern: 'npm publish' }], deny: [{ name: '', tool: 'bash', pattern: 'x' }], off: ['repo-write', 'nope'], allow: ['x'] } as unknown as MissionApprovalRules;
  const r = await org.setApprovalRules('alpha', next);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.needsRestart, false);
  assert.match(r.message, /「알파」의 승인 규칙을 고쳤고 바로 반영했어요/);
  assert.deepEqual(applied, ['alpha']);
  const after = read();
  // 다듬은 값만 저장된다
  assert.deepEqual(after.missions[0].approvalRules, { ask: [{ name: '배포', tool: 'bash', pattern: 'npm publish' }], deny: [], off: ['repo-write'] });
  // 그 미션의 다른 설정, 다른 미션, 맨 위 설정은 그대로
  const strip = (m: Record<string, unknown>) => ({ ...m, approvalRules: undefined });
  assert.deepEqual(strip(after.missions[0]), strip(before.missions[0]));
  assert.deepEqual(after.missions[1], before.missions[1]);
  assert.deepEqual({ ...after, missions: null }, { ...before, missions: null });
  // 과제가 도는 중·반영 못 함
  how = 'waiting';
  const w = await org.setApprovalRules('alpha', { ask: [], deny: [], off: [] });
  assert.match(w.message, /지금 진행 중인 과제는 그대로 가고, 끝나면 앱을 다시 켜지 않아도 반영돼요/);
  how = 'no';
  const n = await org.setApprovalRules('beta', { ask: [], deny: [], off: [] });
  assert.equal(n.needsRestart, true);
  assert.match(n.message, /앱을 다시 시작하면 반영돼요/);
  // 바뀐 것이 없으면 저장하지 않는다
  const count = applied.length;
  assert.equal((await org.setApprovalRules('beta', { ask: [], deny: [], off: [] })).message, '바뀐 내용이 없어요');
  assert.equal(applied.length, count);
  assert.equal((await org.setApprovalRules('nope', { ask: [], deny: [], off: [] })).ok, false);
  // 다시 읽은 설정에도 그대로 들어온다
  assert.deepEqual(loadConfig(root).missions.map((m) => m.approvalRules), [{ ask: [], deny: [], off: [] }, { ask: [], deny: [], off: [] }]);

  // 보관함과 이어 쓰기: 구성안 → 넣기 → 파일에 저장
  how = 'applied';
  const events: RanoUiEvent[] = [];
  const service = new RuleService({ org, missions: () => org.missions().map((m) => ({ id: m.id, name: m.name, trusted: m.writeMode === 'trusted' })), emit: (e) => events.push(e) });
  const p = service.propose({ missionId: 'alpha', kind: 'deny', tool: 'write', pattern: '**/migrations/**', name: '이관 파일 보호' }, '');
  assert.equal(p.ok, true);
  assert.deepEqual(read().missions[0].approvalRules, { ask: [], deny: [], off: [] });
  assert.equal((await service.install(p.ok ? p.proposal.token : '')).ok, true);
  assert.deepEqual(read().missions[0].approvalRules.deny, [{ name: '이관 파일 보호', tool: 'write', pattern: '**/migrations/**' }]);
  assert.equal((await service.setShape('alpha', 'git-fetch', false)).ok, true);
  assert.equal((await service.setShape('beta', 'git-fetch', false)).ok, false);
  assert.deepEqual(read().missions[0].approvalRules.off, ['git-fetch']);
});
