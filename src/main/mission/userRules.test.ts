// 맞춤 조각 ③ 승인 규칙 시험: 규칙 다듬기와 견주기(글자만 보고 판단, 예외 없음)
// 실행: npm test
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MissionApprovalRules, UserRule } from '../../shared/types.js';
import { LEADER_MCP_NAME, MEMORY_MCP_NAME, MISSION_MCP_NAME, ORG_MCP_NAME, TODO_MCP_NAME } from '../../shared/types.js';
import {
  APP_MCP_SERVERS,
  findUserRule,
  isGuardInternalTool,
  isShapeKey,
  matchPathPattern,
  matchRule,
  MAX_RULES,
  patternCore,
  normalizeRule,
  normalizeRules,
  ruleSummary,
  TRUST_SHAPES,
} from './userRules.js';

const rule = (tool: UserRule['tool'], pattern: string, name = '시험'): UserRule => ({ name, tool, pattern });
const bash = (command: unknown) => ({ toolName: 'Bash', input: { command } as Record<string, unknown> });
const GARBAGE: unknown[] = [undefined, null, 0, 1, NaN, '', 'x', true, [], [1, 2], {}, { ask: 1 }, { ask: 'x', deny: {}, off: 3 }, () => 1, Symbol('s'), new Date(), { name: {}, tool: [], pattern: 5 }];

