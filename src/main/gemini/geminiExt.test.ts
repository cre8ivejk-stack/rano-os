// 평소 크롬의 라노 확장(D안) 시험: 크롬 통로 글 나누기, 안내 파일·셸 스크립트, 확장 고정 ID, 확장 준비,
// 그리고 진짜 중계 프로그램(host.js)을 셸 스크립트로 띄우고 가짜 크롬(표준 입출력)과 앱 쪽 ExtBridge 를 이어 끝까지 주고받기.
// 실행: 빌드 후 작업 폴더에서 `node --test dist/main/gemini/geminiExt.test.js`
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { EXT_NOT_CONNECTED_MSG, ExtBridge, extPathsFrom, extensionPrepared, pickImageMaker, prepareExtension } from './extensionBridge.js';
import { EXTENSION_FILES, EXTENSION_ID, HOST_JS, NATIVE_HOST_NAME, decodeNative, encodeNative, hostWrapper, nativeHostManifest, nativeHostsDir, shQuote } from './extensionRules.js';
import type { ImageMakeResult } from './imageMaker.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const extDir = path.join(process.cwd(), 'chrome-extension');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = () => mkdtempSync(path.join(tmpdir(), 'rano-ext-'));

test('크롬 통로 글: 길이+JSON 을 나눠 받아도 다시 맞춤, 너무 큰 통은 tooBig', () => {
  const a = encodeNative({ type: 'hello', version: '1.0.0' });
  const b = encodeNative({ type: 'note', id: 'x', text: '한글 글' });
  const all = Buffer.concat([a, b]);
  const first = decodeNative(all.subarray(0, a.length + 3));
  assert.deepEqual(first.messages, [{ type: 'hello', version: '1.0.0' }]);
  assert.equal(first.rest.length, 3);
  const second = decodeNative(Buffer.concat([first.rest, all.subarray(a.length + 3)]));
  assert.deepEqual(second.messages, [{ type: 'note', id: 'x', text: '한글 글' }]);
  const big = Buffer.alloc(4);
  big.writeUInt32LE(200 * 1024 * 1024, 0);
  assert.equal(decodeNative(big).tooBig, true);
});

