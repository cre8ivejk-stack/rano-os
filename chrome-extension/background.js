// 라노 OS — Gemini 연결 확장 (D안, 2026-12-18)
// 평소 쓰는 크롬에서 돈다. 라노 OS 가 "그림 만들어 줘"를 보내면 이 크롬에 이미 로그인된 Gemini 를 뒤쪽 탭으로 열어
// 요청 글을 넣고, 새 그림이 나오면 받아서 라노 OS 로 돌려준 뒤 탭을 닫는다.
// 라노 OS 와는 크롬 공식 통로(native messaging)로만 잇는다: 크롬이 라노가 준비해 둔 작은 중계 프로그램을 띄우고,
// 그 프로그램이 라노 앱과 맥 안에서만 쓰는 연결(소켓 파일)로 말을 주고받는다. 인터넷 포트는 열지 않는다.
// 이 확장이 열거나 읽는 곳은 gemini.google.com 과 그 그림 주소(googleusercontent.com)뿐이다.
'use strict';

const HOST = 'com.rano.os.gemini';
const GEMINI_URL = 'https://gemini.google.com/app';
const EDITOR_WAIT_MS = 30000;
const LOAD_WAIT_MS = 60000;
const MAX_BYTES = 30 * 1024 * 1024;

let port = null;
const jobs = new Map(); // 일 번호 → { cancelled, tabId }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(msg) {
  try {
    if (port) port.postMessage(msg);
  } catch {
    /* 끊겼으면 다음 연결 때 다시 */
  }
}

function cancelAll() {
  for (const job of jobs.values()) job.cancelled = true;
}

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch {
    port = null;
    return;
  }
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // 중계 프로그램이 없으면(라노 쪽 준비 전) 여기로 온다. 1분마다 다시 해 본다
    port = null;
    cancelAll();
  });
  send({ type: 'hello', version: chrome.runtime.getManifest().version });
}

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ping') send({ type: 'pong', version: chrome.runtime.getManifest().version });
  else if (msg.type === 'cancel' && jobs.has(msg.id)) jobs.get(msg.id).cancelled = true;
  else if (msg.type === 'appGone') cancelAll();
  else if (msg.type === 'make' && typeof msg.id === 'string' && typeof msg.text === 'string') void runJob(msg);
}

chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.create('rano-reconnect', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(connect);
connect();

// ---------- 탭 안에서 돌리는 조각(밖의 이름을 쓰지 않는다) ----------
// 구글이 Gemini 화면을 바꾸면 여기와 라노 앱의 geminiRules.ts 를 함께 고친다.

function pageState() {
  const login = location.hostname.startsWith('accounts.') || !!document.querySelector('a[href*="ServiceLogin"], a[href*="accounts.google.com/signin"]');
  const editor = !!document.querySelector('rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], [contenteditable="true"][role="textbox"], textarea');
  return { login, editor };
}

async function typeAndSend(text) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const el = document.querySelector('rich-textarea [contenteditable="true"], div.ql-editor[contenteditable="true"], [contenteditable="true"][role="textbox"], textarea');
  if (!el) return false;
  el.focus();
  if (el.tagName === 'TEXTAREA') {
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    el.textContent = '';
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (!ok || !el.textContent.trim()) {
      el.replaceChildren(...text.split('\n').map((line) => {
        const p = document.createElement('p');
        p.textContent = line;
        return p;
      }));
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  }
  for (let i = 0; i < 8; i++) {
    await wait(700);
    const b = [...document.querySelectorAll('button')].find((x) => {
      const t = ((x.getAttribute('aria-label') || '') + ' ' + (x.className || '') + ' ' + (x.getAttribute('mattooltip') || '')).toLowerCase();
      return /send|보내기|전송|메시지 보내기/.test(t) && !x.disabled && x.getAttribute('aria-disabled') !== 'true';
    });
    if (b) {
      b.click();
      return true;
    }
  }
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
  return true;
}

function collectImages() {
  const root = document.querySelector('main') || document.body;
  return [...root.querySelectorAll('img')]
    .filter((i) => i.complete && !i.closest('header, nav, [role="navigation"], .avatar, user-query'))
    .map((i) => ({ src: i.currentSrc || i.src || '', w: i.naturalWidth || 0, h: i.naturalHeight || 0 }));
}

async function fetchInPage(src) {
  const r = await fetch(src);
  const b = await r.blob();
  const buf = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------- 일 처리 ----------

async function inTab(tabId, func, args = []) {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    return r ? r.result : null;
  } catch {
    return null;
  }
}

async function tabAlive(tabId) {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

async function waitLoaded(tabId, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') return true;
    } catch {
      return false;
    }
    await sleep(500);
  }
  return false;
}

