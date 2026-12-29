// 맞춤 조각 ③ 승인 규칙 (0.9.24): 사용자가 미션마다 더하는 "꼭 묻기"·"막기" 규칙과, 믿는 미션이 묻지 않는 꼴을 다시 묻게 끄는 스위치예요.
//
// ── 지키는 약속 (문지기 시험 userRulesGuard.test.ts 가 확인해요) ──────────────────────────────
// 맞춤 규칙은 조이기만 해요. 어떤 도구 호출이든, 규칙이 있을 때와 없을 때를 견주면
//   - 막힘(deny)은 그대로 막힘이에요.
//   - 묻기(ask)는 허용(allow)이 되지 않아요. 그대로 묻거나 막혀요.
//   - 허용(allow)은 묻기나 막힘으로 바뀔 수 있어요.
// 차단 목록(.env 등)과 앱이 원래 막던 것은 늘 먼저예요.
// 규칙·스위치·잘못 적힌 설정값 어느 것도 막힘·묻기를 허용으로 바꾸지 못해요.
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// 이 파일은 글자만 보고 판단해요(파일을 열지 않고, 실행하지 않고, 예외를 던지지 않아요).
// 규칙은 한 겹 더 치는 그물이에요. 변수나 다른 프로그램으로 돌려 적은 명령까지 다 알아보지는 못해요(그런 명령은 앱의 원래 판단이 그대로 봐요).
import { homedir } from 'node:os';
import path from 'node:path';
import type { MissionApprovalRules, UserRule, UserRuleTool } from '../../shared/types.js';

/** 미션 하나에 종류(꼭 묻기·막기)마다 둘 수 있는 규칙 수 */
export const MAX_RULES = 30;
export const RULE_NAME_MAX = 40;
export const RULE_PATTERN_MAX = 120;
/** 설정에서 읽을 때 앞에서부터 살펴보는 항목 수(아주 긴 엉뚱한 목록에 오래 걸리지 않게) */
const SCAN_MAX = 500;
/** 이보다 긴 경로·도구 이름은 견주지 않고 "걸린 것"으로 봐요(조이는 쪽) */
const SUBJECT_MAX = 4096;

export const RULE_TOOLS: readonly UserRuleTool[] = ['bash', 'write', 'read', 'connector'];

/** 화면·도구 설명에 쓸 대상 이름 */
export const RULE_TOOL_LABEL: Record<UserRuleTool, string> = {
  bash: '명령 실행',
  write: '파일 쓰기·고치기',
  read: '파일 읽기·찾기',
  connector: '외부 연결 도구',
};

/**
 * 믿는 미션이 묻지 않고 하는 꼴 가운데, 사용자가 "다시 묻기"로 끌 수 있는 것들이에요.
 * 열쇠(key)는 rano.json 의 approvalRules.off 에 적혀요. 꼴을 끄면 그 꼴을 앱이 몰랐을 때처럼 평소 판단(묻기)으로 가요.
 * 여기 없는 열쇠는 설정에 적혀 있어도 버려요.
 */
