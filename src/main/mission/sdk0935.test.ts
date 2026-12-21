// 0.9.35 시험: 엔진(Agent SDK) 새 판 올리기 — 승인 카드가 늘지 않는지
// 새 판(0.3.347~)은 "$"·괄호가 든 읽기 명령을 훅이 허용해도 canUseTool 로 한 번 더 물을 수 있다.
// 약속: 훅이 바로 허용한 호출은 다시 물어 와도 카드가 뜨지 않는다. 훅이 묻기·막기로 본 호출은 전과 같다(풀지 않는다).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import type { ApprovalRequest, MissionConfig, RanoConfig } from '../../shared/types.js';
import { ApprovalQueue } from '../approvals/approvalQueue.js';
import { fileFingerprint, LeaderGuard, scriptFilesIn } from './leaderPermissions.js';
import { missionTmpDir } from './missionTmp.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-0935-')));
const TARGET = path.join(ROOT, 'repo');
const HOME = path.join(ROOT, 'home');
for (const d of [path.join(TARGET, 'src'), path.join(HOME, 'memory')]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(TARGET, 'src', 'a.ts'), 'export const a = 1;\n');
const base: MissionConfig = {
  id: 'm1', name: '시험', zone: 'personal', home: HOME, targets: [TARGET], readonlyRefs: [], rulesFiles: [], rolesDir: path.join(HOME, 'roles'),
  roleDirs: [], roles: ['w'], reviewerRoles: [], stagePolicy: 'approval', directWriteDirs: [],
};
const trusted: MissionConfig = { ...base, trustRepo: true };
const config = {
  rootDir: path.join(ROOT, 'rano'), authMethod: 'max', models: { rano: 'x', repoLeader: 'x', member: 'x' }, blocked: ['**/.env'],
  memoryDir: path.join(ROOT, 'rano', 'memory'), memoryFiles: [], autoCommit: false, runsDir: path.join(ROOT, 'rano', 'runs'), missions: [base], raw: {},
} as unknown as RanoConfig;
const T = missionTmpDir(config, 'm1');
mkdirSync(T, { recursive: true });
writeFileSync(path.join(T, 'log.txt'), 'x\n');
const SCRIPT = path.join(T, 'check.mjs');
writeFileSync(SCRIPT, 'console.log(1)\n');

// 승인함: 카드가 뜨면 asked 에 담고 바로 승인한다
const asked: ApprovalRequest[] = [];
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
      setImmediate(() => queue.decide(r.id, { decision: 'approve' }));
    }
  },
});

let seq = 0;
function mk(m: MissionConfig): { g: LeaderGuard; taskId: string } {
  const g = new LeaderGuard({ config, mission: m, log: () => {}, approvals: queue });
  const taskId = `t${++seq}`;
  g.setTask({ id: taskId, title: '시험 과제' });
  g.markTeamApproved(taskId);
  g.agents.set('member-1', 'w');
  return { g, taskId };
}
type Verdict = 'allow' | 'ask' | 'deny';
interface HookOut {
  permissionDecision: Verdict;
  updatedInput?: Record<string, unknown>;
}
async function hookOut(g: LeaderGuard, tool: string, input: Record<string, unknown>, useId: string, cwd = TARGET, agentId?: string): Promise<HookOut> {
  const h = g.hooks().PreToolUse![0].hooks[0];
  const out = (await h(
    { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd, session_id: 's', transcript_path: '', ...(agentId ? { agent_id: agentId, agent_type: 'w' } : {}) } as never,
    useId,
    { signal: new AbortController().signal },
  )) as { hookSpecificOutput: HookOut };
  return out.hookSpecificOutput;
}
const hook = async (g: LeaderGuard, command: string, useId: string, cwd = TARGET, agentId?: string) => (await hookOut(g, 'Bash', { command }, useId, cwd, agentId)).permissionDecision;
/** canUseTool 로 끝까지 가서, 카드가 몇 장 떴는지와 결과를 본다 */
async function askTool(g: LeaderGuard, tool: string, input: Record<string, unknown>, useId: string, agentId?: string) {
  const before = asked.length;
  const r = (await (g.canUseTool as CanUseTool)(tool, input, { signal: new AbortController().signal, suggestions: [], toolUseID: useId, ...(agentId ? { agentID: agentId } : {}) } as never))!;
  return { behavior: r.behavior, cards: asked.length - before, updatedInput: 'updatedInput' in r ? r.updatedInput : undefined };
}
const ask = async (g: LeaderGuard, command: string, useId: string, agentId?: string) => {
  const r = await askTool(g, 'Bash', { command }, useId, agentId);
  return { behavior: r.behavior, cards: r.cards };
};
/** 실행 목록 카드로 승인받은 것처럼 이 과제에 명령을 허락해 둔다 */
function grant(g: LeaderGuard, taskId: string, command: string) {
  g.grantCommands(taskId, [{ command, cwd: TARGET, files: scriptFilesIn(command, TARGET).map((p) => ({ path: p, hash: fileFingerprint(p) })) }]);
}
// "$"·괄호가 든, 실행 목록으로 승인받는 꼴의 명령 (결과를 미션 임시 폴더에 담고 끝난 코드를 본다)
const LISTED = `node ${SCRIPT} > ${T}/out.txt 2>&1; echo "exit=$?"`;

