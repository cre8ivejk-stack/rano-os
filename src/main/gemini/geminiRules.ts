// Gemini 이미지 만들기 (0.9.29, 0.9.30부터 라노 전용 크롬): 구독 중인 구글 계정으로 로그인한 Gemini 화면에서 그림을 만든다(사용량 요금 없음).
// 이 파일은 Electron 없이 시험할 수 있는 규칙만 둔다: 설정 값, 요청 글 정리, 파일 이름, 창이 갈 수 있는 주소, 창 안에서 돌릴 조작 글.
// 실제 창 다루기는 geminiWindow.ts, 리더·팀원 도구는 leaderTools.ts make_image.
import path from 'node:path';

/** 이미지 일을 맡을 AI: 'gemini' = 구독 계정 Gemini 창, 'off' = 쓰지 않음(기본) */
export type ImageAI = 'gemini' | 'off';
export const IMAGE_AI_CHOICES: readonly ImageAI[] = ['gemini', 'off'];

/** rano.json 맨 위 imageAI 값 → 'gemini' | 'off'. 없거나 다른 값이면 'off' */
export function imageAIFrom(raw: unknown): ImageAI {
  const v = typeof (raw as { imageAI?: unknown })?.imageAI === 'string' ? String((raw as { imageAI: string }).imageAI).trim().toLowerCase() : '';
  return v === 'gemini' ? 'gemini' : 'off';
}

export const GEMINI_URL = 'https://gemini.google.com/app';

// ---------- 라노 전용 크롬 (0.9.30, 사용자 결정 B안) ----------
// 구글이 앱 안 브라우저(Electron) 창의 로그인을 막아서, 맥에 깔린 진짜 구글 크롬을 라노 전용 프로필 폴더로 띄운다.
// - 로그인: 조종 없이 크롬만 띄운다(자동 조종 표시가 있으면 구글이 로그인을 막는다). 사용자가 로그인하고 크롬을 끝내면(⌘Q) 상태를 확인한다.
// - 그림 만들기: 같은 프로필을 조종 통로(포트 없이 프로그램끼리 직접 잇는 pipe)로 열어 Gemini 화면을 조작한다.
// - 평소 쓰는 크롬 프로필(~/Library/Application Support/Google/Chrome)은 쓰지도 읽지도 않는다.

/** 맥에서 구글 크롬 실행 파일 후보 */
export function chromeCandidates(home: string): string[] {
  const rel = 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return [`/${rel}`, path.join(home, rel)];
}

/** 로그인용 크롬 인자: 전용 프로필 + Gemini 주소만. 조종 통로·자동 조종 표시는 넣지 않는다 */
export function chromeLoginArgs(profileDir: string): string[] {
  return [`--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--new-window', GEMINI_URL];
}

/** 그림 만들기용 크롬 인자(조종 도구가 기본으로 넣는 인자에 더한다) */
export const CHROME_AUTO_ARGS: readonly string[] = ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'];

/**
 * 조종 도구가 기본으로 넣지만 빼는 인자:
 * - --enable-automation: "자동 조종 중" 표시라 구글이 막는 신호가 된다
 * - --use-mock-keychain: 빼야 로그인 때(진짜 키체인)와 같은 방식으로 로그인 정보를 읽고, 프로필 파일 속 쿠키가 진짜 키체인으로 잠긴다
 */
export const CHROME_IGNORE_DEFAULT_ARGS: readonly string[] = ['--enable-automation', '--use-mock-keychain'];

/** 상태 파일 내용 → 로그인 여부. 모르는 모양이면 false */
export function loginStateFrom(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && (raw as { loggedIn?: unknown }).loggedIn === true;
}

/** 요청 글 한도. 너무 긴 글은 잘라서 넣는다 */
export const PROMPT_MAX = 2000;

/** 요청 글 정리: 앞뒤 빈칸, 제어 문자 빼기, 길이 자르기. 빈 글이면 '' */
export function cleanImagePrompt(s: unknown): string {
  // eslint-disable-next-line no-control-regex
  const t = String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return t.length > PROMPT_MAX ? t.slice(0, PROMPT_MAX) : t;
}

/** Gemini 에 넣을 글. 그림을 만들라는 말을 앞에 붙여 글 답만 오는 일을 줄인다 */
export function geminiRequestText(prompt: string): string {
  return `아래 설명대로 이미지를 생성해 줘. 설명 글 없이 이미지만 보여 줘.\n\n${prompt}`;
}

/** 그림 종류 → 확장자. 모르는 종류면 null(저장하지 않음) */
export function extFromMime(mime: string): '.png' | '.jpg' | '.webp' | null {
  const m = String(mime ?? '').toLowerCase().split(';')[0].trim();
  if (m === 'image/png') return '.png';
  if (m === 'image/jpeg' || m === 'image/jpg') return '.jpg';
  if (m === 'image/webp') return '.webp';
  return null;
}

/** 파일 앞머리로 그림 종류를 다시 확인한다(받은 종류 표시를 그대로 믿지 않는다) */
export function sniffImageMime(data: Uint8Array): string | null {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && String.fromCharCode(...data.slice(0, 4)) === 'RIFF' && String.fromCharCode(...data.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** 그림 파일 이름: 글자·숫자·한글·-·_ 만 남기고 60자까지. 비면 image-<시각>. 같은 이름이 있으면 -2, -3 … */
export function imageFilePath(dir: string, name: unknown, ext: string, exists: (p: string) => boolean, now = new Date()): string {
  let base = String(name ?? '')
    .replace(/\.(png|jpe?g|webp|gif)$/i, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 60);
  if (!base) {
    const p = (n: number) => String(n).padStart(2, '0');
    base = `image-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  }
  let file = path.join(dir, `${base}${ext}`);
  for (let i = 2; exists(file) && i < 1000; i++) file = path.join(dir, `${base}-${i}${ext}`);
  return file;
}

