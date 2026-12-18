// 앱 안 'Gemini 창' (0.9.29): 구독 중인 구글 계정으로 한 번 로그인해 두고, 리더·팀원이 그림을 부탁하면 앱이 그 창에 요청 글을 넣어 그림을 받아 온다.
// - 로그인 정보는 이 창 전용 저장 공간(GEMINI_PARTITION)에만 남는다. 리더·팀원은 쿠키·창 내용을 볼 수 없고, 앱이 돌려주는 그림 파일만 받는다.
// - 창은 구글 주소만 열고(geminiNavAllowed), 새 창·내려받기·카메라 같은 권한 요청은 모두 막는다.
// - 구글이 화면을 바꿔 자동 조작이 안 되면 창을 앞으로 띄워 사용자가 직접 만들게 하고, 새 그림이 나오면 그것을 가져간다.
import { BrowserWindow, session, type Session } from 'electron';
import {
  CLICK_SEND_JS,
  COLLECT_IMAGES_JS,
  FOCUS_EDITOR_JS,
  GEMINI_PARTITION,
  GEMINI_URL,
  NEEDS_LOGIN_JS,
  fetchInPageJs,
  geminiNavAllowed,
  geminiRequestText,
  looksLoggedIn,
  pickNewImage,
  sniffImageMime,
  type PageImage,
} from './geminiRules.js';
import type { ImageMakeRequest, ImageMakeResult } from './imageMaker.js';

const AUTO_WAIT_MS = 3 * 60_000; // 자동으로 넣은 뒤 그림을 기다리는 시간
const MANUAL_WAIT_MS = 10 * 60_000; // 사용자가 창에서 직접 만들 때 기다리는 시간
const EDITOR_WAIT_MS = 30_000;
const MAX_BYTES = 30 * 1024 * 1024;
const LOGIN_MSG = 'Gemini 에 로그인되어 있지 않아요. 설정 › 모델 › Gemini 계정에서 [구글 계정으로 로그인]을 먼저 해 주세요.';

let prepared = false;
function ses(): Session {
  const s = session.fromPartition(GEMINI_PARTITION);
  if (!prepared) {
    prepared = true;
    s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (e) => e.preventDefault());
    // 구글 로그인은 내장 브라우저 표시(Electron/…, 앱 이름/…)가 있으면 막는 일이 많아, 이 창만 일반 크롬 표시로 둔다
    s.setUserAgent(s.getUserAgent().replace(/\s(?!(?:Mozilla|AppleWebKit|Chrome|Safari)\/)[^\s()]+\/[\w.]+/g, ''));
  }
  return s;
}

