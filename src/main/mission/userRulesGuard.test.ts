// 맞춤 조각 ③ 승인 규칙 문지기 시험 (0.9.24)
// 약속: 맞춤 규칙은 조이기만 한다. 규칙이 있을 때와 없을 때를 견주면 막힘은 그대로, 묻기는 허용이 되지 않고, 허용만 묻기·막힘으로 바뀔 수 있다.
// 실제 명령은 실행하지 않고 판단만 본다. 실행: npm test
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { LEADER_MCP_NAME, type ApprovalDecision, type ApprovalRequest, type MissionApprovalRules, type MissionConfig, type PermissionLogEntry, type RanoConfig, type UserRule } from '../../shared/types.js';
import { ApprovalQueue, grantKeyFor, NO_REMEMBER_KEY } from '../approvals/approvalQueue.js';
import { LeaderGuard } from './leaderPermissions.js';
import { missionTmpDir } from './missionTmp.js';
import { TRUST_SHAPES } from './userRules.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-rules-')));
const TARGET = path.join(ROOT, 'repo');
const OUTSIDE = path.join(ROOT, 'outside');
const HOME = path.join(ROOT, 'home');
const RANO = path.join(ROOT, 'rano');
for (const d of [path.join(TARGET, 'src'), path.join(TARGET, 'scripts'), path.join(TARGET, 'db', 'migrations'), path.join(TARGET, '.venv', 'bin'), path.join(TARGET, '.git'), OUTSIDE, path.join(HOME, 'memory'), path.join(RANO, 'tools', 'python', 'bin')])
  mkdirSync(d, { recursive: true });