export const TRUST_SHAPES: readonly { key: string; label: string; hint: string }[] = [
  { key: 'repo-write', label: '작업 폴더 안 파일 고치기', hint: '작업 폴더 안 파일을 만들거나 고칠 때(파일 도구, 명령으로 쓰기)' },
  { key: 'memory-append', label: '미션 기억에 덧붙이기', hint: '미션 기억 폴더의 글 파일에 내용을 더하기만 할 때' },
  { key: 'db-read', label: '운영 DB 읽기 조회', hint: '정해진 꼴의 읽기 전용 조회(SELECT)를 할 때. 읽기만 하는 과제에서는 꺼 두면 묻지 않고 아예 하지 않아요(막혀요)' },
  { key: 'git-ff', label: '원격 최신을 앞으로 감기로 받기', hint: 'git pull·merge --ff-only 로 받아올 때' },
  { key: 'git-fetch', label: '원격 이력 받아오기(git fetch)', hint: '작업 파일은 바뀌지 않고 이력만 받아올 때' },
  { key: 'git-add', label: '파일 이름을 적은 git add', hint: '커밋에 넣을 파일을 이름으로 고를 때(커밋은 늘 물어요)' },
  { key: 'git-apply-cached', label: '일부만 커밋 대기에 담기(git apply --cached)', hint: '바뀐 곳 가운데 일부만 골라 담을 때' },
  { key: 'git-ls-remote', label: '원격 가지 이름 읽기(git ls-remote)', hint: '등록된 원격의 가지 이름을 읽을 때' },
  { key: 'app-info', label: '앱 기록·설치된 앱 정보 읽기', hint: '정해 둔 라노OS 기록 파일과, 설치된 라노OS 의 판 번호·엔진 정보를 읽기만 할 때' },
  { key: 'gh-view', label: 'GitHub 릴리즈·목록 보기', hint: '작업 폴더 저장소의 릴리즈·PR·이슈 목록을 보기만 할 때(gh release view·list 등)' },
  { key: 'dev-server-stop', label: '개발 서버 끄기', hint: '작업 폴더의 개발 서버(next dev·vite 등)를 끌 때' },
  { key: 'local-port-check', label: '이 맥 포트 확인', hint: '이 맥의 포트가 열려 있는지 볼 때(nc -z localhost)' },
  { key: 'local-curl', label: '이 맥 화면 받아 보기', hint: '이 맥 안 주소(localhost)를 curl 로 읽을 때' },
  { key: 'site-reread', label: '승인한 과제의 인터넷 읽기', hint: '「이 과제 동안 인터넷 읽기 허용」을 승인한 과제에서 사이트를 읽어 올 때. 꺼 두면 읽을 때마다 물어요' },
  { key: 'mdfind-name', label: '맥 파일 이름 찾기', hint: 'mdfind -name 으로 파일 이름을 찾을 때' },
  { key: 'proc-check', label: '돌고 있는 작업 확인', hint: '스크립트가 아직 도는지 이름으로 볼 때(pgrep)' },
  { key: 'keep-awake', label: '맥 잠자기 막기·전원 상태 보기', hint: '정한 시간 동안 맥이 잠들지 않게 하거나(caffeinate -t) 전원 상태를 볼 때(pmset -g)' },
  { key: 'image-crop', label: '그림 자르기·크기 바꾸기', hint: '작업·시안·임시 폴더 안의 그림을 자르거나 줄일 때(sips)' },
  { key: 'screen-shot', label: '화면 찍기', hint: '화면을 찍어 시안·임시 폴더에 그림으로 둘 때(screencapture). 화면 찍기를 켠 미션에서만 묻지 않아요' },
  { key: 'venv-python', label: '작업 폴더 안 가상 환경 파이썬', hint: '작업 폴더의 가상 환경 파이썬으로 스크립트를 돌릴 때' },
  { key: 'app-python', label: '앱에 딸린 문서용 파이썬', hint: '앱에 딸린 파이썬으로 스크립트 파일을 돌릴 때' },
  { key: 'connector-status', label: '외부 연결 상태 보기 도구', hint: '배포·실행 상태를 보는 도구(get…status)를 쓸 때. 읽기만 하는 과제에서는 꺼 두면 묻지 않고 아예 하지 않아요(막혀요)' },
  { key: 'connector-list', label: '파일 저장소 목록 보기 도구', hint: '파일 저장소의 파일 목록만 보는 도구를 쓸 때. 읽기만 하는 과제에서는 꺼 두면 묻지 않고 아예 하지 않아요(막혀요)' },
];

const SHAPE_KEYS: ReadonlySet<string> = new Set(TRUST_SHAPES.map((s) => s.key));
/** 알려진 꼴 열쇠인지 */
export function isShapeKey(key: unknown): key is string {
  return typeof key === 'string' && SHAPE_KEYS.has(key);
}

/** 빈 규칙 묶음(늘 새 것을 돌려줘요) */
export function emptyRules(): MissionApprovalRules {
  return { ask: [], deny: [], off: [] };
}