// 앱이 원래 바로 허용하던 "$"·괄호가 든 읽기 명령 (0.9.33 승인 카드 줄이기에서 허용한 꼴 포함)
const READS_WITH_SHELL_SYNTAX = [
  `n=0; until [ $n -ge 5 ]; do sleep 1; n=$((n+1)); done; tail -3 ${T}/log.txt`,
  `until tail -2 ${T}/log.txt | grep -q 끝 || [ "$(date +%H%M)" -ge 1746 ]; do sleep 5; done; date`,
  'git log --oneline | head -5 && echo "$?"',
  `wc -l ${path.join(TARGET, 'src', 'a.ts')} ${T}/log.txt`,
];

test('훅이 바로 허용한 "$"·괄호 읽기 명령: 엔진이 다시 물어 와도 카드가 뜨지 않는다', async () => {
  for (const m of [base, trusted]) {
    const { g } = mk(m);
    for (const [i, c] of READS_WITH_SHELL_SYNTAX.entries()) {
      const id = `r-${m.trustRepo ? 't' : 'p'}-${i}`;
      assert.equal(await hook(g, c, id), 'allow', c);
      assert.deepEqual(await ask(g, c, id), { behavior: 'allow', cards: 0 }, c);
    }
  }
});

test('실행 목록으로 승인받은 "$" 명령: 엔진이 다시 물어 와도 카드가 또 뜨지 않는다 (고침이 없으면 카드가 늘던 자리)', async () => {
  const { g, taskId } = mk(base);
  // 승인 전에는 묻는다
  assert.equal(await hook(g, LISTED, 'l-0'), 'ask');
  grant(g, taskId, LISTED);
  // 승인 뒤 훅은 바로 허용하고, 엔진이 같은 호출을 다시 물어 와도 카드가 없다
  assert.equal(await hook(g, LISTED, 'l-1'), 'allow');
  assert.deepEqual(await ask(g, LISTED, 'l-1'), { behavior: 'allow', cards: 0 });
  // 훅을 거치지 않은 호출(다시 묻는 길만)은 실행 목록을 보지 않아 카드가 뜬다: 이 고침이 막는 경우
  assert.equal((await ask(g, LISTED, 'l-none')).cards, 1);
  // 허용은 한 번만 쓴다: 같은 번호로 또 오면 처음부터 판단해 카드
  assert.equal(await hook(g, LISTED, 'l-2'), 'allow');
  assert.equal((await ask(g, LISTED, 'l-2')).cards, 0);
  assert.equal((await ask(g, LISTED, 'l-2')).cards, 1);
});

test('훅이 허용한 것과 입력·사람이 다르면 다시 판단한다', async () => {
  const { g, taskId } = mk(base);
  grant(g, taskId, LISTED);
  assert.equal(await hook(g, LISTED, 'd-1'), 'allow');
  assert.equal((await ask(g, `${LISTED} --x`, 'd-1')).cards, 1); // 입력이 다름
  assert.equal(await hook(g, LISTED, 'd-2'), 'allow');
  assert.equal((await ask(g, LISTED, 'd-2', 'member-1')).cards, 1); // 리더가 허용받은 호출을 팀원 이름으로 물어 옴
});

test('과제가 바뀌면 앞 과제에서 훅이 허용한 기록을 쓰지 않는다', async () => {
  const { g, taskId } = mk(base);
  grant(g, taskId, LISTED);
  assert.equal(await hook(g, LISTED, 'k-1'), 'allow');
  g.setTask({ id: 'next-task', title: '다음 과제' });
  g.markTeamApproved('next-task');
  assert.equal((await ask(g, LISTED, 'k-1')).cards, 1);
});

test('훅이 입력을 고쳐 허용했으면, 원래 입력으로 다시 물어 와도 고친 입력을 돌려준다', async () => {
  const { g } = mk(base);
  const input = { pattern: 'token', path: TARGET };
  const h = await hookOut(g, 'Grep', input, 'g-1');
  assert.equal(h.permissionDecision, 'allow');
  assert.ok(h.updatedInput?.glob, '훅이 비밀 파일 빼기 조건을 붙임');
  const r = await askTool(g, 'Grep', input, 'g-1');
  assert.equal(r.behavior, 'allow');
  assert.equal(r.cards, 0);
  assert.deepEqual(r.updatedInput, h.updatedInput);
});

test('훅이 묻기로 본 명령은 전과 같이 카드가 뜬다', async () => {
  const { g } = mk(base);
  const c = `curl -s "https://example.com/$(date +%s)"`;
  assert.equal(await hook(g, c, 'ask-1'), 'ask');
  assert.equal((await ask(g, c, 'ask-1')).cards, 1);
});

test('훅이 막은 명령은 다시 물어 와도 그대로 막는다', async () => {
  const { g } = mk(trusted);
  const c = 'cat "$(echo ~/.env)" .env';
  assert.equal(await hook(g, c, 'deny-1'), 'deny');
  assert.deepEqual(await ask(g, c, 'deny-1'), { behavior: 'deny', cards: 0 });
});