test('확장 고정 ID: manifest key 에서 나온 ID 와 앱이 아는 ID 가 같음, 권한은 Gemini·그림 주소만', () => {
  const man = JSON.parse(readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  const hex = createHash('sha256').update(Buffer.from(man.key, 'base64')).digest('hex').slice(0, 32);
  const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  assert.equal(id, EXTENSION_ID);
  assert.equal(man.manifest_version, 3);
  assert.deepEqual([...man.permissions].sort(), ['alarms', 'nativeMessaging', 'scripting']);
  assert.deepEqual(man.host_permissions, ['https://gemini.google.com/*', 'https://*.googleusercontent.com/*']);
  for (const f of EXTENSION_FILES) assert.ok(existsSync(path.join(extDir, f)), f);
  const bg = readFileSync(path.join(extDir, 'background.js'), 'utf8');
  assert.ok(bg.includes(`'${NATIVE_HOST_NAME}'`));
  assert.doesNotThrow(() => new vm.Script(bg)); // 문법 확인(실행은 안 함)
  assert.doesNotThrow(() => new vm.Script(HOST_JS));
});

test('크롬 안내 파일·셸 스크립트: 우리 확장만 허용, 빈칸·따옴표 든 경로도 안전하게', () => {
  const m = JSON.parse(nativeHostManifest('/x/host.sh'));
  assert.equal(m.name, NATIVE_HOST_NAME);
  assert.equal(m.type, 'stdio');
  assert.equal(m.path, '/x/host.sh');
  assert.deepEqual(m.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);
  assert.equal(nativeHostsDir('/Users/a'), '/Users/a/Library/Application Support/Google/Chrome/NativeMessagingHosts');
  assert.equal(shQuote("a b'c$d"), `'a b'\\''c$d'`);
  const w = hostWrapper('/Applications/라노 OS.app/Contents/MacOS/라노 OS', '/d/host.js', '/d/s.sock');
  assert.ok(w.startsWith('#!/bin/sh\n'));
  assert.ok(w.includes(`exec '/Applications/라노 OS.app/Contents/MacOS/라노 OS' '/d/host.js' '/d/s.sock'`));
  assert.ok(w.includes('export ELECTRON_RUN_AS_NODE'));
});

test('확장 준비: 확장 파일 복사, 중계 프로그램(실행 가능), 크롬 안내 파일', async () => {
  const root = tmp();
  const p = { appExtDir: extDir, dataDir: path.join(root, 'data'), exe: '/bin/echo', home: path.join(root, 'home') };
  assert.equal(extensionPrepared(p), false);
  const r = await prepareExtension(p);
  assert.equal(r.ok, true, r.message);
  const t = extPathsFrom(p);
  assert.equal(r.folder, t.extDir);
  for (const f of EXTENSION_FILES) assert.equal(readFileSync(path.join(t.extDir, f), 'utf8'), readFileSync(path.join(extDir, f), 'utf8'));
  assert.equal(readFileSync(t.hostJs, 'utf8'), HOST_JS);
  assert.ok(statSync(t.wrapper).mode & 0o100);
  assert.equal(JSON.parse(readFileSync(t.manifest, 'utf8')).path, t.wrapper);
  assert.ok(t.manifest.startsWith(path.join(root, 'home', 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')));
  assert.equal(extensionPrepared(p), true);
  const bad = await prepareExtension({ ...p, appExtDir: path.join(root, 'none') });
  assert.equal(bad.ok, false);
});

test('고르기: 확장이 연결돼 있으면 확장, 아니면 다른 방식 없이 [크롬 확장 준비] 안내', async () => {
  let connected = false;
  const used: string[] = [];
  const ok = (who: string) => async (): Promise<ImageMakeResult> => (used.push(who), { ok: false, message: who });
  const maker = pickImageMaker({ status: () => ({ connected }), make: ok('ext') });
  const off = await maker({ prompt: 'a' });
  assert.equal(off.ok, false);
  assert.equal(off.ok === false && off.message, EXT_NOT_CONNECTED_MSG);
  assert.match(EXT_NOT_CONNECTED_MSG, /크롬 확장 준비/);
  assert.equal(off.ok === false && off.needsLogin, undefined); // 그림 없이 일을 이어 가라는 말이 붙도록
  connected = true;
  await maker({ prompt: 'b' });
  assert.deepEqual(used, ['ext']);
});

// ---------- 진짜 중계 프로그램으로 끝까지 ----------

class FakeChrome {
  host: ChildProcessWithoutNullStreams;
  got: any[] = [];
  private buf: Buffer = Buffer.alloc(0);
  onMsg: (m: any) => void = () => undefined;
  constructor(wrapper: string) {
    this.host = spawn('/bin/sh', [wrapper], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.host.stdout.on('data', (d: Buffer) => {
      const r = decodeNative(Buffer.concat([this.buf, d]));
      this.buf = r.rest;
      for (const m of r.messages) {
        this.got.push(m);
        this.onMsg(m);
      }
    });
  }
  send(m: unknown) {
    this.host.stdin.write(encodeNative(m));
  }
  async waitFor(pred: (m: any) => boolean, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = this.got.find(pred);
      if (hit) return hit;
      await sleep(50);
    }
    throw new Error('기다린 통이 오지 않음');
  }
  close() {
    this.host.stdin.end();
    this.host.kill();
  }
}

async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(50);
  }
  throw new Error('시간 초과');
}

function setupHost() {
  const dir = tmp();
  const sock = path.join(dir, 'g.sock');
  const hostJs = path.join(dir, 'host.js');
  const wrapper = path.join(dir, 'host.sh');
  mkdirSync(dir, { recursive: true });
  writeFileSync(hostJs, HOST_JS);
  writeFileSync(wrapper, hostWrapper(process.execPath, hostJs, sock), { mode: 0o755 });
  return { sock, wrapper };
}

test('끝까지: 가짜 크롬 → 중계 → 앱, 그림 요청·진행 안내·그림 받기·로그인 필요', async () => {
  const { sock, wrapper } = setupHost();
  const bridge = new ExtBridge(sock, { autoMs: 5000, manualMs: 0, extraMs: 3000 });
  await bridge.start();
  const chrome = new FakeChrome(wrapper);
  try {
    assert.equal(bridge.status().connected, false);
    chrome.send({ type: 'hello', version: '1.0.0' });
    await until(() => bridge.status().connected);
    assert.equal(bridge.status().version, '1.0.0');

    chrome.onMsg = (m) => {
      if (m.type !== 'make') return;
      if (m.prompt === '로그인') return chrome.send({ type: 'result', id: m.id, ok: false, needsLogin: true, message: '로그인 필요' });
      chrome.send({ type: 'note', id: m.id, text: '그리는 중' });
      chrome.send({ type: 'note', id: 'other', text: '남의 일' });
      chrome.send({ type: 'result', id: m.id, ok: true, b64: PNG.toString('base64') });
    };
    const notes: string[] = [];
    const r = await bridge.make({ prompt: '사자 그림', onNote: (t) => notes.push(t) });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.mime, 'image/png');
      assert.deepEqual(Buffer.from(r.data), PNG);
    }
    assert.ok(notes.includes('그리는 중'));
    assert.ok(!notes.includes('남의 일'));
    const sent = chrome.got.find((m) => m.type === 'make' && m.prompt === '사자 그림');
    assert.ok(sent.text.includes('사자 그림') && sent.text.startsWith('아래 설명대로'));

    const login = await bridge.make({ prompt: '로그인' });
    assert.deepEqual(login, { ok: false, needsLogin: true, message: '로그인 필요' });

    // 그림이 아닌 파일은 받지 않음
    chrome.onMsg = (m) => m.type === 'make' && chrome.send({ type: 'result', id: m.id, ok: true, b64: Buffer.from('<html>').toString('base64') });
    const notImg = await bridge.make({ prompt: 'x' });
    assert.equal(notImg.ok, false);
  } finally {
    chrome.close();
    await bridge.stop();
  }
});