/** 제어 문자를 빈칸으로 바꾸고 빈칸을 하나로 모아요. 한글 자모 꼴(NFC)도 맞춰요 */
function clean(v: unknown): string {
  if (typeof v !== 'string') return '';
  let s = v;
  try {
    s = s.normalize('NFC');
  } catch {
    // 못 바꾸면 그대로 써요
  }
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 규칙 하나를 다듬어요. 이름(40자)·대상(네 가지)·꼴(120자)이 모두 있어야 해요 */
export function normalizeRule(input: unknown): { ok: true; rule: UserRule } | { ok: false; message: string } {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: '규칙 내용이 비어 있어요' };
    const r = input as Record<string, unknown>;
    const name = clean(r.name);
    if (!name) return { ok: false, message: '규칙 이름을 적어 주세요' };
    if (name.length > RULE_NAME_MAX) return { ok: false, message: `규칙 이름은 ${RULE_NAME_MAX}자까지예요` };
    const tool = r.tool;
    if (typeof tool !== 'string' || !(RULE_TOOLS as readonly string[]).includes(tool)) return { ok: false, message: '규칙이 볼 대상은 bash(명령)·write(파일 쓰기)·read(파일 읽기)·connector(외부 연결 도구) 가운데 하나예요' };
    const pattern = clean(r.pattern);
    if (!pattern) return { ok: false, message: '규칙의 꼴(낱말이나 경로)을 적어 주세요' };
    if (pattern.length > RULE_PATTERN_MAX) return { ok: false, message: `규칙의 꼴은 ${RULE_PATTERN_MAX}자까지예요` };
    return { ok: true, rule: { name, tool: tool as UserRuleTool, pattern } };
  } catch {
    return { ok: false, message: '규칙을 읽지 못했어요' };
  }
}

function normalizeList(input: unknown): UserRule[] {
  const out: UserRule[] = [];
  if (!Array.isArray(input)) return out;
  const seen = new Set<string>();
  const n = Math.min(input.length, SCAN_MAX);
  for (let i = 0; i < n && out.length < MAX_RULES; i++) {
    const r = normalizeRule(input[i]);
    if (!r.ok || seen.has(r.rule.name)) continue;
    seen.add(r.rule.name);
    out.push(r.rule);
  }
  return out;
}

/**
 * 설정(rano.json)에서 읽은 값을 다듬어요. 잘못 적힌 항목은 말없이 버리고, 같은 이름은 앞의 것만, 종류마다 MAX_RULES 개까지예요.
 * off 는 TRUST_SHAPES 에 있는 열쇠만 남겨요. 어떤 값이 와도 예외를 던지지 않아요.
 */
export function normalizeRules(input: unknown): MissionApprovalRules {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return emptyRules();
    const r = input as Record<string, unknown>;
    const off: string[] = [];
    if (Array.isArray(r.off)) {
      const n = Math.min(r.off.length, SCAN_MAX);
      for (let i = 0; i < n; i++) {
        const k = r.off[i];
        if (isShapeKey(k) && !off.includes(k)) off.push(k);
      }
    }
    return { ask: normalizeList(r.ask), deny: normalizeList(r.deny), off };
  } catch {
    return emptyRules();
  }
}

// ------------------------------------------------------------------
// 견주기
// ------------------------------------------------------------------

/** 규칙이 보는 도구 호출 하나 */
export interface RuleCall {
  toolName: string;
  input: Record<string, unknown>;
  cwd?: string;
}

/** 앱이 스스로 만든 도구 서버 이름(리더 도구·라노 도구). 외부 연결이 아니라서 connector 규칙이 보지 않아요 */
export const APP_MCP_SERVERS: readonly string[] = ['rano-leader', 'rano-org', 'rano-mission', 'rano-memory', 'rano-todo'];
const WRITE_TOOL_NAMES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const READ_TOOL_NAMES = new Set(['Read', 'Grep', 'Glob']);

function mcpServerOf(toolName: string): string | null {
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return null;
  const rest = toolName.slice(5);
  const at = rest.indexOf('__');
  return at < 0 ? rest : rest.slice(0, at);
}

/**
 * 문지기가 일하는 데 꼭 필요한 도구인지: 팀원 부르기(Agent), 앱이 만든 도구 서버(승인 요청·실행 목록 등).
 * 이 도구들은 어떤 맞춤 규칙에도 걸리지 않아요(걸리면 승인 카드를 올리는 길 자체가 막혀요).
 */
export function isGuardInternalTool(toolName: string): boolean {
  if (toolName === 'Agent' || toolName === 'Task') return true;
  const server = mcpServerOf(toolName);
  return server !== null && APP_MCP_SERVERS.includes(server);
}

/** 빈칸을 하나로 모은 글(줄바꿈·탭 포함) */
function squash(s: string): string {
  let t = s;
  try {
    t = t.normalize('NFC');
  } catch {
    // 그대로
  }
  return t.replace(/\s+/g, ' ').trim();
}

