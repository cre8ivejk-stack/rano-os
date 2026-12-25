// 회의 탭 3단계 시험: 업무로 잇기, 중요 표시, 찾기, 말한 사람 나누기 (가짜 도구·가짜 라노)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MeetingEvent, MeetingItem, RanoConfig, TodoItem } from '../../shared/types.js';
import { TodoStore } from '../todo/todoStore.js';
import { applyItems, editItem, parseItems, seriesKey, splitAnswer, syncItems, type LinkTargets } from './links.js';
import { MEETING_CH, registerMeetingIpc } from './meetingIpc.js';
import { MeetingStore } from './meetingStore.js';
import { cleanMinutes, minutesPrompt } from './minutes.js';
import { assignSpeakers, parseTurns, SpeakerTool, WavFile, type Turn } from './speakers.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-links-')));
let n = 0;
const fresh = () => path.join(ROOT, `d${++n}`);
const TEXT = [
  '## 요약', '- 견적을 비교했다', '', '## 결정', '- A업체로 진행 [12:40]', '',
  '## 할 일',
  '- 최종 견적 받기 — 담당: 김하나, 기한: 금요일 [14:05]',
  '- 공지 초안 쓰기 — 담당: 확인 필요, 기한: 확인 필요 [1:18:22]',
  '- 보수 기간 묻기 — 담당: 이두리, 기한: 확인 필요 (메모)', '',
  '## 확인 필요', '- 금액 단위 [01:10]',
].join('\n');
const TARGETS: LinkTargets = { missions: [{ id: 'fac', name: '시설 관리' }], works: [{ id: 'w_1', name: '공사 안내문', missionId: 'fac' }], todos: [{ id: 't9', title: '보수 기간 확인' }] };

test('회의록에서 할 일·결정 줄을 담당·기한·시각과 함께 읽는다', () => {
  assert.deepEqual(parseItems(TEXT), [
    { kind: 'decision', text: 'A업체로 진행', at: 760, n: 1 },
    { kind: 'todo', text: '최종 견적 받기', at: 845, owner: '김하나', due: '금요일', n: 1 },
    { kind: 'todo', text: '공지 초안 쓰기', at: 4702, n: 2 },
    { kind: 'todo', text: '보수 기간 묻기', owner: '이두리', n: 3 },
  ]);
  assert.deepEqual(parseItems('## 결정\n- 없음\n\n## 할 일\n- 없음'), []);
});

test('AI 제안: 목록에 있는 id 만 쓰고, 바로 맡기기는 제안해도 받지 않고, 깨진 제안은 버린다', () => {
  const raw = `${TEXT}\n\n\`\`\`json\n{"todo":[{"n":1,"to":"start","mission":"fac"},{"n":2,"to":"work","work":"w_1"},{"n":3,"to":"hold","mission":"없는미션","dup":"t9"}],"decision":[{"n":1,"mission":"fac"}]}\n\`\`\``;
  const a = splitAnswer(raw);
  assert.equal(cleanMinutes(a.text), TEXT);
  const items = syncItems([], TEXT, a.hints, TARGETS);
  assert.deepEqual(items.map((x) => [x.to, x.missionId, x.workId, x.dup]), [
    ['memory', 'fac', undefined, undefined],
    ['later', 'fac', undefined, undefined],
    ['work', 'fac', 'w_1', undefined],
    ['skip', null, undefined, '보수 기간 확인'],
  ]);
  const broken = splitAnswer(`${TEXT}\n\`\`\`json\n{"todo":[\n\`\`\``);
  assert.equal(cleanMinutes(broken.text), TEXT);
  assert.deepEqual(broken.hints, { todo: [], decision: [] });
});