/** Gemini 창이 열 수 있는 주소: https 이고 구글 로그인·Gemini 에 쓰는 곳만. 그 밖은 막는다 */
export function geminiNavAllowed(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  const ok = (d: string) => h === d || h.endsWith(`.${d}`);
  return ok('google.com') || ok('google.co.kr') || ok('gstatic.com') || ok('googleusercontent.com') || h === 'accounts.youtube.com';
}

/** 로그인 되었는지: 구글 로그인 쿠키(SID 계열)가 있는지로 본다 */
export function looksLoggedIn(cookieNames: string[]): boolean {
  return cookieNames.some((n) => n === 'SID' || n === '__Secure-1PSID' || n === '__Secure-3PSID');
}

export interface PageImage {
  src: string;
  w: number;
  h: number;
}

/** 요청 전에 있던 그림을 빼고, 새로 나온 큰 그림(가로·세로 256 이상) 하나를 고른다. 없으면 null */
export function pickNewImage(before: string[], now: PageImage[]): PageImage | null {
  const old = new Set(before);
  const fresh = now.filter((i) => i && typeof i.src === 'string' && i.src && !old.has(i.src) && i.w >= 256 && i.h >= 256);
  return fresh.length ? fresh[fresh.length - 1] : null;
}

// ---------- Gemini 창 안에서 돌리는 조작 글 ----------
// 구글이 화면을 바꾸면 여기만 고친다. 찾지 못하면 앱이 창을 앞으로 띄워 사용자가 직접 만들게 한다(그림이 나오면 앱이 가져간다).

/** 입력 칸을 찾아 비우고 누를 준비를 한다. 찾으면 true */
export const FOCUS_EDITOR_JS = `(() => {
  const el = document.querySelector('rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], [contenteditable="true"][role="textbox"], textarea');
  if (!el) return false;
  el.focus();
  if (el.tagName === 'TEXTAREA') el.value = ''; else el.textContent = '';
  return true;
})()`;

/** 보내기 단추를 누른다. 누르면 true */
export const CLICK_SEND_JS = `(() => {
  const cands = [...document.querySelectorAll('button')].filter((b) => {
    const t = ((b.getAttribute('aria-label') || '') + ' ' + (b.className || '') + ' ' + (b.getAttribute('mattooltip') || '')).toLowerCase();
    return /send|보내기|전송|메시지 보내기/.test(t);
  });
  const b = cands.find((x) => !x.disabled && x.getAttribute('aria-disabled') !== 'true');
  if (!b) return false;
  b.click();
  return true;
})()`;

/** 화면의 그림 목록(주소·크기). 답 영역 안의 그림만 */
export const COLLECT_IMAGES_JS = `(() => {
  const root = document.querySelector('main') || document.body;
  return [...root.querySelectorAll('img')]
    .filter((i) => i.complete && !i.closest('header, nav, [role="navigation"], .avatar, user-query'))
    .map((i) => ({ src: i.currentSrc || i.src || '', w: i.naturalWidth || 0, h: i.naturalHeight || 0 }));
})()`;

/** 로그인 화면으로 넘어갔는지(로그아웃 상태) */
export const NEEDS_LOGIN_JS = `(() => location.hostname.startsWith('accounts.') || !!document.querySelector('a[href*="ServiceLogin"], a[href*="accounts.google.com/signin"]'))()`;

/** 창 안 주소(blob:·data:)의 그림을 글(base64)로 받아 온다 */
export function fetchInPageJs(src: string): string {
  return `(async () => {
  const r = await fetch(${JSON.stringify(src)});
  const b = await r.blob();
  const buf = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { mime: b.type || '', b64: btoa(s) };
})()`;
}
