// 외부 연결 도구 이름으로 읽기(바로 허용)인지 가린다. electron 없이 쓰이도록 따로 둔다.
// 이름의 단어 하나라도 쓰기 동작이면 승인함으로. 읽기 단어만 있으면 바로. 둘 다 없으면(모르는 도구) 승인함으로.
const WRITE_WORDS = new Set([
  'create', 'update', 'delete', 'remove', 'add', 'edit', 'move', 'upload', 'download', 'transition', 'link', 'post', 'send', 'write', 'set', 'put',
  'archive', 'restore', 'assign', 'apply', 'clear', 'trigger', 'run', 'execute', 'register', 'cleanup', 'reply', 'publish', 'merge', 'close', 'approve',
  'start', 'stop', 'cancel', 'save', 'replace', 'rename', 'submit', 'insert', 'push', 'comment', 'deploy', 'rollback', 'sync', 'import', 'invoke',
  'enable', 'disable', 'report', 'feedback', 'request', 'prepare', 'finalize', 'materialize', 'configure', 'setup', 'repair', 'install', 'migrate',
  'batch', 'reset', 'kill', 'restart', 'grant', 'revoke', 'share', 'invite', 'mark', 'label', 'tag', 'lock', 'unlock', 'pin', 'unpin', 'fork', 'copy', 'smoke',
]);
const READ_WORDS = new Set(['get', 'list', 'search', 'read', 'fetch', 'view', 'find', 'query', 'lookup', 'check', 'inspect', 'describe', 'preview', 'diff', 'validate', 'detect', 'diagnose', 'ask', 'show', 'count', 'status', 'wait']);
const SENSITIVE_WORDS = new Set(['env', 'vars', 'secret', 'secrets', 'kms', 'credential', 'credentials', 'password', 'token', 'tokens', 'url', 'object']);

const STATUS_VERBS = new Set(['get', 'check', 'list', 'show']);
const STATUS_NOUNS = new Set(['deploy', 'run', 'sync', 'import', 'migrate', 'rollback', 'publish', 'install', 'batch', 'restart', 'request']);

/**
 * 외부 연결(MCP) 도구가 읽기만 하는지. 이름의 단어로 판단한다.
 * - 쓰기·민감 단어가 하나라도 있으면 읽기가 아니다.
 * - 앞쪽 서비스 이름(예: confluence_, jira_)을 두 단어까지 건너뛴 다음 첫 동사가 읽기 동사여야 한다.
 * - off: 사용자가 다시 묻게 끈 꼴(맞춤 조각 ③). 'connector-status'·'connector-list' 가 들어 있으면 그 꼴을 읽기로 보지 않는다(묻는 쪽으로만 바뀐다)
 */
export function isConnectorReadTool(tool: string, off?: ReadonlySet<string>): boolean {
  const words = tool.toLowerCase().split(/[_\-]+/).filter(Boolean);
  // 상태 보기(get_app_deploy_status · get_build_status 등): 조회 동사로 시작하고 status 로 끝나면, 가운데의 deploy·build·run 같은 말은 대상 이름이다 (0.9.14)
  if (!off?.has('connector-status') && words.length >= 3 && STATUS_VERBS.has(words[0]) && words[words.length - 1] === 'status' && !words.some((w) => SENSITIVE_WORDS.has(w)) && words.slice(1, -1).every((w) => !WRITE_WORDS.has(w) || STATUS_NOUNS.has(w)))
    return true;
  // 파일 저장소의 파일 "목록"만 보기(list_…_objects): 이름·크기만 나오고 내용은 읽지 않는다 (0.9.22)
  if (!off?.has('connector-list') && words[0] === 'list' && !words.some((w) => WRITE_WORDS.has(w)) && words.every((w) => !SENSITIVE_WORDS.has(w) || w === 'object')) return true;
  if (words.some((w) => WRITE_WORDS.has(w) || SENSITIVE_WORDS.has(w))) return false;
  for (let i = 0; i < Math.min(words.length, 3); i++) {
    if (READ_WORDS.has(words[i])) return true;
  }
  return false;
}

/** 이름은 읽기 동사로 시작하는데 민감한 것(환경 변수·비밀·주소 등)을 읽어서 묻는 도구인지. 쓰기 단어가 있으면 아니다 */
export function isConnectorSensitiveRead(tool: string, off?: ReadonlySet<string>): boolean {
  const words = tool.toLowerCase().split(/[_\-]+/).filter(Boolean);
  if (isConnectorReadTool(tool, off)) return false;
  if (words.some((w) => WRITE_WORDS.has(w)) || !words.some((w) => SENSITIVE_WORDS.has(w))) return false;
  return words.slice(0, 3).some((w) => READ_WORDS.has(w));
}