test('회의록을 고치거나 다시 만들어도 고른 곳과 이미 옮긴 줄이 남아 두 번 옮기지 않는다', () => {
  const first = syncItems([], TEXT, { todo: [], decision: [] }, TARGETS);
  const todo1 = first.find((x) => x.text === '최종 견적 받기')!;
  const old = first.map((x): MeetingItem => (x === todo1 ? { ...x, done: { at: 'x', text: '넣음', todoId: 't1' } } : x.text === '공지 초안 쓰기' ? { ...x, to: 'start', missionId: 'fac' } : x));
  const edited = syncItems(old, TEXT.replace('공지 초안 쓰기', '공지 글 쓰기').replace('- A업체로 진행 [12:40]', '- 없음'), null, TARGETS);
  assert.equal(edited.find((x) => x.text === '공지 글 쓰기')!.to, 'start');
  assert.ok(!edited.some((x) => x.kind === 'decision'));
  const again = syncItems(old, TEXT.replace('최종 견적 받기', 'A업체 견적 다시 받기'), { todo: [], decision: [] }, TARGETS);
  assert.equal(again.filter((x) => x.at === 845).length, 1);
  assert.equal(again.find((x) => x.at === 845)!.done!.todoId, 't1');
  assert.equal(new Set(again.map((x) => x.id)).size, again.length);
  // 할 일이 회의록에서 빠져도 옮긴 기록은 남는다
  assert.ok(syncItems(old, '## 결정\n- 없음\n\n## 할 일\n- 없음', null, TARGETS).some((x) => x.done));
});

test('갈 곳 고르기: 종류에 맞는 값만 받고, 옮긴 줄은 바꾸지 않는다', () => {
  const [decision, todo] = syncItems([], TEXT, null, TARGETS);
  assert.equal(editItem(decision, { to: 'start' }).to, decision.to);
  assert.equal(editItem(todo, { to: 'memory' }).to, 'later');
  assert.deepEqual([editItem(todo, { to: 'start', missionId: 'fac', title: ' 새  이름 ' })].map((x) => [x.to, x.missionId, x.title])[0], ['start', 'fac', '새 이름']);
  const done = { ...todo, done: { at: 'x', text: '넣음' } };
  assert.equal(editItem(done, { to: 'skip' }), done);
});

function world() {
  const dir = fresh();
  const home = path.join(dir, 'home');
  const config = { memoryDir: path.join(dir, 'memory'), autoCommit: false, missions: [{ id: 'fac', name: '시설 관리', home }] } as unknown as RanoConfig;
  const todos = new TodoStore(config, () => undefined);
  const store = new MeetingStore(path.join(dir, 'meetings'));
  const said: { text: string; workId?: string }[] = [];
  let fail = false;
  const apply = {
    todos,
    mission: (id: string) => config.missions.find((m) => m.id === id),
    work: (id: string) => TARGETS.works.find((w) => w.id === id),
    tell: async (text: string, workId?: string) => {
      if (fail) throw new Error('x');
      said.push({ text, workId });
    },
  };
  const m = store.create({ title: '냉방 회의' });
  store.setMinutes(m.id, TEXT, 0);
  return { home, todos, store, said, apply, id: m.id, setFail: (v: boolean) => (fail = v) };
}

