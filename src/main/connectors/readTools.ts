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
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid[_ ]token|expired/.test(e)) return '로그인이 만료됐거나 권한이 없어요. 터미널 claude 의 /mcp 에서 다시 로그인해 주세요';
  if (/enoent|not found|spawn|command/.test(e)) return '이 맥의 연결 프로그램을 켜지 못했어요(프로그램이 없거나 경로가 바뀜)';
  if (/certificate|ssl|tls/.test(e)) return '보안 인증서 확인에 실패했어요. 사내망·VPN 을 확인해 주세요';
  return '연결 프로그램이 오류를 냈어요. 잠시 뒤 다음 과제에서 다시 붙여 봐요';
}
