// 회의 → 업무 잇기 (회의 탭 3단계): 회의록의 「할 일」·「결정」 줄을 읽어 갈 곳을 정하고, 사용자가 [반영]을 누른 것만 옮긴다.
// 줄의 글은 늘 회의록에서 읽는다. AI 는 "몇 번째 줄은 어디로"라는 제안만 하고, 바로 맡기기는 제안하지 않는다(사용자만 고른다).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Meeting, MeetingItem, MeetingItemPatch, MeetingItemTo, TodoItem, TodoStoreApi } from '../../shared/types.js';
import { DAY_RE, dueDateOf } from './due.js';

const TODO_TO: MeetingItemTo[] = ['later', 'start', 'work', 'hold', 'skip'];
const DECISION_TO: MeetingItemTo[] = ['memory', 'work', 'skip'];
const MAX_ITEMS = 60;

export interface LinkTargets {
  missions: { id: string; name: string }[];
  works: { id: string; name: string; missionId?: string }[];
  todos: { id: string; title: string }[];
}
export interface LinkHint {
  n: number; // 그 칸의 몇 번째 줄인지(1부터)
  to?: string;
  mission?: string;
  work?: string;
  dup?: string;
}
export interface LinkHints {
  todo: LinkHint[];
  decision: LinkHint[];
}

const oneLine = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 회의록과 함께 보내는 갈 곳 목록 */
export function targetsPrompt(t: LinkTargets): string {
  const rows = (list: string[]) => (list.length ? list : ['(없음)']);
  return [
    '<미션>',
    ...rows(t.missions.slice(0, 40).map((m) => `${m.id}: ${oneLine(m.name, 60)}`)),
    '</미션>',
    '<업무>',
    ...rows(t.works.slice(0, 30).map((w) => `${w.id}: ${oneLine(w.name, 60)}${w.missionId ? ` (미션 ${w.missionId})` : ''}`)),
    '</업무>',
    '<해야할 일>',
    ...rows(t.todos.slice(0, 60).map((x) => `${x.id}: ${oneLine(x.title, 120)}`)),
    '</해야할 일>',
  ].join('\n');
}

