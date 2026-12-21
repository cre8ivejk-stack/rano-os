// 시험: 스킬 저장 제안 카드 (2026-12-21 사용자 결정: 리더가 판단·한 과제에 한 장, 미리 보기와 [저장]·[버리기], 스킬 보관함에 "직접 만듦"으로)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MissionConfig, RanoConfig, RanoUiEvent } from '../../shared/types.js';
import { initSkills, listSkills, skillCatalog } from '../skills/skills.js';
import { MADE_MARK, SKILL_SAVE_LOG, SkillSaveService, skillMarkdown } from './skillSaveService.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-skillsave-')));
const RANO = path.join(ROOT, 'rano');
const HOME = path.join(RANO, 'missions', 'a');
const DEFAULTS = path.join(ROOT, 'defaults');
const SKILLS = path.join(RANO, 'skills');
for (const d of [HOME, path.join(RANO, 'runs'), path.join(DEFAULTS, 'skills', 'builtin-one')]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(DEFAULTS, 'skills', 'builtin-one', 'SKILL.md'), '---\nname: builtin-one\ndescription: 기본 스킬\n---\n본문\n');

const mission: MissionConfig = {
  id: 'a', name: '보고', zone: 'work', home: HOME, targets: [path.join(ROOT, 'repo')], readonlyRefs: [], rulesFiles: [],
  rolesDir: path.join(HOME, 'roles'), roleDirs: [path.join(HOME, 'roles')], roles: [], reviewerRoles: [], stagePolicy: 'approval', directWriteDirs: [],
} as unknown as MissionConfig;
const config = {
  rootDir: RANO, authMethod: 'max', models: { rano: 'x', repoLeader: 'x', member: 'x' }, blocked: [], memoryDir: path.join(RANO, 'memory'), memoryFiles: [],
  autoCommit: false, runsDir: path.join(RANO, 'runs'), missions: [mission], raw: {},
} as unknown as RanoConfig;
initSkills(config, DEFAULTS);

function svc() {
  const events: RanoUiEvent[] = [];
  return { s: new SkillSaveService({ config: () => config, emit: (e) => events.push(e), now: () => new Date(2026, 11, 21, 10, 0) }), events };
}
const BODY = '# 주간 보고 쓰는 법\n1. 진행업무에서 이번 주 줄만 고른다.\n2. 끝난 일·하는 일·막힌 일로 나눈다.\n';
const base = { missionId: 'a', taskId: 't1', name: 'weekly-status-report', description: '한 주 일을 모아 정해진 틀로 주간 보고를 쓴다', body: BODY, why: '같은 순서를 다시 찾지 않게 해요', evidence: '12/14, 12/21 주간 보고 과제가 수정 요청 없이 끝났어요' };
const clear = () => rmSync(path.join(SKILLS, base.name), { recursive: true, force: true });

test('카드를 내도 저장 전에는 스킬이 생기지 않고, [저장]을 누르면 직접 만듦 스킬로 들어가 목록에 뜬다', async () => {
  clear();
  const { s, events } = svc();
  const r = s.propose(base);
  assert.equal(r.ok, true);
  const p = (r as { proposal: { token: string; skillMd: string } }).proposal;
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'skillSaveProposal');
  assert.equal(p.skillMd, skillMarkdown(base.name, base.description, BODY));
  assert.match(p.skillMd, /^---\nname: weekly-status-report\ndescription: 한 주 일을 모아/);
  assert.equal(existsSync(path.join(SKILLS, base.name)), false); // 저장 전에는 없음

  const a = await s.save(p.token);
  assert.equal(a.ok, true);
  assert.equal(readFileSync(path.join(SKILLS, base.name, 'SKILL.md'), 'utf-8'), p.skillMd);
  assert.equal(existsSync(path.join(SKILLS, base.name, MADE_MARK)), true);
  const info = listSkills().find((x) => x.name === base.name);
  assert.equal(info?.made, true);
  assert.equal(info?.builtin, false);
  assert.equal(info?.hasScripts, false);
  assert.match(skillCatalog([], true), /weekly-status-report: 한 주 일을 모아/); // 리더 스킬 목록에 뜬다
  assert.equal(listSkills().find((x) => x.name === 'builtin-one')?.made, undefined);
  assert.match(readFileSync(path.join(HOME, 'memory', SKILL_SAVE_LOG), 'utf-8'), /2026-12-21 저장 · weekly-status-report · 같은 순서를/);
  assert.equal((await s.save(p.token)).ok, false); // 한 번만
  assert.equal(readdirSync(SKILLS).some((n) => n.startsWith('.saving-')), false); // 임시 폴더가 남지 않음
});

