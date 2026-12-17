// 맞춤 조각 ① 화면 조각: 설정 글(WidgetSpec)을 검사하고, 앱 자료를 읽어 화면에 그릴 모습(WidgetView)으로 바꿔요.
// 여기는 계산만 해요. 파일을 읽거나 쓰지 않고, 자료는 밖에서 받아요. 화면 조각은 읽기만 하는 칸이에요.
import { randomUUID } from 'node:crypto';
import type { ApprovalRequest, MissionStatus, TaskOutput, TodoItem, UsageSummary, WidgetSource, WidgetSpec, WidgetView, Work } from '../../shared/types.js';

/** 화면 조각이 읽는 자료 묶음 (앱이 그때그때 모아서 넘겨요) */
export interface WidgetSources {
  works: Work[];
  todos: TodoItem[];
  approvals: ApprovalRequest[];
  outputs: TaskOutput[];
  missions: MissionStatus[];
  usage?: UsageSummary | null;
}

export const WIDGET_SOURCES: WidgetSource[] = ['works', 'todos', 'approvals', 'outputs', 'missions', 'usage'];
export const WIDGET_PARTS: WidgetSpec['part'][] = ['count', 'list', 'text'];
export const WIDGET_SOURCE_LABEL: Record<WidgetSource, string> = {
  works: '업무',
  todos: '할 일',
  approvals: '승인 요청',
  outputs: '과제 결과',
  missions: '미션',
  usage: '이번 주 사용량',
};
export const WIDGET_PART_LABEL: Record<WidgetSpec['part'], string> = { count: '숫자 하나', list: '목록', text: '고정 글' };

/** 자료마다 고를 수 있는 상태 이름. 여기 없는 이름은 받지 않아요 */
export const WIDGET_STATUSES: Record<WidgetSource, { value: string; label: string }[]> = {
  works: [
    { value: 'open', label: '하고 있는 업무' },
    { value: 'archived', label: '정리한 업무' },
  ],
  todos: [
    { value: 'waiting', label: '대기' },
    { value: 'active', label: '진행 중' },
    { value: 'review', label: '확인 요청' },
    { value: 'hold', label: '기다리는 중' },
    { value: 'done', label: '완료' },
  ],
  approvals: [
    { value: 'pending', label: '답을 기다리는 중' },
    { value: 'approved', label: '승인함' },
    { value: 'rejected', label: '반려함' },
    { value: 'revise', label: '수정 요청함' },
    { value: 'expired', label: '답 없이 끝남' },
  ],
  outputs: [
    { value: 'running', label: '진행 중' },
    { value: 'done', label: '끝남' },
    { value: 'failed', label: '실패' },
  ],
  missions: [
    { value: 'working', label: '일하는 중' },
    { value: 'idle', label: '쉬는 중' },
    { value: 'waiting', label: '승인을 기다리는 중' },
  ],
  usage: [],
};

export const WIDGET_ID = /^[a-z0-9-]{1,40}$/;
export const WIDGET_NOTE_FAILED = '자료를 읽지 못했어요';
const MAX_TITLE = 40;
const MAX_TEXT = 400;
const MAX_LABEL = 20;
const MAX_SAY = 200;
const MAX_ROW = 80;
const DEFAULT_LIMIT = 5;
const DAY = 86_400_000;

type SpecResult = { ok: true; spec: WidgetSpec } | { ok: false; message: string };
type Body = Omit<WidgetSpec, 'id' | 'on' | 'createdAt'>;

// 보이지 않는 조종 글자(줄바꿈 포함)와 글 방향을 바꾸는 글자를 지워요
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
const CONTROL_KEEP_NL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

function oneLine(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').replace(CONTROL, '').replace(/\s+/g, ' ').trim() : '';
}
function manyLines(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CONTROL_KEEP_NL, '').replace(/\n{3,}/g, '\n\n').trim() : '';
}
function asInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) ? n : null;
}
function given(v: unknown): boolean {
  return v !== undefined && v !== null && v !== '';
}
function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