test('반영: 고른 것만 해야할 일·라노·업무 방·결정로그로 가고, 다시 눌러도 두 번 가지 않는다', async () => {
  const w = world();
  mkdirSync(path.join(w.home, 'memory'), { recursive: true });
  writeFileSync(path.join(w.home, 'memory', '결정로그.md'), '# 결정로그\n\n- 앞 기록');
  const [d1, t1, t2, t3] = w.store.get(w.id)!.items!;
  const set = (x: MeetingItem, p: object) => w.store.setItem(w.id, x.id, (i) => editItem(i, p));
  set(d1, { to: 'memory', missionId: 'fac' });
  set(t1, { to: 'start', missionId: 'fac' });
  set(t2, { to: 'work', workId: 'w_1' });
  set(t3, { to: 'hold', missionId: 'fac' });
  const run = (ids: string[]) => applyItems(w.apply, w.store.get(w.id)!, ids, (i) => void w.store.setItem(w.id, i.id, () => i));
  assert.deepEqual(await run([t3.id]), []);
  assert.equal(w.todos.list().length, 1);
  assert.equal(w.said.length, 0);
  const all = [d1, t1, t2, t3].map((x) => x.id);
  assert.deepEqual(await run(all), []);
  assert.deepEqual(await run(all), []);

  const list = w.todos.list();
  assert.deepEqual(list.map((x) => [x.title, x.status, x.missionId, x.meetingId]), [['보수 기간 묻기', 'hold', 'fac', w.id], ['최종 견적 받기', 'waiting', 'fac', w.id]]);
  assert.match(list[1].note!, /담당 김하나 · 기한 금요일 · .*「냉방 회의」/);
  assert.equal(w.said.length, 2);
  assert.match(w.said[0].text, new RegExp(`최종 견적 받기 \\(할 일 id: ${list[1].id}, 미션: 시설 관리 = fac\\)`));
  assert.match(w.said[0].text, /견적을 비교했다/);
  assert.equal(w.said[1].workId, 'w_1');
  assert.match(readFileSync(path.join(w.home, 'memory', '결정로그.md'), 'utf-8'), /- 앞 기록\n- \d{4}-\d\d-\d\d 「냉방 회의」 회의에서 정함: A업체로 진행\n$/);
  assert.ok(w.store.get(w.id)!.items!.every((x) => x.done));
});

test('반영: 고르지 않은 칸과 라노에게 못 전한 일은 쉬운 말로 알리고, 만든 할 일은 남는다', async () => {
  const w = world();
  const [d1, t1, t2] = w.store.get(w.id)!.items!;
  w.store.setItem(w.id, d1.id, (i) => editItem(i, { to: 'memory' }));
  w.store.setItem(w.id, t1.id, (i) => editItem(i, { to: 'start', missionId: 'fac' }));
  w.store.setItem(w.id, t2.id, (i) => editItem(i, { to: 'work', workId: 'w_1' }));
  w.setFail(true);
  const errors = await applyItems(w.apply, w.store.get(w.id)!, [d1.id, t1.id, t2.id], (i) => void w.store.setItem(w.id, i.id, () => i));
  assert.equal(errors.length, 3);
  assert.match(errors.join(' '), /미션을 골라.*나중에 할 일.*업무에 전하지 못/);
  assert.equal(w.todos.list().length, 1);
  assert.deepEqual(w.store.get(w.id)!.items!.filter((x) => x.done).map((x) => x.id), [t1.id]);
});

test('이어지는 회의는 제목에서 날짜·회차를 빼고 찾고, 이름 없는 회의는 잇지 않는다', () => {
  assert.equal(seriesKey('주간 회의 12/24'), seriesKey('12/17 주간 회의'));
  assert.equal(seriesKey('제3차 냉방 점검'), seriesKey('냉방 점검 (4차)'));
  assert.equal(seriesKey('12/24 10:30 회의'), '');
});

test('중요 표시와 말한 사람 이름이 보낼 글에 들어가고, 찾기는 제목·회의록·받아쓴 글을 본다', () => {
  const s = new MeetingStore(fresh());
  const m = s.create({ title: '냉방 회의' });
  s.addSegment(m.id, { start: 5, end: 8, text: '견적 받죠', speaker: 1 });
  s.addSegment(m.id, { start: 10, end: 12, text: '제가 할게요' });
  s.replaceSegments(m.id, 0, 2, [{ start: 5, end: 8, text: '견적 받죠', speaker: 1 }, { start: 10, end: 12, text: '제가 할게요', speaker: 2 }]);
  s.update(m.id, { marks: [11, 11, -1, 'x'], speakerNames: { '2': ' 김하나 ', x: '나쁜 값' } });
  assert.deepEqual(s.get(m.id)!.marks, [11]);
  const p = minutesPrompt(s.get(m.id)!, TARGETS);
  assert.match(p, /\[00:05\] 사람 1: 견적 받죠\n\[00:10\] ★ 김하나: 제가 할게요/);
  assert.match(p, /w_1: 공사 안내문 \(미션 fac\)/);
  s.create({ title: '다른 회의' });
  assert.deepEqual(s.search('  할게요 ').map((x) => x.id), [m.id]);
  assert.equal(s.search('김하나').length, 1);
  assert.equal(s.search('없는 말').length, 0);
});