test('이미 있는 스킬(기본 스킬 포함)은 덮어쓰지 않는다', async () => {
  clear();
  const { s } = svc();
  assert.equal(s.propose({ ...base, name: 'builtin-one' }).ok, false);
  const r = s.propose(base);
  assert.equal(r.ok, true);
  mkdirSync(path.join(SKILLS, base.name), { recursive: true });
  writeFileSync(path.join(SKILLS, base.name, 'SKILL.md'), '사용자가 만든 글');
  const a = await s.save((r as { proposal: { token: string } }).proposal.token);
  assert.equal(a.ok, false);
  assert.equal(readFileSync(path.join(SKILLS, base.name, 'SKILL.md'), 'utf-8'), '사용자가 만든 글');
  assert.equal(s.propose({ ...base, taskId: 't9' }).ok, false); // 이제 같은 이름이 있으니 다시 못 냄
});

test('한 과제에 한 장, 같은 이름 카드가 이미 있으면 받지 않는다', () => {
  clear();
  const { s } = svc();
  assert.equal(s.propose(base).ok, true);
  assert.equal(s.propose({ ...base, name: 'other-skill' }).ok, false); // 같은 과제
  assert.equal(s.propose({ ...base, taskId: 't2' }).ok, false); // 같은 이름이 대화에 있음
  assert.equal(s.propose({ ...base, taskId: 't2', name: 'other-skill' }).ok, true);
});

test('잘못된 이름·빈 칸·설정 줄·비밀 값·영어 글·너무 긴 글은 받지 않는다', () => {
  clear();
  const { s } = svc();
  for (const bad of ['../x', 'A', '한글이름', 'has space', '']) assert.equal(s.propose({ ...base, taskId: bad || 'e', name: bad }).ok, false, bad);
  assert.equal(s.propose({ ...base, taskId: 'b1', body: '  ' }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b2', body: '---\nname: x\n---\n본문' }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b3', body: `${BODY}\n토큰: abcdefgh12345678` }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b4', why: '' }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b5', evidence: '' }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b6', description: '' }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b7', why: 'This makes weekly reports faster for everyone involved' }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b8', body: 'ㄱ'.repeat(20001) }).ok, false);
  assert.equal(s.propose({ ...base, taskId: 'b9', missionId: 'zzz' }).ok, false);
});

test('설명의 줄바꿈·따옴표는 설정 줄을 깨지 않게 한 줄로 바뀐다', () => {
  const md = skillMarkdown('a-b', '첫 줄\n"둘째" 줄', '본문');
  assert.equal(md.split('\n')[2], 'description: 첫 줄 둘째 줄');
  assert.match(md, /^---\nname: a-b\ndescription: [^\n]+\n---\n본문\n$/);
});

test('[버리기] 하면 저장하지 않고, 같은 안은 다시 올라오지 않는다', async () => {
  clear();
  const { s } = svc();
  const r = s.propose(base);
  const token = (r as { proposal: { token: string } }).proposal.token;
  assert.equal((await s.dismiss(token)).ok, true);
  assert.equal(existsSync(path.join(SKILLS, base.name)), false);
  assert.equal((await s.save(token)).ok, false);
  const again = svc().s.propose({ ...base, taskId: 't3' }); // 앱을 다시 켜도
  assert.equal(again.ok, false);
  assert.match((again as { message: string }).message, /버린/);
  assert.match(readFileSync(path.join(HOME, 'memory', SKILL_SAVE_LOG), 'utf-8'), /버림 · weekly-status-report/);
  assert.equal(svc().s.propose({ ...base, taskId: 't4', body: `${BODY}3. 표로 정리한다.\n` }).ok, true); // 내용이 달라지면 낼 수 있다
});
