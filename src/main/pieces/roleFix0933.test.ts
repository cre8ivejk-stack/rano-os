// 0.9.33 시험: 요령 고침안 (2026-12-21 사용자 결정)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MissionConfig, RanoConfig, RanoUiEvent } from '../../shared/types.js';
import { ROLE_FIX_LOG, RoleFixService, splitRoleText } from './roleFixService.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-rolefix-')));
const RANO = path.join(ROOT, 'rano');
const POOL = path.join(RANO, 'pool', 'work');
const COMPANY = path.join(ROOT, 'company-roles'); // 라노 데이터 폴더 밖(회사 공용 역할)
const HOME_A = path.join(RANO, 'missions', 'a');
const HOME_B = path.join(RANO, 'missions', 'b');
for (const d of [POOL, COMPANY, HOME_A, HOME_B, path.join(RANO, 'runs')]) mkdirSync(d, { recursive: true });
const ROLE = '---\nname: watcher\ndescription: 메일 살피기\ntools: Read, Bash\nmodel: opus\n---\n# 살피기\n- 새 메일을 읽는다.\n- 표로 보고한다.\n';
const TEAM = '# 팀 편성\n\n## 현재 편성\n- 리더 혼자\n';
const reset = () => {
  writeFileSync(path.join(POOL, 'watcher.md'), ROLE);
  writeFileSync(path.join(COMPANY, 'writer.md'), '---\nname: writer\n---\n회사 글쓰기 역할\n');
  writeFileSync(path.join(HOME_A, 'team.md'), TEAM);
};
const mk = (id: string, home: string, roles: string[]): MissionConfig => ({
  id, name: id === 'a' ? '메일' : '다른 미션', zone: 'work', home, targets: [path.join(ROOT, 'repo')], readonlyRefs: [], rulesFiles: [],
  rolesDir: path.join(home, 'roles'), roleDirs: [path.join(home, 'roles'), POOL, COMPANY], roles, reviewerRoles: [], stagePolicy: 'approval', directWriteDirs: [],
});
const config = {
  rootDir: RANO, authMethod: 'max', models: { rano: 'x', repoLeader: 'x', member: 'x' }, blocked: [], memoryDir: path.join(RANO, 'memory'), memoryFiles: [],
  autoCommit: false, runsDir: path.join(RANO, 'runs'), missions: [mk('a', HOME_A, ['watcher', 'writer']), mk('b', HOME_B, ['watcher'])], raw: {},
} as unknown as RanoConfig;

function svc() {
  const events: RanoUiEvent[] = [];
  return { s: new RoleFixService({ config: () => config, emit: (e) => events.push(e), now: () => new Date(2026, 11, 21, 10, 0) }), events };
}
const NEW_BODY = '# 살피기\n- 새 메일을 한 통씩 한 번만 읽는다.\n- 표로 보고한다.\n';
const base = { missionId: 'a', target: 'watcher', newText: NEW_BODY, why: '메일을 두 번 읽지 않게 해요', evidence: '12/17 과제에서 같은 순서표를 두 번 돌렸어요', from: 'rano' as const };

test('역할 글은 본문만 바뀌고 맨 위 설정 줄은 그대로다', async () => {
  reset();
  const { s, events } = svc();
  const r = s.propose(base);
  assert.equal(r.ok, true);
  const p = (r as { proposal: { token: string; after: string; before: string; sharedWith: string[]; targetLabel: string } }).proposal;
  assert.equal(splitRoleText(p.after).front, splitRoleText(ROLE).front);
  assert.equal(splitRoleText(p.after).body, NEW_BODY);
  assert.deepEqual(p.sharedWith, ['다른 미션']); // 같은 역할 글을 쓰는 미션을 알려 준다
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'roleFixProposal');
  assert.equal(readFileSync(path.join(POOL, 'watcher.md'), 'utf-8'), ROLE); // 반영 전에는 그대로
  const a = await s.apply(p.token);
  assert.equal(a.ok, true);
  const now = readFileSync(path.join(POOL, 'watcher.md'), 'utf-8');
  assert.match(now, /^---\nname: watcher\ndescription: 메일 살피기\ntools: Read, Bash\nmodel: opus\n---\n# 살피기\n- 새 메일을 한 통씩 한 번만 읽는다\./);
  assert.match(readFileSync(path.join(HOME_A, 'memory', ROLE_FIX_LOG), 'utf-8'), /2026-12-21 반영 · 역할 글: watcher · 메일을 두 번 읽지 않게 해요/);
  assert.equal((await s.apply(p.token)).ok, false); // 한 번만
});