/** 사용자가 정할 수 있는 칸만 검사해서 깨끗하게 만들어요. missionIds 가 null 이면 미션이 있는지는 보지 않아요 */
function cleanBody(input: unknown, missionIds: string[] | null): { ok: true; body: Body } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('화면 조각 설정을 읽지 못했어요. 제목과 부품을 적어 주세요.');
  const o = input as Record<string, unknown>;

  const title = oneLine(o.title);
  if (!title) return fail('칸 제목을 적어 주세요.');
  if (title.length > MAX_TITLE) return fail(`칸 제목은 ${MAX_TITLE}자까지 쓸 수 있어요. 지금은 ${title.length}자예요.`);

  const part = o.part as WidgetSpec['part'];
  if (typeof part !== 'string' || !WIDGET_PARTS.includes(part)) return fail(`부품(part)은 ${WIDGET_PARTS.map((p) => `${p}(${WIDGET_PART_LABEL[p]})`).join(', ')} 가운데 하나여야 해요.`);

  const body: Body = { title, part };

  if (part === 'text') {
    const text = manyLines(o.text);
    if (!text) return fail('고정 글 칸에는 보여 줄 글(text)을 적어 주세요.');
    if (text.length > MAX_TEXT) return fail(`고정 글은 ${MAX_TEXT}자까지 쓸 수 있어요. 지금은 ${text.length}자예요.`);
    body.text = text;
  } else {
    const source = o.source as WidgetSource;
    if (typeof source !== 'string' || !WIDGET_SOURCES.includes(source)) return fail(`읽을 자료(source)는 ${WIDGET_SOURCES.map((s) => `${s}(${WIDGET_SOURCE_LABEL[s]})`).join(', ')} 가운데 하나여야 해요.`);
    body.source = source;

    if (given(o.missionId)) {
      const missionId = oneLine(o.missionId);
      if (!missionId || (missionIds && !missionIds.includes(missionId))) {
        return fail(`'${missionId.slice(0, 40)}' 미션을 찾지 못했어요.${missionIds?.length ? ` 쓸 수 있는 미션 id: ${missionIds.join(', ')}` : ' 등록된 미션이 없어요.'}`);
      }
      body.missionId = missionId;
    }

    if (given(o.status)) {
      const raw = Array.isArray(o.status) ? o.status : [o.status];
      const allowed = WIDGET_STATUSES[source];
      const picked: string[] = [];
      for (const r of raw) {
        const v = oneLine(r);
        if (!allowed.some((a) => a.value === v)) {
          if (!allowed.length) return fail(`${WIDGET_SOURCE_LABEL[source]}은 상태로 거를 수 없어요. status 를 빼 주세요.`);
          return fail(`'${v.slice(0, 40)}' 은 ${WIDGET_SOURCE_LABEL[source]}에 없는 상태예요. 쓸 수 있는 상태: ${allowed.map((a) => `${a.value}(${a.label})`).join(', ')}`);
        }
        if (!picked.includes(v)) picked.push(v);
      }
      if (picked.length) body.status = picked;
    }

    if (given(o.days)) {
      const days = asInt(o.days);
      if (days === null || days < 1 || days > 90) return fail('최근 며칠(days)은 1부터 90 사이 숫자로 적어 주세요.');
      if (source === 'missions' || source === 'usage') return fail(`${WIDGET_SOURCE_LABEL[source]}은 '최근 며칠'로 거를 수 없어요. days 를 빼 주세요.`);
      body.days = days;
    }

    if (part === 'list') {
      let limit = DEFAULT_LIMIT;
      if (given(o.limit)) {
        const n = asInt(o.limit);
        if (n === null || n < 1 || n > 10) return fail('목록 줄 수(limit)는 1부터 10 사이 숫자로 적어 주세요.');
        limit = n;
      }
      body.limit = limit;
    }
  }

  if (given(o.button)) {
    const b = o.button as Record<string, unknown>;
    if (typeof b !== 'object' || Array.isArray(b)) return fail('단추는 이름(label)과 보낼 말(say)을 함께 적어 주세요.');
    const label = oneLine(b.label);
    const say = manyLines(b.say);
    if (!label || !say) return fail('단추는 이름(label)과 보낼 말(say)을 함께 적어 주세요.');
    if (label.length > MAX_LABEL) return fail(`단추 이름은 ${MAX_LABEL}자까지 쓸 수 있어요.`);
    if (say.length > MAX_SAY) return fail(`단추가 보낼 말은 ${MAX_SAY}자까지 쓸 수 있어요.`);
    body.button = { label, say };
    // 혼자 끝내기 단추(0.9.28): 라노를 거치지 않고 정해 둔 미션 리더에게 바로 맡기고, 그 과제는 승인 카드 없이 혼자 끝낸다
    if (b.alone === true) {
      const mid = oneLine(b.missionId);
      if (!mid) return fail('혼자 끝내기 단추에는 맡길 미션(missionId)을 적어 주세요.');
      if (missionIds && !missionIds.includes(mid)) return fail(`'${mid.slice(0, 40)}' 미션을 찾지 못했어요.`);
      body.button = { label, say, alone: true, missionId: mid };
    }
  }
  return { ok: true, body };
}