test('끝까지: 과제 멈춤은 확장에 cancel, 크롬이 꺼지면 기다리던 일은 실패로 끝남, 앱이 꺼지면 appGone', async () => {
  const { sock, wrapper } = setupHost();
  const bridge = new ExtBridge(sock, { autoMs: 1000, manualMs: 0, extraMs: 500 });
  await bridge.start();
  const chrome = new FakeChrome(wrapper);
  try {
    chrome.send({ type: 'hello', version: '1.0.0' });
    await until(() => bridge.status().connected);
    const ac = new AbortController();
    const p = bridge.make({ prompt: '멈출 그림', signal: ac.signal });
    const make = await chrome.waitFor((m) => m.type === 'make');
    ac.abort();
    const r = await p;
    assert.equal(r.ok, false);
    await chrome.waitFor((m) => m.type === 'cancel' && m.id === make.id);

    // 시간 초과
    const slow = await bridge.make({ prompt: '느린 그림' });
    assert.equal(slow.ok, false);
    assert.match(slow.ok ? '' : slow.message, /시간 초과/);

    // 앱이 꺼지면 중계가 확장에 appGone 을 알림
    await bridge.stop();
    await chrome.waitFor((m) => m.type === 'appGone');
  } finally {
    chrome.close();
    await bridge.stop();
  }

  // 크롬이 꺼짐 → 기다리던 일 실패
  const b2 = new ExtBridge(sock, { autoMs: 20000, manualMs: 0, extraMs: 3000 });
  await b2.start();
  const c2 = new FakeChrome(wrapper);
  try {
    c2.send({ type: 'hello', version: '1.0.0' });
    await until(() => b2.status().connected);
    const p2 = b2.make({ prompt: '끊길 그림' });
    await c2.waitFor((m) => m.type === 'make');
    c2.close();
    const r2 = await p2;
    assert.equal(r2.ok, false);
    assert.match(r2.ok ? '' : r2.message, /연결이 끊겨/);
    await until(() => !b2.status().connected);
  } finally {
    c2.close();
    await b2.stop();
  }
});