/** AI 답을 회의록 글과 갈 곳 제안으로 나눈다. 제안이 깨졌으면 회의록만 쓴다 */
export function splitAnswer(raw: string): { text: string; hints: LinkHints } {
  const none: LinkHints = { todo: [], decision: [] };
  const at = raw.search(/\n```json\s*\n/);
  if (at < 0) return { text: raw, hints: none };
  const body = raw.slice(at).replace(/^\n```json\s*\n/, '').replace(/\n?```[\s\S]*$/, '');
  try {
    const o = JSON.parse(body);
    const list = (v: unknown): LinkHint[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && Number.isInteger(x.n)) : []);
    return { text: raw.slice(0, at), hints: { todo: list(o?.todo), decision: list(o?.decision) } };
  } catch {
    return { text: raw.slice(0, at), hints: none };
  }
}

type Parsed = Pick<MeetingItem, 'kind' | 'text' | 'at' | 'owner' | 'due'>;

function seconds(clock: string): number {
  return clock.split(':').reduce((a, n) => a * 60 + Number(n), 0);
}

function parseLine(kind: 'todo' | 'decision', line: string): Parsed | null {
  const at = /\[((?:\d+:)?\d{1,2}:\d{2})/.exec(line)?.[1];
  let text = line.replace(/\[(?:\d+:)?\d{1,2}:\d{2}[^\]]*\]/g, ' ').replace(/\[자료[^\]]*\]/g, ' ').replace(/\(메모\)/g, ' ').replace(/\*\*/g, '');
  const known = (v: string | undefined) => {
    const s = oneLine(v, 60).replace(/[,.]$/, '');
    return s && !/^확인\s*필요/.test(s) ? s : undefined;
  };
  const owner = kind === 'todo' ? known(/담당\s*[:：]\s*(.+?)(?=,?\s*기한\s*[:：]|$)/.exec(text)?.[1]) : undefined;
  const due = kind === 'todo' ? known(/기한\s*[:：]\s*(.+)$/.exec(text)?.[1]) : undefined;
  if (kind === 'todo') text = text.replace(/\s*[—–\-,(]*\s*(담당|기한)\s*[:：].*$/, '');
  text = oneLine(text, 300);
  if (!text || /^없음[.。]?$/.test(text)) return null;
  return { kind, text, ...(at ? { at: seconds(at) } : {}), ...(owner ? { owner } : {}), ...(due ? { due } : {}) };
}

/** 회의록 글의 「할 일」·「결정」 칸에서 줄을 읽는다. n 은 칸 안 순서(1부터) */
export function parseItems(minutes: string): (Parsed & { n: number })[] {
  const out: (Parsed & { n: number })[] = [];
  let kind: 'todo' | 'decision' | null = null;
  let n = 0;
  for (const line of minutes.split('\n')) {
    const head = /^#{1,3}\s*(.+?)\s*$/.exec(line);
    if (head) {
      kind = /^할\s*일/.test(head[1]) ? 'todo' : /^결정/.test(head[1]) ? 'decision' : null;
      n = 0;
      continue;
    }
    const b = kind ? /^\s*(?:[-*]|\d+[.)])\s+(.+)$/.exec(line) : null;
    if (!kind || !b) continue;
    n++;
    const p = parseLine(kind, b[1]);
    if (p) out.push({ ...p, n });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

function choose(kind: 'todo' | 'decision', h: LinkHint | undefined, t: LinkTargets): Pick<MeetingItem, 'to' | 'missionId' | 'workId' | 'dup'> {
  const work = t.works.find((w) => w.id === h?.work);
  const mission = t.missions.find((m) => m.id === (h?.mission ?? work?.missionId));
  const missionId = mission?.id ?? null;
  if (kind === 'decision') return { to: missionId ? 'memory' : 'skip', missionId };
  const dup = t.todos.find((x) => x.id === h?.dup);
  if (h?.to === 'work' && work) return { to: 'work', missionId, workId: work.id };
  if (dup) return { to: 'skip', missionId, dup: oneLine(dup.title, 120) };
  return { to: h?.to === 'hold' ? 'hold' : 'later', missionId };
}

/**
 * 회의록이 바뀌었을 때 줄 목록을 맞춘다. 이미 반영한 줄은 그대로 두고(다시 옮기지 않게), 사용자가 고른 곳도 이어 간다.
 * hints 가 있으면(새 초안) 아직 반영하지 않은 줄의 갈 곳을 새 제안으로 바꾼다.
 */
export function syncItems(old: MeetingItem[], minutes: string, hints: LinkHints | null, targets: LinkTargets, base?: Date): MeetingItem[] {
  const parsed = parseItems(minutes);
  const left = new Set(old);
  const match = new Map<Parsed, MeetingItem>();
  const take = (same: (p: Parsed, o: MeetingItem) => boolean) => {
    for (const p of parsed) {
      if (match.has(p)) continue;
      const o = [...left].find((x) => x.kind === p.kind && same(p, x));
      if (!o) continue;
      match.set(p, o);
      left.delete(o);
    }
  };
  take((p, o) => p.text === o.text);
  take((p, o) => p.at !== undefined && p.at === o.at);
  let next = old.reduce((a, x) => Math.max(a, Number(x.id.slice(1)) || 0), 0);
  const out = parsed.map((q): MeetingItem => {
    const { n, ...read } = q;
    const dueDate = base ? dueDateOf(read.due, base) : undefined;
    const p = { ...read, ...(dueDate ? { dueDate } : {}) };
    const o = match.get(q);
    if (o?.done) return o;
    const id = o?.id ?? `i${++next}`;
    const fix = o?.fix ? { fix: o.fix } : {}; // 사용자가 고친 담당·기한은 회의록이 바뀌어도 남긴다
    if (o && !hints) return { ...p, ...fix, id, to: o.to, missionId: o.missionId, ...(o.workId ? { workId: o.workId } : {}), ...(o.title && o.text === p.text ? { title: o.title } : {}), ...(o.dup ? { dup: o.dup } : {}) };
    return { ...p, ...fix, id, ...choose(p.kind, hints?.[p.kind].find((h) => h.n === n), targets) };
  });
  return [...out, ...[...left].filter((o) => o.done)];
}

/** 화면에서 고른 갈 곳을 확인해 넣는다. 맞지 않는 값은 버린다 */
export function editItem(item: MeetingItem, patch: { [K in keyof MeetingItemPatch]: unknown }): MeetingItem {
  if (item.done) return item;
  const next = { ...item };
  const allowed = item.kind === 'todo' ? TODO_TO : DECISION_TO;
  if (allowed.includes(patch.to as MeetingItemTo)) next.to = patch.to as MeetingItemTo;
  if (patch.missionId === null || typeof patch.missionId === 'string') next.missionId = patch.missionId || null;
  if (typeof patch.workId === 'string') next.workId = patch.workId || undefined;
  if (typeof patch.title === 'string') next.title = oneLine(patch.title, 120) || undefined;
  if (item.kind === 'todo') {
    if (typeof patch.owner === 'string') next.fix = { ...next.fix, owner: oneLine(patch.owner, 60) };
    if (typeof patch.dueDate === 'string' && (!patch.dueDate || DAY_RE.test(patch.dueDate))) next.fix = { ...next.fix, dueDate: patch.dueDate };
  }
  return next;
}

const ownerOf = (x: MeetingItem) => x.fix?.owner ?? x.owner ?? '';
const dueOf = (x: MeetingItem) => x.fix?.dueDate ?? x.dueDate ?? '';

export interface ApplyDeps {
  todos: Pick<TodoStoreApi, 'add' | 'update'>;
  mission: (id: string) => { name: string; home: string } | undefined;
  work: (id: string) => { name: string } | undefined;
  tell: (text: string, workId?: string) => Promise<void>; // 라노에게 사용자의 말로 보낸다
  committed?: (home: string, message: string) => void; // 미션 기억을 저장 기록에 남긴다
  now?: () => Date;
}

function day(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 회의록의 요약 칸(맡길 때 배경으로 붙인다) */
function summaryOf(minutes: string): string {
  return (/^## 요약\s*\n([\s\S]*?)(?=\n## |$)/m.exec(minutes)?.[1] ?? '').trim().slice(0, 1500);
}

function addDecision(home: string, line: string): void {
  const file = path.join(home, 'memory', '결정로그.md');
  mkdirSync(path.dirname(file), { recursive: true });
  if (!existsSync(file)) return writeFileSync(file, `# 결정로그\n\n${line}\n`, 'utf-8');
  const before = readFileSync(file, 'utf-8');
  appendFileSync(file, `${before.endsWith('\n') || !before ? '' : '\n'}${line}\n`, 'utf-8');
}

/**
 * 고른 줄을 옮긴다. 하나 옮길 때마다 save 로 바로 남겨, 중간에 멈춰도 같은 일을 두 번 만들지 않는다.
 * 돌려주는 글은 옮기지 못한 까닭(없으면 빈 목록)
 */
export async function applyItems(d: ApplyDeps, m: Meeting, ids: string[], save: (item: MeetingItem) => void): Promise<string[]> {
  const now = d.now?.() ?? new Date();
  const date = day(new Date(m.startedAt ?? m.createdAt));
  const title = oneLine(m.title, 60);
  const errors: string[] = [];
  const starts: { item: MeetingItem; todoId: string; name: string }[] = [];
  const byWork = new Map<string, MeetingItem[]>();
  const nameOf = (x: MeetingItem) => x.title ?? x.text;
  // 기한을 고쳤으면 그 날짜를, 아니면 말한 그대로와 날짜를 함께 적는다
  const dueText = (x: MeetingItem) => (x.fix?.dueDate !== undefined ? x.fix.dueDate : [x.due, x.dueDate && x.due ? `(${x.dueDate})` : ''].filter(Boolean).join(' '));
  const detail = (x: MeetingItem, plain = false) => [ownerOf(x) ? `담당 ${ownerOf(x)}` : '', plain && x.fix?.dueDate === undefined ? (x.due ? `기한 ${x.due}` : '') : dueText(x) ? `기한 ${dueText(x)}` : ''].filter(Boolean).join(' · ');
  const done = (x: MeetingItem, text: string, extra: { todoId?: string; workId?: string } = {}) => save({ ...x, done: { at: now.toISOString(), text, ...extra } });

  for (const x of m.items ?? []) {
    if (!ids.includes(x.id) || x.done || x.to === 'skip') continue;
    try {
      if (x.to === 'work') {
        if (!x.workId || !d.work(x.workId)) throw new Error('이어질 업무를 골라 주세요');
        byWork.set(x.workId, [...(byWork.get(x.workId) ?? []), x]);
        continue;
      }
      const mission = x.missionId ? d.mission(x.missionId) : undefined;
      if (x.missionId && !mission) throw new Error('고른 미션을 찾지 못했어요');
      if (x.to === 'memory') {
        if (!mission) throw new Error('결정을 남길 미션을 골라 주세요');
        addDecision(mission.home, `- ${date} 「${title}」 회의에서 정함: ${nameOf(x)}`);
        d.committed?.(mission.home, `회의 결정 기록: ${title}`);
        done(x, `${mission.name} 결정로그에 남겼어요`);
        continue;
      }
      if (x.to === 'start' && !mission) throw new Error('맡길 미션을 골라 주세요');
      const t: TodoItem = d.todos.add(x.missionId, nameOf(x), 'user');
      done(x, x.to === 'hold' ? '기다리는 일에 넣었어요' : '나중에 할 일에 넣었어요', { todoId: t.id });
      d.todos.update(t.id, { meetingId: m.id, ...(dueOf(x) ? { due: dueOf(x) } : {}), note: [detail(x, true), `${date.slice(5).replace('-', '/')} 「${title}」 회의`].filter(Boolean).join(' · '), ...(x.to === 'hold' ? { status: 'hold' as const } : {}) }, 'app');
      if (x.to === 'start') starts.push({ item: x, todoId: t.id, name: mission!.name });
    } catch (e) {
      errors.push(`「${oneLine(nameOf(x), 30)}」 ${e instanceof Error ? e.message : '옮기지 못했어요'}`);
    }
  }

  const background = summaryOf(m.minutes?.text ?? '');
  if (starts.length) {
    const text = [
      `「${title}」(${date}) 회의에서 나온 일이에요. 아래 할 일을 시작해 주세요.`,
      ...starts.map((s) => `- ${nameOf(s.item)} (할 일 id: ${s.todoId}, 미션: ${s.name} = ${s.item.missionId})${detail(s.item) ? ` · ${detail(s.item)}` : ''}`),
      ...(background ? ['', '회의 요약(배경 참고용)', background] : []),
    ].join('\n');
    try {
      await d.tell(text);
      for (const s of starts) done(s.item, '라노에게 시작해 달라고 했어요', { todoId: s.todoId });
    } catch {
      errors.push('라노에게 말을 전하지 못했어요. 「나중에 할 일」에 넣어 두었으니 거기서 [시작]을 눌러 주세요');
    }
  }
  for (const [workId, list] of byWork) {
    const name = d.work(workId)?.name ?? '업무';
    try {
      await d.tell([`「${title}」(${date}) 회의에서 이 업무에 관해 나온 내용이에요. 이 업무에 반영해 주세요.`, ...list.map((x) => `- ${x.kind === 'decision' ? '정한 것: ' : ''}${nameOf(x)}${detail(x) ? ` (${detail(x)})` : ''}`), ...(background ? ['', '회의 요약(배경 참고용)', background] : [])].join('\n'), workId);
      for (const x of list) done(x, `「${name}」 업무에 전했어요`, { workId });
    } catch {
      errors.push(`「${name}」 업무에 전하지 못했어요. 잠시 뒤에 다시 눌러 주세요`);
    }
  }
  return errors;
}

/** 이어지는 회의인지 보는 열쇠: 제목에서 날짜·회차를 뺀 글. 이름을 짓지 않은 회의는 잇지 않는다 */
export function seriesKey(title: string): string {
  const k = title.replace(/제?\s*\d+\s*(년|월|일|주차|차|회차|회(?!의))?/g, ' ').replace(/[\s/.:,\-~()[\]]+/g, ' ').trim().toLowerCase();
  return k === '회의' ? '' : k;
}
