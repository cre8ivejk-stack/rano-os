import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectorLoginResult, describeConnectorStates, isConnectorReadTool } from './readTools.js';

test('외부 연결: 기다리기·조회는 읽기, 실행·배포는 쓰기', () => {
  for (const t of ['wait_for_app_rollout', 'get_app_build_status', 'confluence_get_page']) {
    assert.equal(isConnectorReadTool(t), true, t);
  }
  for (const t of ['run_app_command', 'trigger_app_build', 'get_app_env_vars', 'start_app_endpoint_check']) {
    assert.equal(isConnectorReadTool(t), false, t);
  }
});

test('로그인 결과를 글로 가린다 (0.9.25)', () => {
  assert.equal(connectorLoginResult('Wiki', 'pg', 'Starting authentication…\nAuthenticated with "pg". Its tools are now available', 0, null).ok, true);
  assert.equal(connectorLoginResult('Wiki', 'pg', 'Waiting for authorization…', 0, null).ok, false);
  assert.equal(connectorLoginResult('Wiki', 'pg', '', null, 'SIGTERM').ok, false);
  assert.match(connectorLoginResult('Wiki', 'pg', 'No MCP server named "pg". Configured servers: a', 0, null).message, /설정에 pg 연결이 없어요/);
  assert.equal(connectorLoginResult('Wiki', 'pg', "Couldn't complete authentication for \"pg\": x", 0, null).ok, false);
  assert.equal(connectorLoginResult('Wiki', 'pg', 'Authenticated with "pg"', 1, null).ok, false);
});

test('연결 상태 글에는 본 시각이 붙는다 (0.9.25)', () => {
  const now = Date.parse('2026-12-09T03:00:00Z');
  const s = describeConnectorStates(
    [
      { name: 'a', label: 'A', usedBy: ['m1'], state: 'needsAuth', stateAt: '2026-12-09T02:30:00Z' },
      { name: 'b', label: 'B', usedBy: [], state: 'ok', stateAt: '2026-12-08T22:00:00Z' },
      { name: 'c', label: 'C', usedBy: ['m2'] },
    ],
    now,
  );
  assert.match(s, /A\(a\): 로그인 필요 · 30분 전에 봄/);
  assert.match(s, /B\(b\): 잘 연결됨 · 5시간 전에 봄/);
  assert.match(s, /C\(c\): 앱을 켠 뒤로 아직 본 적 없음/);
  assert.equal(describeConnectorStates([]), '가져온 외부 연결이 없어요.');
});
