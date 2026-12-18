// Gemini 창 (0.9.30, 사용자 결정 B안): 맥에 깔린 진짜 구글 크롬을 '라노 전용 프로필'로 띄워 쓴다.
// 0.9.29의 앱 안 창(Electron)은 구글이 "안전하지 않은 브라우저"로 보고 로그인을 막아서 바꿨다.
// - 로그인: 조종 없이 크롬만 띄운다. 사용자가 구독 중인 구글 계정으로 로그인하고 크롬을 끝내면(⌘Q) 로그인 여부를 확인한다.
// - 그림 만들기: 같은 프로필을 조종 도구(playwright-core, 포트 없이 pipe 로 연결)로 열고, 창을 내려 둔 채 Gemini 화면에 요청 글을 넣어 그림을 받아 온다.
// - 프로필은 앱 데이터 폴더(~/Library/Application Support/<앱>/gemini-chrome)에만 있다. 평소 쓰는 크롬 프로필은 건드리지 않는다.
//   리더·팀원은 이 폴더를 볼 수 없고(작업 구역 밖), 앱이 돌려주는 그림 파일만 받는다.
// - 자동으로 안 되면 그 크롬 창을 앞으로 띄워 사용자가 직접 만들게 하고, 새 그림이 나오면 그것을 가져간다.
import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import {
  CHROME_AUTO_ARGS,
  CHROME_IGNORE_DEFAULT_ARGS,
  CLICK_SEND_JS,
  COLLECT_IMAGES_JS,
  FOCUS_EDITOR_JS,
  GEMINI_URL,
  NEEDS_LOGIN_JS,
  chromeCandidates,
  chromeLoginArgs,
  fetchInPageJs,
  geminiNavAllowed,
  geminiRequestText,
  loginStateFrom,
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
const NO_CHROME_MSG = '이 맥에 구글 크롬이 없어요. 크롬을 설치한 뒤 다시 해 주세요(Gemini 는 라노 전용 크롬 창으로 써요).';
const BUSY_MSG = '라노 전용 크롬 창이 열려 있어요. 그 크롬을 ⌘Q 로 끝낸 뒤 다시 해 주세요.';

const profileDir = () => path.join(app.getPath('userData'), 'gemini-chrome');
const stateFile = () => path.join(app.getPath('userData'), 'gemini-chrome-state.json');

function chromePath(): string | null {
  return chromeCandidates(os.homedir()).find((p) => existsSync(p)) ?? null;
}

function readState(): boolean {
  try {
    return loginStateFrom(JSON.parse(readFileSync(stateFile(), 'utf8')));
  } catch {
    return false;
  }
}

async function writeState(loggedIn: boolean): Promise<void> {
  try {
    await fs.mkdir(path.dirname(stateFile()), { recursive: true });
    await fs.writeFile(stateFile(), JSON.stringify({ loggedIn, at: new Date().toISOString() }));
  } catch {
    /* 상태 기록 실패는 다음 확인 때 다시 정해진다 */
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let loginProc: ChildProcess | null = null;
let autoOpen = false; // 조종 중인 크롬이 열려 있음(같은 프로필을 둘이 동시에 열 수 없다)

/** 전용 프로필 크롬을 조종 통로로 연다. 창은 내려 둔다 */
async function openAuto(exe: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const { chromium } = await import('playwright-core');
  await fs.mkdir(profileDir(), { recursive: true });
  const ctx = await chromium.launchPersistentContext(profileDir(), {
    executablePath: exe,
    headless: false,
    viewport: null,
    acceptDownloads: false,
    args: [...CHROME_AUTO_ARGS],
    ignoreDefaultArgs: [...CHROME_IGNORE_DEFAULT_ARGS],
  });
  // 새 창(팝업)은 바로 닫는다. 사용자가 직접 만들 때는 이 창 하나로 충분하다
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  ctx.on('page', (p) => {
    if (p !== page) p.close().catch(() => undefined);
  });
  await windowState(page, 'minimized');
  return { ctx, page };
}

/** 크롬 창 내리기·띄우기 */
async function windowState(page: Page, state: 'minimized' | 'normal'): Promise<void> {
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number };
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state } });
    await cdp.detach().catch(() => undefined);
  } catch {
    /* 창 상태를 못 바꿔도 만들기는 이어 간다 */
  }
}

