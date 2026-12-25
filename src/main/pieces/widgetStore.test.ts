// 맞춤 조각 ① 화면 조각 보관 시험 (0.9.24)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { RanoUiEvent, TodoItem, WidgetProposal } from '../../shared/types.js';
import type { WidgetSources } from './widgetData.js';
import { MAX_WIDGETS, WidgetStore } from './widgetStore.js';
import { statusGuide, widgetTools } from './widgetTools.js';

const dir = () => mkdtempSync(path.join(tmpdir(), 'rano-widgets-'));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const todo = (id: string, title: string, status: TodoItem['status']): TodoItem => ({ id, missionId: 'alpha', title, status, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

function make(root = dir(), sources?: () => Promise<WidgetSources>) {
  const events: RanoUiEvent[] = [];
  const src: WidgetSources = { works: [], todos: [todo('a', '첫째 일', 'review'), todo('b', '둘째 일', 'active')], approvals: [], outputs: [], missions: [], usage: null };
  const store = new WidgetStore({
    rootDir: root,
    sources: sources ?? (async () => src),
    missionIds: () => ['alpha'],
    missionName: (id) => (id === 'alpha' ? '알파' : id),
    emit: (e) => events.push(e),
  });
  return { root, store, events, folder: path.join(root, 'widgets') };
}
const SPEC = { title: '확인할 일', part: 'count', source: 'todos', status: ['review'] };
async function proposed(store: WidgetStore, input: unknown = SPEC): Promise<WidgetProposal> {
  const r = await store.propose(input, '자주 보는 숫자라서요');
  assert.equal(r.ok, true, r.ok ? '' : r.message);
  return (r as { ok: true; proposal: WidgetProposal }).proposal;
}
async function installed(store: WidgetStore, input: unknown = SPEC): Promise<string> {
  const p = await proposed(store, input);
  const r = await store.install(p.token);
  assert.equal(r.ok, true, r.message);
  return p.spec.id;
}

test('구성안은 미리 보기만 만들고 아무것도 저장하지 않는다', async () => {
  const { store, events, folder } = make();
  const p = await proposed(store);
  assert.equal(p.view.count, 1);
  assert.equal(p.view.reads, '모든 미션의 할 일 가운데 확인 요청');
  assert.equal(p.why, '자주 보는 숫자라서요');
  assert.equal(existsSync(folder), false, '폴더도 만들지 않는다');
  assert.deepEqual(await store.list(), []);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'widgetProposal');
  const r = await store.propose({ title: '칸', part: 'count', source: 'todos', missionId: 'gamma' }, '');
  assert.equal(r.ok, false);
  assert.equal(events.length, 1, '거절된 구성안은 카드를 보내지 않는다');
});

test('넣기를 누르면 파일로 저장하고 화면에 알린다', async () => {
  const { store, events, folder } = make();
  const p = await proposed(store);
  const r = await store.install(p.token);
  assert.equal(r.ok, true);
  assert.deepEqual(readdirSync(folder), [`${p.spec.id}.json`], '임시 파일이 남지 않는다');
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, `${p.spec.id}.json`), 'utf-8')), p.spec);
  const list = await store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].count, 1);
  await wait(450);
  const sent = events.filter((e) => e.kind === 'widgets');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind === 'widgets' && sent[0].items[0].id, p.spec.id);
  assert.equal((await store.install(p.token)).ok, false, '같은 구성안은 한 번만 넣는다');
  assert.equal((await store.install('없는 것')).ok, false);
  assert.equal((await store.install(undefined as unknown as string)).ok, false);
});

test('자료가 바뀌었다고 여러 번 불러도 한 번만 보낸다', async () => {
  const { store, events } = make();
  await installed(store);
  store.refresh();
  store.refresh();
  store.refresh();
  await wait(450);
  assert.equal(events.filter((e) => e.kind === 'widgets').length, 1);
});

test('열두 개까지만 넣을 수 있다', async () => {
  const { store, folder } = make();
  for (let i = 0; i < MAX_WIDGETS; i++) await installed(store, { title: `칸 ${i + 1}`, part: 'text', text: '글' });
  assert.equal(MAX_WIDGETS, 12);
  const p = await proposed(store, { title: '열세 번째', part: 'text', text: '글' });
  const r = await store.install(p.token);
  assert.equal(r.ok, false);
  assert.match(r.message, /12개까지/);
  assert.equal(readdirSync(folder).length, 12);
  assert.equal((await store.list()).length, 12);
  const all = await store.list();
  assert.deepEqual(all.map((v) => v.title), Array.from({ length: 12 }, (_, i) => `칸 ${i + 1}`), '한꺼번에 만들어도 만든 순서대로 보인다');
  const first = all[0];
  assert.equal((await store.remove(first.id)).ok, true);
  assert.equal((await store.install(p.token)).ok, true, '하나 지우면 다시 넣을 수 있다');
});