test('규칙 다듬기: 이름·대상·꼴이 모두 있어야 하고 길이를 지킨다', () => {
  assert.deepEqual(normalizeRule({ name: ' 배포  전 ', tool: 'bash', pattern: ' npm   publish ' }), { ok: true, rule: { name: '배포 전', tool: 'bash', pattern: 'npm publish' } });
  // 제어 문자는 빈칸으로
  assert.deepEqual(normalizeRule({ name: 'a\u0000b\nc', tool: 'write', pattern: '*.sql\u0007' }), { ok: true, rule: { name: 'a b c', tool: 'write', pattern: '*.sql' } });
  // 그 밖의 칸은 버린다
  const extra = normalizeRule({ name: 'n', tool: 'read', pattern: 'p', allow: true, kind: 'allow' });
  assert.deepEqual(extra, { ok: true, rule: { name: 'n', tool: 'read', pattern: 'p' } });
  for (const bad of [
    { tool: 'bash', pattern: 'x' },
    { name: '', tool: 'bash', pattern: 'x' },
    { name: '   ', tool: 'bash', pattern: 'x' },
    { name: 'n', tool: 'bash' },
    { name: 'n', tool: 'bash', pattern: '' },
    { name: 'n', tool: 'bash', pattern: ' \n\t ' },
    { name: 'n', tool: 'shell', pattern: 'x' },
    { name: 'n', tool: 'allow', pattern: 'x' },
    { name: 'n', pattern: 'x' },
    { name: 'n'.repeat(41), tool: 'bash', pattern: 'x' },
    { name: 'n', tool: 'bash', pattern: 'x'.repeat(121) },
    { name: 5, tool: 'bash', pattern: 'x' },
  ]) {
    const r = normalizeRule(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(!r.ok && r.message.length > 0);
  }
  assert.equal(normalizeRule({ name: 'n'.repeat(40), tool: 'connector', pattern: 'x'.repeat(120) }).ok, true);
  for (const g of GARBAGE) assert.equal(normalizeRule(g).ok, false);
});

test('설정 읽기: 엉뚱한 값은 빈 묶음, 잘못된 항목은 버리고, 같은 이름은 앞의 것만', () => {
  for (const g of GARBAGE) {
    const r = normalizeRules(g);
    assert.deepEqual(r, { ask: [], deny: [], off: [] });
  }
  const r = normalizeRules({
    ask: [{ name: 'a', tool: 'bash', pattern: 'x' }, null, 'x', { name: 'a', tool: 'bash', pattern: 'y' }, { name: 'b', tool: 'nope', pattern: 'y' }, { name: 'c', tool: 'write', pattern: '*.sql' }],
    deny: [{ name: 'a', tool: 'read', pattern: '*.pem' }, { name: '', tool: 'read', pattern: 'x' }],
    off: ['git-fetch', 'nope', 3, 'git-fetch', 'repo-write', null],
    allow: [{ name: 'z', tool: 'bash', pattern: '*' }],
  });
  assert.deepEqual(r, {
    ask: [{ name: 'a', tool: 'bash', pattern: 'x' }, { name: 'c', tool: 'write', pattern: '*.sql' }],
    deny: [{ name: 'a', tool: 'read', pattern: '*.pem' }], // 이름 겹침은 같은 종류 안에서만 본다
    off: ['git-fetch', 'repo-write'],
  });
  assert.deepEqual(Object.keys(r).sort(), ['ask', 'deny', 'off']); // 다른 열쇠(allow 등)는 생기지 않는다
  // 꺼내 볼 때 던지는 값
  const boom = new Proxy({}, { get: () => { throw new Error('x'); } });
  assert.deepEqual(normalizeRules(boom), { ask: [], deny: [], off: [] });
  assert.deepEqual(normalizeRules({ ask: [boom], deny: [], off: [boom] }), { ask: [], deny: [], off: [] });
});

test('설정 읽기: 종류마다 MAX_RULES 개까지', () => {
  assert.equal(MAX_RULES, 30);
  const many = Array.from({ length: 80 }, (_, i) => ({ name: `r${i}`, tool: 'bash', pattern: `p${i}` }));
  const r = normalizeRules({ ask: many, deny: many });
  assert.equal(r.ask.length, 30);
  assert.equal(r.deny.length, 30);
  assert.equal(r.ask[29].name, 'r29');
  // 아주 긴 엉뚱한 목록도 금방 끝난다
  const huge = normalizeRules({ ask: new Array(200_000).fill(7), off: new Array(200_000).fill('nope') });
  assert.deepEqual(huge, { ask: [], deny: [], off: [] });
});

test('꼴 목록: 열쇠는 겹치지 않는 소문자-줄표 이름이고 쉬운 말이 붙어 있다', () => {
  assert.ok(TRUST_SHAPES.length >= 15);
  assert.equal(new Set(TRUST_SHAPES.map((s) => s.key)).size, TRUST_SHAPES.length);
  for (const s of TRUST_SHAPES) {
    assert.match(s.key, /^[a-z]+(-[a-z]+)*$/);
    assert.ok(s.label.length > 0 && s.hint.length > 0);
    assert.equal(isShapeKey(s.key), true);
  }
  for (const k of ['', 'nope', 'toString', 'constructor', '__proto__', 3, null, undefined]) assert.equal(isShapeKey(k), false);
});

test('명령 규칙: 빈칸을 모은 명령 글에 들어 있으면 걸린다(대소문자 가림, * 는 아무 글자)', () => {
  const r = rule('bash', 'npm publish');
  for (const c of ['npm publish', 'cd x && npm  publish --tag beta', 'npm\tpublish', 'npm\n  publish', 'echo a; npm publish', 'xnpm publishx', 'npm "publish"', "npm 'publish'", 'npm pu\\blish', '"npm" publish'])
    assert.equal(matchRule(r, bash(c)), true, c);
  for (const c of ['npm run publish', 'NPM PUBLISH', 'npm Publish', 'npmpublish', 'publish npm', '', ' ']) assert.equal(matchRule(r, bash(c)), false, c);
  // 별표
  const g = rule('bash', 'git push*--force');
  for (const c of ['git push --force', 'git push origin main --force', 'git push  -u origin x --force-with-lease']) assert.equal(matchRule(g, bash(c)), true, c);
  for (const c of ['git push', '--force git push', 'git pull --force']) assert.equal(matchRule(g, bash(c)), false, c);
  // 꼴 안의 빈칸도 모은다
  assert.equal(matchRule(rule('bash', 'rm   -rf'), bash('rm -rf build')), true);
  // 별표뿐이면 모든 명령
  for (const p of ['*', '**']) assert.equal(matchRule(rule('bash', p), bash('ls')), true, p);
  // 한글 자모가 풀린 글도 같게 본다
  assert.equal(matchRule(rule('bash', '보고서'.normalize('NFC')), bash(`cat ${'보고서'.normalize('NFD')}.md`)), true);
  // 명령이 글이 아니거나 다른 도구면 걸리지 않는다
  for (const v of [undefined, null, 5, {}, ['npm publish']]) assert.equal(matchRule(r, bash(v)), false);
  assert.equal(matchRule(r, { toolName: 'Write', input: { file_path: '/a/npm publish', content: 'npm publish' } }), false);
  assert.equal(matchRule(r, { toolName: 'bash', input: { command: 'npm publish' } }), false);
  // 정규식 글자는 글자 그대로
  assert.equal(matchRule(rule('bash', 'a.b'), bash('axb')), false);
  assert.equal(matchRule(rule('bash', 'a.b(c)[d]+?^$|'), bash('run a.b(c)[d]+?^$| now')), true);
});

test('경로 꼴: 파일 이름만, 뒤쪽 어디서든, 절대 경로', () => {
  // / 가 없는 꼴 → 파일 이름만
  assert.equal(matchPathPattern('*.sql', '/repo/db/a.sql'), true);
  assert.equal(matchPathPattern('*.sql', '/repo/db/a.sql.bak'), false);
  assert.equal(matchPathPattern('*.sql', '/repo/x.sql/readme.md'), false); // 폴더 이름에는 걸리지 않는다
  assert.equal(matchPathPattern('package.json', '/repo/web/package.json'), true);
  assert.equal(matchPathPattern('package.json', '/repo/web/package.json5'), false);
  assert.equal(matchPathPattern('*', '/repo/a'), true);
  assert.equal(matchPathPattern('a*b*c', '/x/aXXbYYc'), true);
  assert.equal(matchPathPattern('a*b*c', '/x/aXXcYYb'), false);
  // ** 마디 → 폴더 0개 이상
  for (const p of ['/repo/db/migrations/001.sql', '/repo/migrations/a/b/c.txt', '/migrations/x', '/repo/migrations']) assert.equal(matchPathPattern('**/migrations/**', p), true, p);
  for (const p of ['/repo/db/migrations2/001.sql', '/repo/db/my-migrations/x', '/repo/migrations.md']) assert.equal(matchPathPattern('**/migrations/**', p), false, p);
  // / 가 든 상대 꼴 → 뒤쪽 어디서든
  assert.equal(matchPathPattern('migrations/*.sql', '/repo/db/migrations/001.sql'), true);
  assert.equal(matchPathPattern('migrations/*.sql', '/repo/db/migrations/sub/001.sql'), false); // * 는 한 마디 안에서만
  assert.equal(matchPathPattern('db/**/*.sql', '/repo/db/a/b/c.sql'), true);
  assert.equal(matchPathPattern('db/**/*.sql', '/repo/db/c.sql'), true);
  assert.equal(matchPathPattern('db/**/*.sql', '/repo/dbx/c.sql'), false);
  assert.equal(matchPathPattern('src/', '/repo/src'), true);
  // 절대 꼴 → 경로 전체
  assert.equal(matchPathPattern('/repo/*.md', '/repo/a.md'), true);
  assert.equal(matchPathPattern('/repo/*.md', '/x/repo/a.md'), false);
  assert.equal(matchPathPattern('/repo/*.md', '/repo/docs/a.md'), false);
  assert.equal(matchPathPattern('/repo/**', '/repo/docs/a.md'), true);
  assert.equal(matchPathPattern('/repo/**', '/repo'), true);
  assert.equal(matchPathPattern('~/docs/**', path.join(homedir(), 'docs', 'a', 'b.md')), true);
  assert.equal(matchPathPattern('~/docs/**', '~/docs/a.md'), true);
  assert.equal(matchPathPattern('~/docs/**', '/other/docs/a.md'), false);
  // 상대 경로·.. 은 실행 위치 기준으로 푼다
  assert.equal(matchPathPattern('**/migrations/**', 'db/migrations/1.sql', '/repo'), true);
  assert.equal(matchPathPattern('/repo/secret/**', 'src/../secret/key', '/repo'), true);
  assert.equal(matchPathPattern('/repo/secret/**', '../secret/key', '/repo/src'), true);
  assert.equal(matchPathPattern('/repo/src/**', 'src/../secret/key', '/repo'), false);
  // 대소문자·한글 자모는 가리지 않는다(맥 파일 이름)
  assert.equal(matchPathPattern('**/Migrations/**', '/repo/MIGRATIONS/a.SQL'), true);
  assert.equal(matchPathPattern('*.SQL', '/repo/a.sql'), true);
  assert.equal(matchPathPattern('보고서*.md'.normalize('NFC'), `/repo/${'보고서'.normalize('NFD')}-1.md`), true);
  // 빈 값·엉뚱한 값
  assert.equal(matchPathPattern('', '/repo/a'), false);
  assert.equal(matchPathPattern('*.sql', ''), false);
  assert.equal(matchPathPattern('/', '/repo/a'), false);
  // 아주 긴 경로는 걸린 것으로(조이는 쪽), 오래 걸리지 않는다
  assert.equal(matchPathPattern('*.sql', `/${'a'.repeat(5000)}`), true);
  const t0 = Date.now();
  assert.equal(matchPathPattern(`${'*a'.repeat(50)}*b`, `/${'a'.repeat(4000)}`), false);
  assert.equal(matchPathPattern(`${'**/'.repeat(30)}x`, `/${'a/'.repeat(1500)}y`), false);
  assert.ok(Date.now() - t0 < 2000);
});

test('쓰기·읽기 규칙: 도구마다 보는 칸', () => {
  const w = rule('write', '**/migrations/**');
  for (const [tool, key] of [['Write', 'file_path'], ['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']] as const) {
    assert.equal(matchRule(w, { toolName: tool, input: { [key]: '/repo/migrations/a.sql' } }), true, tool);
    assert.equal(matchRule(w, { toolName: tool, input: { [key]: '/repo/src/a.sql' } }), false, tool);
    assert.equal(matchRule(w, { toolName: tool, input: {} }), false, tool);
  }
  assert.equal(matchRule(w, { toolName: 'NotebookEdit', input: { file_path: '/repo/migrations/a.ipynb' } }), false); // 노트북은 notebook_path 만 본다
  // 쓰기 규칙은 읽기·명령에 걸리지 않는다
  assert.equal(matchRule(w, { toolName: 'Read', input: { file_path: '/repo/migrations/a.sql' } }), false);
  assert.equal(matchRule(w, bash('cat /repo/migrations/a.sql')), false);
  assert.equal(matchRule(w, { toolName: 'Write', input: { file_path: 'migrations/a.sql' }, cwd: '/repo/db' }), true);

  const r = rule('read', '*.pem');
  assert.equal(matchRule(r, { toolName: 'Read', input: { file_path: '/repo/key.pem' } }), true);
  assert.equal(matchRule(r, { toolName: 'Read', input: { file_path: '/repo/key.pub' } }), false);
  assert.equal(matchRule(r, { toolName: 'Write', input: { file_path: '/repo/key.pem' } }), false);
  const d = rule('read', '**/secret/**');
  for (const tool of ['Grep', 'Glob']) {
    assert.equal(matchRule(d, { toolName: tool, input: { pattern: 'x', path: '/repo/secret' } }), true, tool);
    assert.equal(matchRule(d, { toolName: tool, input: { pattern: 'x', path: 'secret/deep' }, cwd: '/repo' }), true, tool);
    assert.equal(matchRule(d, { toolName: tool, input: { pattern: 'x', path: '/repo/src' } }), false, tool);
    assert.equal(matchRule(d, { toolName: tool, input: { pattern: 'other/**' } }), false, `${tool}: 찾을 곳도 조건도 상관없으면 걸리지 않는다`);
    assert.equal(matchRule(d, { toolName: tool, input: { pattern: 'x', file_path: '/repo/secret/a' } }), false, tool);
  }
});

test('외부 연결 규칙: 앱이 만든 도구 서버가 아닌 mcp 도구의 이름', () => {
  const del = rule('connector', '*delete*');
  assert.equal(matchRule(del, { toolName: 'mcp__wiki__delete_page', input: {} }), true);
  assert.equal(matchRule(del, { toolName: 'mcp__wiki__page_Delete_all', input: {} }), true); // 대소문자 가리지 않음
  assert.equal(matchRule(del, { toolName: 'mcp__wiki__get_page', input: {} }), false);
  assert.equal(matchRule(del, { toolName: 'mcp__delete__get_page', input: {} }), true); // 이름 전체로도 본다
  // 이름 전체, 연결 뒤 이름, 마지막 __ 뒤 이름
  assert.equal(matchRule(rule('connector', 'mcp__wiki__*'), { toolName: 'mcp__wiki__get_page', input: {} }), true);
  assert.equal(matchRule(rule('connector', 'mcp__wiki__*'), { toolName: 'mcp__tracker__get_page', input: {} }), false);
  assert.equal(matchRule(rule('connector', 'create_page'), { toolName: 'mcp__wiki__create_page', input: {} }), true);
  assert.equal(matchRule(rule('connector', 'create_page'), { toolName: 'mcp__wiki__create_page_draft', input: {} }), false); // 들어 있기가 아니라 전체 맞춤
  assert.equal(matchRule(rule('connector', 'ns__create'), { toolName: 'mcp__wiki__ns__create', input: {} }), true);
  assert.equal(matchRule(rule('connector', 'create'), { toolName: 'mcp__wiki__ns__create', input: {} }), true);
  assert.equal(matchRule(rule('connector', '*'), { toolName: 'mcp__wiki__get_page', input: {} }), true);
  // mcp 가 아닌 도구
  for (const t of ['Bash', 'Read', 'delete', 'mcp_wiki_delete', '']) assert.equal(matchRule(del, { toolName: t, input: {} }), false, t);
  // 연결 규칙은 명령에 걸리지 않고, 명령 규칙은 연결 도구에 걸리지 않는다
  assert.equal(matchRule(rule('bash', 'delete'), { toolName: 'mcp__wiki__delete_page', input: { command: 'delete' } }), false);
});

test('팀원 부르기와 앱이 만든 도구는 어떤 규칙에도 걸리지 않는다', () => {
  // 앱이 만드는 도구 서버 이름이 모두 들어 있어야 한다
  for (const n of [LEADER_MCP_NAME, ORG_MCP_NAME, MISSION_MCP_NAME, MEMORY_MCP_NAME, TODO_MCP_NAME]) assert.ok(APP_MCP_SERVERS.includes(n), n);
  const all: UserRule[] = (['bash', 'write', 'read', 'connector'] as const).flatMap((t) => [rule(t, '*'), rule(t, '**'), rule(t, '**/**')]);
  const internal = ['Agent', 'Task', `mcp__${LEADER_MCP_NAME}__request_approval`, `mcp__${LEADER_MCP_NAME}__propose_commands`, `mcp__${ORG_MCP_NAME}__propose_rule`, `mcp__${LEADER_MCP_NAME}`];
  for (const t of internal) {
    assert.equal(isGuardInternalTool(t), true, t);
    for (const r of all) assert.equal(matchRule(r, { toolName: t, input: { command: 'x', file_path: '/a', path: '/a', notebook_path: '/a' } }), false, `${t} ${r.tool} ${r.pattern}`);
    assert.equal(findUserRule({ ask: all, deny: all, off: [] }, { toolName: t, input: {} }), null);
  }
  // 이름이 비슷할 뿐인 외부 연결은 그대로 본다
  for (const t of [`mcp__${LEADER_MCP_NAME}x__tool`, 'mcp__x-rano-leader__tool', 'mcp__wiki__Agent']) {
    assert.equal(isGuardInternalTool(t), false, t);
    assert.equal(matchRule(rule('connector', '*'), { toolName: t, input: {} }), true, t);
  }
  for (const t of ['Bash', 'Read', 'Write', 'agent', 'mcp__wiki__get']) assert.equal(isGuardInternalTool(t), false, t);
});

test('걸리는 규칙 찾기: 막기가 꼭 묻기보다 먼저, 없으면 null', () => {
  const rules: MissionApprovalRules = {
    ask: [rule('bash', 'npm publish', '배포 묻기'), rule('bash', 'git push', '올리기 묻기')],
    deny: [rule('bash', 'publish --force', '강제 배포 막기'), rule('write', '*.lock', '잠금 파일')],
    off: [],
  };
  assert.deepEqual(findUserRule(rules, bash('npm publish')), { kind: 'ask', rule: rules.ask[0] });
  assert.deepEqual(findUserRule(rules, bash('npm publish --force')), { kind: 'deny', rule: rules.deny[0] });
  assert.deepEqual(findUserRule(rules, bash('git push && npm publish')), { kind: 'ask', rule: rules.ask[0] }); // 같은 종류는 앞의 것
  assert.deepEqual(findUserRule(rules, { toolName: 'Write', input: { file_path: '/r/yarn.lock' } }), { kind: 'deny', rule: rules.deny[1] });
  assert.equal(findUserRule(rules, bash('npm test')), null);
  assert.equal(findUserRule(undefined, bash('npm publish')), null);
  assert.equal(findUserRule({ ask: [], deny: [], off: [] }, bash('npm publish')), null);
  // off 는 규칙 찾기와 상관없다
  assert.equal(findUserRule({ ask: [], deny: [], off: ['git-fetch'] }, bash('git fetch')), null);
});

test('어떤 값이 와도 던지지 않고, 같은 입력에는 같은 답', () => {
  const boom = new Proxy({}, { get: () => { throw new Error('x'); } }) as never;
  const calls: unknown[] = [undefined, null, 5, 'x', {}, { toolName: 5 }, { toolName: 'Bash' }, { toolName: 'Bash', input: null }, { toolName: 'Bash', input: 'x' }, { toolName: 'Write', input: { file_path: {} } }, { toolName: 'Read', input: { file_path: '\u0000' }, cwd: 7 }, boom, { toolName: 'Bash', input: boom }];
  const rules: unknown[] = [undefined, null, 5, {}, { tool: 'bash' }, { tool: 'bash', pattern: 5 }, { tool: 'nope', pattern: 'x' }, boom, rule('bash', '*'), rule('write', '**'), rule('read', '*'), rule('connector', '*')];
  for (const r of rules)
    for (const c of calls) {
      const a = matchRule(r as never, c as never);
      assert.equal(typeof a, 'boolean');
      assert.equal(matchRule(r as never, c as never), a);
    }
  for (const rs of [...GARBAGE, boom, { ask: 5, deny: [boom, null, 3], off: boom }])
    for (const c of calls) {
      const got = findUserRule(rs as never, c as never);
      assert.ok(got === null || got.kind === 'deny' || got.kind === 'ask');
    }
});

test('쉬운 말 한 줄', () => {
  assert.equal(ruleSummary('ask', rule('bash', 'npm publish')), '명령에 ‘npm publish’가 들면 꼭 물어요');
  assert.equal(ruleSummary('deny', rule('write', '**/migrations/**')), '경로가 ‘**/migrations/**’ 꼴인 파일은 쓰지 못하게 막아요');
  for (const k of ['ask', 'deny'] as const) for (const t of ['bash', 'write', 'read', 'connector'] as const) assert.match(ruleSummary(k, rule(t, 'x')), k === 'ask' ? /꼭 물어요$/ : /막아요$/);
});

test('경로 꼴의 알맹이: 앞뒤 ** 를 떼고, 별표 아닌 글자가 3자 넘어야 쓴다', () => {
  assert.equal(patternCore('**/migrations/**'), 'migrations');
  assert.equal(patternCore('**/**/db/migrations/**/**'), 'db/migrations');
  assert.equal(patternCore('*.pem'), '*.pem');
  assert.equal(patternCore('db/**/*.SQL'), 'db/*/*.sql');
  assert.equal(patternCore('~/docs/**'), '~/docs');
  for (const p of ['*', '**', '**/**', '*.c', 'ab', '**/a*b/**', '', ' ']) assert.equal(patternCore(p), null, p);
  for (const g of [undefined, null, 5, {}]) assert.equal(patternCore(g as never), null);
});

test('경로 규칙의 그물: 명령 글에 경로가 들어 있으면 꼭 묻기로(막기 규칙이어도), 찾기 조건에 들어 있으면 규칙 그대로', () => {
  const mig = rule('write', '**/migrations/**', '이관');
  const pem = rule('read', '*.pem', '열쇠');
  const rules: MissionApprovalRules = { ask: [], deny: [mig, pem], off: [] };
  for (const c of ['echo x > db/migrations/x.sql', "sed -i '' s/a/b/ db/migrations/1.sql", 'cp a.sql db/migrations/', 'mv db/migrations/a db/b', 'echo x | tee db/Migrations/x.sql', 'cat "db/migra"tions/x'])
    assert.deepEqual(findUserRule(rules, bash(c)), { kind: 'ask', rule: mig, via: 'command' }, c);
  for (const c of ['cat secrets/key.pem', 'grep -r token --include=*.pem .', 'openssl x509 -in A.PEM'])
    assert.deepEqual(findUserRule(rules, bash(c)), { kind: 'ask', rule: pem, via: 'command' }, c);
  for (const c of ['npm test', 'ls src', 'git status', 'cat src/a.ts', 'echo migrate']) assert.equal(findUserRule(rules, bash(c)), null, c);
  // 꼭 묻기 규칙도 같다. 명령 규칙에 바로 걸리면 그쪽이 먼저(막기는 막기)
  assert.deepEqual(findUserRule({ ask: [mig], deny: [], off: [] }, bash('rm -rf db/migrations')), { kind: 'ask', rule: mig, via: 'command' });
  const direct = rule('bash', 'rm -rf', '지우기');
  assert.deepEqual(findUserRule({ ask: [], deny: [direct, mig], off: [] }, bash('rm -rf db/migrations')), { kind: 'deny', rule: direct });
  // 알맹이가 너무 짧은 꼴은 명령을 보지 않는다
  assert.equal(findUserRule({ ask: [], deny: [rule('write', '*.c'), rule('read', '**')], off: [] }, bash('cc a.c')), null);
  // 명령 규칙·외부 연결 규칙은 이 그물과 상관없다
  assert.equal(findUserRule({ ask: [], deny: [rule('connector', '*migrations*')], off: [] }, bash('ls migrations')), null);
  // 찾기 도구: 조건에 들어 있으면 규칙 종류 그대로(막기는 막기)
  assert.deepEqual(findUserRule(rules, { toolName: 'Grep', input: { pattern: 'BEGIN', path: '/repo', glob: '*.pem' } }), { kind: 'deny', rule: pem });
  assert.deepEqual(findUserRule(rules, { toolName: 'Glob', input: { pattern: '**/*.PEM', path: '/repo' } }), { kind: 'deny', rule: pem });
  const sec = rule('read', '**/secrets/**', '비밀 폴더');
  assert.deepEqual(findUserRule({ ask: [sec], deny: [], off: [] }, { toolName: 'Glob', input: { pattern: 'secrets/*' } }), { kind: 'ask', rule: sec });
  assert.equal(findUserRule(rules, { toolName: 'Grep', input: { pattern: '.pem', path: '/repo' } }), null); // Grep 의 pattern 은 찾는 글이라 보지 않는다
  assert.equal(findUserRule(rules, { toolName: 'Glob', input: { pattern: '**/*.ts', path: '/repo' } }), null);
  assert.equal(findUserRule({ ask: [], deny: [mig], off: [] }, { toolName: 'Glob', input: { pattern: 'migrations/*' } }), null); // 쓰기 규칙은 찾기에 걸리지 않는다
});
