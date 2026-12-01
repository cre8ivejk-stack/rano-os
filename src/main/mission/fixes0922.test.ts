// 0.9.22 시험: 0.9.21 실사용(2026-11-25~12-01) 검토에서 나온 것
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import type { ApprovalQueueApi, MissionConfig, RanoConfig } from '../../shared/types.js';
import { scanTmp } from '../admin/tmpCleanup.js';
import { connectorFailReason, isConnectorReadTool, isConnectorSensitiveRead } from '../connectors/readTools.js';
import { HARD_LIMIT, memoryGrowthProblem } from '../memory/memoryTools.js';
import { appReadQuery } from './dbRead.js';
import { connectorToolLabel, englishFields, looksEnglish } from './koreanCheck.js';
import { decideConnectorTool, LeaderGuard, memoryAppend } from './leaderPermissions.js';
import { missionTmpDir } from './missionTmp.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-0922-')));
const TARGET = path.join(ROOT, 'repo');
const HOME = path.join(ROOT, 'home');
for (const d of [path.join(TARGET, 'src'), path.join(TARGET, '.git'), path.join(HOME, 'memory')]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(TARGET, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://example.com/a.git\n');
writeFileSync(path.join(HOME, 'memory', '결정로그.md'), '# 결정 로그\n- 11/26 A안\n');

const trusted: MissionConfig = {
  id: 'm1', name: '시험', zone: 'work', home: HOME, targets: [TARGET], readonlyRefs: [], rulesFiles: [], rolesDir: path.join(HOME, 'roles'),
  roleDirs: [], roles: ['w'], reviewerRoles: [], stagePolicy: 'approval', directWriteDirs: [], trustRepo: true, connectors: ['pg'],
};
const runsDir = path.join(ROOT, 'rano', 'runs');
const config = {
  rootDir: path.join(ROOT, 'rano'), authMethod: 'max', models: { rano: 'x', repoLeader: 'x', member: 'x' }, blocked: ['**/.env'],
  memoryDir: path.join(ROOT, 'rano', 'memory'), memoryFiles: [], autoCommit: false, runsDir, missions: [trusted], raw: {},
  connectors: { pg: { name: 'pg', label: '운영도구' } },
} as unknown as RanoConfig;
const TMP = missionTmpDir(config, 'm1');
mkdirSync(TMP, { recursive: true });

const ENGLISH_CARD =
  'I applied option 1-B (extra contracts included) and 2-B (skip the range check) to the exception items. Of the 70 remaining urgent items, the number returning as candidates went from 11 to 67, and 가나다 is included.';

test('영어로 쓴 글을 알아본다 (코드 이름·경로·약어가 섞인 한국어 글은 한국어로 본다)', () => {
  assert.equal(looksEnglish(ENGLISH_CARD), true);
  assert.equal(looksEnglish('Now updating the tests: the 가나다2 expectation changes because IQR is skipped.', 20), true);
  for (const ko of [
    '1-B·2-B 예외를 예외 대상에 반영했어요. 남은 긴급 70곳 중 후보로 돌아오는 곳이 11곳에서 67곳으로 늘었어요.',
    'src/lib/report/extractCandidates.ts 의 matchesException 함수에서 IQR 단계를 건너뛰게 고쳤어요. SAMPLE develop 에 push 했어요.',
    '`npx tsc --noEmit` 와 `npm test` 를 돌려 통과를 확인했어요 (sample_slot, sample_model 표는 읽기만).',
    'OK',
  ])
    assert.equal(looksEnglish(ko), false, ko);
  assert.deepEqual(englishFields({ 제목: '1-B·2-B 적용 범위', '무엇을(what)': ENGLISH_CARD, '왜(why)': '운영 후보 수가 크게 늘어서' }), ['무엇을(what)']);
});

test('외부 연결 도구 이름을 한국어로 보인다', () => {
  assert.equal(connectorToolLabel('run_app_command'), '앱 명령 실행');
  assert.equal(connectorToolLabel('get_app_build_status'), '앱 빌드 상태 보기');
  assert.equal(connectorToolLabel('list_app_object_storage_objects'), '앱 파일 저장소 파일 목록 보기');
  assert.equal(connectorToolLabel('start_app_endpoint_check'), '앱 주소 확인 시작');
  assert.equal(connectorToolLabel('confluence_update_page'), 'confluence 페이지 고치기');
  assert.equal(connectorToolLabel('jira_get_all_projects'), 'jira 모든 프로젝트 보기');
  const d = decideConnectorTool(config, trusted, 'mcp__pg__run_app_command', { app_name: 'web', command: 'ls' });
  assert.equal(d?.ask?.title, '운영도구에 쓰기: 앱 명령 실행');
});

test('파일 저장소 목록 보기는 읽기로 본다 (파일 내용 읽기·환경 변수는 그대로 묻는다)', () => {
  assert.equal(isConnectorReadTool('list_app_object_storage_objects'), true);
  assert.equal(isConnectorSensitiveRead('list_app_object_storage_objects'), false);
  assert.equal(isConnectorReadTool('get_app_object_storage_object'), false);
  assert.equal(isConnectorSensitiveRead('get_app_object_storage_object'), true);
  assert.equal(isConnectorReadTool('get_app_env_vars'), false);
  assert.equal(isConnectorReadTool('put_app_object_storage_object'), false);
  assert.equal(isConnectorReadTool('list_kms_metadata'), false);
});

const NODE_READ = [
  "cat > /tmp/f1e8b.js <<'EOF'",
  "const { PrismaClient } = require('@prisma/client');",
  'const p = new PrismaClient();',
  '(async () => {',
  '  const out = await p.$transaction(async (tx) => {',
  "    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');",
  '    const slot = await tx.$queryRawUnsafe("SELECT dt, count(*) AS rows, max(\\"createdAt\\") AS loaded_at, max(\\"updatedAt\\") u FROM sample_slot GROUP BY dt");',
  '    return { slot };',
  '  }, { timeout: 50000 });',
  '  console.log(JSON.stringify(out));',
  '  await p.$disconnect();',
  '})();',
  'EOF',
  'cd /app && NODE_PATH=/app/node_modules node /tmp/f1e8b.js 2>&1 | head -200',
].join('\n');
const PY_READ = [
  "cd /app 2>/dev/null || true; python3 - <<'EOF'",
  'import os',
  'from sqlalchemy import text',
  'from apps.db import get_engine',
  "rev = os.getenv('REVISION', 'master')",
  'with get_engine("prd").connect() as c:',
  '    c.execute(text("SET TRANSACTION READ ONLY"))',
  '    c.execute(text("SET LOCAL statement_timeout = 10000"))',
  '    print(c.execute(text("select column_name from information_schema.columns where table_name=\'sample_staging\'")).fetchall())',
  'EOF',
].join('\n');

test('운영 앱 안 읽기 전용 조회 꼴을 알아본다', () => {
  const q = (command: string, extra: Record<string, unknown> = {}) => appReadQuery(trusted, 'mcp__pg__run_app_command', { app_name: 'web-app', command, ...extra });
  assert.deepEqual(q(NODE_READ, { timeout_seconds: 120, max_output_bytes: 200000 }), { app: 'web-app', files: { '/tmp/f1e8b.js': true } });
  assert.deepEqual(q(PY_READ), { app: 'web-app', files: {} });
  // 실제로 쓰인 꼴: timeout 붙이기, 결과를 /tmp 에 담아 읽기, 인자 주기, | tail
  assert.ok(q(NODE_READ.replace('node /tmp/f1e8b.js 2>&1 | head -200', 'timeout 140 node /tmp/f1e8b.js list 20261125 > /tmp/out.json 2>&1; wc -c /tmp/out.json; head -c 200000 /tmp/out.json')));
  assert.ok(q(NODE_READ.replace('| head -200', '| tail -40')));
  // 나눠서 하기: 먼저 담고(돌리지 않음), 덧붙이고, 다음 명령에서 돌리기 — 앞서 확인된 파일만
  const lines = NODE_READ.split('\n');
  const firstHalf = [...lines.slice(0, 5), 'EOF'].join('\n'); // 읽기 전용 선언 앞까지만 담음
  const a = q(firstHalf);
  assert.deepEqual(a?.files, { '/tmp/f1e8b.js': false });
  assert.equal(appReadQuery(trusted, 'mcp__pg__run_app_command', { app_name: 'web-app', command: 'cd /app && node /tmp/f1e8b.js' }, a?.files), null, '읽기 전용 선언이 아직 없는 스크립트는 돌리지 못한다');
  const more = ["cat >> /tmp/f1e8b.js <<'EOF'", ...lines.slice(5, 12), 'EOF'].join('\n');
  const b = appReadQuery(trusted, 'mcp__pg__run_app_command', { app_name: 'web-app', command: more }, a?.files);
  assert.deepEqual(b?.files, { '/tmp/f1e8b.js': true });
  assert.ok(appReadQuery(trusted, 'mcp__pg__run_app_command', { app_name: 'web-app', command: 'ls -la /tmp/f1e8b.js && cd /app && NODE_PATH=/app/node_modules node /tmp/f1e8b.js 20261109' }, b?.files));
  const cut = appReadQuery(trusted, 'mcp__pg__run_app_command', { app_name: 'web-app', command: ["head -c 4671 /tmp/f1e8b.js > /tmp/b.js && cat >> /tmp/b.js <<'EOF'", 'console.log(1);', 'EOF', 'cd /app && node /tmp/b.js; wc -l /tmp/rows.txt'].join('\n') }, b?.files);
  assert.deepEqual(cut?.files, { '/tmp/b.js': true });
  assert.equal(q('cd /app && ls -la /tmp/x.txt'), null, '스크립트와 상관없는 명령은 이 꼴이 아니다');
  assert.equal(q("cat > /tmp/x.sh <<'EOF'\nrm -rf /app\nEOF\nnode /tmp/x.sh"), null);
  assert.deepEqual(q(["cd /app && NODE_PATH=/app/node_modules node - <<'EOF'", "await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY'); await tx.$queryRawUnsafe(\"SELECT 1\");", 'EOF'].join('\n')), { app: 'web-app', files: {} });
  const bad: [string, string][] = [
    ['읽기 전용 선언 없음', NODE_READ.replace("await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');", '')],
    ['바꾸는 SQL', NODE_READ.replace('SELECT dt, count(*)', 'UPDATE sample_slot SET dt = 1; SELECT dt, count(*)')],
    ['지우는 SQL', NODE_READ.replace('SELECT dt', 'DELETE FROM t; SELECT dt')],
    ['ORM 쓰기', NODE_READ.replace('return { slot };', 'await tx.user.update({ where: { id: 1 }, data: {} }); return { slot };')],
    ['다른 원문 실행', NODE_READ.replace('return { slot };', "await tx.$executeRawUnsafe('VACUUM'); return { slot };")],
    ['환경 값 보기', NODE_READ.replace('console.log(JSON.stringify(out));', 'console.log(process.env);')],
    ['다른 프로그램 실행', NODE_READ.replace('console.log(JSON.stringify(out));', "require('child_process').execSync('id');")],
    ['파일 쓰기', NODE_READ.replace('console.log(JSON.stringify(out));', "require('fs').writeFileSync('/app/x', 'y');")],
    ['인터넷', PY_READ.replace('import os', 'import os, urllib.request')],
    ['앞에서 만든 파일 돌리기', 'cd /app && node /tmp/old.js'],
    ['앞 파일 잘라 붙이기', ["head -c 4671 /tmp/a.js > /tmp/b.js && cat >> /tmp/b.js <<'EOF'", "await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');", 'EOF', 'node /tmp/b.js'].join('\n')],
    ['뒤에서 돌리기', NODE_READ.replace('node /tmp/f1e8b.js 2>&1 | head -200', 'node /tmp/f1e8b.js &')],
    ['셸 확장', NODE_READ.replace('cd /app &&', 'cd /app && echo $(id) &&')],
    ['따옴표 없는 heredoc', NODE_READ.replace("<<'EOF'", '<<EOF')],
    ['/tmp 밖에 담기', NODE_READ.replace(/\/tmp\/f1e8b\.js/g, '/app/f1e8b.js')],
    ['다른 명령 섞기', `${NODE_READ}; rm -rf /app/data`],
    ['읽기 쓰기 거래로 되돌리기', NODE_READ.replace('return { slot };', 'await tx.$queryRawUnsafe("SET TRANSACTION READ WRITE"); return { slot };')],
  ];
  for (const [name, c] of bad) assert.equal(q(c), null, name);
  assert.equal(appReadQuery(trusted, 'mcp__pg__run_app_command', { app_name: 'web-app', command: NODE_READ, other: 1 }), null);
  assert.equal(appReadQuery({ ...trusted, trustRepo: false }, 'mcp__pg__run_app_command', { app_name: 'web-app', command: NODE_READ }), null);
  assert.equal(appReadQuery(trusted, 'mcp__pg__update_app_env_vars', { app_name: 'web-app', command: NODE_READ }), null);
});

/** 승인함 흉내: 올라온 카드를 모으고 모두 승인한다 */
function fakeApprovals() {
  const cards: { title: string; what: string; rememberKey?: string }[] = [];
  const api = {
    request: async (r: { title: string; what: string; rememberKey?: string }) => {
      cards.push(r);
      return { id: String(cards.length), decision: 'approve' as const };
    },
    isGranted: () => false,
    list: () => [],
  } as unknown as ApprovalQueueApi;
  return { cards, api };
}
const opts = { signal: new AbortController().signal, suggestions: [], toolUseID: 'x' } as never;

test('운영 앱 안 읽기 조회: 한 번 승인하면 그 과제 동안 같은 앱은 다시 묻지 않는다 (다른 앱·다른 꼴·다음 과제는 묻는다)', async () => {
  const { cards, api } = fakeApprovals();
  const g = new LeaderGuard({ config, mission: trusted, log: () => {}, approvals: api });
  g.setTask({ id: 't1', title: '운영 확인' });
  const call = (app: string, command: string) => (g.canUseTool as CanUseTool)('mcp__pg__run_app_command', { app_name: app, command }, opts);
  assert.equal((await call('web-app', NODE_READ))?.behavior, 'allow');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, '운영도구 운영 앱 안에서 읽기 조회: web-app');
  assert.match(cards[0].what, /다시 묻지 않아요/);
  assert.equal(cards[0].rememberKey, undefined); // 도구 전체를 기억하는 체크 칸은 붙이지 않는다
  await call('web-app', PY_READ);
  await call('web-app', NODE_READ.replace('GROUP BY dt', 'GROUP BY dt ORDER BY dt'));
  await call('web-app', 'cd /app && NODE_PATH=/app/node_modules node /tmp/f1e8b.js 20261109'); // 앞에서 확인된 스크립트 다시 돌리기
  assert.equal(cards.length, 1, '같은 앱의 읽기 조회는 다시 묻지 않음');
  await call('web-app', 'cd /app && node /tmp/other.js');
  assert.equal(cards.length, 2, '확인되지 않은 스크립트는 묻는다');
  cards.pop();
  await call('batch-app', PY_READ);
  assert.equal(cards.length, 2, '다른 앱은 묻는다');
  await call('web-app', NODE_READ.replace('SELECT dt', 'DELETE FROM t; SELECT dt'));
  assert.equal(cards.length, 3, '읽기 꼴이 아니면 묻는다');
  assert.match(cards[2].title, /에 쓰기/);
  g.setTask({ id: 't2', title: '다음 과제' });
  await call('web-app', NODE_READ);
  assert.equal(cards.length, 4, '다음 과제에서는 다시 묻는다');
});

test('미션 기억 파일에 덧붙이기만 하는 쓰기는 묻지 않는다 (고치기·지우기·다른 곳은 묻는다)', async () => {
  const log = path.join(HOME, 'memory', '결정로그.md');
  assert.equal(memoryAppend(trusted, 'Edit', { old_string: '- 11/26 A안\n', new_string: '- 11/26 A안\n- 12/01 B안\n' }, [log]), true);
  assert.equal(memoryAppend(trusted, 'Edit', { old_string: '- 11/26 A안', new_string: '- 11/26 C안' }, [log]), false);
  assert.equal(memoryAppend(trusted, 'Edit', { old_string: '- 11/26 A안\n', new_string: '' }, [log]), false);
  assert.equal(memoryAppend(trusted, 'Edit', { old_string: 'A', new_string: 'AB', replace_all: true }, [log]), false);
  assert.equal(memoryAppend(trusted, 'Write', { content: '# 새 기억\n' }, [path.join(HOME, 'memory', '새기억.md')]), true);
  assert.equal(memoryAppend(trusted, 'Write', { content: '# 결정 로그\n- 11/26 A안\n- 12/01 B안\n' }, [log]), true);
  assert.equal(memoryAppend(trusted, 'Write', { content: '# 결정 로그\n- 12/01 B안만 남기고 앞 내용은 아주 길게 새로 씀\n' }, [log]), false);
  assert.equal(memoryAppend(trusted, 'Write', { content: 'x' }, [path.join(HOME, 'charter.md')]), false);
  assert.equal(memoryAppend(trusted, 'Write', { content: 'x' }, [path.join(HOME, 'memory', 'sub', 'a.md')]), false);
  assert.equal(memoryAppend(trusted, 'Write', { content: 'x' }, [path.join(HOME, 'memory', 'run.sh')]), false);

  const { cards, api } = fakeApprovals();
  const g = new LeaderGuard({ config, mission: trusted, log: () => {}, approvals: api });
  g.setTask({ id: 't1', title: '기억' });
  const edit = (input: Record<string, unknown>) => (g.canUseTool as CanUseTool)('Edit', input, opts);
  await edit({ file_path: log, old_string: '- 11/26 A안\n', new_string: '- 11/26 A안\n- 12/01 B안\n' });
  assert.equal(cards.length, 0);
  await edit({ file_path: log, old_string: '- 11/26 A안', new_string: '- 11/26 C안' });
  assert.equal(cards.length, 1);
  // 믿는 미션이 아니면 덧붙이기도 묻는다
  const plain = { ...trusted, trustRepo: false };
  const g2 = new LeaderGuard({ config: { ...config, missions: [plain] }, mission: plain, log: () => {}, approvals: api });
  g2.setTask({ id: 't1', title: '기억' });
  g2.markTeamApproved('t1');
  await (g2.canUseTool as CanUseTool)('Edit', { file_path: log, old_string: '- 11/26 A안\n', new_string: '- 11/26 A안\n- 12/01 B안\n' }, opts);
  assert.equal(cards.length, 2);
});

async function judge(g: LeaderGuard, command: string): Promise<'allow' | 'ask' | 'deny'> {
  const r = await (g.canUseTool as CanUseTool)('Bash', { command }, opts);
  if (!r || r.behavior === 'allow') return 'allow';
  return 'message' in r && String(r.message).includes('승인함이 연결되지 않아') ? 'ask' : 'deny';
}

test('믿는 미션: 이 맥 안 화면을 임시 폴더에 받아 보기, 원격 가지 이름 읽기, 작성자 이름 읽기는 묻지 않는다', async () => {
  const g = new LeaderGuard({ config, mission: trusted, log: () => {} });
  g.setTask({ id: 't1', title: '시험' });
  for (const c of [
    `curl -s -o ${TMP}/jn.html -w "%{http_code}\\n" --max-time 60 http://localhost:8080/web-app/lab/`,
    'curl -s http://localhost:8080/api/health',
    'git ls-remote --heads origin',
    'git config user.name',
    'git config --get user.email',
  ])
    assert.equal(await judge(g, c), 'allow', c);
  for (const c of [
    `curl -s -o ${ROOT}/out.html http://localhost:8080/`, // 작업 폴더 밖에 받기
    'curl -s -X POST http://localhost:8080/api/run', // 보내기
    `curl -s -c ${TMP}/cookies.txt http://localhost:8080/`, // 쿠키 파일
    `curl -s -o ${TMP}/x.html https://example.com/`, // 승인받지 않은 사이트
    'git ls-remote https://example.com/other.git', // 등록되지 않은 원격
    'git ls-remote --upload-pack=evil origin',
    'git config remote.origin.url', // 원격 주소(토큰이 있을 수 있음)
    'git config user.name someone', // 설정 바꾸기
    'git config --global user.name',
  ])
    assert.equal(await judge(g, c), 'ask', c);
});

test('리더가 영어로 말하면 다음 도구 직후 한국어 안내를 한 번 준다 (과제마다 4번까지)', () => {
  const g = new LeaderGuard({ config, mission: trusted, log: () => {} });
  g.setTask({ id: 't1', title: '시험' });
  assert.equal(g.takeLanguageNudge(), '');
  g.noteText('leader', '코드를 읽고 있어요.');
  assert.equal(g.takeLanguageNudge(), '');
  g.noteText('leader', 'Now running the read-only query on the production app.');
  assert.match(g.takeLanguageNudge(), /한국어/);
  assert.equal(g.takeLanguageNudge(), '', '같은 말로 두 번 주지 않는다');
  for (let i = 0; i < 6; i++) {
    g.noteText('leader', 'Next I am running the tests for the files I changed.');
    g.takeLanguageNudge();
  }
  g.noteText('leader', 'Still speaking English here for a while longer.');
  assert.equal(g.takeLanguageNudge(), '', '4번을 넘기면 더 주지 않는다');
  g.setTask({ id: 't2', title: '다음' });
  g.noteText('leader', 'Starting the next task in English again.');
  assert.match(g.takeLanguageNudge(), /한국어/);
  // 팀원의 말은 보지 않는다
  g.noteText('agent-1', 'I am a member speaking English for some reason.', 'w');
  assert.equal(g.takeLanguageNudge(), '');
});

test('기억 파일이 한도를 넘게 길어지는 고치기는 받지 않는다 (줄이는 고치기는 받는다)', () => {
  assert.equal(memoryGrowthProblem('missions.md', 1000, 1200), null);
  assert.equal(memoryGrowthProblem('missions.md', HARD_LIMIT - 10, HARD_LIMIT), null);
  assert.match(memoryGrowthProblem('missions.md', HARD_LIMIT - 10, HARD_LIMIT + 50) ?? '', /update_memory/);
  assert.match(memoryGrowthProblem('missions.md', 32000, 32100) ?? '', /3~5줄/);
  assert.equal(memoryGrowthProblem('missions.md', 32000, 20000), null);
  assert.equal(memoryGrowthProblem('missions.md', 32000, 32000), null);
});

test('연결 실패 이유를 쉬운 말로 바꾼다', () => {
  assert.match(connectorFailReason('Connection timed out after 12000ms'), /제때 답하지/);
  assert.match(connectorFailReason('getaddrinfo ENOTFOUND wiki.example.com'), /주소를 찾지/);
  assert.match(connectorFailReason('HTTP 401 Unauthorized'), /로그인/);
  assert.match(connectorFailReason(undefined), /이유를 받지 못했어요/);
});

test('오래된 임시 파일만 고른다 (과제가 도는 미션·바로가기는 뺀다)', () => {
  const runs = path.join(ROOT, 'scan', 'runs');
  const a = path.join(runs, 'tmp', 'a');
  const b = path.join(runs, 'tmp', 'b');
  mkdirSync(path.join(a, 'sub'), { recursive: true });
  mkdirSync(b, { recursive: true });
  const now = Date.now();
  const old = new Date(now - 20 * 86_400_000);
  const mk = (f: string, aged: boolean) => {
    writeFileSync(f, 'x'.repeat(1000));
    if (aged) utimesSync(f, old, old);
  };
  mk(path.join(a, 'old.txt'), true);
  mk(path.join(a, 'sub', 'old2.js'), true);
  mk(path.join(a, 'new.txt'), false);
  mk(path.join(b, 'old.txt'), true);
  const r = scanTmp(runs, 14, [], now);
  assert.equal(r.totalFiles, 4);
  assert.deepEqual(r.oldFiles.map((f) => path.relative(runs, f)).sort(), ['tmp/a/old.txt', 'tmp/a/sub/old2.js', 'tmp/b/old.txt']);
  assert.equal(r.oldBytes, 3000);
  const busy = scanTmp(runs, 14, ['a'], now);
  assert.deepEqual(busy.oldFiles.map((f) => path.relative(runs, f)), ['tmp/b/old.txt']);
  assert.equal(scanTmp(path.join(ROOT, 'none'), 14).totalFiles, 0);
});
