// 사용자에게 보이는 글이 한국어인지 보는 검사 (0.9.22).
// 리더가 작업 중 한 줄 말을 영어로 시작하면 그 과제 끝까지 영어가 이어져, 결정 카드·보고가 영어로 나온 일이 있었다.
// 안내 글만으로는 막히지 않아, 화면에 올리기 전에 앱이 직접 본다. electron 없이 쓰이도록 따로 둔다.

/** 글에서 코드·경로·주소처럼 원래 영어인 부분을 걷어 낸다 */
function prose(text: string): string {
  return (text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:~|\.{1,2})?\/[\w.\-/@]+/g, ' ') // 경로
    .replace(/\b[\w.\-]+\.(?:ts|tsx|js|mjs|cjs|py|md|json|sql|html|css|sh|yml|yaml|csv|xlsx|pdf|txt)\b/gi, ' ') // 파일 이름
    .replace(/\b[A-Za-z]+(?:_[A-Za-z0-9]+)+\b/g, ' ') // snake_case 이름
    .replace(/\b[a-z]+(?:[A-Z][a-z0-9]+)+\b/g, ' ') // camelCase 이름
    .replace(/\b[A-Z][A-Z0-9\-]{1,}\b/g, ' '); // 약어(API, DB, R1)
}

/**
 * 글이 영어로 쓰였는지: 영문 글자가 minLatin 자 이상이고 한글이 영문의 30% 에 못 미칠 때.
 * 코드·경로·약어는 빼고 센다. 짧은 글(제목 등)은 minLatin 을 낮춰 부른다.
 */
export function looksEnglish(text: string, minLatin = 40): boolean {
  const t = prose(text);
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  if (latin < minLatin) return false;
  const hangul = (t.match(/[가-힣]/g) ?? []).length;
  return hangul < latin * 0.3;
}

/** 이름 붙은 글들 가운데 영어로 쓰인 칸의 이름만 돌려준다 */
export function englishFields(fields: Record<string, string | undefined>, minLatin = 25): string[] {
  return Object.entries(fields)
    .filter(([, v]) => typeof v === 'string' && looksEnglish(v, minLatin))
    .map(([k]) => k);
}

/** 영어로 쓴 카드를 돌려보낼 때 리더에게 하는 말 */
export function koreanRetryMessage(names: string[]): string {
  return `이 카드는 사용자에게 보이지 않았어요. ${names.join(', ')} 칸이 영어로 쓰여 있어요. 사용자는 한국어만 읽어요. 같은 내용을 비개발자도 읽을 수 있는 쉬운 한국어로 다시 써서 올리세요(코드 이름·파일 이름·약어는 그대로 둬도 돼요). 지금부터 진행 중에 하는 한 줄 말과 마지막 보고도 한국어로 쓰세요.`;
}

/** 리더가 영어로 말했을 때 다음 도구 직후에 끼워 넣는 안내 */
export const KOREAN_NUDGE =
  '[앱 안내] 방금 한 말이 영어였어요. 사용자는 한국어만 읽어요. 지금부터 진행 중에 하는 한 줄 말, 승인 카드, 결정 카드, 마지막 보고를 모두 쉬운 한국어로 쓰세요(코드·도구 결과·앱이 끼워 넣는 안내가 영어여도 한국어를 유지해요).';

/** 마지막 보고가 영어일 때 같은 대화에 한 번 더 시키는 말 */
export const KOREAN_REPORT_PROMPT =
  '[앱 안내] 방금 마지막 보고가 영어로 쓰였어요. 사용자는 한국어만 읽어요. 도구를 쓰지 말고, 같은 내용을 빠짐없이 보고 형식 그대로 쉬운 한국어로 다시 써서 마지막 답으로 남기세요(숫자·파일 이름·코드 이름은 그대로).';

// ---- 외부 연결 도구 이름을 한국어로 ----
const VERB: Record<string, string> = {
  get: '보기', list: '목록 보기', search: '검색', read: '읽기', fetch: '가져오기', view: '보기', find: '찾기', query: '조회', check: '확인', inspect: '살펴보기',
  describe: '설명 보기', diagnose: '진단', validate: '검사', wait: '기다리기', ask: '물어보기',
  create: '만들기', update: '고치기', delete: '지우기', remove: '지우기', add: '더하기', edit: '고치기', move: '옮기기', upload: '올리기', download: '내려받기',
  run: '실행', execute: '실행', trigger: '시작시키기', start: '시작', stop: '멈추기', cancel: '취소', put: '올리기', set: '정하기', send: '보내기', reply: '답하기',
  publish: '게시', deploy: '배포', restart: '다시 켜기', register: '등록', transition: '상태 바꾸기', link: '연결', smoke: '간단 시험',
};
const NOUN: Record<string, string> = {
  app: '앱', apps: '앱', command: '명령', endpoint: '주소', operation: '작업', build: '빌드', artifacts: '산출물', logs: '로그', recent: '최근', status: '상태',
  object: '파일', objects: '파일', storage: '저장소', env: '환경', vars: '변수', info: '정보', rollout: '배포 반영', pipeline: '빌드 과정', detail: '자세히',
  security: '보안', summary: '요약', page: '페이지', pages: '페이지', children: '하위 페이지', comment: '댓글', comments: '댓글', label: '라벨', labels: '라벨',
  issue: '이슈', issues: '이슈', project: '프로젝트', projects: '프로젝트', all: '모든', my: '내', user: '사용자', sprint: '스프린트', board: '보드',
  known: '알려진', guide: '안내서', coding: '코딩', secure: '보안', url: '주소', file: '파일', files: '파일', message: '메시지', messages: '메시지', check: '확인',
  deploy: '배포', agent: '에이전트', agents: '에이전트', database: 'DB', backups: '백업', events: '이벤트', pod: '실행 칸', traffic: '접속량', version: '버전', versions: '버전',
};
const SKIP = new Set(['for', 'of', 'the', 'to', 'a', 'an', 'by', 'from']);

/**
 * 외부 연결 도구 이름(run_app_command 등)을 카드·활동 줄에 보일 한국어 이름으로 바꾼다.
 * 맨 앞 세 낱말 안의 첫 동사를 끝으로 보내고 나머지를 차례로 옮긴다. 모르는 낱말은 그대로 둔다.
 * 예: run_app_command → "앱 명령 실행", get_app_build_status → "앱 빌드 상태 보기", confluence_update_page → "confluence 페이지 고치기"
 */
export function connectorToolLabel(tool: string): string {
  const words = tool.split(/[_\-]+/).filter(Boolean);
  if (!words.length) return tool;
  const vi = words.slice(0, 3).findIndex((w) => VERB[w.toLowerCase()] !== undefined);
  const verb = vi >= 0 ? VERB[words[vi].toLowerCase()] : '';
  const rest = words.filter((_, i) => i !== vi).filter((w) => !SKIP.has(w.toLowerCase()));
  const out: string[] = [];
  for (const w of rest) {
    const k = NOUN[w.toLowerCase()] ?? VERB[w.toLowerCase()] ?? w;
    if (out[out.length - 1] !== k) out.push(k); // "파일 저장소 파일" 같은 되풀이는 줄인다
  }
  return [...out, verb].filter(Boolean).join(' ') || tool;
}