test('설정 줄을 바꾸려는 글·회사 공용 역할·모르는 역할·같은 글·비밀 값·영어 글은 받지 않는다', () => {
  reset();
  const { s } = svc();
  assert.equal(s.propose({ ...base, newText: '---\nname: watcher\ntools: Bash, Write\n---\n본문' }).ok, false);
  const company = s.propose({ ...base, target: 'writer' });
  assert.equal(company.ok, false);
  assert.match((company as { message: string }).message, /회사 공용 역할/);
  assert.equal(s.propose({ ...base, target: '../x' }).ok, false);
  assert.equal(s.propose({ ...base, target: 'nobody' }).ok, false);
  assert.equal(s.propose({ ...base, missionId: 'zzz' }).ok, false);
  assert.equal(s.propose({ ...base, newText: splitRoleText(ROLE).body }).ok, false);
  assert.equal(s.propose({ ...base, newText: `${NEW_BODY}\n- token: abcd1234efgh5678` }).ok, false);
  assert.equal(s.propose({ ...base, newText: '' }).ok, false);
  assert.equal(s.propose({ ...base, why: '' }).ok, false);
  assert.equal(s.propose({ ...base, evidence: '' }).ok, false);
  assert.equal(s.propose({ ...base, why: 'This change makes the watcher read every single mail only once per run.' }).ok, false);
  assert.equal(s.propose({ ...base, newText: 'x'.repeat(20001) }).ok, false);
  assert.equal(readFileSync(path.join(POOL, 'watcher.md'), 'utf-8'), ROLE);
});

test('팀 표 고침안, 그 사이 글이 바뀌면 반영하지 않는다', async () => {
  reset();
  const { s } = svc();
  const r = s.propose({ ...base, target: 'team', newText: `${TEAM}- 새 메일 살피기는 팀 구성안 없이 리더 혼자 한다.\n` });
  assert.equal(r.ok, true);
  const token = (r as { proposal: { token: string } }).proposal.token;
  writeFileSync(path.join(HOME_A, 'team.md'), `${TEAM}- 다른 사람이 고침\n`);
  const a = await s.apply(token);
  assert.equal(a.ok, false);
  assert.match(a.message, /바뀌었어요/);
  assert.doesNotMatch(readFileSync(path.join(HOME_A, 'team.md'), 'utf-8'), /리더 혼자 한다/);
});

test('버린 고침안은 기록하고 같은 안을 다시 받지 않는다', async () => {
  reset();
  const { s } = svc();
  const r = s.propose(base) as { ok: true; proposal: { token: string } };
  assert.equal((await s.dismiss(r.proposal.token)).ok, true);
  assert.equal(readFileSync(path.join(POOL, 'watcher.md'), 'utf-8'), ROLE);
  assert.match(readFileSync(path.join(HOME_A, 'memory', ROLE_FIX_LOG), 'utf-8'), /버림 · 역할 글: watcher/);
  const again = svc().s.propose(base); // 앱을 다시 켠 뒤에도
  assert.equal(again.ok, false);
  assert.match((again as { message: string }).message, /전에 버린/);
  assert.equal(svc().s.propose({ ...base, newText: `${NEW_BODY}- 다른 안\n` }).ok, true); // 다른 안은 된다
  assert.ok(existsSync(path.join(RANO, 'runs', 'role-fixes.json')));
});

test('리더는 한 과제에 한 장까지', () => {
  reset();
  const { s } = svc();
  assert.equal(s.propose({ ...base, newText: `${NEW_BODY}- 가\n`, from: 'leader', taskId: 't1' }).ok, true);
  const second = s.propose({ ...base, newText: `${NEW_BODY}- 나\n`, from: 'leader', taskId: 't1' });
  assert.equal(second.ok, false);
  assert.match((second as { message: string }).message, /한 과제에 한 장/);
  assert.equal(s.propose({ ...base, newText: `${NEW_BODY}- 다\n`, from: 'leader', taskId: 't2' }).ok, true);
});

test('지금 글 읽기: 역할은 본문만 돌려준다', () => {
  reset();
  const { s } = svc();
  const r = s.show('a', 'watcher');
  assert.equal(r.ok, true);
  assert.match(r.message, /새 메일을 읽는다/);
  assert.doesNotMatch(r.message, /tools: Read, Bash/);
  assert.equal(s.show('a', 'team').ok, true);
  assert.equal(s.show('a', 'writer').ok, false);
});