function allowedImageUrl(src) {
  let u;
  try {
    u = new URL(src);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  const ok = (d) => h === d || h.endsWith('.' + d);
  return ok('google.com') || ok('gstatic.com') || ok('googleusercontent.com');
}

function pickNew(before, now) {
  const old = new Set(before);
  const fresh = (now || []).filter((i) => i && typeof i.src === 'string' && i.src && !old.has(i.src) && i.w >= 256 && i.h >= 256);
  return fresh.length ? fresh[fresh.length - 1] : null;
}

/** 새 그림이 두 번 이어서 보이면(다 그려진 뒤) 돌려준다 */
async function waitImage(tabId, before, ms, job) {
  const end = Date.now() + ms;
  let last = '';
  while (Date.now() < end && !job.cancelled) {
    if (!(await tabAlive(tabId))) return null;
    const hit = pickNew(before, await inTab(tabId, collectImages));
    if (hit && hit.src === last) return hit;
    last = hit ? hit.src : '';
    await sleep(2000);
  }
  return null;
}

function toBase64(buf) {
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

async function download(tabId, src) {
  if (/^(blob|data):/.test(src)) return await inTab(tabId, fetchInPage, [src]);
  if (!allowedImageUrl(src)) return null;
  try {
    const r = await fetch(src, { credentials: 'include' });
    if (!r.ok) return null;
    const buf = new Uint8Array(await r.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) return null;
    return toBase64(buf);
  } catch {
    return null;
  }
}

async function runJob(msg) {
  const id = msg.id;
  const autoMs = Math.min(Math.max(Number(msg.autoMs) || 180000, 10000), 600000);
  const manualMs = Math.min(Math.max(Number(msg.manualMs) || 600000, 0), 1800000);
  const job = { cancelled: false, tabId: null };
  jobs.set(id, job);
  const fail = (message, extra = {}) => send({ type: 'result', id, ok: false, message, ...extra });
  const stopped = () => fail('과제가 멈춰 그림 만들기를 그만뒀어요');
  try {
    const tab = await chrome.tabs.create({ url: GEMINI_URL, active: false });
    job.tabId = tab.id;
    await waitLoaded(tab.id, LOAD_WAIT_MS);
    let ready = false;
    const until = Date.now() + EDITOR_WAIT_MS;
    while (Date.now() < until && !job.cancelled) {
      if (!(await tabAlive(tab.id))) return fail('Gemini 탭이 닫혀 그림을 만들지 못했어요');
      const st = await inTab(tab.id, pageState);
      if (st && st.login) return fail('이 크롬의 Gemini 에 로그인되어 있지 않아요. 평소 크롬에서 gemini.google.com 에 구독 중인 구글 계정으로 로그인해 주세요.', { needsLogin: true });
      if (st && st.editor) {
        ready = true;
        break;
      }
      await sleep(1000);
    }
    if (job.cancelled) return stopped();
    let before = ((await inTab(tab.id, collectImages)) || []).map((i) => i.src);
    let hit = null;
    if (ready && (await inTab(tab.id, typeAndSend, [msg.text]))) hit = await waitImage(tab.id, before, autoMs, job);
    let manual = false;
    if (!hit && !job.cancelled && manualMs > 0 && (await tabAlive(tab.id))) {
      // 자동으로 안 되면 탭을 앞으로 띄워 사용자가 직접 만들게 한다. 새 그림이 나오면 그것을 가져간다
      manual = true;
      before = ((await inTab(tab.id, collectImages)) || []).map((i) => i.src);
      try {
        const t = await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(t.windowId, { focused: true });
      } catch {
        /* 못 띄워도 기다리기는 이어 간다 */
      }
      send({ type: 'note', id, text: `Gemini 에서 자동으로 만들지 못해 크롬에 Gemini 탭을 띄웠어요. 그 탭에 이 글을 넣어 그림을 만들어 주시면 앱이 가져가요: ${String(msg.prompt || '').slice(0, 120)}` });
      hit = await waitImage(tab.id, before, manualMs, job);
    }
    if (job.cancelled) return stopped();
    if (!hit) return fail(manual ? 'Gemini 탭에서 새 그림이 나오지 않았어요(시간 초과 또는 탭 닫힘)' : 'Gemini 에서 그림이 나오지 않았어요');
    const b64 = await download(tab.id, hit.src);
    if (!b64) return fail('그림은 나왔는데 받아 오지 못했어요');
    send({ type: 'result', id, ok: true, b64, manual });
  } catch (e) {
    fail('크롬 확장에서 그림을 만들다 오류가 났어요');
  } finally {
    jobs.delete(id);
    if (job.tabId != null) chrome.tabs.remove(job.tabId).catch(() => undefined);
  }
}
