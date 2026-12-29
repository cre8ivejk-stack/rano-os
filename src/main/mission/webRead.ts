// "이 과제 동안 인터넷 읽기 허용" (2026-12-28 사용자 결정 A안)
// curl 이 공개 사이트의 글을 읽기만 하는 꼴인지 본다. 아는 옵션만 받아들이고, 모르는 것이 하나라도 있으면 이유를 돌려줘 평소 카드로 묻게 한다.
//  - 읽기: 주소를 열어 글(html·txt·json 등)로 보거나 시안·임시 폴더에 담기. 검색어를 주소에 붙이는 -G --data-urlencode 도 읽기
//  - 읽기 아님: 보내기(-d·-F·-T·-X POST), 로그인(-u·쿠키·인증 머리글), 파일 받기(그림·PDF·압축·프로그램), 이 맥·집 안 주소
import path from 'node:path';
import type { BashRun } from './bashRules.js';

/** 읽은 글을 담는 파일 꼴. 이 밖의 이름으로 담으면 "파일 받기"로 보고 묻는다 */
const PAGE_EXT = /\.(html?|xhtml|txt|json|xml|md|csv|tsv|rss|atom|log)$/i;
/** 주소가 글이 아니라 파일을 가리키는 꼴 */
const FILE_EXT =
  /\.(pdf|zip|dmg|pkg|exe|msi|tar|t?gz|bz2|xz|7z|rar|iso|img|apk|ipa|deb|rpm|jar|whl|sh|bash|zsh|command|py|rb|pl|[cm]?js|ts|bat|ps1|app|crx|bin|so|dylib|wasm|jpe?g|png|gif|webp|bmp|ico|tiff?|heic|svg|mp[34]|m4[av]|mov|avi|mkv|wav|webm|xlsx?|docx?|pptx?|hwpx?|woff2?|ttf|otf)$/i;

const SHORT_FLAGS = new Set([...'sSLfgGiIv46N#Z']);
const SHORT_VALUES: Record<string, string> = { o: 'output', A: 'user-agent', e: 'referer', m: 'max-time', w: 'write-out', H: 'header', d: 'data', r: 'range', X: 'request' };
const LONG_FLAGS = new Set([
  'silent', 'show-error', 'location', 'fail', 'fail-with-body', 'compressed', 'get', 'head', 'include', 'globoff', 'parallel', 'parallel-immediate', 'ipv4', 'ipv6',
  'http1.1', 'http2', 'no-progress-meter', 'progress-bar', 'no-buffer', 'verbose', 'create-dirs', 'retry-all-errors', 'retry-connrefused',
]);
const LONG_VALUES = new Set([
  'output', 'user-agent', 'referer', 'max-time', 'connect-timeout', 'write-out', 'header', 'data', 'data-raw', 'data-ascii', 'data-binary', 'data-urlencode', 'url-query', 'url',
  'retry', 'retry-delay', 'retry-max-time', 'max-redirs', 'range', 'request', 'parallel-max', 'max-filesize', 'limit-rate',
]);
/** 읽는 데 쓰는 머리글만. 로그인(Authorization·Cookie·X-Api-Key 등)이나 모르는 머리글은 묻는다 */
const SAFE_HEADER = /^(accept|accept-language|accept-encoding|user-agent|referer|cache-control|pragma|upgrade-insecure-requests|x-requested-with|sec-[a-z-]+)\s*:/i;
/** 주소에 붙은 열쇠·비밀번호 꼴 */
const URL_SECRET = /(?:^|[?&#;])[\w.-]*(?:passw(?:or)?d|secret|token|api[_-]?key|auth|session(?:id)?|credential)[\w.-]*=/i;
const TOKEN_LIKE = /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abposr]-|sk-|sk_(?:live|test)_|AKIA|AIza|ya29\.)[A-Za-z0-9_\-.]{8,}/;

/** 공개 사이트 주소면 null, 아니면 이유 */
function urlProblem(raw: string): string | null {
  if (raw.length > 2000) return '주소가 너무 김';
  if (/[\\\s$`]/.test(raw)) return '주소를 알 수 없음';
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw)?.[1].toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') return '웹 주소가 아님';
  const full = scheme ? raw : `http://${raw}`;
  if (/[{}[\]]/.test(full.split('/')[2] ?? '')) return '주소를 알 수 없음';
  let u: URL;
  try {
    u = new URL(full);
  } catch {
    return '주소를 알 수 없음';
  }
  if (u.username || u.password) return '주소에 로그인 정보가 붙음';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || /^[\d.]+$/.test(host) || /\.(local|localhost|internal|lan|home|arpa|intranet|corp)$/.test(host)) return '이 맥·집 안 주소';
  let p = u.pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // 풀 수 없으면 그대로 본다
  }
  if (FILE_EXT.test(p)) return '파일 받기';
  if (URL_SECRET.test(u.search + u.hash) || TOKEN_LIKE.test(full)) return '주소에 열쇠·로그인 정보가 붙음';
  return null;
}

