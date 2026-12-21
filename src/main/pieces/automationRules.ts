// 맞춤 조각 ② 때맞춰 하는 일: 설정 글(AutomationSpec)을 검사하고, 계기에 맞는지·오늘 더 해도 되는지·무슨 말을 보낼지 정해요.
// 여기는 계산만 해요. 파일을 읽거나 쓰지 않아요. 계기 하나에 정해진 행동 하나이고, 행동은 앱이 정한 세 가지뿐이에요.
import { randomUUID } from 'node:crypto';
import type { AutoAction, AutomationSpec, AutomationView, AutoTrigger } from '../../shared/types.js';

/** 라노에게 말하기는 사용량이 들어서 자동 일 하나가 하루에 이만큼만 해요 */
export const TELL_RANO_DAILY_MAX = 20;
/** 휴대폰 알림·할 일 만들기가 끝없이 되풀이되지 않게 막는 조용한 안전 한도(자동 일 하나, 하루) */
export const SAFETY_DAILY_MAX = 100;
/** 넣을 수 있는 자동 일 수 */
export const MAX_AUTOMATIONS = 12;

export const AUTO_TRIGGERS: AutoTrigger[] = ['report', 'approval', 'workDone', 'daily'];
export const AUTO_ACTIONS: AutoAction[] = ['tellRano', 'phone', 'todo'];
export const AUTO_TRIGGER_LABEL: Record<AutoTrigger, string> = {
  report: '리더 보고가 도착하면',
  approval: '새 승인 카드가 올라오면',
  workDone: '업무를 끝내면',
  daily: '정해진 시각에(매일 또는 정한 요일)',
};
export const AUTO_ACTION_LABEL: Record<AutoAction, string> = {
  tellRano: '라노에게 정해 둔 말 하기',
  phone: '휴대폰으로 알림 보내기',
  todo: '할 일 만들기',
};
export const AUTOMATION_ID = /^[a-z0-9-]{1,40}$/;

/** 앱 안에서 일어난 일(계기). 매일 정해진 시각은 앱이 시계를 보고 따로 챙겨요 */
export type AutoEvent =
  | { kind: 'report'; missionId: string; missionName: string; ok: boolean; firstLine: string }
  | { kind: 'approval'; missionId: string; missionName: string; title: string }
  | { kind: 'workDone'; missionId?: string; missionName?: string; title: string };

/** 자동 일 하나의 실행 기록(오늘 몇 번 했는지, 마지막 결과) */
export interface AutoRunState {
  day: string;
  count: number;
  lastRunAt?: string;
  lastNote?: string;
}

const MAX_TITLE = 40;
const MAX_TEXT = 200;
const MAX_TODO_TITLE = 120;
const MAX_CONTEXT = 120;
const MAX_SHOWN = 60;

type SpecResult = { ok: true; spec: AutomationSpec } | { ok: false; message: string };
type Body = Omit<AutomationSpec, 'id' | 'on' | 'createdAt'>;

// 보이지 않는 조종 글자(줄바꿈 포함)와 글 방향을 바꾸는 글자를 지워요
const CONTROL = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
const CONTROL_KEEP_NL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