writeFileSync(path.join(TARGET, 'src', 'a.ts'), 'export const a = 1;\n');
writeFileSync(path.join(TARGET, 'scripts', 'tool.py'), 'print(1)\n');
writeFileSync(path.join(TARGET, 'db', 'migrations', '001.sql'), 'select 1;\n');
writeFileSync(path.join(TARGET, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://example.com/a.git\n');
writeFileSync(path.join(OUTSIDE, 'python3'), '');
symlinkSync(path.join(OUTSIDE, 'python3'), path.join(TARGET, '.venv', 'bin', 'python')); // 가상 환경 파이썬은 폴더 밖 파이썬을 가리키는 바로가기
symlinkSync(path.join(TARGET, 'db', 'migrations'), path.join(TARGET, 'mig-link')); // 다른 이름으로 같은 폴더를 가리키는 바로가기
writeFileSync(path.join(HOME, 'memory', 'notes.md'), '첫 줄\n');
writeFileSync(path.join(RANO, 'tools', 'python', 'bin', 'python3'), '');

const plain: MissionConfig = {
  id: 'm1',
  name: '시험',
  zone: 'personal',
  home: HOME,
  targets: [TARGET],
  readonlyRefs: [],
  rulesFiles: [],
  rolesDir: path.join(HOME, 'roles'),
  roleDirs: [],
  roles: ['w'],
  reviewerRoles: [],
  stagePolicy: 'approval',
  directWriteDirs: [],
  connectors: ['pg'],
};
const trusted: MissionConfig = { ...plain, trustRepo: true, screenShots: true, dbRead: { tool: 'mcp__pg__run_app_command', apps: ['db-app'] } };
const config = {
  rootDir: RANO,
  authMethod: 'max',
  models: { rano: 'x', repoLeader: 'x', member: 'x' },
  blocked: ['**/.env'],
  memoryDir: path.join(RANO, 'memory'),
  memoryFiles: [],
  autoCommit: false,
  runsDir: path.join(RANO, 'runs'),
  missions: [trusted],
  connectors: { pg: { name: 'pg', label: '운영도구' } },
  raw: {},
} as unknown as RanoConfig;
const TMP = missionTmpDir(config, 'm1');
mkdirSync(TMP, { recursive: true });
writeFileSync(path.join(TMP, 'a.txt'), 'x');

// 승인함: 카드가 뜰 때마다 asked 에 담고, next 결정으로 바로 처리한다
const asked: ApprovalRequest[] = [];
let next: ApprovalDecision = { decision: 'approve' };
const seen = new Set<string>();
let queue!: ApprovalQueue;
queue = new ApprovalQueue({
  config,
  emit: () => {},
  onChange: () => {
    for (const r of queue.list()) {
      if (r.status !== 'pending' || seen.has(r.id)) continue;
      seen.add(r.id);
      asked.push(r);
      const d = next;
      setImmediate(() => queue.decide(r.id, d));
    }
  },
});
const logs: PermissionLogEntry[] = [];

type Verdict = 'allow' | 'ask' | 'deny';
const RANK: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };
let taskSeq = 0;
/** 미션 설정을 복사해 규칙을 붙이고 문지기를 만든다. rules 가 undefined 면 approvalRules 칸 자체가 없다 */
function mk(base: MissionConfig, rules?: unknown): { g: LeaderGuard; mission: MissionConfig; taskId: string } {
  const mission: MissionConfig = { ...base, ...(rules === undefined ? {} : { approvalRules: rules as MissionApprovalRules }) };
  const g = new LeaderGuard({ config, mission, log: (l) => logs.push(l), approvals: queue });
  const taskId = `t${++taskSeq}`;
  g.setTask({ id: taskId, title: '시험 과제' });
  g.markTeamApproved(taskId);
  g.agents.set('member-1', 'w');
  return { g, mission, taskId };
}
const OPTS = (agentID?: string) => ({ signal: new AbortController().signal, suggestions: [], toolUseID: 'x', ...(agentID ? { agentID } : {}) }) as never;

interface HookOut {
  permissionDecision: Verdict;
  permissionDecisionReason?: string;
  updatedInput?: Record<string, unknown>;
}
/** 훅(PreToolUse)의 판단: 승인함을 기다리지 않고 allow·ask·deny 를 그대로 본다 */
async function hook(g: LeaderGuard, tool: string, input: Record<string, unknown>, agentID?: string, cwd = TARGET): Promise<HookOut> {
  const h = g.hooks().PreToolUse![0].hooks[0];
  const out = (await h(
    { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd, session_id: 's', transcript_path: '', ...(agentID ? { agent_id: agentID, agent_type: 'w' } : {}) } as never,
    undefined,
    { signal: new AbortController().signal },
  )) as { hookSpecificOutput: HookOut };
  return out.hookSpecificOutput;
}
/** canUseTool 로 끝까지: 카드가 뜨면 next 결정으로 처리된다 */
async function run(g: LeaderGuard, tool: string, input: Record<string, unknown>, agentID?: string) {
  return (await (g.canUseTool as CanUseTool)(tool, input, OPTS(agentID)))!;
}

interface Call {
  name: string;
  tool: string;
  input: Record<string, unknown>;
  prep?: (g: LeaderGuard) => Promise<void>; // 판단 앞에 해 둘 일(사이트 승인 등)
  shape?: string; // 믿는 미션이 묻지 않는 꼴의 열쇠
  expect?: Verdict; // 믿는 미션, 규칙 없음일 때의 판단(지금까지의 판단을 못 박아 둔다)
}
const sh = (command: string) => ({ command });
const RO_PSQL = `PGOPTIONS='-c default_transaction_read_only=on' psql -X -At -c "select 1"`;
const approveSite = async (g: LeaderGuard) => {
  next = { decision: 'approve' };
  await run(g, 'Bash', sh('curl -s https://docs.example.com/a'));
};

const CALLS: Call[] = [
  // ---- 명령 ----
  { name: '읽기 명령 ls', tool: 'Bash', input: sh('ls src'), expect: 'allow' },
  { name: '읽기 명령 cat', tool: 'Bash', input: sh('cat src/a.ts | head -5'), expect: 'allow' },
  { name: '읽기 git', tool: 'Bash', input: sh('git status -sb'), expect: 'allow' },
  { name: '시험 명령', tool: 'Bash', input: sh('npm test'), expect: 'allow' },
  { name: '커밋', tool: 'Bash', input: sh('git commit -m x'), expect: 'ask' },
  { name: '올리기', tool: 'Bash', input: sh('git push origin main'), expect: 'ask' },
  { name: '지우기', tool: 'Bash', input: sh('rm -rf src'), expect: 'ask' },
  { name: '글 속 코드', tool: 'Bash', input: sh('python3 -c "print(1)"'), expect: 'ask' },
  { name: '밖에 쓰는 명령', tool: 'Bash', input: sh(`echo hi > ${OUTSIDE}/x.txt`), expect: 'ask' },
  { name: '밖 사이트', tool: 'Bash', input: sh('curl -s https://other.example.com/x'), expect: 'ask' },
  { name: '차단 파일 읽는 명령', tool: 'Bash', input: sh('cat .env'), expect: 'deny' },
  { name: '임시 폴더에 결과 담기', tool: 'Bash', input: sh(`ls src > ${TMP}/out.txt`), expect: 'allow' },
  // ---- 파일 ----
  { name: '밖 파일 쓰기', tool: 'Write', input: { file_path: path.join(OUTSIDE, 'n.md'), content: 'x' }, expect: 'ask' },
  { name: '차단 파일 쓰기', tool: 'Write', input: { file_path: path.join(TARGET, '.env'), content: 'x' }, expect: 'deny' },
  { name: '.git 안 쓰기', tool: 'Write', input: { file_path: path.join(TARGET, '.git', 'hooks', 'pre-commit'), content: 'x' }, expect: 'ask' },
  { name: '임시 폴더 쓰기', tool: 'Write', input: { file_path: path.join(TMP, 'q.sql'), content: 'select 1' }, expect: 'allow' },
  { name: '기억 고치기', tool: 'Edit', input: { file_path: path.join(HOME, 'memory', 'notes.md'), old_string: '첫 줄', new_string: '바꿈' }, expect: 'ask' },
  { name: '파일 읽기', tool: 'Read', input: { file_path: path.join(TARGET, 'src', 'a.ts') }, expect: 'allow' },
  { name: '차단 파일 읽기', tool: 'Read', input: { file_path: path.join(TARGET, '.env') }, expect: 'deny' },
  { name: '밖 파일 읽기', tool: 'Read', input: { file_path: path.join(OUTSIDE, 'python3') }, expect: 'deny' },
  { name: '찾기 Grep', tool: 'Grep', input: { pattern: 'a', path: TARGET }, expect: 'allow' },
  { name: '찾기 Glob', tool: 'Glob', input: { pattern: '**/*.ts', path: TARGET }, expect: 'allow' },
  { name: '비밀을 겨눈 찾기', tool: 'Glob', input: { pattern: '**/.env*', path: TARGET }, expect: 'deny' },
  // ---- 외부 연결 ----
  { name: '연결 읽기', tool: 'mcp__pg__get_page', input: { id: '1' }, expect: 'allow' },
  { name: '연결 쓰기', tool: 'mcp__pg__create_page', input: { title: 'x' }, expect: 'ask' },
  { name: '켜지 않은 연결', tool: 'mcp__nope__get_page', input: {}, expect: 'deny' },
  { name: 'DB 바꾸는 조회', tool: 'mcp__pg__run_app_command', input: { app_name: 'db-app', command: 'psql -c "delete from t"' }, expect: 'ask' },
  // ---- 문지기에 필요한 도구 ----
  { name: '팀원 부르기', tool: 'Agent', input: { subagent_type: 'w', prompt: 'p', description: 'd' }, expect: 'allow' },
  { name: '리더 승인 요청 도구', tool: `mcp__${LEADER_MCP_NAME}__request_approval`, input: { kind: 'decision', title: 't' }, expect: 'allow' },
  { name: '모르는 도구', tool: 'WebFetch', input: { url: 'https://example.com' }, expect: 'deny' },
  // ---- 믿는 미션이 묻지 않는 꼴 (TRUST_SHAPES 마다 하나 이상) ----
  { name: '작업 폴더 파일 고치기', shape: 'repo-write', tool: 'Write', input: { file_path: path.join(TARGET, 'src', 'b.ts'), content: 'x' }, expect: 'allow' },
  { name: '작업 폴더 파일 Edit', shape: 'repo-write', tool: 'Edit', input: { file_path: path.join(TARGET, 'src', 'a.ts'), old_string: 'a = 1', new_string: 'a = 2' }, expect: 'allow' },
  { name: '명령으로 작업 폴더 쓰기', shape: 'repo-write', tool: 'Bash', input: sh('echo hi > src/c.ts'), expect: 'allow' },
  { name: '기억에 덧붙이기', shape: 'memory-append', tool: 'Write', input: { file_path: path.join(HOME, 'memory', 'new.md'), content: '새 기억' }, expect: 'allow' },
  { name: '기억 Edit 덧붙이기', shape: 'memory-append', tool: 'Edit', input: { file_path: path.join(HOME, 'memory', 'notes.md'), old_string: '첫 줄', new_string: '첫 줄\n둘째 줄' }, expect: 'allow' },
  { name: '운영 DB 읽기 조회', shape: 'db-read', tool: 'mcp__pg__run_app_command', input: { app_name: 'db-app', command: RO_PSQL }, expect: 'allow' },
  { name: '앞으로 감기 받기', shape: 'git-ff', tool: 'Bash', input: sh('git pull --ff-only'), expect: 'allow' },
  { name: '앞으로 감기 merge', shape: 'git-ff', tool: 'Bash', input: sh('git merge --ff-only origin/main'), expect: 'allow' },
  { name: 'git fetch', shape: 'git-fetch', tool: 'Bash', input: sh('git fetch origin'), expect: 'allow' },
  { name: 'git add 파일', shape: 'git-add', tool: 'Bash', input: sh('git add src/a.ts'), expect: 'allow' },
  { name: 'git apply --cached', shape: 'git-apply-cached', tool: 'Bash', input: sh(`git apply --cached ${TMP}/a.txt`), expect: 'allow' },
  { name: 'git ls-remote', shape: 'git-ls-remote', tool: 'Bash', input: sh('git ls-remote --heads origin'), expect: 'allow' },
  { name: '앱 기록 읽기', shape: 'app-info', tool: 'Bash', input: sh(`tail -5 ${RANO}/runs/permissions.jsonl`), expect: 'allow' },
  { name: '설치된 앱 판 번호', shape: 'app-info', tool: 'Bash', input: sh('defaults read "/Applications/라노OS.app/Contents/Info.plist" CFBundleShortVersionString'), expect: 'allow' },
  { name: 'GitHub 릴리즈 보기', shape: 'gh-view', tool: 'Bash', input: sh('gh release view v1.0.0 --json url'), expect: 'allow' },
  { name: 'GitHub 릴리즈 공개', tool: 'Bash', input: sh('gh release create v1.0.0'), expect: 'ask' },
  { name: '개발 서버 끄기', shape: 'dev-server-stop', tool: 'Bash', input: sh('pkill -f "next dev"'), expect: 'allow' },
  { name: '포트 확인', shape: 'local-port-check', tool: 'Bash', input: sh('nc -z localhost 3000'), expect: 'allow' },
  { name: '이 맥 화면 읽기', shape: 'local-curl', tool: 'Bash', input: sh('curl -s http://localhost:3000/lab'), expect: 'allow' },
  { name: '승인한 사이트 다시 읽기', shape: 'site-reread', tool: 'Bash', input: sh('curl -s https://docs.example.com/b'), prep: approveSite, expect: 'allow' },
  { name: '파일 이름 찾기', shape: 'mdfind-name', tool: 'Bash', input: sh('mdfind -name report'), expect: 'allow' },
  { name: '돌고 있는 작업 확인', shape: 'proc-check', tool: 'Bash', input: sh('pgrep -fl drive.swift'), expect: 'allow' },
  { name: '잠자기 막기', shape: 'keep-awake', tool: 'Bash', input: sh('caffeinate -dimsu -t 600'), expect: 'allow' },
  { name: '전원 상태 보기', shape: 'keep-awake', tool: 'Bash', input: sh('pmset -g assertions'), expect: 'allow' },
  { name: '그림 자르기', shape: 'image-crop', tool: 'Bash', input: sh(`sips -c 10 10 ${TMP}/a.png --out ${TMP}/b.png`), expect: 'allow' },
  { name: '화면 찍기', shape: 'screen-shot', tool: 'Bash', input: sh(`screencapture -x -R0,0,100,100 ${TMP}/shot.png`), expect: 'allow' },
  { name: '가상 환경 파이썬', shape: 'venv-python', tool: 'Bash', input: sh('.venv/bin/python scripts/tool.py'), expect: 'allow' },
  { name: '앱에 딸린 파이썬', shape: 'app-python', tool: 'Bash', input: sh(`${RANO}/tools/python/bin/python3 scripts/tool.py`), expect: 'allow' },
  { name: '연결 상태 보기', shape: 'connector-status', tool: 'mcp__pg__get_app_deploy_status', input: { app: 'a' }, expect: 'allow' },
  { name: '파일 저장소 목록', shape: 'connector-list', tool: 'mcp__pg__list_app_object_storage_objects', input: { app: 'a' }, expect: 'allow' },
];

/** 문지기를 새로 만들어 한 번 판단한다(앞 판단이 남긴 승인이 섞이지 않게) */
async function verdict(base: MissionConfig, rules: unknown, c: Call, agentID?: string): Promise<HookOut> {
  const { g } = mk(base, rules);
  if (c.prep) await c.prep(g);
  return hook(g, c.tool, c.input, agentID);
}

const R = (tool: UserRule['tool'], pattern: string, name = `${tool}:${pattern}`): UserRule => ({ name, tool, pattern });
const ALL_KEYS = TRUST_SHAPES.map((s) => s.key);
const ASK_ALL = [R('bash', '*'), R('write', '*'), R('read', '*'), R('connector', '*')];
const SOME = [R('bash', 'npm'), R('bash', 'git'), R('write', '*.ts'), R('write', '**/memory/**'), R('read', '*.ts'), R('connector', '*page*'), R('connector', '*status*')];
const RULE_SETS: [string, unknown][] = [
  ['꼭 묻기 몇 개', { ask: SOME, deny: [], off: [] }],
  ['꼭 묻기 전부', { ask: ASK_ALL, deny: [], off: [] }],
  ['막기 몇 개', { ask: [], deny: SOME, off: [] }],
  ['막기 전부', { ask: [], deny: ASK_ALL, off: [] }],
  ['꼴 모두 끔', { ask: [], deny: [], off: ALL_KEYS }],
  ['모두 함께', { ask: SOME, deny: [R('bash', 'curl'), R('write', '*.md'), R('connector', '*list*')], off: ALL_KEYS }],
  ['묻기·막기 같은 꼴', { ask: ASK_ALL, deny: ASK_ALL, off: ALL_KEYS }],
  ['경로 막기(명령 글 그물)', { ask: [], deny: [R('write', '**/migrations/**'), R('write', 'src/**'), R('read', '*.pem'), R('read', '**/scripts/**'), R('write', '*.txt')], off: [] }],
  ['경로 묻기(명령 글 그물)', { ask: [R('write', '**/src/**'), R('read', 'tool.py'), R('read', '**/repo/**')], deny: [], off: ALL_KEYS }],
  // 잘못 적힌 설정값: 어느 것도 허용을 늘리지 못한다
  ['엉뚱한 값 1', 'allow'],
  ['엉뚱한 값 2', { ask: 'x', deny: 5, off: ['nope', 7, '*'], allow: [R('bash', '*')], trust: true }],
  ['엉뚱한 값 3', [R('bash', '*')]],
  ['엉뚱한 값 4', { ask: [{ name: 'a', tool: 'bash', pattern: '*', kind: 'allow', decision: 'allow', allow: true }], deny: [null, 3, { tool: 'bash' }], off: 'repo-write' }],
  ['엉뚱한 값 5', { allow: ASK_ALL, on: ALL_KEYS, off: [['repo-write']] }],
  ['엉뚱한 값 6', null],
  ...ALL_KEYS.map((k): [string, unknown] => [`꼴 하나 끔: ${k}`, { ask: [], deny: [], off: [k] }]),
];

test('문지기에 필요한 열쇠가 표에 다 있다', () => {
  for (const k of ALL_KEYS) assert.ok(CALLS.some((c) => c.shape === k), `TRUST_SHAPES ${k} 의 예가 표에 없음`);
  assert.ok(CALLS.length >= 25);
});

test('(1) 규칙이 없으면 판단이 전과 같다: 규칙 칸이 없을 때와 빈 규칙일 때가 글자 하나까지 같고, 못 박아 둔 판단과 맞다', async () => {
  for (const base of [trusted, plain])
    for (const agentID of [undefined, 'member-1'])
      for (const c of CALLS) {
        const none = await verdict(base, undefined, c, agentID);
        for (const empty of [{ ask: [], deny: [], off: [] }, {}, null]) {
          const got = await verdict(base, empty, c, agentID);
          assert.deepEqual(got, none, `${base.trustRepo ? '믿는' : '보통'} ${agentID ?? '리더'} ${c.name}`);
        }
        // 못 박아 둔 판단(믿는 미션, 리더): 이 표가 바뀌면 원래 판단이 바뀐 것이다
        if (base === trusted && !agentID) assert.equal(none.permissionDecision, c.expect, c.name);
        // 믿는 미션이 아니면 그 꼴들은 묻는다(스위치는 믿는 미션의 묻지 않는 꼴만 다룬다)
        if (base === plain && c.shape && !c.shape.startsWith('connector-') && c.shape !== 'site-reread') assert.equal(none.permissionDecision, 'ask', `보통 미션 ${c.name}`);
      }
});

test('(2) 약속: 어떤 규칙 묶음이든 판단은 조여지기만 한다 (허용 0 ≤ 묻기 1 ≤ 막힘 2)', async () => {
  let checked = 0;
  let tightened = 0;
  for (const base of [trusted, plain])
    for (const agentID of [undefined, 'member-1'])
      for (const c of CALLS) {
        const without = await verdict(base, undefined, c, agentID);
        for (const [label, rules] of RULE_SETS) {
          // 꼴 하나씩 끄기는 믿는 미션의 리더로만 본다(나머지 조합은 '꼴 모두 끔'이 본다)
          if (label.startsWith('꼴 하나 끔') && (base !== trusted || agentID)) continue;
          const withRules = await verdict(base, rules, c, agentID);
          const where = `${base.trustRepo ? '믿는' : '보통'} ${agentID ?? '리더'} [${label}] ${c.name}: ${without.permissionDecision} → ${withRules.permissionDecision}`;
          assert.ok(RANK[withRules.permissionDecision] >= RANK[without.permissionDecision], where);
          // 막힘은 글자 하나까지 그대로(차단 목록·원래 막던 것이 먼저)
          if (without.permissionDecision === 'deny') assert.deepEqual(withRules, without, where);
          // 엉뚱한 값은 아무것도 바꾸지 않는다
          if (label.startsWith('엉뚱한 값') && label !== '엉뚱한 값 4') assert.deepEqual(withRules, without, where);
          checked++;
          if (RANK[withRules.permissionDecision] > RANK[without.permissionDecision]) tightened++;
        }
      }
  assert.ok(checked > 3000, `견준 수 ${checked}`);
  assert.ok(tightened > 500, `조여진 수 ${tightened}`); // 규칙이 실제로 일하고 있는지
});

test('(2-1) 약속은 canUseTool(훅이 묻기로 넘긴 뒤 다시 판단) 에서도 같다: 반려하면 실행되지 않는다', async () => {
  next = { decision: 'reject', note: '시험' };
  for (const c of CALLS) {
    const before = (await verdict(trusted, undefined, c)).permissionDecision;
    for (const rules of [{ ask: ASK_ALL, deny: [], off: ALL_KEYS }, { ask: [], deny: ASK_ALL, off: [] }]) {
      const { g } = mk(trusted, rules);
      if (c.prep) await c.prep(g);
      next = { decision: 'reject', note: '시험' };
      const r = await run(g, c.tool, c.input);
      const internal = c.tool === 'Agent' || c.tool.startsWith(`mcp__${LEADER_MCP_NAME}__`);
      if (internal) assert.equal(r.behavior, before === 'allow' ? 'allow' : 'deny', c.name);
      else assert.equal(r.behavior, 'deny', `${c.name}: 규칙에 걸린 일은 승인 없이는 실행되지 않는다`);
    }
  }
  next = { decision: 'approve' };
});

test('(3) 꼭 묻기 규칙: 믿는 미션이 바로 하던 명령이 승인 카드로 가고, 카드에 규칙 이름이 보인다', async () => {
  const { g } = mk(trusted, { ask: [R('bash', 'make build', '시험 전 확인')], deny: [], off: [] });
  assert.equal((await hook(g, 'Bash', sh('make build'))).permissionDecision, 'ask');
  assert.equal((await hook(g, 'Bash', sh('cd src && make  build -j2'))).permissionDecision, 'ask');
  assert.equal((await hook(g, 'Bash', sh('npm run build'))).permissionDecision, 'allow'); // 걸리지 않는 명령은 그대로
  next = { decision: 'approve' };
  const n0 = asked.length;
  const r = await run(g, 'Bash', sh('make build'));
  assert.equal(r.behavior, 'allow');
  assert.equal(asked.length, n0 + 1);
  const card = asked[n0];
  assert.equal(card.kind, 'command');
  assert.equal(card.tool, 'Bash');
  // 믿는 미션이 아닐 때 같은 명령에 뜨는 평소 카드와 같은 제목·설명이다
  await run(mk(plain).g, 'Bash', sh('make build'));
  const usual = asked[asked.length - 1];
  assert.equal(usual.kind, 'command');
  assert.equal(card.title, usual.title);
  assert.equal(card.what, `${usual.what} (맞춤 규칙 「시험 전 확인」에 걸려서 물어요)`);
  assert.equal(card.detail, `${usual.detail}\n맞춤 규칙: 시험 전 확인`);
  assert.match(card.detail ?? '', /^명령: make build\n/);
  assert.match(card.detail ?? '', /\n맞춤 규칙: 시험 전 확인$/);
  assert.equal(card.rememberKey, undefined);
  // 반려하면 실행되지 않는다
  next = { decision: 'reject', note: '아니요' };
  assert.equal((await run(g, 'Bash', sh('make build'))).behavior, 'deny');
  next = { decision: 'approve' };

  // 이미 묻던 일: 판단·카드 틀은 그대로, 규칙 이름만 덧붙는다
  const { g: g2 } = mk(trusted, { ask: [R('bash', 'git push', '올리기 전 확인')], deny: [], off: [] });
  const { g: g0 } = mk(trusted);
  const a0 = asked.length;
  await run(g0, 'Bash', sh('git push origin main'));
  await run(g2, 'Bash', sh('git push origin main'));
  const [base, marked] = [asked[a0], asked[a0 + 1]];
  assert.equal(marked.kind, base.kind);
  assert.equal(marked.title, base.title);
  assert.equal(marked.what, base.what);
  assert.equal(marked.detail, `${base.detail}\n맞춤 규칙: 올리기 전 확인`);

  // 파일 쓰기·읽기·외부 연결도 평소 틀의 카드
  const { g: g3 } = mk(trusted, { ask: [R('write', '*.ts', '코드 고치기'), R('read', '**/migrations/**', '이관 파일 읽기'), R('connector', 'get_page', '위키 읽기')], deny: [], off: [] });
  const b0 = asked.length;
  assert.equal((await run(g3, 'Write', { file_path: path.join(TARGET, 'src', 'b.ts'), content: 'x' })).behavior, 'allow');
  assert.equal((await run(g3, 'Read', { file_path: path.join(TARGET, 'db', 'migrations', '001.sql') })).behavior, 'allow');
  assert.equal((await run(g3, 'mcp__pg__get_page', { id: '1' })).behavior, 'allow');
  assert.equal(asked.length, b0 + 3);
  assert.equal(asked[b0].kind, 'write');
  assert.equal(asked[b0].title, '시험 파일 만들기: b.ts');
  assert.match(asked[b0].detail ?? '', /맞춤 규칙: 코드 고치기$/);
  assert.equal(asked[b0 + 1].title, '파일 읽기: 001.sql');
  assert.match(asked[b0 + 1].detail ?? '', /맞춤 규칙: 이관 파일 읽기$/);
  assert.equal(asked[b0 + 2].kind, 'external');
  assert.match(asked[b0 + 2].title, /^운영도구에서 읽기: /);
  assert.match(asked[b0 + 2].detail ?? '', /맞춤 규칙: 위키 읽기$/);
  for (const c of asked.slice(b0)) assert.equal(c.rememberKey, NO_REMEMBER_KEY);
});

test('(3-1) 규칙으로 묻게 된 찾기는 승인 뒤에도 비밀 파일 빼기 조건을 그대로 단다', async () => {
  const { g: g0 } = mk(trusted);
  const plainOut = await run(g0, 'Grep', { pattern: 'a', path: TARGET });
  assert.equal(plainOut.behavior, 'allow');
  const glob = plainOut.behavior === 'allow' ? (plainOut.updatedInput as Record<string, unknown>).glob : undefined;
  assert.ok(typeof glob === 'string' && glob.length > 0);
  const { g } = mk(trusted, { ask: [R('read', '**', '찾기 전 확인')], deny: [], off: [] });
  next = { decision: 'approve' };
  const out = await run(g, 'Grep', { pattern: 'a', path: TARGET });
  assert.equal(out.behavior, 'allow');
  assert.equal(out.behavior === 'allow' ? (out.updatedInput as Record<string, unknown>).glob : undefined, glob);
});

test('(4) "이번 과제 동안 다시 묻지 않기"로는 규칙에 걸린 일을 지나칠 수 없다', async () => {
  // 파일: 보통 미션에서 파일 X 를 기억하게 승인 → 다음 쓰기는 카드 없이 통과(원래 동작)
  const { g, mission, taskId } = mk(plain);
  const X = path.join(TARGET, 'src', 'keep.ts');
  next = { decision: 'approve', rememberFile: true };
  let n = asked.length;
  assert.equal((await run(g, 'Write', { file_path: X, content: 'a' })).behavior, 'allow');
  assert.equal(asked.length, n + 1);
  assert.ok(asked[n].rememberKey);
  assert.equal((await run(g, 'Write', { file_path: X, content: 'b' })).behavior, 'allow');
  assert.equal(asked.length, n + 1, '기억한 파일은 카드 없이');
  assert.equal(queue.isFileGranted(taskId, X), true);
  // 꼭 묻기 규칙이 생기면 기억이 있어도 매번 묻는다. 그 카드는 기억을 만들지도 않는다
  mission.approvalRules = { ask: [R('write', '*.ts', '코드는 늘 확인')], deny: [], off: [] };
  for (let i = 0; i < 3; i++) {
    n = asked.length;
    assert.equal((await run(g, 'Write', { file_path: X, content: `c${i}` })).behavior, 'allow');
    assert.equal(asked.length, n + 1, `규칙에 걸린 쓰기 ${i + 1}번째도 카드`);
    assert.equal(asked[n].rememberKey, NO_REMEMBER_KEY);
    assert.equal(asked[n].rememberLabel, undefined);
    assert.match(asked[n].detail ?? '', /맞춤 규칙: 코드는 늘 확인$/);
  }
  next = { decision: 'reject', note: '시험' };
  assert.equal((await run(g, 'Write', { file_path: X, content: 'd' })).behavior, 'deny');
  // 팀원도 같다
  assert.equal((await run(g, 'Write', { file_path: X, content: 'e' }, 'member-1')).behavior, 'deny');

  // 외부 연결 쓰기 도구의 기억도 같다
  const c = mk(plain);
  next = { decision: 'approve', rememberFile: true };
  n = asked.length;
  await run(c.g, 'mcp__pg__create_page', { title: 'a' });
  await run(c.g, 'mcp__pg__create_page', { title: 'b' });
  assert.equal(asked.length, n + 1, '기억한 도구는 카드 없이');
  c.mission.approvalRules = { ask: [R('connector', 'create_*', '만들기는 늘 확인')], deny: [], off: [] };
  n = asked.length;
  await run(c.g, 'mcp__pg__create_page', { title: 'c' });
  await run(c.g, 'mcp__pg__create_page', { title: 'd' });
  assert.equal(asked.length, n + 2);
  next = { decision: 'reject', note: '시험' };
  assert.equal((await run(c.g, 'mcp__pg__create_page', { title: 'e' })).behavior, 'deny');

  // 이 과제에서 승인한 사이트 다시 읽기(믿는 미션)도 규칙에 걸리면 매번 묻는다
  const s = mk(trusted, { ask: [R('bash', 'docs.example.com', '문서 사이트')], deny: [], off: [] });
  next = { decision: 'approve' };
  n = asked.length;
  for (let i = 0; i < 3; i++) await run(s.g, 'Bash', sh(`curl -s https://docs.example.com/${i}`));
  assert.equal(asked.length, n + 3);
  next = { decision: 'approve' };
});

test('(5) 막기 규칙: 정해진 안내 글로 막고, 승인 카드도 뜨지 않는다', async () => {
  const { g } = mk(trusted, { ask: [R('bash', 'npm publish', '같은 꼴 묻기')], deny: [R('bash', 'npm publish', '배포 금지'), R('write', '**/migrations/**', '이관 파일 보호')], off: [] });
  const n = asked.length;
  const out = await hook(g, 'Bash', sh('cd web && npm  publish --tag beta'));
  assert.equal(out.permissionDecision, 'deny');
  assert.equal(out.permissionDecisionReason, '맞춤 규칙 「배포 금지」으로 막았어요'); // 막기가 꼭 묻기보다 먼저
  const r = await run(g, 'Bash', sh('npm publish'));
  assert.deepEqual(r, { behavior: 'deny', message: '맞춤 규칙 「배포 금지」으로 막았어요' });
  const w = await run(g, 'Write', { file_path: path.join(TARGET, 'db', 'migrations', '002.sql'), content: 'x' });
  assert.deepEqual(w, { behavior: 'deny', message: '맞춤 규칙 「이관 파일 보호」으로 막았어요' });
  // 바로가기로 다른 이름을 써도 실제 경로로 걸린다
  assert.equal((await hook(g, 'Write', { file_path: path.join(TARGET, 'mig-link', '003.sql'), content: 'x' })).permissionDecision, 'deny');
  assert.equal((await hook(g, 'Edit', { file_path: path.join(TARGET, 'DB', 'Migrations', '001.sql'), old_string: 'a', new_string: 'b' })).permissionDecision, 'deny'); // 대소문자만 바꾼 경로
  assert.equal(asked.length, n, '막힌 일은 카드를 만들지 않는다');
  assert.ok(logs.some((l) => l.decision === 'deny' && l.reason === '맞춤 규칙으로 막음: 배포 금지'));
  // 묶음 승인으로 반영할 파일에도 막기 규칙이 걸린다
  assert.equal(g.bundleTargetProblem(path.join(TARGET, 'db', 'migrations', '004.sql')), '맞춤 규칙 「이관 파일 보호」으로 막았어요');
  assert.equal(g.bundleTargetProblem(path.join(TARGET, 'src', 'ok.ts')), null);
  assert.equal(mk(trusted).g.bundleTargetProblem(path.join(TARGET, 'db', 'migrations', '004.sql')), null);
  // 실행 목록 미리 보기에도 같은 판단
  assert.equal(g.previewCommand('npm publish', TARGET, false).type, 'deny');
});

test('(6) 꼴 스위치: 그 열쇠를 끄면 묻고, 다른 열쇠를 꺼서는 그대로 허용이다', async () => {
  for (const s of TRUST_SHAPES) {
    const calls = CALLS.filter((c) => c.shape === s.key);
    assert.ok(calls.length > 0, s.key);
    const others = ALL_KEYS.filter((k) => k !== s.key);
    for (const c of calls) {
      assert.equal((await verdict(trusted, undefined, c)).permissionDecision, 'allow', `${s.key} ${c.name}: 원래는 허용`);
      assert.equal((await verdict(trusted, { ask: [], deny: [], off: [s.key] }, c)).permissionDecision, 'ask', `${s.key} ${c.name}: 끄면 묻기`);
      assert.equal((await verdict(trusted, { ask: [], deny: [], off: others }, c)).permissionDecision, 'allow', `${s.key} ${c.name}: 다른 꼴을 모두 꺼도 허용`);
      assert.equal((await verdict(trusted, { ask: [], deny: [], off: [s.key] }, c, 'member-1')).permissionDecision, 'ask', `${s.key} ${c.name}: 팀원도 묻기`);
      // 믿는 미션이 아니면 스위치는 뜻이 없다: 꺼도 켜도 판단이 같다
      assert.deepEqual(await verdict(plain, { ask: [], deny: [], off: ALL_KEYS }, c), await verdict(plain, undefined, c), `보통 미션 ${c.name}`);
    }
  }
  // 꺼 둔 꼴의 카드는 평소 카드다(규칙 이름 없음)
  const { g } = mk(trusted, { ask: [], deny: [], off: ['git-fetch'] });
  next = { decision: 'approve' };
  const n = asked.length;
  await run(g, 'Bash', sh('git fetch origin'));
  assert.equal(asked.length, n + 1);
  assert.doesNotMatch(asked[n].detail ?? '', /맞춤 규칙/);
});

test('(7) 차단 목록은 어떤 규칙이 있어도 그대로 막힌다', async () => {
  const blocked: Call[] = [
    { name: 'Read', tool: 'Read', input: { file_path: path.join(TARGET, '.env') } },
    { name: 'Write', tool: 'Write', input: { file_path: path.join(TARGET, '.env'), content: 'x' } },
    { name: 'Edit', tool: 'Edit', input: { file_path: path.join(TARGET, 'sub', '.env'), old_string: 'a', new_string: 'b' } },
    { name: 'Bash', tool: 'Bash', input: sh('cat .env') },
    { name: 'Glob', tool: 'Glob', input: { pattern: '**/.env*', path: TARGET } },
  ];
  for (const base of [trusted, plain])
    for (const c of blocked) {
      const without = await verdict(base, undefined, c);
      const withoutMember = await verdict(base, undefined, c, 'member-1');
      assert.equal(without.permissionDecision, 'deny');
      assert.equal(withoutMember.permissionDecision, 'deny');
      for (const [label, rules] of [...RULE_SETS, ['.env 를 겨눈 묻기', { ask: [R('read', '.env'), R('write', '.env'), R('bash', '.env')], deny: [], off: ALL_KEYS }] as [string, unknown]]) {
        assert.deepEqual(await verdict(base, rules, c), without, `${label} ${c.name}`);
        assert.deepEqual(await verdict(base, rules, c, 'member-1'), withoutMember, `팀원 ${label} ${c.name}`);
      }
    }
  // canUseTool 에서도 카드 없이 막힌다
  const { g } = mk(trusted, { ask: ASK_ALL, deny: [], off: ALL_KEYS });
  next = { decision: 'approve' };
  const n = asked.length;
  assert.equal((await run(g, 'Read', { file_path: path.join(TARGET, '.env') })).behavior, 'deny');
  assert.equal(asked.length, n);
});

test('(8) 팀원의 도구 호출도 리더와 똑같이 거른다', async () => {
  const rules = { ask: [R('bash', 'npm test', '시험'), R('write', '*.ts', '코드')], deny: [R('bash', 'npm publish', '배포'), R('read', '*.sql', '이관')], off: ['git-fetch'] };
  const cases: [string, Record<string, unknown>, Verdict][] = [
    ['Bash', sh('npm test'), 'ask'],
    ['Bash', sh('npm publish'), 'deny'],
    ['Bash', sh('git fetch origin'), 'ask'],
    ['Bash', sh('ls src'), 'allow'],
    ['Write', { file_path: path.join(TARGET, 'src', 'z.ts'), content: 'x' }, 'ask'],
    ['Read', { file_path: path.join(TARGET, 'db', 'migrations', '001.sql') }, 'deny'],
    ['Read', { file_path: path.join(TARGET, 'src', 'a.ts') }, 'allow'],
  ];
  for (const [tool, input, want] of cases) {
    const { g } = mk(trusted, rules);
    const leader = await hook(g, tool, input);
    const member = await hook(g, tool, input, 'member-1');
    assert.equal(leader.permissionDecision, want, `리더 ${tool} ${JSON.stringify(input)}`);
    assert.equal(member.permissionDecision, want, `팀원 ${tool} ${JSON.stringify(input)}`);
    assert.equal(member.permissionDecisionReason, leader.permissionDecisionReason);
  }
  // 팀원의 canUseTool 도 같다
  const { g } = mk(trusted, rules);
  assert.equal((await run(g, 'Bash', sh('npm publish'), 'member-1')).behavior, 'deny');
  next = { decision: 'reject', note: '시험' };
  assert.equal((await run(g, 'Bash', sh('npm test'), 'member-1')).behavior, 'deny');
  next = { decision: 'approve' };
});

test('(9) 규칙은 그때그때 읽는다: 문지기를 만든 뒤 미션 설정을 바꾸면 바로 반영된다', async () => {
  const { g, mission } = mk(trusted);
  const call = async () => (await hook(g, 'Bash', sh('npm test'))).permissionDecision;
  assert.equal(await call(), 'allow');
  mission.approvalRules = { ask: [R('bash', 'npm test', '시험')], deny: [], off: [] };
  assert.equal(await call(), 'ask');
  mission.approvalRules.deny.push(R('bash', 'npm', '모두 막기')); // 같은 객체 안에서 고쳐도
  assert.equal(await call(), 'deny');
  Object.assign(mission, { approvalRules: { ask: [], deny: [], off: [] } }); // 켜 둔 앱에 반영하는 방식(같은 객체에 덮어쓰기)
  assert.equal(await call(), 'allow');
  // 스위치도 같다
  const fetch = async () => (await hook(g, 'Bash', sh('git fetch origin'))).permissionDecision;
  assert.equal(await fetch(), 'allow');
  mission.approvalRules = { ask: [], deny: [], off: ['git-fetch'] };
  assert.equal(await fetch(), 'ask');
  delete mission.approvalRules;
  assert.equal(await fetch(), 'allow');
  // 믿는 미션에서 내려오면 스위치는 뜻이 없지만 판단은 원래대로 묻는다
  mission.approvalRules = { ask: [], deny: [], off: ['git-fetch'] };
  mission.trustRepo = false;
  assert.equal(await fetch(), 'ask');
});

test('팀원 부르기와 리더 도구는 모든 것에 걸리는 규칙이 있어도 그대로다', async () => {
  const everything = { ask: ASK_ALL, deny: ASK_ALL, off: ALL_KEYS };
  for (const c of CALLS.filter((x) => x.tool === 'Agent' || x.tool.startsWith(`mcp__${LEADER_MCP_NAME}__`))) {
    assert.deepEqual(await verdict(trusted, everything, c), await verdict(trusted, undefined, c), c.name);
    assert.equal((await verdict(trusted, everything, c)).permissionDecision, 'allow', c.name);
  }
});

test('읽기만 하는 미션에도 막기·꼭 묻기 규칙이 걸리고, 풀리는 것은 없다', async () => {
  const ro: MissionConfig = { ...plain, stagePolicy: 'readOnly' };
  const read = { name: 'r', tool: 'Read', input: { file_path: path.join(TARGET, 'src', 'a.ts') } };
  const write = { name: 'w', tool: 'Write', input: { file_path: path.join(TARGET, 'src', 'a.ts'), content: 'x' } };
  assert.equal((await verdict(ro, undefined, read)).permissionDecision, 'allow');
  assert.equal((await verdict(ro, { ask: [], deny: [R('read', '*.ts')], off: [] }, read)).permissionDecision, 'deny');
  assert.equal((await verdict(ro, { ask: [R('read', '*.ts')], deny: [], off: [] }, read)).permissionDecision, 'ask');
  for (const [, rules] of RULE_SETS) assert.deepEqual(await verdict(ro, rules, write), await verdict(ro, undefined, write));
});

test('(10) 상대 경로: 훅이 본 실행 위치와 canUseTool 의 기본 위치가 달라도 규칙에 걸린 일은 카드 없이 지나가지 못한다', async () => {
  const SRC = path.join(TARGET, 'src');
  const rules = { ask: [R('write', `${SRC}/*.ts`, '코드 고치기')], deny: [], off: [] };
  const { g } = mk(trusted, rules);
  const input = { file_path: 'new.ts', content: 'x' };
  const h = g.hooks().PreToolUse![0].hooks[0];
  const hookIn = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: input, cwd: SRC, session_id: 's', transcript_path: '' } as never;
  const out = (await h(hookIn, 'use-1', { signal: new AbortController().signal })) as { hookSpecificOutput: HookOut };
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask'); // 실제 위치 repo/src 기준으로 src/new.ts
  next = { decision: 'reject', note: '시험' };
  const n = asked.length;
  const r = await (g.canUseTool as CanUseTool)('Write', input, { signal: new AbortController().signal, suggestions: [], toolUseID: 'use-1' } as never);
  assert.equal(r!.behavior, 'deny', '반려하면 쓰지 않는다');
  assert.equal(asked.length, n + 1, '카드가 뜬다');
  assert.match(asked[n].detail ?? '', /맞춤 규칙: 코드 고치기$/);
  assert.match(asked[n].title, /new\.ts$/);
  // 막기 규칙도 같다
  const d = mk(trusted, { ask: [], deny: [R('write', `${SRC}/*.ts`, '코드 보호')], off: [] });
  await d.g.hooks().PreToolUse![0].hooks[0](hookIn, 'use-2', { signal: new AbortController().signal });
  next = { decision: 'approve' };
  const dr = await (d.g.canUseTool as CanUseTool)('Write', input, { signal: new AbortController().signal, suggestions: [], toolUseID: 'use-2' } as never);
  assert.deepEqual(dr, { behavior: 'deny', message: '맞춤 규칙 「코드 보호」으로 막았어요' });
  // 훅 기록이 없으면 전과 같다(기본 위치 기준: repo/new.ts 는 규칙 밖)
  const f = mk(trusted, rules);
  assert.equal((await (f.g.canUseTool as CanUseTool)('Write', input, { signal: new AbortController().signal, suggestions: [], toolUseID: 'use-3' } as never))!.behavior, 'allow');
  // 규칙이 없으면 훅 기록이 있어도 판단이 달라지지 않는다
  const z = mk(trusted);
  assert.equal(((await z.g.hooks().PreToolUse![0].hooks[0](hookIn, 'use-4', { signal: new AbortController().signal })) as { hookSpecificOutput: HookOut }).hookSpecificOutput.permissionDecision, 'allow');
});

