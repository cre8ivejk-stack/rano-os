// 평소 크롬의 라노 확장으로 Gemini 그림 만들기 (D안, 2026-12-18): Electron 없이 시험할 수 있는 규칙만 둔다.
// 잇는 길: 크롬 확장 ⇄ (크롬 공식 통로 native messaging) ⇄ 중계 프로그램(host.js) ⇄ (맥 안 소켓 파일) ⇄ 라노 앱(extensionBridge.ts)
// - 중계 프로그램은 라노 앱 실행 파일을 node 로 돌린다(ELECTRON_RUN_AS_NODE). 이 맥에는 따로 깐 node 가 없어서다.
// - 크롬에 "이 확장은 이 중계 프로그램과 말할 수 있다"는 안내 파일을 크롬 설정 폴더의 NativeMessagingHosts 에 하나 둔다.
//   이 파일은 사용자가 설정 창에서 [크롬 확장 준비]를 누를 때 앱이 쓴다. 우리 확장(고정 ID)만 부를 수 있다.
// - 중계 프로그램·확장 파일은 앱 데이터 폴더(~/Library/Application Support/<앱>)에 둔다. 리더·팀원 작업 구역 밖이라 그들이 고칠 수 없다.
import path from 'node:path';

/** 크롬이 중계 프로그램을 찾는 이름 */
export const NATIVE_HOST_NAME = 'com.rano.os.gemini';
/** 확장의 고정 ID(chrome-extension/manifest.json 의 key 에서 나옴) */
export const EXTENSION_ID = 'ljofkjcedmnbdejmaccaigipfbgjhjpl';
/** 앱에 들어 있는 확장 파일(앱 폴더 chrome-extension/ → 앱 데이터 폴더로 복사) */
export const EXTENSION_FILES: readonly string[] = ['manifest.json', 'background.js'];

/** 크롬(평소 프로필)이 중계 프로그램 안내 파일을 읽는 폴더 */
export function nativeHostsDir(home: string): string {
  return path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
}

/** 크롬에 둘 안내 파일 내용 */
export function nativeHostManifest(wrapperPath: string): string {
  return `${JSON.stringify(
    {
      name: NATIVE_HOST_NAME,
      description: '라노 OS — Gemini 연결 중계',
      path: wrapperPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    },
    null,
    2,
  )}\n`;
}

/** 셸 글 안에 안전하게 넣기(작은따옴표로 감싸기) */
export function shQuote(s: string): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** 크롬이 띄우는 작은 셸 스크립트: 라노 앱 실행 파일을 node 로 써서 host.js 를 돌린다 */
export function hostWrapper(exe: string, hostJs: string, sock: string): string {
  return `#!/bin/sh\n# 라노 OS — Gemini 연결 중계 (앱이 만든 파일. 고치지 마세요)\nELECTRON_RUN_AS_NODE=1\nexport ELECTRON_RUN_AS_NODE\nexec ${shQuote(exe)} ${shQuote(hostJs)} ${shQuote(sock)}\n`;
}

/** 크롬 → 중계 한 통의 최대 크기(그림이 base64 로 들어 있음) */
export const MAX_FROM_CHROME = 64 * 1024 * 1024;
/** 중계 → 크롬 한 통 최대 크기(크롬이 정한 1MB) */
export const MAX_TO_CHROME = 1024 * 1024;

/** 크롬 통로 한 통 만들기: 4바이트 길이(리틀 엔디언) + JSON */
export function encodeNative(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** 크롬 통로 읽기: 다 온 통들과 남은 조각. 너무 큰 통이면 tooBig */
export function decodeNative(buf: Buffer): { messages: unknown[]; rest: Buffer; tooBig: boolean } {
  const messages: unknown[] = [];
  let rest = buf;
  while (rest.length >= 4) {
    const n = rest.readUInt32LE(0);
    if (n > MAX_FROM_CHROME) return { messages, rest: Buffer.alloc(0), tooBig: true };
    if (rest.length < 4 + n) break;
    try {
      messages.push(JSON.parse(rest.subarray(4, 4 + n).toString('utf8')));
    } catch {
      /* 깨진 통은 버린다 */
    }
    rest = rest.subarray(4 + n);
  }
  return { messages, rest, tooBig: false };
}

/**
 * 중계 프로그램 본문(CommonJS). 앱이 앱 데이터 폴더에 host.js 로 쓴다.
 * 크롬 통로(표준 입출력, 4바이트 길이+JSON) ⇄ 라노 앱 소켓(한 줄에 JSON 하나). 내용은 보지 않고 넘기기만 한다.
 * 라노 앱이 꺼져 있으면 3초마다 다시 잇고, 끊기면 확장에 appGone 을 보내 하던 일을 그만두게 한다.
 */
export const HOST_JS = `'use strict';
// 라노 OS — Gemini 연결 중계 (앱이 만든 파일. 고치지 마세요)
const net = require('node:net');
const sock = process.argv[2];
const MAX_FROM_CHROME = ${MAX_FROM_CHROME};
const MAX_TO_CHROME = ${MAX_TO_CHROME};
const MAX_LINE = 4 * 1024 * 1024;
let conn = null;
let hello = null;
let inBuf = Buffer.alloc(0);
let lineBuf = '';
function toChrome(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_TO_CHROME - 16) return;
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}
function fromChrome(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'hello') hello = msg;
  if (conn) conn.write(JSON.stringify(msg) + '\\n');
}
process.stdin.on('data', (d) => {
  inBuf = Buffer.concat([inBuf, d]);
  while (inBuf.length >= 4) {
    const n = inBuf.readUInt32LE(0);
    if (n > MAX_FROM_CHROME) process.exit(1);
    if (inBuf.length < 4 + n) break;
    let msg = null;
    try { msg = JSON.parse(inBuf.subarray(4, 4 + n).toString('utf8')); } catch { msg = null; }
    inBuf = inBuf.subarray(4 + n);
    fromChrome(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
function connectApp() {
  const c = net.createConnection(sock);
  c.setEncoding('utf8');
  c.on('connect', () => {
    conn = c;
    if (hello) c.write(JSON.stringify(hello) + '\\n');
  });
  c.on('data', (d) => {
    lineBuf += d;
    if (lineBuf.length > MAX_LINE) { lineBuf = ''; c.destroy(); return; }
    let i;
    while ((i = lineBuf.indexOf('\\n')) >= 0) {
      const line = lineBuf.slice(0, i);
      lineBuf = lineBuf.slice(i + 1);
      if (!line) continue;
      try { toChrome(JSON.parse(line)); } catch { /* 깨진 줄은 버린다 */ }
    }
  });
  c.on('error', () => undefined);
  c.on('close', () => {
    if (conn === c) { conn = null; toChrome({ type: 'appGone' }); }
    lineBuf = '';
    setTimeout(connectApp, 3000);
  });
}
connectApp();
`;