/** 외부 연결이 붙지 못한 이유를 쉬운 말 한 줄로 (0.9.22). 오류 글이 없으면 흔한 원인을 안내한다 */
export function connectorFailReason(error?: string): string {
  const e = (error ?? '').toLowerCase();
  if (!e.trim()) return '이유를 받지 못했어요. 사내망·VPN 과 연결 프로그램을 확인해 주세요';
  if (/timed? ?out|timeout|etimedout/.test(e)) return '서버가 제때 답하지 않았어요. 사내망·VPN 을 방금 켰다면 잠시 뒤 다시 붙어요';
  if (/enotfound|eai_again|getaddrinfo|dns/.test(e)) return '서버 주소를 찾지 못했어요. 사내망·VPN 이 꺼져 있을 수 있어요';
  if (/econnrefused|econnreset|ehostunreach|enetunreach|socket hang up|network/.test(e)) return '서버에 닿지 않았어요. 사내망·VPN 을 확인해 주세요';
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid[_ ]token|expired/.test(e)) return '서버가 로그인을 받아 주지 않았어요(인증 거부). 잠깐 그럴 수도 있어서 다음 과제에서 다시 붙여 봐요. 계속되면 조직 탭 › 연결에서 확인해 주세요';
  if (/enoent|not found|spawn|command/.test(e)) return '이 맥의 연결 프로그램을 켜지 못했어요(프로그램이 없거나 경로가 바뀜)';
  if (/certificate|ssl|tls/.test(e)) return '보안 인증서 확인에 실패했어요. 사내망·VPN 을 확인해 주세요';
  return '연결 프로그램이 오류를 냈어요. 잠시 뒤 다음 과제에서 다시 붙여 봐요';
}

/** 로그인 프로그램(`claude mcp login`)이 낸 글로 결과를 가린다 (0.9.25). 끝남 번호만으로는 알 수 없어 글을 함께 본다 */
export function connectorLoginResult(label: string, name: string, out: string, code: number | null, signal: string | null): { ok: boolean; message: string } {
  if (signal) return { ok: false, message: '5분 안에 로그인이 끝나지 않아 닫았어요. 다시 눌러 주세요.' };
  if (/No MCP server named/i.test(out)) return { ok: false, message: `이 맥의 Claude Code 설정에 ${name} 연결이 없어요. 터미널에서 claude 를 켜고 /mcp 로 로그인해 주세요.` };
  // 성공하면 "Authenticated with …" 를 낸다. 그 글이 없으면 끝남 번호가 0 이어도 성공으로 보지 않는다
  if (code !== 0 || !/Authenticated with/i.test(out)) return { ok: false, message: `${label} 로그인이 끝나지 않았어요. 사내망·VPN 을 확인하고 다시 눌러 주세요.` };
  return { ok: true, message: `${label} 에 로그인했어요. 다음에 맡기는 과제부터 쓸 수 있어요.` };
}

/** 라노가 읽는 연결 상태 글: 연결마다 앱이 마지막으로 본 상태와 그 시각 (0.9.25) */
export function describeConnectorStates(
  list: { name: string; label: string; usedBy: string[]; state?: 'ok' | 'needsAuth' | 'failed'; stateAt?: string }[],
  now = Date.now(),
): string {
  if (!list.length) return '가져온 외부 연결이 없어요.';
  const WORD = { ok: '잘 연결됨', needsAuth: '로그인 필요', failed: '붙지 못함' } as const;
  const lines = list.map((c) => {
    const used = c.usedBy.length ? `쓰는 미션: ${c.usedBy.join(', ')}` : '쓰는 미션 없음';
    if (!c.state || !c.stateAt) return `- ${c.label}(${c.name}): 앱을 켠 뒤로 아직 본 적 없음 · ${used}`;
    const min = Math.max(0, Math.round((now - new Date(c.stateAt).getTime()) / 60_000));
    const ago = min < 1 ? '방금' : min < 60 ? `${min}분 전` : `${Math.round(min / 60)}시간 전`;
    return `- ${c.label}(${c.name}): ${WORD[c.state]} · ${ago}에 봄(${c.stateAt}) · ${used}`;
  });
  return [
    '앱이 마지막으로 본 외부 연결 상태예요(과제를 시작할 때나 사용자가 로그인했을 때 본 것).',
    ...lines,
    '이보다 앞선 기억·메모의 연결 오류는 그때의 일이에요. 본 지 오래됐거나 본 적이 없으면 단정하지 말고 다시 시험해 보자고 권하세요.',
    '"로그인 필요"는 사용자가 조직 탭 › 연결의 [로그인] 버튼으로 풀 수 있어요.',
  ].join('\n');
}