test('말한 사람: 한 문장 안에서 바뀌면 나누고, 튄 낱말은 맞추고, 한 사람이면 표시하지 않는다', () => {
  assert.deepEqual(parseTurns('progress 100%\n0.318 -- 6.865 speaker_00\n7.0 -- 9.5 speaker_03\n'), [{ start: 0.318, end: 6.865, speaker: 0 }, { start: 7, end: 9.5, speaker: 3 }]);
  const word = (start: number, text: string) => ({ start, end: start + 0.9, text });
  const seg = { start: 0, end: 6, text: '견적 받죠 네 제가 할게요', words: [word(0, '견적 '), word(1, '받죠 '), word(3, '네 '), word(4, '제가 '), word(5, '할게요')] };
  const turns: Turn[] = [{ start: 0, end: 2, speaker: 7 }, { start: 3, end: 3.95, speaker: 2 }, { start: 4, end: 4.95, speaker: 7 }, { start: 5, end: 6, speaker: 2 }];
  assert.deepEqual(assignSpeakers([seg], turns), [{ start: 0, end: 1.9, text: '견적 받죠', speaker: 1 }, { start: 3, end: 6, text: '네 제가 할게요', speaker: 2 }]);
  assert.deepEqual(assignSpeakers([{ ...seg, words: [] }], turns, 3)[0].speaker, 3);
  assert.deepEqual(assignSpeakers([seg], [{ start: 0, end: 6, speaker: 0 }]), [{ start: 0, end: 6, text: seg.text }]);
});

test('임시 소리 파일은 올바른 wav 이고 지울 수 있다', () => {
  const f = path.join(fresh(), 'a.wav');
  const w = new WavFile(f);
  w.write(Buffer.alloc(3200));
  w.close();
  const b = readFileSync(f);
  assert.equal(b.length, 3244);
  assert.equal(b.readUInt32LE(40), 3200);
  assert.equal(w.seconds, 0.1);
  w.remove();
  assert.equal(existsSync(f), false);
});

test('도구 준비: 지문이 다르면 아무것도 남기지 않는다', async () => {
  const data = Buffer.from('model');
  const part = (sha256: string) => [{ url: 'http://x/', sha256, size: 5, files: [{ from: '', to: 'voice.onnx' }] }];
  const get = async () => new Response(data);
  const dir = fresh();
  mkdirSync(path.dirname(dir), { recursive: true });
  const box = path.join(dir, 'speakers');
  await assert.rejects(new SpeakerTool(box, part('0'.repeat(64)), get).prepare(() => undefined, new AbortController().signal), /알려진 파일과 달라/);
  assert.equal(existsSync(box), false);
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
  const seen: number[] = [];
  await new SpeakerTool(box, part(createHash('sha256').update(data).digest('hex')), get).prepare((p) => seen.push(p), new AbortController().signal);
  assert.equal(readFileSync(path.join(box, 'voice.onnx'), 'utf-8'), 'model');
  assert.equal(seen.at(-1), 100);
  assert.deepEqual(readdirSync(dir), ['speakers']);
});