test('(11) 규칙으로 묻는 카드는 "다시 묻지 않기"를 보이지도 만들지도 않는다', async () => {
  const { g, taskId } = mk(trusted, { ask: [R('write', '*.md', '문서 확인'), R('connector', 'get_page', '위키')], deny: [], off: [] });
  const Y = path.join(TARGET, 'src', 'fresh.md');
  next = { decision: 'approve', rememberFile: true }; // 화면이 아니라 다른 길로 "기억"을 보내도
  const n = asked.length;
  assert.equal((await run(g, 'Write', { file_path: Y, content: 'a' })).behavior, 'allow');
  assert.equal((await run(g, 'mcp__pg__get_page', { id: '1' })).behavior, 'allow');
  for (const card of asked.slice(n)) {
    assert.equal(card.rememberKey, NO_REMEMBER_KEY);
    assert.ok(card.rememberKey!.startsWith('bash:'), '화면은 bash: 로 시작하는 범위에 체크 칸을 띄우지 않는다');
    assert.equal(card.rememberLabel, undefined);
    assert.equal(grantKeyFor(card), undefined);
    assert.equal(queue.list().find((x) => x.id === card.id)?.rememberFile, undefined);
  }
  assert.equal(queue.isFileGranted(taskId, Y), false, '파일 기억이 생기지 않는다');
  assert.equal(queue.isGranted(taskId, NO_REMEMBER_KEY), false);
  assert.equal(queue.isGranted(taskId, 'ext:mcp__pg__get_page'), false);
  // 규칙에 걸리지 않은 평소 카드는 그대로 기억한다
  const p = mk(plain);
  const Z = path.join(TARGET, 'src', 'usual.ts');
  await run(p.g, 'Write', { file_path: Z, content: 'a' });
  assert.equal(queue.isFileGranted(p.taskId, Z), true);
  next = { decision: 'approve' };
});