/** 전용 프로필의 구글 로그인 쿠키로 로그인 여부를 확인하고 기록한다 */
async function checkLogin(exe: string): Promise<boolean> {
  let ctx: BrowserContext | null = null;
  autoOpen = true;
  try {
    ({ ctx } = await openAuto(exe));
    const cookies = await ctx.cookies(['https://google.com', 'https://gemini.google.com', 'https://accounts.google.com']);
    const ok = looksLoggedIn(cookies.map((c) => c.name));
    await writeState(ok);
    return ok;
  } catch {
    return readState();
  } finally {
    await ctx?.close().catch(() => undefined);
    autoOpen = false;
  }
}

/** 로그인 상태(마지막으로 확인한 값) */
export async function geminiStatus(): Promise<{ loggedIn: boolean }> {
  return { loggedIn: readState() };
}

/** 로그인: 조종 없이 전용 프로필 크롬을 띄우고, 사용자가 크롬을 끝내면 로그인 여부를 돌려준다 */
export function geminiLogin(): Promise<{ ok: boolean; loggedIn: boolean; message: string }> {
  const exe = chromePath();
  if (!exe) return Promise.resolve({ ok: false, loggedIn: readState(), message: NO_CHROME_MSG });
  if (loginProc) return Promise.resolve({ ok: true, loggedIn: false, message: '로그인용 크롬이 이미 열려 있어요. 로그인한 뒤 크롬을 ⌘Q 로 끝내 주세요.' });
  if (autoOpen) return Promise.resolve({ ok: false, loggedIn: readState(), message: '지금 그림을 만드는 중이에요. 끝난 뒤 다시 눌러 주세요.' });
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(exe, chromeLoginArgs(profileDir()), { stdio: 'ignore' });
    } catch {
      resolve({ ok: false, loggedIn: readState(), message: '크롬을 열지 못했어요' });
      return;
    }
    loginProc = child;
    const started = Date.now();
    let done = false;
    const finish = async (failed: boolean) => {
      if (done) return;
      done = true;
      loginProc = null;
      if (failed) return resolve({ ok: false, loggedIn: readState(), message: '크롬을 열지 못했어요' });
      // 바로 끝났으면 같은 프로필 크롬이 이미 켜져 있어 그쪽 창으로 넘어간 것이다
      if (Date.now() - started < 3000) return resolve({ ok: false, loggedIn: readState(), message: BUSY_MSG });
      const ok = await checkLogin(exe);
      resolve({ ok: true, loggedIn: ok, message: ok ? '로그인됐어요' : '아직 로그인되지 않았어요' });
    };
    child.once('error', () => void finish(true));
    child.once('exit', () => void finish(false));
  });
}

/** 로그아웃: 전용 프로필 폴더를 통째로 비운다 */
export async function geminiLogout(): Promise<{ ok: boolean; message: string }> {
  if (loginProc || autoOpen) return { ok: false, message: BUSY_MSG };
  try {
    await fs.rm(profileDir(), { recursive: true, force: true });
    await writeState(false);
    return { ok: true, message: '로그아웃했어요' };
  } catch {
    return { ok: false, message: '로그아웃하지 못했어요' };
  }
}

async function js<T>(page: Page, code: string): Promise<T | null> {
  if (page.isClosed()) return null;
  try {
    return (await page.evaluate(code)) as T;
  } catch {
    return null;
  }
}

async function images(page: Page): Promise<PageImage[]> {
  const list = await js<PageImage[]>(page, COLLECT_IMAGES_JS);
  return Array.isArray(list) ? list : [];
}

/** 새 그림이 두 번 이어서 보이면(다 그려진 뒤) 돌려준다 */
async function waitImage(page: Page, before: string[], ms: number, signal?: AbortSignal): Promise<PageImage | null> {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end && !page.isClosed() && !signal?.aborted) {
    const hit = pickNewImage(before, await images(page));
    if (hit && hit.src === last) return hit;
    last = hit?.src ?? '';
    await sleep(2000);
  }
  return null;
}