function oneLine(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').replace(CONTROL, '').replace(/\s+/g, ' ').trim() : '';
}
function manyLines(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CONTROL_KEEP_NL, '').replace(/\n{3,}/g, '\n\n').trim() : '';
}
function given(v: unknown): boolean {
  return v !== undefined && v !== null && v !== '';
}
function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}
function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 'HH:MM'(24시간) 글을 읽어요. '9:00' 은 '09:00' 으로 맞추고, 틀린 글이면 null */
export function parseTime(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** 매일 하는 일 하나에 적을 수 있는 시각 수 (하루 몇 번 살피기) */
export const MAX_DAILY_TIMES = 4;

/** 시각 여러 개를 쉼표로 적은 글('09:00,13:00,17:00')을 읽어요. 이른 순서로 맞추고 겹친 것은 하나로. 틀리거나 너무 많으면 null */
export function parseTimes(v: unknown): string[] | null {
  if (typeof v !== 'string') return null;
  const parts = v.split(/[,，\s]+/).filter(Boolean);
  if (!parts.length) return null;
  const out = new Set<string>();
  for (const p of parts) {
    const t = parseTime(p);
    if (!t) return null;
    out.add(t);
  }
  if (out.size > MAX_DAILY_TIMES) return null;
  return [...out].sort();
}

// ---------- 요일 고르기 (0.9.33, 2026-12-21 사용자 결정: "매주 월요일 9시"처럼 정한 요일에만) ----------
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DAY_LABEL: Record<string, string> = { sun: '일', mon: '월', tue: '화', wed: '수', thu: '목', fri: '금', sat: '토' };
const DAY_ALIAS: Record<string, string> = { 일: 'sun', 월: 'mon', 화: 'tue', 수: 'wed', 목: 'thu', 금: 'fri', 토: 'sat' };

/** 요일을 쉼표로 적은 글('mon', 'mon,thu', '월,목', '월요일')을 읽어요. 일요일부터 순서를 맞추고 겹친 것은 하나로. 틀리면 null */
export function parseDays(v: unknown): string[] | null {
  if (typeof v !== 'string') return null;
  const parts = v.split(/[,，\s]+/).filter(Boolean);
  if (!parts.length) return null;
  const out = new Set<string>();
  for (const raw of parts) {
    const p = raw.toLowerCase().replace(/요일$/, '');
    const key = (DAY_KEYS as readonly string[]).includes(p.slice(0, 3)) && /^[a-z]{3,9}$/.test(p) ? p.slice(0, 3) : DAY_ALIAS[p];
    if (!key) return null;
    out.add(key);
  }
  return DAY_KEYS.filter((d) => out.has(d));
}

/** 오늘이 이 자동 일을 하는 요일인지. 요일을 정하지 않았으면 매일 */
export function onDay(spec: AutomationSpec, now: Date): boolean {
  const days = spec?.days ? parseDays(spec.days) : null;
  return !days || days.includes(DAY_KEYS[now.getDay()]);
}

function daysShown(spec: AutomationSpec): string {
  const days = spec?.days ? parseDays(spec.days) : null;
  if (!days || days.length === 7) return '매일';
  return `매주 ${days.map((d) => DAY_LABEL[d]).join('·')}요일`;
}

/** 사용자가 정할 수 있는 칸만 검사해서 깨끗하게 만들어요. missionIds 가 null 이면 미션이 있는지는 보지 않아요 */
function cleanBody(input: unknown, missionIds: string[] | null): { ok: true; body: Body } | { ok: false; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('자동 일 설정을 읽지 못했어요. 이름, 계기, 행동, 글을 적어 주세요.');
  const o = input as Record<string, unknown>;

  const title = oneLine(o.title);
  if (!title) return fail('자동 일 이름을 적어 주세요.');
  if (title.length > MAX_TITLE) return fail(`자동 일 이름은 ${MAX_TITLE}자까지 쓸 수 있어요. 지금은 ${title.length}자예요.`);

  const trigger = o.trigger as AutoTrigger;
  if (typeof trigger !== 'string' || !AUTO_TRIGGERS.includes(trigger)) {
    return fail(`계기(trigger)는 ${AUTO_TRIGGERS.map((t) => `${t}(${AUTO_TRIGGER_LABEL[t]})`).join(', ')} 가운데 하나여야 해요.`);
  }
  const action = o.action as AutoAction;
  if (typeof action !== 'string' || !AUTO_ACTIONS.includes(action)) {
    return fail(`행동(action)은 ${AUTO_ACTIONS.map((a) => `${a}(${AUTO_ACTION_LABEL[a]})`).join(', ')} 가운데 하나여야 해요.`);
  }

  const text = manyLines(o.text);
  if (!text) return fail('보낼 말이나 알림 글, 할 일 제목(text)을 적어 주세요.');
  if (text.length > MAX_TEXT) return fail(`글(text)은 ${MAX_TEXT}자까지 쓸 수 있어요. 지금은 ${text.length}자예요.`);

  const body: Body = { title, trigger, action, text };

  if (trigger === 'daily') {
    if (given(o.missionId)) return fail('매일 정해진 시각에 하는 일에는 미션(missionId)을 정할 수 없어요. missionId 를 빼 주세요.');
    if (!given(o.time)) return fail("매일 하는 일에는 시각(time)을 '09:00' 처럼 적어 주세요.");
    const times = parseTimes(o.time);
    if (!times) return fail(`시각(time)은 24시간으로 '09:00', '18:30' 처럼 적어 주세요. 하루 여러 번이면 '09:00,13:00,17:00' 처럼 쉼표로 ${MAX_DAILY_TIMES}개까지 적을 수 있어요.`);
    body.time = times.join(',');
    if (given(o.days)) {
      const days = parseDays(o.days);
      if (!days) return fail("요일(days)은 'mon', 'mon,thu' 처럼 sun·mon·tue·wed·thu·fri·sat 가운데서 쉼표로 적어 주세요. 매일이면 days 를 빼 주세요.");
      if (days.length < 7) body.days = days.join(',');
    }
  } else {
    if (given(o.time)) return fail('시각(time)은 매일 하는 일(daily)에만 쓸 수 있어요. time 을 빼 주세요.');
    if (given(o.days)) return fail('요일(days)은 정해진 시각에 하는 일(daily)에만 쓸 수 있어요. days 를 빼 주세요.');
    if (given(o.missionId)) {
      const missionId = oneLine(o.missionId);
      if (!missionId || (missionIds && !missionIds.includes(missionId))) {
        return fail(`'${missionId.slice(0, 40)}' 미션을 찾지 못했어요.${missionIds?.length ? ` 쓸 수 있는 미션 id: ${missionIds.join(', ')}` : ' 등록된 미션이 없어요.'}`);
      }
      body.missionId = missionId;
    }
  }
  return { ok: true, body };
}

/** 앱이 만드는 자동 일 id. 사용자가 쓴 글로는 만들지 않아요 */
export function newAutomationId(): string {
  return `a-${randomUUID().replace(/-/g, '').slice(0, 6)}`;
}

/** 라노가 낸 설정을 검사하고 다듬어요. 모르는 칸은 버리고, id·켜짐·만든 때는 앱이 정해요 */
export function normalizeAutomation(input: unknown, missionIds: string[], now: Date): SpecResult {
  try {
    const r = cleanBody(input, Array.isArray(missionIds) ? missionIds : []);
    if (!r.ok) return r;
    const at = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    return { ok: true, spec: { id: newAutomationId(), ...r.body, on: true, createdAt: at.toISOString() } };
  } catch {
    return fail('자동 일 설정을 읽지 못했어요.');
  }
}

/** 저장해 둔 설정을 다시 읽을 때 써요. 같은 검사를 하되 저장된 id·켜짐·만든 때는 그대로 둬요(미션이 지금 있는지는 보지 않아요) */
export function reviveAutomation(input: unknown): SpecResult {
  try {
    const r = cleanBody(input, null);
    if (!r.ok) return r;
    const o = input as Record<string, unknown>;
    if (typeof o.id !== 'string' || !AUTOMATION_ID.test(o.id)) return fail('자동 일 id 가 맞지 않아요.');
    const t = typeof o.createdAt === 'string' ? Date.parse(o.createdAt) : NaN;
    if (Number.isNaN(t)) return fail('만든 때가 맞지 않아요.');
    return { ok: true, spec: { id: o.id, ...r.body, on: o.on !== false, createdAt: new Date(t).toISOString() } };
  } catch {
    return fail('자동 일 설정을 읽지 못했어요.');
  }
}

/** 켜 둔 자동 일이 이 계기에 맞는지 봐요. 미션을 정해 둔 자동 일은 그 미션의 일에만 맞아요 */
export function matches(spec: AutomationSpec, ev: AutoEvent): boolean {
  if (!spec || !ev || !spec.on) return false;
  if (spec.trigger !== ev.kind) return false;
  if (spec.missionId && ev.missionId !== spec.missionId) return false;
  return true;
}

/** 이 맥의 날짜를 'YYYY-MM-DD' 로 */
export function localDay(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 오늘 이미 지난 시각 가운데 가장 늦은 것. 아직 첫 시각 전이면 null */
export function dueSlot(spec: AutomationSpec, now: Date): string | null {
  if (!spec || spec.trigger !== 'daily') return null;
  if (!onDay(spec, now)) return null; // 정한 요일이 아니면 오늘은 하지 않아요
  const times = parseTimes(spec.time);
  if (!times) return null;
  const cur = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  let slot: string | null = null;
  for (const t of times) if (t <= cur) slot = t;
  return slot;
}

/**
 * 매일 하는 일을 지금 해야 하는지 봐요.
 * 오늘 정해진 시각이 지났고 그 시각 몫을 아직 안 했을 때만 참이에요. 맥을 늦게 깨워도 지나간 시각이 여럿이면 가장 늦은 것 한 번만 하고, 지난날 몫은 하지 않아요.
 * lastFiredSlot 은 마지막으로 한 시각('HH:MM'). 없으면(예전 기록) 그날 첫 시각을 한 것으로 봐요.
 */
export function dailyDue(spec: AutomationSpec, lastFiredDay: string | undefined, now: Date, lastFiredSlot?: string): boolean {
  if (!spec || !spec.on || spec.trigger !== 'daily') return false;
  const slot = dueSlot(spec, now);
  if (!slot) return false;
  if (lastFiredDay !== localDay(now)) return true;
  const done = lastFiredSlot ?? parseTimes(spec.time)?.[0] ?? slot;
  return done < slot;
}

function timesShown(spec: AutomationSpec): string {
  return (parseTimes(spec.time) ?? []).join(', ');
}

/** 어떤 계기로 실행됐는지 한 줄로 */
function contextLine(spec: AutomationSpec, ev: AutoEvent | { kind: 'daily' }): string {
  switch (ev.kind) {
    case 'report': {
      const first = cut(oneLine(ev.firstLine), MAX_CONTEXT);
      return `(계기: '${oneLine(ev.missionName)}' 리더 보고 도착${ev.ok ? '' : '(잘 끝나지 않음)'}${first ? ` — ${first}` : ''})`;
    }
    case 'approval':
      return `(계기: '${oneLine(ev.missionName)}' 승인 카드 — ${cut(oneLine(ev.title), MAX_CONTEXT)})`;
    case 'workDone':
      return `(계기: 업무 끝남 — ${cut(oneLine(ev.title), MAX_CONTEXT)})`;
    default:
      return `(계기: ${daysShown(spec)} ${timesShown(spec)})`.replace(' )', ')');
  }
}

export const TELL_RANO_GUARD = '사용자가 미리 정해 둔 자동 알림이에요. 적힌 일만 하고, 이 알림 때문에 새 과제를 맡기지는 마세요(적힌 말이 맡기라고 할 때만 맡겨요).';

/** 실제로 전할 글: 라노에게는 알림 글, 휴대폰에는 이름과 글, 할 일에는 제목 */
export function actionText(spec: AutomationSpec, ev: AutoEvent | { kind: 'daily' }, _now: Date): string {
  if (spec.action === 'todo') return cut(oneLine(spec.text), MAX_TODO_TITLE);
  const context = contextLine(spec, ev);
  if (spec.action === 'phone') return `${spec.title}\n${spec.text}\n${context}`;
  return `[맞춤 자동: ${spec.title}] ${spec.text}\n${context}\n${TELL_RANO_GUARD}`;
}

/** 오늘 더 해도 되는지 봐요. 라노에게 말하기는 하루 20번, 나머지는 조용한 안전 한도 100번 */
export function allowRun(spec: AutomationSpec, countToday: number): { ok: true } | { ok: false; note: string } {
  const count = Number.isFinite(countToday) ? countToday : 0;
  if (spec.action === 'tellRano') {
    return count >= TELL_RANO_DAILY_MAX ? { ok: false, note: `오늘 한도 ${TELL_RANO_DAILY_MAX}번을 다 써서 건너뛰었어요` } : { ok: true };
  }
  return count >= SAFETY_DAILY_MAX ? { ok: false, note: `오늘 ${SAFETY_DAILY_MAX}번이나 실행돼서 더는 하지 않고 건너뛰었어요` } : { ok: true };
}

/** 계기를 쉬운 말로. missionName 은 미션을 정해 둔 자동 일일 때 그 미션 이름 */
export function describeWhen(spec: AutomationSpec, missionName?: string): string {
  const name = spec.missionId ? oneLine(missionName) || spec.missionId : '';
  switch (spec.trigger) {
    case 'report':
      return name ? `미션 '${name}'의 리더 보고가 도착하면` : '어느 미션이든 리더 보고가 도착하면';
    case 'approval':
      return name ? `미션 '${name}'에 새 승인 카드가 올라오면` : '새 승인 카드가 올라오면';
    case 'workDone':
      return name ? `미션 '${name}'의 업무를 끝내면` : '업무를 끝내면';
    default:
      return `${daysShown(spec)} ${timesShown(spec)} 에`.replace('  ', ' ');
  }
}

/** 행동을 쉬운 말로 */
export function describeDoes(spec: AutomationSpec): string {
  const shown = cut(oneLine(spec.text), MAX_SHOWN);
  switch (spec.action) {
    case 'tellRano':
      return `라노에게 “${shown}”라고 말해요 (하루 ${TELL_RANO_DAILY_MAX}번까지)`;
    case 'phone':
      return `휴대폰으로 “${shown}” 알림을 보내요`;
    default:
      return `할 일 “${shown}”을 만들어요`;
  }
}

/** 화면에 보일 모습. 실행 기록의 날짜가 오늘이 아니면 오늘 횟수는 0이에요 */
export function buildAutoView(spec: AutomationSpec, state: AutoRunState | undefined, today: string, missionName?: string): AutomationView {
  const view: AutomationView = {
    id: spec.id,
    title: spec.title,
    on: spec.on,
    when: describeWhen(spec, missionName),
    does: describeDoes(spec),
    todayCount: state && state.day === today ? Math.max(0, Math.floor(Number(state.count) || 0)) : 0,
  };
  if (state?.lastRunAt) view.lastRunAt = state.lastRunAt;
  if (state?.lastNote) view.lastNote = state.lastNote;
  return view;
}

// ---------- 준비된 자동 일 (0.9.27) ----------
// 사용자가 조직 탭 ‘맞춤’에서 단추로 바로 넣는 것. 라노에게 정해 둔 말을 하는 매일 일이고, 새 과제를 맡기지 않게 적어 뒀어요.
export interface AutoPreset {
  key: string;
  title: string;
  time: string;
  text: string;
  about: string; // 화면에 보일 설명 한 줄
}
export const AUTO_PRESETS: AutoPreset[] = [
  {
    key: 'brief',
    title: '아침 브리핑',
    time: '08:30',
    text: '아침 브리핑을 해 주세요. 답을 기다리는 승인 카드, 어제부터 온 리더 보고와 끝난 업무, 오늘 할 일, 돌고 있는 과제를 보고 오늘 먼저 챙길 것 세 가지를 짧게 정리해 주세요. 새 과제는 맡기지 않아요.',
    about: '매일 아침 라노가 기다리는 카드·어제 보고·오늘 할 일을 묶어 먼저 챙길 것을 알려 줘요.',
  },
  {
    key: 'watch',
    title: '하루 세 번 살피기',
    time: '11:00,14:00,17:00',
    text: "지금 상태를 살펴 주세요. 오래 기다리는 승인 카드, 멈췄거나 잘 끝나지 않은 과제, 붙지 못한 외부 연결, 밀린 할 일 가운데 제가 챙길 것이 있으면 짧게 알려 주세요. 없으면 '챙길 것 없음' 한 줄만 답해요. 새 과제는 맡기지 않아요.",
    about: '하루 세 번 라노가 앱 안을 읽기만 살피고, 챙길 것이 있을 때만 알려 줘요.',
  },
];

/** 준비된 자동 일을 설정으로 만들어요 */
export function presetSpec(key: string, now: Date): SpecResult {
  const p = AUTO_PRESETS.find((x) => x.key === key);
  if (!p) return fail('그 준비된 자동 일을 찾지 못했어요.');
  return normalizeAutomation({ title: p.title, trigger: 'daily', time: p.time, action: 'tellRano', text: p.text }, [], now);
}
