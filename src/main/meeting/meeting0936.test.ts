// 0.9.36 시험: 회의 탭 1단계 — 회의 보관함, 받아쓰기 프로그램 줄 읽기, 녹음 통로
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { lastEnd, MeetingStore } from './meetingStore.js';
import { MEETING_CH, registerMeetingIpc, type MeetingEvent } from './meetingIpc.js';
import { helperPath, LineSplitter, parseLine } from './transcriber.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-meeting-')));
let n = 0;
const freshStore = () => new MeetingStore(path.join(ROOT, `m${++n}`));

test('회의를 만들고 고치고 최근 것부터 목록에 보인다', () => {
  const s = freshStore();
  const a = s.create({ title: '냉방 회의', attendees: '나, 김' }, new Date('2026-12-22T01:00:00Z'));
  const b = s.create({}, new Date('2026-12-22T02:00:00Z'));
  assert.match(b.title, /회의$/); // 제목이 없으면 날짜·시각 회의
  assert.equal(a.state, 'ready');
  assert.equal(a.consent, false);
  s.update(a.id, { notes: '- 견적 금요일', consent: true, title: '  ' });
  const got = s.get(a.id)!;
  assert.equal(got.notes, '- 견적 금요일');
  assert.equal(got.consent, true);
  assert.equal(got.title, '냉방 회의'); // 빈 제목으로는 바꾸지 않음
  assert.deepEqual(s.list().map((x) => x.id), [b.id, a.id]);
});

test('이상한 id 로는 파일을 찾거나 쓰지 않는다', () => {
  const s = freshStore();
  assert.equal(s.get('../../config/rano'), null);
  assert.equal(s.update('../x', { notes: 'a' }), null);
});

test('확정 문장은 같은 것이 두 번 오면 한 번만, 이어 녹음은 시각을 뒤로 민다', () => {
  const s = freshStore();
  const m = s.create({ title: 't' });
  s.addSegment(m.id, { start: 0, end: 6.37, text: '견적은 금요일까지' });
  s.addSegment(m.id, { start: 0, end: 6.37, text: '견적은 금요일까지' });
  s.addSegment(m.id, { start: 1, end: 2, text: '   ' });
  assert.equal(s.get(m.id)!.segments.length, 1);
  const off = lastEnd(s.get(m.id)!);
  s.addSegment(m.id, { start: 0, end: 2, text: '이어서' }, off);
  const segs = s.get(m.id)!.segments;
  assert.equal(segs[1].start, 6.4);
  assert.equal(segs[1].end, 8.4);
});

test('앱이 꺼질 때 녹음 중이던 회의는 다음에 켤 때 끊긴 것으로 끝낸다', () => {
  const s = freshStore();
  const m = s.create({});
  s.setState(m.id, 'recording');
  assert.equal(s.closeInterrupted(), 1);
  const got = s.get(m.id)!;
  assert.equal(got.state, 'ended');
  assert.equal(got.interrupted, true);
});

test('받아쓰기 프로그램이 낸 줄을 읽는다', () => {
  assert.deepEqual(parseLine('{"type":"text","final":true,"start":0,"end":6.37,"text":"안녕"}'), { type: 'text', final: true, start: 0, end: 6.37, text: '안녕' });
  assert.deepEqual(parseLine('{"state":"ready","type":"status"}'), { type: 'status', state: 'ready' });
  assert.equal(parseLine('{"type":"status","state":"weird"}'), null);
  assert.equal(parseLine('경고: 아무 글'), null);
  assert.equal(parseLine('{깨진'), null);
  const sp = new LineSplitter();
  assert.deepEqual(sp.push('{"type":"do'), []);
  assert.deepEqual(sp.push('ne"}\n{"a":1}\n'), ['{"type":"done"}', '{"a":1}']);
});

test('받아쓰기 프로그램 위치: 포장 뒤에는 asar 밖', () => {
  assert.equal(helperPath('/A/라노 OS.app/Contents/Resources/app.asar'), '/A/라노 OS.app/Contents/Resources/app.asar.unpacked/native/bin/rano-transcribe');
  assert.equal(helperPath('/dev/app'), '/dev/app/native/bin/rano-transcribe');
});