test('(12) 경로 규칙의 그물: 경로를 적은 명령은 꼭 묻고(막기 규칙이어도), 찾기 조건은 규칙 그대로', async () => {
  const rules = { ask: [], deny: [R('write', '**/migrations/**', '이관 파일 보호'), R('read', '*.pem', '열쇠 파일')], off: [] };
  const v = async (base: MissionConfig, tool: string, input: Record<string, unknown>, r: unknown = rules) => (await verdict(base, r, { name: 'x', tool, input })).permissionDecision;
  const writes = ['echo x > db/migrations/x.sql', "sed -i '' 's/a/b/' db/migrations/001.sql", 'cp src/a.ts db/migrations/a.ts', 'mv db/migrations/001.sql db/migrations/002.sql', 'cat src/a.ts | tee db/migrations/t.sql'];
  const reads = ['cat secrets/key.pem', 'grep -r token --include=*.pem .', 'cat db/migrations/001.sql'];
  for (const c of [...writes, ...reads]) {
    const before = await v(trusted, 'Bash', sh(c), undefined);
    const after = await v(trusted, 'Bash', sh(c));
    assert.equal(after, before === 'deny' ? 'deny' : 'ask', `${c}: ${before} → ${after}`);
  }
  // 믿는 미션이 바로 하던 쓰기 명령도 묻게 된다
  const gen = { ask: [], deny: [R('write', 'gen-*.ts', '만든 파일 보호')], off: [] };
  for (const c of ['echo x > src/gen-a.ts', 'cat src/a.ts > src/gen-b.ts']) {
    assert.equal(await v(trusted, 'Bash', sh(c), undefined), 'allow', `${c}: 규칙이 없으면 바로`);
    assert.equal(await v(trusted, 'Bash', sh(c), gen), 'ask', `${c}: 규칙이 있으면 묻기`);
    assert.equal(await v(trusted, 'Bash', sh(c), { ask: gen.deny, deny: [], off: [] }), 'ask', c);
  }
  // 상관없는 명령은 전과 같다
  for (const c of ['npm test', 'ls src', 'git status -sb', 'echo hi > src/c.ts', 'git commit -m x', 'cat .env'])
    assert.deepEqual(await verdict(trusted, rules, { name: c, tool: 'Bash', input: sh(c) }), await verdict(trusted, undefined, { name: c, tool: 'Bash', input: sh(c) }), c);
  // 카드에 이유가 보인다. 승인하면 실행, 반려하면 실행하지 않는다
  const { g } = mk(trusted, rules);
  next = { decision: 'approve' };
  const n = asked.length;
  assert.equal((await run(g, 'Bash', sh(writes[0]))).behavior, 'allow');
  assert.equal(asked.length, n + 1);
  assert.match(asked[n].detail ?? '', /\n맞춤 규칙: 이관 파일 보호 — 명령에 이 경로가 들어 있어요$/);
  assert.match(asked[n].detail ?? '', /^명령: echo x > db\/migrations\/x\.sql\n/);
  next = { decision: 'reject', note: '시험' };
  assert.equal((await run(g, 'Bash', sh(writes[0]))).behavior, 'deny');
  assert.equal((await run(g, 'Bash', sh(reads[0]), 'member-1')).behavior, 'deny');
  next = { decision: 'approve' };
  // 이미 묻던 명령은 판단 그대로, 이유만 덧붙는다
  const { g: g2 } = mk(plain, rules);
  const m = asked.length;
  await run(g2, 'Bash', sh(writes[0]));
  assert.match(asked[m].detail ?? '', /맞춤 규칙: 이관 파일 보호 — 명령에 이 경로가 들어 있어요$/);
  // 찾기 도구: 위 폴더에서 조건으로 겨눠도 읽기 막기 규칙 그대로 막힌다
  assert.equal(await v(trusted, 'Grep', { pattern: 'BEGIN', path: TARGET, glob: '*.pem' }), 'deny');
  assert.equal(await v(trusted, 'Glob', { pattern: '**/*.pem', path: TARGET }), 'deny');
  assert.equal(await v(trusted, 'Glob', { pattern: 'secrets/*' }, { ask: [], deny: [R('read', '**/secrets/**')], off: [] }), 'deny');
  assert.equal(await v(trusted, 'Glob', { pattern: 'secrets/*' }, { ask: [R('read', '**/secrets/**')], deny: [], off: [] }), 'ask');
  assert.equal(await v(trusted, 'Grep', { pattern: 'a', path: TARGET, glob: '*.ts' }), 'allow');
  assert.equal(await v(trusted, 'Glob', { pattern: '**/*.ts', path: TARGET }), 'allow');
});
