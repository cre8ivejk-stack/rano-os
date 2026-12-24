// 회의 중에 본 자료 그림: 저장·지우기, 받아쓴 글 사이 자리, 회의록을 만들 때 보내는 것 (가짜 엔진)
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseItems } from './links.js';
import { MEETING_CH, registerMeetingIpc } from './meetingIpc.js';
import { MAX_SHOTS, MeetingStore } from './meetingStore.js';
import { createMinutesMaker, MAX_SHOTS_BYTES, minutesPrompt } from './minutes.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-shots-')));
let n = 0;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
const GOOD = '## 요약\n- 견적\n\n## 결정\n- 없음\n\n## 할 일\n- 없음\n\n## 확인 필요\n- 없음';

function fresh() {
  const dir = path.join(ROOT, `m${++n}`);
  const s = new MeetingStore(dir);
  const m = s.create({ title: '냉방 회의' });
  s.addSegment(m.id, { start: 5, end: 8, text: '현적을 비교해 보면요' });
  s.addSegment(m.id, { start: 20, end: 24, text: '한빛으로 가시죠' });
  return { s, id: m.id, shots: path.join(dir, `${m.id}-shots`) };
}
const add = (s: MeetingStore, id: string, at: number, late = false) => {
  const r = s.addShot(id, { mime: 'image/png', data: PNG, at }, late);
  assert.ok(r.ok);
  return r.meeting.shots!;
};

test('그림은 파일로 따로 두고, 지우면 파일도 없어지고, 번호는 다시 쓰지 않는다', () => {
  const { s, id, shots } = fresh();
  add(s, id, 12);
  const two = add(s, id, 6);
  assert.deepEqual(two.map((x) => [x.n, x.at]), [[2, 6], [1, 12]]); // 본 시각 순
  assert.equal(readdirSync(shots).length, 2);
  assert.equal(s.shotUrl(id, two[0].id), `data:image/png;base64,${PNG}`);
  s.setShot(id, two[0].id, 'remove');
  assert.equal(existsSync(path.join(shots, `${two[0].id}.png`)), false);
  assert.deepEqual(add(s, id, 30).map((x) => x.n), [1, 3]);
  assert.equal(s.list().length, 1); // 그림 폴더는 회의로 세지 않는다
});

test('그림이 아닌 것·너무 많은 그림·이상한 id 는 받지 않는다', () => {
  const { s, id } = fresh();
  assert.equal(s.addShot(id, { mime: 'image/png', data: Buffer.from('<svg/>').toString('base64'), at: 1 }).ok, false);
  assert.equal(s.addShot(id, { mime: 'image/svg+xml', data: PNG, at: 1 }).ok, false);
  assert.equal(s.addShot('../x', { mime: 'image/png', data: PNG, at: 1 }).ok, false);
  assert.equal(s.shotUrl(id, '../../config/rano'), null);
  for (let i = 0; i < MAX_SHOTS; i++) add(s, id, i);
  assert.equal(s.addShot(id, { mime: 'image/png', data: PNG, at: 1 }).ok, false);
});

test('보낼 글에서 그림은 본 시각의 말 뒤에 오고, 따로 넣은 것은 시각 없이 맨 뒤에 온다', () => {
  const { s, id } = fresh();
  add(s, id, 6);
  add(s, id, 0, true);
  const m = s.get(id)!;
  const p = minutesPrompt(m, undefined, s.shotImages(m));
  const order = ['현적을 비교', '[00:06] (본 자료 1)', '한빛으로', '(본 자료 2: 따로'].map((x) => p.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), p);
  assert.ok(!minutesPrompt(m).includes('본 자료'));
});

test('통로: 회의록에 쓰기를 끈 그림은 보내지 않고, 쓴 그림 번호를 남긴다', async () => {
  const { s, id } = fresh();
  const seen: any[] = [];
  const handlers = new Map<string, (...a: any[]) => any>();
  registerMeetingIpc({
    ipc: { handle: (c, f) => handlers.set(c, f), on: () => undefined },
    store: s,
    helper: { command: '/없음', args: [] },
    helperReady: () => false,
    askMic: async () => true,
    makeMinutes: createMinutesMaker({
      query: ({ prompt }) =>
        (async function* (): AsyncGenerator<any> {
          if (typeof prompt === 'string') seen.push(prompt);
          else for await (const x of prompt) seen.push(x.message.content);
          yield { type: 'result', subtype: 'success', is_error: false, result: GOOD };
        })(),
      model: () => 'm',
      cwd: ROOT,
      env: () => ({}),
      claudePath: () => undefined,
    }),
    send: () => undefined,
  });
  const call = (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a);
  const first = await call(MEETING_CH.shotAdd, id, { mime: 'image/png', data: PNG, at: 6 });
  assert.equal(first.shots[0].late, true); // 녹음 중이 아니면 본 시각을 모른다
  const two = await call(MEETING_CH.shotAdd, id, { mime: 'image/png', data: PNG, at: 7 });
  await call(MEETING_CH.shotSet, id, two.shots[0].id, 'skip');
  const r = await call(MEETING_CH.minutes, id);
  assert.deepEqual(r.meeting.minutes.shots, [2]);
  assert.deepEqual(seen[0].map((b: any) => b.type), ['text', 'image', 'text']);
  assert.equal(seen[0][0].text, '본 자료 2');
  assert.ok(!seen[0][2].text.includes('본 자료 1'));

  await call(MEETING_CH.shotSet, id, two.shots[1].id, 'skip');
  await call(MEETING_CH.minutes, id);
  assert.equal(typeof seen[1], 'string'); // 쓸 그림이 없으면 예전처럼 글만 보낸다
});

test('그림을 모두 더해 너무 크면 엔진을 부르지 않는다', async () => {
  const { s, id } = fresh();
  const mk = createMinutesMaker({ query: () => assert.fail('부르면 안 됨'), model: () => 'm', cwd: ROOT, env: () => ({}), claudePath: () => undefined });
  const big = { n: 1, at: 0, mime: 'image/png', data: 'A'.repeat(Math.ceil(MAX_SHOTS_BYTES / 0.75) + 10) };
  const r = await mk(s.get(id)!, new AbortController(), undefined, [big]);
  assert.ok(!r.ok && /회의록에 쓰기/.test(r.message));
});

test('업무로 잇기: [자료 1] 표시는 할 일 이름과 기한에 섞이지 않는다', () => {
  const [x] = parseItems('## 할 일\n- 견적 요청 — 담당: 김, 기한: 금요일 [12:40] [자료 1]');
  assert.deepEqual([x.text, x.owner, x.due, x.at], ['견적 요청', '김', '금요일', 760]);
});