test('통로: 녹음이 끝나면 말한 사람을 나누고, 소리는 회의록을 만들 때까지만 두고, 지난 회의에서 남은 일을 돌려준다', async () => {
  const dir = fresh();
  mkdirSync(dir, { recursive: true });
  const fake = path.join(dir, 'fake.mjs');
  writeFileSync(fake, `process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'text',final:true,start:0,end:4,text:'가요 와요',words:[{start:0,end:1,text:'가요 '},{start:3,end:4,text:'와요'}]}));console.log('{"type":"done"}');process.exit(0)});`);
  const audioDir = path.join(dir, 'audio');
  mkdirSync(audioDir);
  writeFileSync(path.join(audioDir, 'old.wav'), 'x');
  const store = new MeetingStore(path.join(dir, 'meetings'));
  const handlers = new Map<string, (...a: any[]) => any>();
  const on = new Map<string, (...a: any[]) => void>();
  const events: MeetingEvent[] = [];
  let bad = false;
  let size = 0;
  const todos: TodoItem[] = [];
  registerMeetingIpc({
    ipc: { handle: (c, f) => handlers.set(c, f), on: (c, f) => on.set(c, f) },
    store,
    helper: { command: process.execPath, args: [fake] },
    helperReady: () => true,
    askMic: async () => true,
    makeMinutes: async () => ({ ok: true, text: TEXT }),
    send: (e) => events.push(e),
    links: { targets: () => TARGETS, todos: () => todos, apply: {} as never },
    speakers: {
      audioDir,
      tool: {
        ready: () => true,
        prepare: async () => undefined,
        split: async (wav) => {
          size = readFileSync(wav).length;
          if (bad) throw new Error('x');
          return [{ start: 0, end: 1, speaker: 0 }, { start: 3, end: 4, speaker: 1 }];
        },
      },
    },
  });
  assert.deepEqual(readdirSync(audioDir), []); // 지난번에 남은 소리는 켤 때 지운다
  const call = (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a);
  const m = await call(MEETING_CH.create, { title: '주간 회의 1' });
  assert.equal(m.split, true);
  await call(MEETING_CH.update, m.id, { consent: true });
  const record = async () => {
    assert.equal((await call(MEETING_CH.start, m.id)).ok, true);
    on.get(MEETING_CH.audio)!({}, m.id, new Uint8Array(3200));
    await call(MEETING_CH.stop, m.id);
    for (let i = 0; i < 100 && !['done', 'failed'].includes((events.at(-1) as { state?: string }).state ?? ''); i++) await new Promise((r) => setTimeout(r, 10));
  };
  await record();
  assert.equal(size, 3244);
  assert.deepEqual(store.get(m.id)!.segments.map((s) => [s.text, s.speaker]), [['가요', 1], ['와요', 2]]);
  assert.equal(readdirSync(audioDir).filter((x) => x.endsWith('.wav')).length, 1); // 다시 나눌 수 있게 남겨 둔다
  await record(); // 이어서 녹음하면 번호가 이어진다(다시 합치려면 같은 이름을 적는다)
  assert.deepEqual(store.get(m.id)!.segments.map((s) => s.speaker), [1, 2, 3, 4]);
  bad = true;
  await record();
  assert.equal((events.at(-1) as { state?: string }).state, 'failed');
  assert.equal(store.get(m.id)!.segments.at(-1)!.text, '가요 와요');
  assert.ok(await call(MEETING_CH.audioKept, m.id));
  assert.equal((await call(MEETING_CH.minutes, m.id)).ok, true);
  assert.deepEqual(readdirSync(audioDir), []); // 회의록을 만들면 지운다
  assert.equal(await call(MEETING_CH.audioKept, m.id), null);

  const later = store.create({ title: '주간 회의 2' }, new Date(Date.now() + 60_000));
  const base = { missionId: null, createdAt: '', updatedAt: '', meetingId: m.id };
  todos.push({ ...base, id: 'a', title: '남은 일', status: 'waiting' }, { ...base, id: 'b', title: '끝난 일', status: 'done' });
  assert.deepEqual((await call(MEETING_CH.carry, later.id)).items.map((x: { title: string }) => x.title), ['남은 일', '최종 견적 받기', '공지 초안 쓰기', '보수 기간 묻기']); // 아직 업무로 옮기지 않은 일도 보인다
  assert.deepEqual(await call(MEETING_CH.carry, m.id), { prev: null, items: [] });
  await call(MEETING_CH.update, later.id, { prevId: 'none' });
  assert.equal((await call(MEETING_CH.carry, later.id)).prev, null);
});