/** `*` 를 아무 글자로 보고, 글 전체가 꼴에 맞는지(처음부터 끝까지). 되돌아가기가 한 겹뿐이라 긴 글에도 오래 걸리지 않아요 */
function wildFull(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] !== '*' && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** `*` 로 나눈 조각들이 글 안에 차례로 들어 있는지("들어 있다" 견주기) */
function wildContains(pattern: string, text: string): boolean {
  const parts = pattern.split('*').filter((x) => x.length > 0);
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true; // 조각이 하나도 없으면(별표뿐) 어떤 명령에도 맞아요
}

/**
 * 명령 규칙(bash): 대소문자를 가려서, 빈칸을 하나로 모은 명령 글에 꼴이 "들어 있는지" 봐요. `*` 는 아무 글자 여러 개예요.
 * 예: `npm publish` 는 `cd x && npm  publish --tag beta` 에 맞아요.
 * 따옴표·역빗금을 지운 글로도 한 번 더 봐요(`npm "publish"`, `npm pu\blish` 도 걸리게). 더 걸리는 쪽이라 조이기만 해요.
 */
function matchBash(pattern: string, command: unknown): boolean {
  if (typeof command !== 'string') return false;
  const pat = squash(pattern);
  const text = squash(command);
  if (wildContains(pat, text)) return true;
  const bare = squash(command.replace(/["'\\`]/g, ''));
  return bare !== text && wildContains(pat, bare);
}

function expandTilde(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return path.join(homedir(), p.slice(2));
  return p;
}

/** 경로를 마디로 나눠요(소문자·NFC 로 맞춤: 맥 파일 이름은 대소문자를 가리지 않아요) */
function segments(p: string): string[] {
  let s = p;
  try {
    s = s.normalize('NFC');
  } catch {
    // 그대로
  }
  return s.toLowerCase().split('/').filter((x) => x.length > 0);
}

/** 마디끼리 견주기: `**` 마디는 마디 0개 이상, 그 밖의 마디는 `*` 가 그 마디 안의 아무 글자 */
function segMatch(pat: string[], segs: string[]): boolean {
  // reach[j] = 꼴의 앞 i 마디가 경로의 앞 j 마디와 맞는지
  let reach = new Array<boolean>(segs.length + 1).fill(false);
  reach[0] = true;
  for (const p of pat) {
    const next = new Array<boolean>(segs.length + 1).fill(false);
    if (p === '**') {
      let on = false;
      for (let j = 0; j <= segs.length; j++) {
        on = on || reach[j];
        next[j] = on;
      }
    } else {
      for (let j = 0; j < segs.length; j++) if (reach[j] && wildFull(p, segs[j])) next[j + 1] = true;
    }
    reach = next;
  }
  return reach[segs.length];
}

// 경로 꼴 견주기(write·read 가 함께 써요). 대소문자는 가리지 않아요.
//  - 한 마디 안에서 `*` 는 `/` 를 뺀 아무 글자, `**` 마디는 폴더 0개 이상이에요.
//  - 꼴이 `/` 나 `~` 로 시작하면: 절대 경로 전체와 견줘요.          예) `~/docs/**`, `/tmp/*.log`
//  - 꼴에 `/` 가 없으면: 파일 이름(마지막 마디)만 견줘요.             예) `*.sql`, `package.json`
//  - 그 밖(`/` 가 든 상대 꼴): 경로의 뒤쪽 어디서든 맞으면 돼요(앞에 `**/` 를 붙인 것과 같아요). 예) `migrations/*.sql`, `**/migrations/**`
//  - `**/migrations/**` 는 migrations 폴더 자체와 그 아래 모든 파일에 맞아요.
//  - 상대 경로는 실행 위치(cwd) 기준으로 절대 경로로 바꾼 뒤 견줘요(`..` 도 풀어요).
//  - 아주 긴 경로(4096자 넘음)는 견주지 않고 걸린 것으로 봐요.
export function matchPathPattern(pattern: string, target: string, cwd?: string): boolean {
  try {
    const patRaw = clean(pattern);
    if (!patRaw || typeof target !== 'string' || !target) return false;
    if (target.length > SUBJECT_MAX) return true;
    const base = typeof cwd === 'string' && cwd ? cwd : '/';
    const abs = path.resolve(base, expandTilde(target));
    const segs = segments(abs);
    const anchored = patRaw.startsWith('/') || patRaw === '~' || patRaw.startsWith('~/');
    const pat = segments(anchored ? expandTilde(patRaw) : patRaw);
    if (!pat.length) return false;
    if (anchored) return segMatch(pat, segs);
    if (!patRaw.includes('/')) return segs.length > 0 && pat.length === 1 && (pat[0] === '**' || wildFull(pat[0], segs[segs.length - 1]));
    return segMatch(['**', ...pat], segs);
  } catch {
    return false;
  }
}

// 경로 꼴의 "알맹이": 앞의 `**/` 와 뒤의 `/**` 를 떼고 `**` 를 `*` 로 줄인 글. 별표가 아닌 글자가 3자보다 적으면 null(너무 흔한 글이라 쓰지 않아요).
// 명령 글·찾기 조건에 이 알맹이가 "들어 있는지" 볼 때 써요. 예: `**/migrations/**` 의 알맹이는 migrations, `*.pem` 의 알맹이는 `*.pem`(.pem 이 들어 있으면 걸림)
export function patternCore(pattern: string): string | null {
  try {
    let p = clean(pattern).toLowerCase();
    while (p.startsWith('**/')) p = p.slice(3);
    while (p.endsWith('/**')) p = p.slice(0, -3);
    p = p.replace(/\*{2,}/g, '*');
    return p.replace(/\*/g, '').length >= 3 ? p : null;
  } catch {
    return null;
  }
}

/** 글(명령·찾기 조건)에 경로 꼴의 알맹이가 들어 있는지. 대소문자는 가리지 않고, 따옴표·역빗금을 지운 글로도 봐요 */
function textNamesPath(pattern: string, text: unknown): boolean {
  if (typeof text !== 'string' || !text) return false;
  const core = patternCore(pattern);
  if (core === null) return false;
  const t = squash(text).toLowerCase();
  if (wildContains(core, t)) return true;
  const bare = squash(text.replace(/["'\\`]/g, '')).toLowerCase();
  return bare !== t && wildContains(core, bare);
}

/** 파일 도구가 겨누는 경로(없으면 null) */
function targetPath(toolName: string, input: Record<string, unknown>): string | null {
  const v = toolName === 'NotebookEdit' ? input.notebook_path : toolName === 'Grep' || toolName === 'Glob' ? input.path : input.file_path;
  return typeof v === 'string' && v ? v : null;
}

/**
 * 외부 연결 도구 규칙(connector): `mcp__` 로 시작하고 앱이 만든 도구 서버가 아닌 도구만 봐요. 대소문자는 가리지 않아요.
 * 꼴(`*` 는 아무 글자)을 도구 이름 전체(`mcp__연결__도구`), 연결 뒤의 도구 이름, 마지막 `__` 뒤 이름과 견줘 하나라도 맞으면 돼요.
 * 예: `*delete*`, `mcp__wiki__*`, `create_page`
 */
function matchConnector(pattern: string, toolName: string): boolean {
  if (isGuardInternalTool(toolName) || mcpServerOf(toolName) === null) return false;
  if (toolName.length > SUBJECT_MAX) return true;
  const pat = squash(pattern).toLowerCase();
  const full = toolName.toLowerCase();
  const parts = full.split('__');
  const forms = new Set([full, parts.slice(2).join('__'), parts[parts.length - 1]]);
  for (const f of forms) if (f && wildFull(pat, f)) return true;
  return false;
}

/**
 * 이 규칙이 이 도구 호출에 걸리는지. 어떤 값이 와도 예외를 던지지 않고, 같은 입력에는 늘 같은 답을 내요.
 *  - bash: Bash 도구의 명령 글 (matchBash)
 *  - write: Write·Edit·MultiEdit·NotebookEdit 의 파일 경로 (matchPathPattern)
 *  - read: Read 의 파일 경로, Grep·Glob 의 path. Grep 의 glob·Glob 의 pattern 에 경로 꼴의 알맹이(patternCore)가 들어 있어도 걸려요
 *  - connector: 외부 연결 도구 이름 (matchConnector)
 * 팀원 부르기와 앱이 만든 도구는 어떤 규칙에도 걸리지 않아요.
 */
export function matchRule(rule: UserRule, call: RuleCall): boolean {
  try {
    if (!rule || typeof rule !== 'object' || typeof rule.pattern !== 'string' || !rule.pattern) return false;
    if (!call || typeof call.toolName !== 'string') return false;
    if (isGuardInternalTool(call.toolName)) return false;
    const input = call.input && typeof call.input === 'object' ? call.input : {};
    switch (rule.tool) {
      case 'bash':
        return call.toolName === 'Bash' && matchBash(rule.pattern, input.command);
      case 'write': {
        if (!WRITE_TOOL_NAMES.has(call.toolName)) return false;
        const p = targetPath(call.toolName, input);
        return p !== null && matchPathPattern(rule.pattern, p, call.cwd);
      }
      case 'read': {
        if (!READ_TOOL_NAMES.has(call.toolName)) return false;
        const p = targetPath(call.toolName, input);
        if (p !== null && matchPathPattern(rule.pattern, p, call.cwd)) return true;
        // 찾기 도구는 찾는 조건(Grep 의 glob, Glob 의 pattern)에 경로 꼴의 알맹이가 들어 있어도 걸려요(찾을 곳을 위 폴더로 적어 비켜 가지 못하게)
        if (call.toolName === 'Grep') return textNamesPath(rule.pattern, input.glob);
        if (call.toolName === 'Glob') return textNamesPath(rule.pattern, input.pattern) || textNamesPath(rule.pattern, input.glob);
        return false;
      }
      case 'connector':
        return matchConnector(rule.pattern, call.toolName);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/**
 * 이 도구 호출에 걸리는 첫 규칙. 막기가 꼭 묻기보다 먼저예요. 규칙이 없거나 걸리는 것이 없으면 null.
 * 걸리는 규칙이 없는 명령(Bash)은 한 번 더 봐요: 경로 규칙(write·read, 꼭 묻기·막기 모두)의 알맹이가 명령 글에 들어 있으면
 * "꼭 묻기"로 돌려줘요(via: 'command'). 글만 봐서는 읽는지 쓰는지 알 수 없어서 막기 규칙이어도 막지 않고 사람에게 물어요.
 */
export function findUserRule(rules: MissionApprovalRules | undefined, call: RuleCall): { kind: 'deny' | 'ask'; rule: UserRule; via?: 'command' } | null {
  try {
    if (!rules || typeof rules !== 'object') return null;
    for (const kind of ['deny', 'ask'] as const) {
      const list = rules[kind];
      if (!Array.isArray(list)) continue;
      for (const rule of list) if (matchRule(rule, call)) return { kind, rule };
    }
    if (call && call.toolName === 'Bash' && call.input && typeof call.input === 'object') {
      const command = call.input.command;
      for (const kind of ['deny', 'ask'] as const) {
        const list = rules[kind];
        if (!Array.isArray(list)) continue;
        for (const rule of list) {
          if (rule && (rule.tool === 'write' || rule.tool === 'read') && typeof rule.pattern === 'string' && textNamesPath(rule.pattern, command)) return { kind: 'ask', rule, via: 'command' };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 규칙을 쉬운 말 한 줄로 (구성안 카드·목록에 써요) */
export function ruleSummary(kind: 'ask' | 'deny', rule: UserRule): string {
  const tail = kind === 'ask' ? '꼭 물어요' : '';
  switch (rule.tool) {
    case 'bash':
      return kind === 'ask' ? `명령에 ‘${rule.pattern}’가 들면 ${tail}` : `명령에 ‘${rule.pattern}’가 들면 실행하지 못하게 막아요`;
    case 'write':
      return kind === 'ask' ? `경로가 ‘${rule.pattern}’ 꼴인 파일을 쓰거나 고칠 때 ${tail}` : `경로가 ‘${rule.pattern}’ 꼴인 파일은 쓰지 못하게 막아요`;
    case 'read':
      return kind === 'ask' ? `경로가 ‘${rule.pattern}’ 꼴인 파일을 읽거나 찾을 때 ${tail}` : `경로가 ‘${rule.pattern}’ 꼴인 파일은 읽지 못하게 막아요`;
    default:
      return kind === 'ask' ? `이름이 ‘${rule.pattern}’ 꼴인 외부 연결 도구를 쓸 때 ${tail}` : `이름이 ‘${rule.pattern}’ 꼴인 외부 연결 도구는 쓰지 못하게 막아요`;
  }
}