/** curl 실행 하나가 공개 사이트의 글 읽기뿐이면 null, 아니면 이유. inScratch: 시안·임시 폴더 안 경로인지 */
export function curlReadProblem(run: BashRun, inScratch: (abs: string) => boolean): string | null {
  if (run.viaXargs || run.word !== 'curl') return '주소를 알 수 없음';
  const urls: string[] = [];
  const outs: string[] = [...(run.outs ?? [])];
  let sendsData = false;
  let get = false;
  const value = (opt: string, v: string | undefined): string | null => {
    if (v === undefined || /[$`]/.test(v)) return '주소를 알 수 없음';
    if (opt === 'url') urls.push(v);
    else if (opt === 'output') outs.push(v);
    else if (opt === 'request') return /^(GET|HEAD)$/.test(v) ? null : '보내기';
    else if (opt === 'header') return SAFE_HEADER.test(v) ? null : '로그인·모르는 머리글';
    else if (opt === 'write-out') return v.startsWith('@') || /%output/i.test(v) ? '파일 읽기·쓰기가 섞임' : null;
    else if (opt.startsWith('data') || opt === 'url-query') {
      // 이름@파일 · @파일 은 파일 내용을 보낸다. '=' 뒤의 @ 는 글자 그대로
      if (v.split('=')[0].includes('@')) return '파일 내용을 보냄';
      if (URL_SECRET.test(`?${v}`) || TOKEN_LIKE.test(v)) return '주소에 열쇠·로그인 정보가 붙음';
      if (v.length > 2000) return '주소가 너무 김';
      if (opt !== 'url-query') sendsData = true;
    }
    return null;
  };
  const a = run.args;
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x.startsWith('--')) {
      const n = x.slice(2);
      if (n === 'get') get = true;
      if (LONG_FLAGS.has(n)) continue;
      if (!LONG_VALUES.has(n)) return '앱이 모르는 curl 옵션';
      const bad = value(n, a[++k]);
      if (bad) return bad;
    } else if (x.startsWith('-')) {
      if (x === '-') return '앱이 모르는 curl 옵션';
      for (let c = 1; c < x.length; c++) {
        const ch = x[c];
        if (ch === 'G') get = true;
        if (SHORT_FLAGS.has(ch)) continue;
        if (!Object.prototype.hasOwnProperty.call(SHORT_VALUES, ch)) return '앱이 모르는 curl 옵션';
        const bad = value(SHORT_VALUES[ch], c + 1 < x.length ? x.slice(c + 1) : a[++k]);
        if (bad) return bad;
        break;
      }
    } else urls.push(x);
  }
  if (sendsData && !get) return '보내기';
  if (!urls.length) return '주소를 알 수 없음';
  for (const u of urls) {
    const bad = urlProblem(u);
    if (bad) return bad;
  }
  for (const o of outs) {
    if (o === '-' || o === '/dev/null') continue;
    // "#1" 은 curl 이 주소 조각으로 바꿔 넣어 담는 곳을 알 수 없다
    if (/#\d|[$`*?]|^~/.test(o)) return '담는 곳을 알 수 없음';
    if (!PAGE_EXT.test(o)) return '파일 받기';
    if (!inScratch(path.resolve(run.cwd, o))) return '시안·임시 폴더 밖에 담기';
  }
  return null;
}

/** curl 실행이 로그인 정보(아이디·쿠키·인증 머리글)를 함께 보내는지. 한 번 승인한 사이트라도 로그인은 다시 묻는다 */
export function curlLogsIn(run: BashRun): boolean {
  return run.args.some(
    (x, k) =>
      /^-[sSLkfgGiIv]*[ubnE]/.test(x) ||
      /^--(user|cookie|oauth2-bearer|netrc|cert|key|proxy-user|aws-sigv4|negotiate|ntlm|digest|basic|anyauth)/.test(x) ||
      (/^(-[a-zA-Z]*H|--header)$/.test(run.args[k - 1] ?? '') && /^(@|[\w-]*(authorization|cookie|token|api-?key|secret|session)[\w-]*\s*:)/i.test(x)) ||
      /^-[sSLkfgGiIv]*H.*(authorization|cookie|token|api-?key|secret|session)[\w-]*\s*:/i.test(x) ||
      /^https?:\/\/[^\/?#]*@/i.test(x),
  );
}

/** 읽어 온 글 파일(.txt·.html 등)을 코드로 돌리는지: 해석기의 첫 파일 인자가 글 파일이면 그 이름 */
export function runsPageAsCode(runs: readonly BashRun[], isInterpreter: (name: string) => boolean): string | null {
  for (const r0 of runs) {
    // timeout 60 sh a.txt: 안쪽 해석기부터 본다
    const at = /^g?timeout$/.test(r0.name) ? r0.args.findIndex((x) => isInterpreter(path.basename(x))) : -1;
    const r = at < 0 ? r0 : { ...r0, name: path.basename(r0.args[at]), args: r0.args.slice(at + 1) };
    if (!isInterpreter(r.name) && r.name !== 'source' && r.name !== '.') continue;
    const file = r.args.find((x) => !x.startsWith('-') && /[./]/.test(x));
    if (file && PAGE_EXT.test(file)) return path.basename(file);
  }
  return null;
}

/** 받은 글을 파이프·묶음으로 돌려 글 파일이 아닌 곳에 담는지 (curl … | cat > x.sh) */
export function pipesToOtherFile(command: string): boolean {
  const bare = withoutPipedQuotes(command);
  for (const m of bare.matchAll(/(?:[|)}]|\bdone\b)[^|;&\n]*?>>?\s*([^\s;&|<>()]+)/g)) {
    const to = m[1].replace(/["']/g, '');
    if (to !== '/dev/null' && !PAGE_EXT.test(to)) return true;
  }
  return false;
}

/** 찾을 글(grep -E "a|b") 안의 '|' 를 파이프로 잘못 보지 않게, '|' 가 든 따옴표 글만 뺀다. 따옴표 앞 역슬래시가 있으면 짝을 믿을 수 없어 그대로 둔다 */
export function withoutPipedQuotes(command: string): string {
  if (/\\["']/.test(command)) return command;
  return command.replace(/'[^']*'|"[^"]*"/g, (q) => (q.includes('|') ? "''" : q));
}