test('끄기·켜기·지우기', async () => {
  const { store, folder } = make();
  const id = await installed(store);
  const other = await installed(store, { title: '메모', part: 'text', text: '글' });
  assert.equal((await store.setOn(id, false)).ok, true);
  let list = await store.list();
  assert.equal(list.find((v) => v.id === id)?.on, false, '꺼 둔 칸도 목록에 있다');
  assert.equal(await store.describe(), '■ 메모\n  글');
  assert.equal((await store.setOn(id, true)).ok, true);
  assert.match(await store.describe(), /확인할 일/);
  assert.equal((await store.setOn('w-none', false)).ok, false);
  assert.equal((await store.remove(id)).ok, true);
  assert.deepEqual(readdirSync(folder), [`${other}.json`], '그 파일 하나만 지운다');
  list = await store.list();
  assert.deepEqual(list.map((v) => v.id), [other]);
  assert.equal((await store.remove(id)).ok, false);
  assert.equal((await store.remove('../widgets')).ok, false);
  assert.equal(existsSync(folder), true);
});

test('깨진 파일과 위험한 이름의 파일은 건너뛴다', async () => {
  const { store, folder, root } = make();
  const id = await installed(store);
  const good = JSON.parse(readFileSync(path.join(folder, `${id}.json`), 'utf-8'));
  writeFileSync(path.join(folder, 'broken.json'), '{ 깨진 글');
  writeFileSync(path.join(folder, 'w-wrong.json'), JSON.stringify({ ...good, id: 'w-other' })); // 파일 이름과 id 가 다르다
  writeFileSync(path.join(folder, 'Bad Name.json'), JSON.stringify({ ...good, id: 'Bad Name' }));
  writeFileSync(path.join(folder, 'w-badstatus.json'), JSON.stringify({ ...good, id: 'w-badstatus', status: ['nope'] }));
  writeFileSync(path.join(folder, 'w-notjson.txt'), JSON.stringify({ ...good, id: 'w-notjson' }));
  writeFileSync(path.join(root, 'outside.json'), JSON.stringify({ ...good, id: '../outside', button: { label: '밖', say: '밖의 말' } }));
  mkdirSync(path.join(folder, 'w-folder.json'));
  const list = await store.list();
  assert.deepEqual(list.map((v) => v.id), [id]);
  assert.equal(store.say('../outside'), null);
  assert.equal((await store.setOn('../outside', false)).ok, false);
  assert.equal((await store.remove('../outside')).ok, false);
  assert.equal(existsSync(path.join(root, 'outside.json')), true);
});

test('단추의 말은 켜 둔 칸에 단추가 있을 때만 돌려준다', async () => {
  const { store } = make();
  const withButton = await installed(store, { ...SPEC, button: { label: '정리해 줘', say: '확인할 일을 정리해 주세요' } });
  const plain = await installed(store);
  assert.equal(store.say(withButton), '확인할 일을 정리해 주세요');
  assert.equal(store.say(plain), null);
  assert.equal(store.say('w-none'), null);
  await store.setOn(withButton, false);
  assert.equal(store.say(withButton), null, '꺼 둔 칸의 단추는 쓰지 않는다');
});

test('자료를 못 읽어도 칸은 보이고 안내를 담는다', async () => {
  let fail = false;
  const base = make();
  const { store } = make(base.root, async () => {
    if (fail) throw new Error('x');
    return { works: [], todos: [], approvals: [], outputs: [], missions: [], usage: null };
  });
  await installed(store);
  await installed(store, { title: '메모', part: 'text', text: '글' });
  fail = true;
  const list = await store.list();
  assert.equal(list[0].note, '자료를 읽지 못했어요');
  assert.equal(list[1].text, '글');
  assert.equal(list[1].note, undefined);
  assert.equal((await store.propose(SPEC, '')).ok, true);
});

test('구성안은 스무 개까지만 기억한다', async () => {
  const { store } = make();
  const first = await proposed(store);
  for (let i = 0; i < 20; i++) await proposed(store);
  assert.equal((await store.install(first.token)).ok, false);
});

test('라노 도구: 구성안 만들기와 글로 보기', async () => {
  const { store, events, folder } = make();
  const tools = widgetTools(store);
  assert.deepEqual(tools.map((t) => t.name), ['propose_widget', 'widgets_show']);
  assert.ok(tools[0].description.includes(statusGuide()));
  assert.match(tools[0].description, /\[넣기\]/);
  const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('');
  const made = await tools[0].handler({ ...SPEC, why: '자주 봐서요' }, {});
  assert.match(textOf(made), /읽는 것: 모든 미션의 할 일 가운데 확인 요청/);
  assert.equal(made.isError, undefined);
  assert.equal(events.filter((e) => e.kind === 'widgetProposal').length, 1);
  assert.equal(existsSync(folder), false, '도구는 저장하지 않는다');
  const refused = await tools[0].handler({ title: '칸', part: 'count', source: 'todos', status: ['nope'], why: '' }, {});
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /없는 상태예요/);
  assert.equal(textOf(await tools[1].handler({}, {})), '켜 둔 맞춤 칸이 없어요');
  await installed(store);
  assert.match(textOf(await tools[1].handler({}, {})), /■ 확인할 일\n {2}1\n/);
});
