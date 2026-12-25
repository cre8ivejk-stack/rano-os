// 회의 기능 보강(0.9.45) 시험: 멈춤 복구, 끊긴 기록, 파일 받아쓰기, 고치기·용어, 기한, 보내기, 다시 나누기, 라노의 회의 읽기
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MeetingEvent, TodoItem } from '../../shared/types.js';
import { dueDateOf, dueNow } from './due.js';
import { editItem, syncItems } from './links.js';
import { MEETING_CH, registerMeetingIpc, type MeetingIpcDeps } from './meetingIpc.js';
import { MeetingStore } from './meetingStore.js';
import { findMeetings, readMeeting } from './meetingTools.js';
import { minutesPrompt, minutesSystem } from './minutes.js';
import { shareDocx, shareText } from './share.js';
import { AudioKeep, mergeHeard, WavFile } from './speakers.js';
import { suggestWords, WordStore } from './words.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-0945-')));
let n = 0;
const fresh = () => {
  const d = path.join(ROOT, `d${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const TEXT = '## 요약\n- 견적 비교\n\n## 결정\n- 한비설비로 진행 [12:40] [자료 1]\n\n## 할 일\n- 최종 견적 받기 — 담당: 김하나, 기한: 금요일 [14:05]\n- 공지 쓰기 — 담당: 확인 필요, 기한: 확인 필요 (메모)\n\n## 확인 필요\n- 없음';
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(script: string, extra: Partial<MeetingIpcDeps> = {}) {
  const dir = fresh();
  const fake = path.join(dir, 'fake.mjs');
  writeFileSync(fake, script);
  const store = new MeetingStore(path.join(dir, 'meetings'));
  const handlers = new Map<string, (...a: any[]) => any>();
  const on = new Map<string, (...a: any[]) => void>();
  const events: MeetingEvent[] = [];
  const noted: string[] = [];
  const awake: boolean[] = [];
  const control = registerMeetingIpc({
    ipc: { handle: (c, f) => handlers.set(c, f), on: (c, f) => on.set(c, f) },
    store,
    helper: { command: process.execPath, args: [fake, dir] },
    helperReady: () => true,
    askMic: async () => true,
    makeMinutes: async () => ({ ok: false, message: '' }),
    send: (e) => events.push(e),
    notify: (t) => noted.push(t),
    awake: (v) => awake.push(v),
    tmpDir: path.join(dir, 'tmp'),
    words: new WordStore(path.join(dir, 'meetings', 'words.json')),
    retryMs: [10],
    ...extra,
  });
  const call = (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a);
  const sound = (id: string, bytes: number) => on.get(MEETING_CH.audio)!({}, id, new Uint8Array(bytes));
  const ready = async () => {
    const m = await call(MEETING_CH.create, { title: '견적 회의' });
    await call(MEETING_CH.update, m.id, { consent: true });
    return m.id as string;
  };
  return { dir, store, call, sound, events, noted, awake, control, ready };
}

test('받아쓰기 프로그램이 멈추면 새로 띄워 아직 글이 되지 않은 소리부터 이어 받아쓴다', async () => {
  // 첫 번째: 1초를 확정한 뒤 1초를 더 듣다가 죽는다. 두 번째: 받은 소리 길이를 그대로 적는다
  const w = setup(`import { existsSync, writeFileSync } from 'node:fs';
const flag=process.argv[2]+'/died';const again=existsSync(flag);let b=0;const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');
out({type:'status',state:'ready'});
process.stdin.on('data',(d)=>{b+=d.length;if(!again&&b===32000)out({type:'text',final:true,start:0,end:1,text:'첫 문장'});if(!again&&b>=64000){writeFileSync(flag,'');setTimeout(()=>process.exit(9),20)}});
process.stdin.on('end',()=>{out({type:'text',final:true,start:0,end:b/32000,text:'이어진 '+b});out({type:'done'});process.exit(0)});`);
  const id = await w.ready();
  await w.call(MEETING_CH.start, id);
  w.sound(id, 32000);
  for (let i = 0; i < 100 && !w.store.get(id)!.segments.length; i++) await nap(20);
  w.sound(id, 32000);
  for (let i = 0; i < 100 && !w.events.some((e) => e.kind === 'trouble' && e.state === 'back'); i++) await nap(20);
  assert.ok(w.events.some((e) => e.kind === 'trouble' && e.state === 'back'));
  w.sound(id, 32000);
  await w.call(MEETING_CH.stop, id);
  const segs = w.store.get(id)!.segments;
  assert.deepEqual(segs.map((s) => [s.text, s.start, s.end]), [['첫 문장', 0, 1], ['이어진 64000', 1, 3]]);
  assert.deepEqual(w.awake, [true, false]);
  assert.equal(w.store.get(id)!.breaks, undefined); // 빠진 말이 없으면 끊긴 기록도 없다
  assert.deepEqual(w.noted, []);
});

test('계속 멈추면 맥 알림으로 한 번 알리고, 이 맥에서 안 되는 것이면 되풀이하지 않는다', async () => {
  const w = setup(`process.exit(3)`);
  const id = await w.ready();
  await w.call(MEETING_CH.start, id);
  for (let i = 0; i < 200 && !w.noted.length; i++) await nap(20);
  await nap(200);
  assert.equal(w.noted.length, 1);
  await w.call(MEETING_CH.stop, id);
  const x = setup(`process.stdout.write('{"type":"error","code":"unavailable","message":"안 됨"}\\n');setTimeout(()=>process.exit(2),20)`);
  const id2 = await x.ready();
  await x.call(MEETING_CH.start, id2);
  await nap(500);
  assert.equal(x.events.filter((e) => e.kind === 'error').length, 1);
  assert.ok(!x.events.some((e) => e.kind === 'trouble'));
  await x.call(MEETING_CH.stop, id2);
});

test('앱을 끄기 전: 녹음 중인 회의를 알려 주고, 마지막 말까지 저장한 뒤 끝낸다. 잠든 시간은 기록한다', async () => {
  const w = setup(`process.stdin.resume();process.stdin.on('end',()=>{console.log('{"type":"text","final":true,"start":0,"end":1,"text":"마지막 말"}');console.log('{"type":"done"}');process.exit(0)})`);
  assert.equal(w.control.live(), null);
  const id = await w.ready();
  await w.call(MEETING_CH.start, id);
  assert.equal(w.control.live()!.title, '견적 회의');
  w.sound(id, 32000);
  w.control.slept(new Date('2026-12-25T01:00:00Z'), new Date('2026-12-25T01:00:05Z')); // 잠깐은 넘어간다
  w.control.slept(new Date('2026-12-25T01:00:00Z'), new Date('2026-12-25T01:11:00Z'));
  assert.match((await w.call(MEETING_CH.remove, id)).message, /녹음하고/);
  await w.control.finish();
  assert.equal(w.control.live(), null);
  const m = w.store.get(id)!;
  assert.deepEqual([m.state, m.segments[0].text, m.breaks!.length, m.breaks![0].why, m.breaks![0].at], ['ended', '마지막 말', 1, 'sleep', 1]);
  assert.equal(w.noted.length, 1);
});

test('끊긴 회의: 이어서 녹음하면 안내는 없어지고 끊긴 때만 남는다', () => {
  const dir = fresh();
  const s = new MeetingStore(dir);
  const m = s.create({ title: 'a' });
  s.addSegment(m.id, { start: 0, end: 5, text: '말' });
  s.setState(m.id, 'recording');
  const at = new Date('2026-12-25T01:20:00Z');
  utimesSync(path.join(dir, `${m.id}.json`), at, at);
  s.closeInterrupted();
  assert.deepEqual(s.get(m.id)!.breaks, [{ at: 5, from: at.toISOString(), why: 'app' }]);
  s.setState(m.id, 'recording');
  const got = s.setState(m.id, 'ended')!;
  assert.equal(got.interrupted, undefined);
  assert.ok(got.breaks![0].to);
});

test('녹음 파일: 16kHz 로 바꿔 받아쓰고, 파일 날짜를 회의 날짜로 쓰고, 임시 파일을 지운다', { skip: process.platform !== 'darwin' }, async () => {
  const w = setup(`let b=0;process.stdin.on('data',(d)=>b+=d.length);process.stdin.on('end',()=>{console.log(JSON.stringify({type:'text',final:true,start:0,end:2,text:'길이 '+Math.round(b/32000)}));console.log('{"type":"done"}');process.exit(0)})`);
  const src = path.join(w.dir, '회의 녹음.wav');
  const wav = new WavFile(src);
  wav.write(Buffer.alloc(96000));
  wav.close();
  const at = new Date('2026-12-20T05:00:00Z');
  utimesSync(src, at, at);
  const m = await w.call(MEETING_CH.create, {});
  assert.match((await w.call(MEETING_CH.import, m.id, src)).message, /알렸다는/);
  await w.call(MEETING_CH.update, m.id, { consent: true });
  assert.match((await w.call(MEETING_CH.import, m.id, path.join(w.dir, 'fake.mjs'))).message, /받아쓸 수 없어요/);
  const r = await w.call(MEETING_CH.import, m.id, src);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual([r.meeting.segments[0].text, r.meeting.state, r.meeting.fromFile, r.meeting.startedAt], ['길이 3', 'ended', '회의 녹음.wav', at.toISOString()]);
  assert.deepEqual(readdirSync(path.join(w.dir, 'tmp')), []);
  writeFileSync(path.join(w.dir, '깨진.m4a'), 'x');
  const bad = await w.call(MEETING_CH.import, m.id, path.join(w.dir, '깨진.m4a'));
  assert.match(bad.message, /읽지 못했어요/);
  assert.equal(w.control.live(), null);
});

test('받아쓴 글 고치기·말한 사람 바꾸기·모두 바꾸기', () => {
  const s = new MeetingStore(fresh());
  const m = s.create({ title: 'a' });
  s.addSegment(m.id, { start: 0, end: 2, text: '한비설비가 좋아요' });
  s.addSegment(m.id, { start: 3, end: 5, text: '한비설비로 하죠' });
  s.setMinutes(m.id, TEXT, 2);
  assert.equal(s.editLine(m.id, 0, '다른 글', { text: 'x' })!.segments[0].text, '한비설비가 좋아요'); // 그 사이 바뀌었으면 두지 않는다
  assert.equal(s.editLine(m.id, 0, '한비설비가 좋아요', { speaker: '김하나' })!.speakerNames!['1'], '김하나');
  assert.equal(s.editLine(m.id, 1, '한비설비로 하죠', { speaker: '김하나' })!.segments[1].speaker, 1); // 같은 이름이면 같은 사람
  assert.equal(s.editLine(m.id, 1, '한비설비로 하죠', { speaker: null })!.segments[1].speaker, undefined);
  const r = s.replaceText(m.id, '한비설비', '한빛설비');
  assert.equal(r.count, 3);
  assert.deepEqual([r.meeting!.segments[0].text, r.meeting!.segments[0].edited, r.meeting!.items![0].text], ['한빛설비가 좋아요', true, '한빛설비로 진행']);
  assert.equal(s.replaceText(m.id, '', 'x').count, 0);
});

test('용어: 소리가 비슷한 말만 제안하고, 바른 말과 관계없는 말은 두고, 배운 말은 다음에도 찾는다', () => {
  const w = [{ word: '한빛설비', hears: [] }, { word: '견적', hears: [] }, { word: '박서준', hears: ['박 서진'] }];
  const got = suggestWords(['한비설비에서 현적을 받았고 한비설비가 싸요', '한빛설비가 좋고 회의 자료는 박 서진 과장에게 견적으로'], w);
  assert.deepEqual(got, [{ from: '한비설비', to: '한빛설비', count: 2 }, { from: '박 서진', to: '박서준', count: 1 }, { from: '현적', to: '견적', count: 1 }].sort((a, b) => b.count - a.count).map((x) => got.find((g) => g.from === x.from) ?? x));
  assert.equal(got.length, 3);
  const store = new WordStore(path.join(fresh(), 'words.json'));
  store.learn('안비서설비', '한빛설비');
  store.learn('한비설비', '한빛설비');
  assert.deepEqual(store.list(), [{ word: '한빛설비', hears: ['안비서설비', '한비설비'] }]);
});

test('기한: 회의 날짜 기준으로 바꾸고, 모르는 말은 짐작하지 않는다', () => {
  const base = new Date(2026, 11, 25, 10); // 금요일
  const cases: [string, string | undefined][] = [
    ['금요일', '2027-01-01'], ['월요일까지', '2026-12-28'], ['이번 주 일요일', '2026-12-27'], ['다음 주 화요일', '2026-12-29'], ['다음 주', '2027-01-01'], ['내일', '2026-12-26'], ['1월 5일', '2027-01-05'],
    ['12/30', '2026-12-30'], ['3일 뒤', '2026-12-28'], ['2주 안에', '2027-01-08'], ['월말', '2026-12-31'], ['28일', '2026-12-28'], ['5일', '2027-01-05'], ['2월 30일', undefined], ['가능한 빨리', undefined], ['공사 전', undefined], ['', undefined],
  ];
  for (const [said, want] of cases) assert.equal(dueDateOf(said, base), want, said);
});

test('기한 알림: 하루 전·그날·지난 뒤 한 번씩, 아침 9시부터, 끝난 일은 빼고', () => {
  const item = (id: string, due: string, status = 'waiting') => ({ id, due, status, title: id }) as unknown as TodoItem;
  const items = [item('a', '2026-12-26'), item('b', '2026-12-25'), item('c', '2026-12-24'), item('d', '2026-12-25', 'done'), item('e', '2026-12-30')];
  assert.equal(dueNow(items, new Set(), new Date(2026, 11, 25, 8)).length, 0);
  const got = dueNow(items, new Set(), new Date(2026, 11, 25, 9));
  assert.deepEqual(got.map((x) => x.when), ['before', 'day', 'late']);
  assert.equal(dueNow(items, new Set(got.map((x) => x.key)), new Date(2026, 11, 25, 15)).length, 0);
});

test('업무로 잇기: 기한이 날짜로 바뀌고, 고친 담당·기한은 회의록을 다시 만들어도 남는다', () => {
  const none = { missions: [], works: [], todos: [] };
  const base = new Date(2026, 11, 22);
  const first = syncItems([], TEXT, null, none, base);
  const todo = first.find((x) => x.text === '최종 견적 받기')!;
  assert.equal(todo.dueDate, '2026-12-25');
  const fixed = editItem(editItem(todo, { owner: ' 나 ', dueDate: '2026-12-28' }), { dueDate: '내일' });
  assert.deepEqual(fixed.fix, { owner: '나', dueDate: '2026-12-28' });
  const again = syncItems(first.map((x) => (x === todo ? fixed : x)), TEXT, { todo: [], decision: [] }, none, base);
  assert.deepEqual(again.find((x) => x.text === '최종 견적 받기')!.fix, fixed.fix);
});

test('회의록 되돌리기: 앞 회의록과 서로 바꾼다', () => {
  const s = new MeetingStore(fresh());
  const m = s.create({ title: 'a' });
  s.setMinutes(m.id, TEXT, 1);
  s.update(m.id, { minutes: `${TEXT}\n- 고침` });
  s.setMinutes(m.id, TEXT.replace('견적 비교', '새 요약'), 2);
  const back = s.undoMinutes(m.id)!;
  assert.match(back.minutes!.text, /고침$/);
  assert.ok(back.minutes!.editedAt);
  assert.match(s.undoMinutes(m.id)!.minutes!.text, /새 요약/);
});

test('공유용 글과 워드 파일: 앱 안에서만 쓰는 표시와 빈 칸을 뺀다', () => {
  const s = new MeetingStore(fresh());
  const m = s.create({ title: '견적 회의 <1>', attendees: '나, 김' });
  s.setMinutes(m.id, TEXT, 1);
  const t = shareText(s.get(m.id)!);
  assert.match(t, /■ 결정\n- 한비설비로 진행\n/);
  assert.match(t, /- 공지 쓰기 — 담당: 미정, 기한: 미정$/);
  assert.ok(!/12:40|자료|메모|확인 필요/.test(t), t);
  const f = path.join(fresh(), 'a.docx');
  writeFileSync(f, shareDocx(s.get(m.id)!, []));
  if (process.platform === 'darwin') {
    assert.match(execFileSync('/usr/bin/unzip', ['-t', f], { encoding: 'utf-8' }), /No errors/);
    assert.match(execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', f], { encoding: 'utf-8' }), /견적 회의 <1>[\s\S]*한비설비로 진행/);
  }
});

test('회의록 자료: 용어·지난 회의·부탁이 들어가고, 회의 종류마다 칸이 더해진다', () => {
  const s = new MeetingStore(fresh());
  const m = s.create({ title: '주간 회의' });
  const p = minutesPrompt(m, undefined, [], { words: ['한빛설비'], before: { title: '주간 회의', at: '2026-12-18T01:00:00Z', decisions: ['A로'], left: [] }, ask: '더 짧게' });
  for (const x of ['<용어>\n한빛설비', '<지난 회의>', '- A로', '남은 일\n- 없음', '<부탁>\n더 짧게']) assert.ok(p.includes(x), x);
  assert.ok(!minutesPrompt(m).includes('<용어>'));
  const sys = minutesSystem('vendor', true);
  assert.ok(sys.indexOf('## 요약\n') < sys.indexOf('## 지난번 일의 진행') && sys.indexOf('## 업체가 말한 조건') < sys.indexOf('## 결정\n'));
});

test('라노는 읽어도 된다고 켠 회의만 읽는다', () => {
  const s = new MeetingStore(fresh());
  const open = s.create({ title: '견적 회의' });
  const secret = s.create({ title: '인사 회의' });
  for (const m of [open, secret]) s.addSegment(m.id, { start: 65, end: 70, text: '한빛설비로 정했어요' });
  s.update(open.id, { readable: true });
  const got = findMeetings(s, '한빛설비');
  assert.ok(got.includes('견적 회의') && got.includes('[01:05]') && !got.includes('인사'));
  assert.ok(!readMeeting(s, secret.id, 'transcript').includes('한빛'));
  assert.ok(readMeeting(s, open.id, 'minutes').includes('한빛설비로 정했어요')); // 회의록이 없으면 받아쓴 글
  assert.ok(!readMeeting(s, open.id, 'transcript', 5).includes('한빛설비로'));
});

test('컴퓨터 소리를 켜고 끄면 알렸다는 칸을 다시 확인한다', () => {
  const s = new MeetingStore(fresh());
  const m = s.create({});
  s.update(m.id, { consent: true });
  assert.equal(s.update(m.id, { system: true })!.consent, false);
  s.update(m.id, { consent: true });
  assert.equal(s.update(m.id, { system: true })!.consent, true);
});

test('말한 사람 다시 나누기: 고친 글은 살리고, 하루가 지난 소리는 지운다. 회의를 지우면 소리도 지운다', async () => {
  const w1 = { start: 0, end: 1, text: '가요 ' };
  const heard = [{ start: 0, end: 4, text: '가요 와요', words: [w1, { start: 3, end: 4, text: '와요' }] }];
  assert.equal(mergeHeard(heard, [{ start: 0, end: 1, text: '가요', speaker: 1 }, { start: 3, end: 4, text: '와요', speaker: 2 }])[0].text, '가요 와요');
  assert.deepEqual(mergeHeard(heard, [{ start: 0, end: 1, text: '갑니다', speaker: 1, edited: true }, { start: 3, end: 4, text: '와요', speaker: 2 }]).map((x) => x.text), ['갑니다', '와요']);

  const audioDir = path.join(fresh(), 'audio');
  let speakers = [0, 0];
  const w = setup(`process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'text',final:true,start:0,end:4,text:'가요 와요',words:[{start:0,end:1,text:'가요 '},{start:3,end:4,text:'와요'}]}));console.log('{"type":"done"}');process.exit(0)})`, {
    speakers: { audioDir, tool: { ready: () => true, prepare: async () => undefined, split: async () => [{ start: 0, end: 1, speaker: speakers[0] }, { start: 3, end: 4, speaker: speakers[1] }] } },
  });
  const id = await w.ready();
  await w.call(MEETING_CH.start, id);
  w.sound(id, 3200);
  await w.call(MEETING_CH.stop, id);
  const settled = async () => {
    for (let i = 0; i < 100 && (w.events.at(-1) as { state?: string }).state !== 'done'; i++) await nap(10);
  };
  await settled();
  assert.deepEqual(w.store.get(id)!.segments.map((s) => s.speaker), [undefined]); // 한 사람으로 들림
  speakers = [0, 1];
  assert.equal((await w.call(MEETING_CH.resplit, id)).ok, true);
  await nap(50);
  assert.deepEqual(w.store.get(id)!.segments.map((s) => [s.text, s.speaker]), [['가요', 1], ['와요', 2]]);
  const keep = new AudioKeep(audioDir);
  assert.equal(keep.list(id).length, 1);
  assert.equal(keep.list(id, Date.now() + 25 * 3600_000).length, 0);
  assert.equal((await w.call(MEETING_CH.remove, id)).ok, true);
  assert.equal(existsSync(path.join(w.dir, 'meetings', `${id}.json`)), false);
  assert.deepEqual(readdirSync(audioDir), []);
  assert.ok(readFileSync(path.join(w.dir, 'fake.mjs')).length);
});