/** 앱이 만드는 조각 id. 사용자가 쓴 글로는 만들지 않아요 */
export function newWidgetId(): string {
  return `w-${randomUUID().replace(/-/g, '').slice(0, 6)}`;
}

/** 라노가 낸 설정을 검사하고 다듬어요. 모르는 칸은 버리고, id·켜짐·만든 때는 앱이 정해요 */
export function normalizeSpec(input: unknown, missionIds: string[], now: Date): SpecResult {
  try {
    const r = cleanBody(input, Array.isArray(missionIds) ? missionIds : []);
    if (!r.ok) return r;
    const at = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    return { ok: true, spec: { id: newWidgetId(), ...r.body, on: true, createdAt: at.toISOString() } };
  } catch {
    return fail('화면 조각 설정을 읽지 못했어요.');
  }
}

/** 저장해 둔 설정을 다시 읽을 때 써요. 같은 검사를 하되 저장된 id·켜짐·만든 때는 그대로 둬요(미션이 지금 있는지는 보지 않아요) */
export function reviveSpec(input: unknown): SpecResult {
  try {
    const r = cleanBody(input, null);
    if (!r.ok) return r;
    const o = input as Record<string, unknown>;
    if (typeof o.id !== 'string' || !WIDGET_ID.test(o.id)) return fail('조각 id 가 맞지 않아요.');
    const t = typeof o.createdAt === 'string' ? Date.parse(o.createdAt) : NaN;
    if (Number.isNaN(t)) return fail('만든 때가 맞지 않아요.');
    return { ok: true, spec: { id: o.id, ...r.body, on: o.on !== false, createdAt: new Date(t).toISOString() } };
  } catch {
    return fail('화면 조각 설정을 읽지 못했어요.');
  }
}

// ---------- 화면에 그릴 모습 만들기 ----------

interface Item {
  text: string;
  at?: string;
  missionId?: string | null;
  statuses: string[];
  extra?: string; // sub 에 덧붙일 말
}

function statusLabel(source: WidgetSource, value: string): string {
  return WIDGET_STATUSES[source].find((s) => s.value === value)?.label ?? value;
}

function collect(source: WidgetSource, src: WidgetSources): Item[] {
  switch (source) {
    case 'works':
      return src.works.map((w) => ({ text: w.name, at: w.updatedAt, missionId: w.missionId, statuses: [w.archived ? 'archived' : 'open'] }));
    case 'todos':
      return src.todos.map((t) => ({ text: t.title, at: t.updatedAt, missionId: t.missionId, statuses: [t.status] }));
    case 'approvals':
      return src.approvals.map((a) => ({ text: a.title, at: a.createdAt, missionId: a.missionId, statuses: [a.status] }));
    case 'outputs':
      return src.outputs.map((o) => ({ text: o.title, at: o.endedAt ?? o.startedAt, missionId: o.missionId, statuses: [o.status] }));
    case 'missions':
      return src.missions.map((m) => {
        const working = m.leaderState === 'working';
        const task = working ? (m.running?.[0] ?? m.currentTask) : null;
        return {
          text: m.name,
          missionId: m.missionId,
          statuses: [working ? 'working' : 'idle', ...(m.pendingApprovals > 0 ? ['waiting'] : [])],
          extra: task?.title,
        };
      });
    default:
      return [];
  }
}