function newWindow(show: boolean, title: string): BrowserWindow {
  const win = new BrowserWindow({
    show,
    width: 1100,
    height: 860,
    title,
    webPreferences: { partition: GEMINI_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  ses();
  win.on('page-title-updated', (e) => e.preventDefault()); // 창 제목은 앱이 정한 안내 그대로
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const stop = (e: { preventDefault: () => void }, url: string) => {
    if (!geminiNavAllowed(url)) e.preventDefault();
  };
  wc.on('will-navigate', stop);
  wc.on('will-redirect', stop);
  return win;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 로그인 상태 */
export async function geminiStatus(): Promise<{ loggedIn: boolean }> {
  try {
    const cookies = await ses().cookies.get({});
    return { loggedIn: looksLoggedIn(cookies.filter((c) => /(^|\.)google\.com$/.test(String(c.domain ?? '').replace(/^\./, ''))).map((c) => c.name)) };
  } catch {
    return { loggedIn: false };
  }
}

let loginWin: BrowserWindow | null = null;
/** 로그인 창을 띄우고, 사용자가 창을 닫으면 로그인 상태를 돌려준다 */
export function geminiLogin(): Promise<{ ok: boolean; loggedIn: boolean; message: string }> {
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus();
    return Promise.resolve({ ok: true, loggedIn: false, message: '로그인 창이 이미 열려 있어요' });
  }
  const win = newWindow(true, '라노 OS · Gemini 로그인 — 로그인이 끝나면 이 창을 닫아 주세요');
  loginWin = win;
  return new Promise((resolve) => {
    win.on('closed', async () => {
      loginWin = null;
      const s = await geminiStatus();
      resolve({ ok: true, loggedIn: s.loggedIn, message: s.loggedIn ? '로그인됐어요' : '아직 로그인되지 않았어요' });
    });
    win.loadURL(GEMINI_URL).catch(() => undefined);
  });
}

/** 로그아웃: 이 창 전용 저장 공간을 비운다 */
export async function geminiLogout(): Promise<{ ok: boolean; message: string }> {
  try {
    await ses().clearStorageData();
    await ses().clearCache();
    return { ok: true, message: '로그아웃했어요' };
  } catch {
    return { ok: false, message: '로그아웃하지 못했어요' };
  }
}

async function js<T>(win: BrowserWindow, code: string): Promise<T | null> {
  if (win.isDestroyed()) return null;
  try {
    return (await win.webContents.executeJavaScript(code, true)) as T;
  } catch {
    return null;
  }
}

async function images(win: BrowserWindow): Promise<PageImage[]> {
  const list = await js<PageImage[]>(win, COLLECT_IMAGES_JS);
  return Array.isArray(list) ? list : [];
}

/** 새 그림이 두 번 이어서 보이면(다 그려진 뒤) 돌려준다 */
async function waitImage(win: BrowserWindow, before: string[], ms: number, signal?: AbortSignal): Promise<PageImage | null> {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end && !win.isDestroyed() && !signal?.aborted) {
    const hit = pickNewImage(before, await images(win));
    if (hit && hit.src === last) return hit;
    last = hit?.src ?? '';
    await sleep(2000);
  }
  return null;
}

async function download(win: BrowserWindow, img: PageImage): Promise<ImageMakeResult> {
  let data: Uint8Array | null = null;
  if (/^(blob|data):/.test(img.src)) {
    const r = await js<{ mime: string; b64: string }>(win, fetchInPageJs(img.src));
    if (r?.b64) data = Uint8Array.from(Buffer.from(r.b64, 'base64'));
  } else if (geminiNavAllowed(img.src)) {
    try {
      const res = await ses().fetch(img.src);
      if (res.ok) data = new Uint8Array(await res.arrayBuffer());
    } catch {
      data = null;
    }
  }
  if (!data || !data.length) return { ok: false, message: '그림은 나왔는데 받아 오지 못했어요' };
  if (data.length > MAX_BYTES) return { ok: false, message: '그림 파일이 너무 커요(30MB 넘음)' };
  const mime = sniffImageMime(data);
  if (!mime) return { ok: false, message: '받아 온 파일이 그림(png·jpg·webp)이 아니에요' };
  return { ok: true, data, mime };
}

async function makeOne(req: ImageMakeRequest): Promise<ImageMakeResult> {
  if (!(await geminiStatus()).loggedIn) return { ok: false, needsLogin: true, message: LOGIN_MSG };
  const win = newWindow(false, '라노 OS · Gemini (이미지 만들기 중)');
  try {
    req.onNote?.('Gemini 창에서 그림을 만드는 중이에요');
    await win.loadURL(GEMINI_URL).catch(() => undefined);
    // 입력 칸 기다리기
    let ready = false;
    const until = Date.now() + EDITOR_WAIT_MS;
    while (Date.now() < until && !req.signal?.aborted && !win.isDestroyed()) {
      if (await js<boolean>(win, NEEDS_LOGIN_JS)) return { ok: false, needsLogin: true, message: LOGIN_MSG };
      if (await js<boolean>(win, FOCUS_EDITOR_JS)) {
        ready = true;
        break;
      }
      await sleep(1000);
    }
    if (req.signal?.aborted) return { ok: false, message: '과제가 멈춰 그림 만들기를 그만뒀어요' };
    let before = (await images(win)).map((i) => i.src);
    let hit: PageImage | null = null;
    if (ready) {
      await win.webContents.insertText(geminiRequestText(req.prompt));
      await sleep(600);
      if (!(await js<boolean>(win, CLICK_SEND_JS))) {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      }
      hit = await waitImage(win, before, AUTO_WAIT_MS, req.signal);
    }
    let manual = false;
    if (!hit && !req.signal?.aborted && !win.isDestroyed()) {
      // 자동으로 안 되면 창을 띄워 사용자가 직접 만들게 한다. 새 그림이 나오면 그것을 가져간다
      manual = true;
      before = (await images(win)).map((i) => i.src);
      win.setTitle('라노 OS · Gemini — 자동으로 만들지 못했어요. 여기서 직접 그림을 만들면 앱이 가져가요(10분 안)');
      win.show();
      win.focus();
      req.onNote?.(`Gemini 창에서 자동으로 만들지 못해 창을 띄웠어요. 창에 이 글을 넣어 그림을 만들어 주시면 앱이 가져가요: ${req.prompt.slice(0, 120)}`);
      hit = await waitImage(win, before, MANUAL_WAIT_MS, req.signal);
    }
    if (req.signal?.aborted) return { ok: false, message: '과제가 멈춰 그림 만들기를 그만뒀어요' };
    if (!hit) return { ok: false, message: manual ? 'Gemini 창에서 새 그림이 나오지 않았어요(시간 초과 또는 창 닫힘)' : 'Gemini 에서 그림이 나오지 않았어요' };
    const r = await download(win, hit);
    return r.ok ? { ...r, manual } : r;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

// 한 번에 하나씩(같은 계정 창을 여러 개 동시에 조작하지 않는다)
let chain: Promise<unknown> = Promise.resolve();
export function makeImageWithGemini(req: ImageMakeRequest): Promise<ImageMakeResult> {
  const run = chain.then(
    () => makeOne(req),
    () => makeOne(req),
  );
  chain = run.catch(() => undefined);
  return run.catch(() => ({ ok: false as const, message: 'Gemini 창에서 그림을 만들다 오류가 났어요' }));
}