// 가짜 받아쓰기 프로그램: 소리가 오면 중간 글, 입력이 닫히면 확정 글과 끝을 낸다
const FAKE = path.join(ROOT, 'fake-helper.mjs');
writeFileSync(
  FAKE,
  `let bytes=0;const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');
out({type:'status',state:'ready'});
process.stdin.on('data',(d)=>{bytes+=d.length;out({type:'text',final:false,start:0,end:1,text:'받아쓰는 중'})});
process.stdin.on('end',()=>{out({type:'text',final:true,start:0,end:2,text:'확정 '+bytes});out({type:'done'});process.exit(0)});`,
);

function fakeIpc() {
  const handlers = new Map<string, (e: unknown, ...a: any[]) => any>();
  const listeners = new Map<string, (e: unknown, ...a: any[]) => void>();
  return {
    ipc: { handle: (c: string, f: any) => handlers.set(c, f), on: (c: string, f: any) => listeners.set(c, f) },
    invoke: (c: string, ...a: any[]) => handlers.get(c)!({}, ...a),
    emitOn: (c: string, ...a: any[]) => listeners.get(c)!({}, ...a),
  };
}

test('녹음 통로: 녹음 알림 표시와 마이크 허락이 있어야 시작하고, 끝내면 확정 글이 저장된다', async () => {
  const store = freshStore();
  const f = fakeIpc();
  const events: MeetingEvent[] = [];
  let mic = false;
  const h = registerMeetingIpc({ ipc: f.ipc, store, helper: { command: process.execPath, args: [FAKE] }, helperReady: () => true, askMic: async () => mic, makeMinutes: async () => ({ ok: false, message: '' }), send: (e) => events.push(e) });
  const m = await f.invoke(MEETING_CH.create, { title: '시험 회의' });

  let r = await f.invoke(MEETING_CH.start, m.id);
  assert.equal(r.ok, false);
  assert.match(r.message, /녹음을 알렸/);

  await f.invoke(MEETING_CH.update, m.id, { consent: true });
  r = await f.invoke(MEETING_CH.start, m.id);
  assert.equal(r.ok, false);
  assert.match(r.message, /마이크/);

  mic = true;
  r = await f.invoke(MEETING_CH.start, m.id);
  assert.equal(r.ok, true);
  assert.equal(store.get(m.id)!.state, 'recording');
  const other = await f.invoke(MEETING_CH.create, {});
  await f.invoke(MEETING_CH.update, other.id, { consent: true });
  assert.equal((await f.invoke(MEETING_CH.start, other.id)).ok, false); // 한 번에 한 회의만

  f.emitOn(MEETING_CH.audio, m.id, new Uint8Array(3200));
  f.emitOn(MEETING_CH.audio, other.id, new Uint8Array(3200)); // 녹음 중이 아닌 회의 소리는 버림
  f.emitOn(MEETING_CH.audio, m.id, 'not-bytes');
  await new Promise((res) => setTimeout(res, 300));
  const stopped = await f.invoke(MEETING_CH.stop, m.id);
  assert.equal(stopped.ok, true);
  const saved = store.get(m.id)!;
  assert.equal(saved.state, 'ended');
  assert.deepEqual(saved.segments.map((s) => s.text), ['확정 3200']);
  assert.ok(events.some((e) => e.kind === 'partial'));
  assert.ok(events.some((e) => e.kind === 'final'));
  assert.equal(events[events.length - 1].kind, 'ended');
  h.close();
});

test('받아쓰기 프로그램이 없으면 시작하지 않고 쉬운 말로 알린다', async () => {
  const store = freshStore();
  const f = fakeIpc();
  registerMeetingIpc({ ipc: f.ipc, store, helper: { command: '/없음', args: [] }, helperReady: () => false, askMic: async () => true, makeMinutes: async () => ({ ok: false, message: '' }), send: () => undefined });
  const m = await f.invoke(MEETING_CH.create, {});
  await f.invoke(MEETING_CH.update, m.id, { consent: true });
  const r = await f.invoke(MEETING_CH.start, m.id);
  assert.equal(r.ok, false);
  assert.match(r.message, /받아쓰기 프로그램/);
  assert.equal(store.get(m.id)!.state, 'ready');
});