async function download(page: Page, img: PageImage): Promise<ImageMakeResult> {
  let data: Uint8Array | null = null;
  if (/^(blob|data):/.test(img.src)) {
    const r = await js<{ mime: string; b64: string }>(page, fetchInPageJs(img.src));
    if (r?.b64) data = Uint8Array.from(Buffer.from(r.b64, 'base64'));
  } else if (geminiNavAllowed(img.src) && !page.isClosed()) {
    try {
      const res = await page.context().request.get(img.src);
      if (res.ok()) data = new Uint8Array(await res.body());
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
  if (!readState()) return { ok: false, needsLogin: true, message: LOGIN_MSG };
  const exe = chromePath();
  if (!exe) return { ok: false, message: NO_CHROME_MSG };
  if (loginProc) return { ok: false, message: BUSY_MSG };
  let ctx: BrowserContext | null = null;
  autoOpen = true;
  try {
    req.onNote?.('라노 전용 크롬의 Gemini 에서 그림을 만드는 중이에요');
    let page: Page;
    try {
      ({ ctx, page } = await openAuto(exe));
    } catch {
      return { ok: false, message: `라노 전용 크롬을 열지 못했어요. ${BUSY_MSG}` };
    }
    await page.goto(GEMINI_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
    // 입력 칸 기다리기
    let ready = false;
    const until = Date.now() + EDITOR_WAIT_MS;
    while (Date.now() < until && !req.signal?.aborted && !page.isClosed()) {
      if (await js<boolean>(page, NEEDS_LOGIN_JS)) {
        await writeState(false);
        return { ok: false, needsLogin: true, message: LOGIN_MSG };
      }
      if (await js<boolean>(page, FOCUS_EDITOR_JS)) {
        ready = true;
        break;
      }
      await sleep(1000);
    }
    if (req.signal?.aborted) return { ok: false, message: '과제가 멈춰 그림 만들기를 그만뒀어요' };
    let before = (await images(page)).map((i) => i.src);
    let hit: PageImage | null = null;
    if (ready) {
      await page.keyboard.insertText(geminiRequestText(req.prompt));
      await sleep(600);
      if (!(await js<boolean>(page, CLICK_SEND_JS))) await page.keyboard.press('Enter').catch(() => undefined);
      hit = await waitImage(page, before, AUTO_WAIT_MS, req.signal);
    }
    let manual = false;
    if (!hit && !req.signal?.aborted && !page.isClosed()) {
      // 자동으로 안 되면 크롬 창을 띄워 사용자가 직접 만들게 한다. 새 그림이 나오면 그것을 가져간다
      manual = true;
      before = (await images(page)).map((i) => i.src);
      await windowState(page, 'normal');
      await page.bringToFront().catch(() => undefined);
      req.onNote?.(`Gemini 에서 자동으로 만들지 못해 라노 전용 크롬 창을 띄웠어요. 10분 안에 그 창에 이 글을 넣어 그림을 만들어 주시면 앱이 가져가요: ${req.prompt.slice(0, 120)}`);
      hit = await waitImage(page, before, MANUAL_WAIT_MS, req.signal);
    }
    if (req.signal?.aborted) return { ok: false, message: '과제가 멈춰 그림 만들기를 그만뒀어요' };
    if (!hit) return { ok: false, message: manual ? 'Gemini 창에서 새 그림이 나오지 않았어요(시간 초과 또는 창 닫힘)' : 'Gemini 에서 그림이 나오지 않았어요' };
    await writeState(true);
    const r = await download(page, hit);
    return r.ok ? { ...r, manual } : r;
  } finally {
    await ctx?.close().catch(() => undefined);
    autoOpen = false;
  }
}

// 한 번에 하나씩(같은 프로필을 여러 크롬이 동시에 열 수 없다)
let chain: Promise<unknown> = Promise.resolve();
export function makeImageWithGemini(req: ImageMakeRequest): Promise<ImageMakeResult> {
  const run = chain.then(
    () => makeOne(req),
    () => makeOne(req),
  );
  chain = run.catch(() => undefined);
  return run.catch(() => ({ ok: false as const, message: 'Gemini 창에서 그림을 만들다 오류가 났어요' }));
}