function num(n: number): string {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 지금부터 얼마나 전인지 쉬운 말로 */
export function relativeDate(iso: string | undefined, now: Date): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return '';
  const diff = now.getTime() - t;
  if (diff < 60_000) return '방금';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}분 전`;
  if (diff < DAY) return `${Math.floor(diff / 3_600_000)}시간 전`;
  if (diff < 2 * DAY) return '어제';
  if (diff <= 30 * DAY) return `${Math.floor(diff / DAY)}일 전`;
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function rowText(v: unknown, mask?: (s: string) => string): string {
  let s = oneLine(String(v ?? ''));
  if (mask) {
    try {
      s = oneLine(mask(s));
    } catch {
      s = '(가림)'; // 가리다 문제가 생기면 통째로 가려요
    }
  }
  return s.length > MAX_ROW ? `${s.slice(0, MAX_ROW - 1)}…` : s;
}

function safeName(missionName: (id: string) => string, id: string): string {
  try {
    return oneLine(missionName(id)) || id;
  } catch {
    return id;
  }
}

/** 이 조각이 무엇을 읽는지 쉬운 말 한 줄 */
function readsLine(spec: WidgetSpec, missionName: (id: string) => string): string {
  if (spec.part === 'text' || !spec.source) return '정해 둔 글을 그대로 보여 줘요(자료를 읽지 않아요)';
  const source = spec.source;
  const who = spec.missionId ? `미션 '${safeName(missionName, spec.missionId)}'의 ` : source === 'missions' ? '' : '모든 미션의 ';
  if (source === 'usage') return `${spec.missionId ? `미션 '${safeName(missionName, spec.missionId)}'의 ` : '라노와 모든 미션의 '}이번 주 사용량(Claude 가 읽고 쓴 양, 토큰)`;
  let s = source === 'missions' ? (spec.missionId ? `${who}지금 상태` : '미션들의 지금 상태') : `${who}${WIDGET_SOURCE_LABEL[source]}`;
  if (spec.status?.length) s += ` 가운데 ${spec.status.map((v) => statusLabel(source, v)).join('·')}`;
  if (spec.days) s += `, 최근 ${spec.days}일`;
  return s;
}

function baseView(spec: WidgetSpec, missionName: (id: string) => string): WidgetView {
  let reads = '';
  try {
    reads = readsLine(spec, missionName);
  } catch {
    reads = '';
  }
  return {
    id: String(spec?.id ?? ''),
    title: String(spec?.title ?? ''),
    part: spec?.part === 'count' || spec?.part === 'list' || spec?.part === 'text' ? spec.part : 'text',
    on: spec?.on !== false,
    reads,
    ...(spec?.button && typeof spec.button.label === 'string' && typeof spec.button.say === 'string'
      ? { button: { label: spec.button.label, say: spec.button.say, ...(spec.button.alone && spec.button.missionId ? { alone: true, missionId: spec.button.missionId } : {}) } }
      : {}),
  };
}

/** 자료를 못 읽었을 때 보여 줄 모습 (고정 글 칸은 글을 그대로 보여 줘요) */
export function failedView(spec: WidgetSpec, missionName: (id: string) => string): WidgetView {
  try {
    const v = baseView(spec, missionName);
    if (v.part === 'text' && typeof spec.text === 'string') return { ...v, text: spec.text };
    return { ...v, note: WIDGET_NOTE_FAILED };
  } catch {
    return { id: '', title: '', part: 'text', on: false, reads: '', note: WIDGET_NOTE_FAILED };
  }
}

/**
 * 설정 하나를 지금 자료로 채워요. 어떤 문제가 생겨도 던지지 않고 "자료를 읽지 못했어요" 안내를 담아 돌려줘요.
 * mask 를 주면 목록 글에서 비밀로 보이는 값을 가려요.
 */
export function buildView(spec: WidgetSpec, src: WidgetSources, now: Date, missionName: (id: string) => string, mask?: (s: string) => string): WidgetView {
  try {
    const view = baseView(spec, missionName);
    if (spec.part === 'text') return { ...view, text: typeof spec.text === 'string' ? spec.text : '' };
    const source = spec.source;
    if (!source || !WIDGET_SOURCES.includes(source)) return { ...view, note: WIDGET_NOTE_FAILED };
    const limit = Number.isInteger(spec.limit) && spec.limit! >= 1 && spec.limit! <= 10 ? spec.limit! : DEFAULT_LIMIT;

    if (source === 'usage') {
      const u = src.usage;
      if (!u || !Array.isArray(u.rows)) return { ...view, note: '아직 사용 기록이 없어요' };
      const rows = u.rows.filter((r) => !spec.missionId || r.who === spec.missionId).sort((a, b) => b.weekTokens - a.weekTokens);
      if (spec.part === 'count') return { ...view, count: rows.reduce((sum, r) => sum + (Number(r.weekTokens) || 0), 0) };
      return {
        ...view,
        rows: rows.slice(0, limit).map((r) => ({ text: rowText(r.name, mask), sub: `이번 주 ${num(r.weekTokens)} 토큰 · ${num(r.weekRuns)}번` })),
        more: Math.max(0, rows.length - limit),
      };
    }

    const since = spec.days ? now.getTime() - spec.days * DAY : null;
    let items = collect(source, src).filter((it) => {
      if (spec.missionId && it.missionId !== spec.missionId) return false;
      if (spec.status?.length && !it.statuses.some((s) => spec.status!.includes(s))) return false;
      if (since !== null) {
        const t = it.at ? Date.parse(it.at) : NaN;
        if (Number.isNaN(t) || t < since) return false;
      }
      return true;
    });
    if (spec.part === 'count') return { ...view, count: items.length };

    if (source !== 'missions') {
      const time = (it: Item) => (it.at ? Date.parse(it.at) || 0 : 0);
      items = items.map((it, i) => ({ it, i })).sort((a, b) => time(b.it) - time(a.it) || a.i - b.i).map((x) => x.it);
    }
    const rows = items.slice(0, limit).map((it) => {
      const sub = [
        source !== 'missions' && !spec.missionId && it.missionId ? safeName(missionName, it.missionId) : '',
        it.statuses.map((s) => statusLabel(source, s)).join('·'),
        it.extra ? rowText(it.extra, mask).slice(0, 40) : '',
        relativeDate(it.at, now),
      ]
        .filter(Boolean)
        .join(' · ');
      return { text: rowText(it.text, mask), ...(sub ? { sub } : {}) };
    });
    return { ...view, rows, more: Math.max(0, items.length - limit) };
  } catch {
    return failedView(spec, missionName);
  }
}

/** 켜 둔 조각을 글로 풀어요 (휴대폰과 라노가 읽는 모습) */
export function viewAsText(views: WidgetView[]): string {
  const on = (Array.isArray(views) ? views : []).filter((v) => v && v.on);
  if (!on.length) return '켜 둔 맞춤 칸이 없어요';
  const out: string[] = [];
  for (const v of on) {
    if (out.length) out.push('');
    out.push(`■ ${v.title}`);
    if (v.note) out.push(`  ${v.note}`);
    else if (v.part === 'count') out.push(`  ${num(v.count ?? 0)}`);
    else if (v.part === 'list') {
      if (!v.rows?.length) out.push('  (없어요)');
      for (const r of v.rows ?? []) out.push(`  - ${r.text}${r.sub ? ` (${r.sub})` : ''}`);
      if (v.more) out.push(`  - 그 밖에 ${num(v.more)}개 더`);
    } else {
      for (const line of String(v.text ?? '').split('\n')) out.push(`  ${line}`);
    }
    if (v.part !== 'text' && v.reads) out.push(`  읽는 것: ${v.reads}`);
  }
  return out.join('\n');
}
