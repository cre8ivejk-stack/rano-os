// 회의 탭 2단계 시험: 회의록 초안 — 보낼 글, 답 정리, 저장, 통로 (가짜 엔진)
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MEETING_CH, registerMeetingIpc } from './meetingIpc.js';
import { MeetingStore } from './meetingStore.js';
import { cleanMinutes, createMinutesMaker, MAX_SOURCE, minutesPrompt, type MinutesMaker } from './minutes.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-minutes-')));
let n = 0;
const freshStore = () => new MeetingStore(path.join(ROOT, `m${++n}`));
const GOOD = '## 요약\n- 견적 비교\n\n## 결정\n- 없음\n\n## 할 일\n- 견적 요청 — 담당: 확인 필요, 기한: 금요일 [00:05]\n\n## 확인 필요\n- 없음';

function sample(s: MeetingStore) {
  const m = s.create({ title: '냉방 회의', attendees: '나, 김' });
  s.update(m.id, { notes: '- 견적 금요일' });
  s.addSegment(m.id, { start: 5, end: 8, text: '금요일까지 견적 받죠' });
  return s.setState(m.id, 'ended')!;
}

function maker(messages: any[], seen: any[] = [], extra: { timeoutMs?: number } = {}) {
  return createMinutesMaker({
    query: (args) => {
      seen.push(args);
      return (async function* () {
        for (const x of messages) yield x;
      })();
    },
    model: () => 'm',
    cwd: ROOT,
    env: () => ({}),
    claudePath: () => undefined,
    ...extra,
  });
}

test('보낼 글에 제목·참석자·메모·시각이 붙은 받아쓴 글이 들어간다', () => {
  const p = minutesPrompt(sample(freshStore()));
  for (const x of ['냉방 회의', '나, 김', '- 견적 금요일', '[00:05] 금요일까지 견적 받죠']) assert.ok(p.includes(x), x);
});

test('답에서 회의록만 남기고, 모양이 아니면 받지 않는다', () => {
  assert.equal(cleanMinutes('네, 정리했어요.\n```markdown\n' + GOOD + '\n```'), GOOD);
  assert.equal(cleanMinutes('도와드릴 수 없어요.'), null);
  assert.equal(cleanMinutes('## 요약\n- 하나'), null);
});

test('엔진에는 도구·설정·연결을 주지 않고 대화 기록도 남기지 않는다', async () => {
  const seen: any[] = [];
  const r = await maker([{ type: 'result', subtype: 'success', is_error: false, result: GOOD }], seen)(sample(freshStore()), new AbortController());
  assert.deepEqual(r, { ok: true, text: GOOD, hints: { todo: [], decision: [] } });
  const o = seen[0].options;
  assert.deepEqual([o.tools, o.mcpServers, o.settingSources, o.strictMcpConfig, o.persistSession], [[], {}, [], true, false]);
});

test('빈 회의·너무 긴 회의는 엔진을 부르지 않고, 오류는 쉬운 말로 알린다', async () => {
  const s = freshStore();
  const seen: any[] = [];
  const mk = maker([], seen);
  assert.equal((await mk(s.create({}), new AbortController())).ok, false);
  const long = { ...sample(s), segments: [{ start: 0, end: 1, text: '가'.repeat(MAX_SOURCE) }] };
  assert.equal((await mk(long, new AbortController())).ok, false);
  assert.equal(seen.length, 0);
  const limit = await maker([{ type: 'result', subtype: 'success', is_error: true, result: 'usage limit reached' }])(sample(s), new AbortController());
  assert.ok(!limit.ok && /사용 한도/.test(limit.message));
});

test('오래 걸리면 멈추고 알린다', async () => {
  const mk = createMinutesMaker({
    query: ({ options }) =>
      (async function* (): AsyncGenerator<any> {
        await new Promise((_r, rej) => options.abortController!.signal.addEventListener('abort', () => rej(new Error('aborted'))));
      })(),
    model: () => 'm',
    cwd: ROOT,
    env: () => ({}),
    claudePath: () => undefined,
    timeoutMs: 20,
  });
  const r = await mk(sample(freshStore()), new AbortController());
  assert.ok(!r.ok && /오래 걸려/.test(r.message));
});

test('회의록 저장: 초안이 있을 때만 고치고, 다시 만들면 고친 표시가 없어진다', () => {
  const s = freshStore();
  const m = sample(s);
  assert.equal(s.update(m.id, { minutes: '몰래' })!.minutes, undefined);
  s.setMinutes(m.id, GOOD, 1);
  assert.equal(s.list()[0].minutes, true);
  assert.equal(s.update(m.id, { minutes: GOOD })!.minutes!.editedAt, undefined); // 같은 글이면 고친 것이 아님
  assert.ok(s.update(m.id, { minutes: '## 요약\n- 고침' })!.minutes!.editedAt);
  assert.equal(s.setMinutes(m.id, GOOD, 1)!.minutes!.editedAt, undefined);
});

test('통로: 만드는 중에 한 번 더 누르면 막고, 그 사이 고친 메모는 남고, 실패하면 앞 회의록을 지키고, 앱을 끄면 멈춘다', async () => {
  const store = freshStore();
  const handlers = new Map<string, (...a: any[]) => any>();
  let answer: (r: Awaited<ReturnType<MinutesMaker>>) => void = () => undefined;
  let signal: AbortSignal | null = null;
  const h = registerMeetingIpc({
    ipc: { handle: (c, f) => handlers.set(c, f), on: () => undefined },
    store,
    helper: { command: '/없음', args: [] },
    helperReady: () => false,
    askMic: async () => true,
    makeMinutes: (_m, a) => {
      signal = a.signal;
      return new Promise((r) => (answer = r));
    },
    send: () => undefined,
  });
  const make = (id: string) => handlers.get(MEETING_CH.minutes)!({}, id);
  const m = sample(store);
  const first = make(m.id);
  assert.match((await make(m.id)).message, /이미/);
  store.update(m.id, { notes: '새 메모' });
  answer({ ok: true, text: GOOD });
  const r = await first;
  assert.equal(r.meeting.minutes.text, GOOD);
  assert.equal(r.meeting.minutes.lines, 1);
  assert.equal(r.meeting.notes, '새 메모');

  const second = make(m.id);
  answer({ ok: false, message: '실패' });
  assert.deepEqual(await second, { ok: false, message: '실패' });
  assert.equal(store.get(m.id)!.minutes!.text, GOOD);

  const third = make(m.id);
  h.close();
  assert.equal(signal!.aborted, true);
  answer({ ok: false, message: '멈춤' });
  await third;
  assert.equal((await make('../x')).ok, false);
});
