// 회의 기록 보관함 (회의 탭, 0.9.36).
// 회의 하나 = 데이터 폴더 meetings/<id>.json 파일 하나. 받아쓴 글·내 메모·참석자를 담는다.
// 회의 중에 본 자료 그림은 meetings/<id>-shots/<그림 id>.png|jpg 에 따로 둔다.
// 소리 자체는 저장하지 않는다(받아쓰기는 녹음하는 동안 맥 안에서 바로 글로 바뀐다).
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Meeting, MeetingBreak, MeetingItem, MeetingSegment, MeetingShot, MeetingState, MeetingSummary, MeetingTemplate } from '../../shared/types.js';
import { syncItems, type LinkHints, type LinkTargets } from './links.js';

export type { Meeting, MeetingSegment, MeetingState, MeetingSummary };

const ID_RE = /^[0-9a-f-]{36}$/;
const MAX_TEXT = 20000;
const MAX_MINUTES = 60000;
export const MAX_SHOTS = 30; // 회의 하나에 넣는 그림 수
const MAX_SHOT_BYTES = 5 * 1024 * 1024;
const SHOT_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };
const TEMPLATES: MeetingTemplate[] = ['basic', 'regular', 'vendor', 'idea'];
const NO_TARGETS: LinkTargets = { missions: [], works: [], todos: [] };

/** 회의록을 만들 때 함께 보내는 그림 */
export interface ShotImage {
  n: number;
  at: number;
  late?: boolean;
  mime: string;
  data: string; // base64
}

/** 글자로만 적힌 종류를 믿지 않고 파일 앞머리로 본다 */
function looksLike(mime: string, b: Buffer): boolean {
  return mime === 'image/png' ? b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function clip(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

export class MeetingStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string | null {
    return ID_RE.test(id) ? path.join(this.dir, `${id}.json`) : null;
  }

  private write(m: Meeting): void {
    mkdirSync(this.dir, { recursive: true });
    const f = this.file(m.id);
    if (!f) return;
    const tmp = `${f}.tmp`;
    writeFileSync(tmp, JSON.stringify(m, null, 2), 'utf-8');
    renameSync(tmp, f);
  }

  get(id: string): Meeting | null {
    const f = this.file(id);
    if (!f || !existsSync(f)) return null;
    try {
      const m = JSON.parse(readFileSync(f, 'utf-8')) as Meeting;
      if (!m || m.id !== id) return null;
      if (m.minutes && !m.items) m.items = syncItems([], m.minutes.text, null, NO_TARGETS, dateOf(m)); // 이 기능 전에 만든 회의록
      return m;
    } catch {
      return null;
    }
  }

  /** 최근 회의 먼저 */
  list(): MeetingSummary[] {
    if (!existsSync(this.dir)) return [];
    const out: MeetingSummary[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      const m = this.get(name.slice(0, -5));
      if (m) out.push({ id: m.id, title: m.title, state: m.state, createdAt: m.createdAt, endedAt: m.endedAt, lines: m.segments.length, minutes: !!m.minutes });
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  create(input: { title?: unknown; attendees?: unknown }, now = new Date()): Meeting {
    const title = clip(input.title, 120).trim() || defaultTitle(now);
    const m: Meeting = { id: randomUUID(), title, attendees: clip(input.attendees, 500), consent: false, notes: '', state: 'ready', segments: [], createdAt: now.toISOString() };
    this.write(m);
    return m;
  }

  /** 제목·참석자·녹음 알림 표시·메모·회의록 고치기. 회의록은 초안이 있을 때만 고친다 */
  update(id: string, patch: { title?: unknown; attendees?: unknown; consent?: unknown; notes?: unknown; minutes?: unknown; marks?: unknown; split?: unknown; speakerCount?: unknown; speakerNames?: unknown; system?: unknown; readable?: unknown; template?: unknown; prevId?: unknown; startedAt?: unknown }, now = new Date()): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    if (typeof patch.title === 'string') m.title = clip(patch.title, 120).trim() || m.title;
    if (typeof patch.attendees === 'string') m.attendees = clip(patch.attendees, 500);
    if (typeof patch.consent === 'boolean') m.consent = patch.consent;
    if (typeof patch.notes === 'string') m.notes = clip(patch.notes, MAX_TEXT);
    if (typeof patch.minutes === 'string' && m.minutes && patch.minutes !== m.minutes.text) {
      m.minutes = { ...m.minutes, text: clip(patch.minutes, MAX_MINUTES), editedAt: now.toISOString() };
      m.items = syncItems(m.items ?? [], m.minutes.text, null, NO_TARGETS, dateOf(m));
    }
    if (typeof patch.system === 'boolean' && patch.system !== !!m.system) {
      m.system = patch.system;
      m.consent = false; // 온라인 상대까지 알렸는지 다시 확인한다
    }
    if (typeof patch.readable === 'boolean') m.readable = patch.readable;
    if (TEMPLATES.includes(patch.template as MeetingTemplate)) m.template = patch.template as MeetingTemplate;
    if (typeof patch.prevId === 'string') m.prevId = patch.prevId === 'none' || (ID_RE.test(patch.prevId) && patch.prevId !== m.id) ? patch.prevId : undefined;
    if (typeof patch.startedAt === 'string' && m.fromFile && Number.isFinite(Date.parse(patch.startedAt))) m.startedAt = new Date(patch.startedAt).toISOString();
    if (Array.isArray(patch.marks)) m.marks = [...new Set(patch.marks.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0).map(round))].sort((a, b) => a - b).slice(0, 300);
    if (typeof patch.split === 'boolean') m.split = patch.split;
    if (typeof patch.speakerCount === 'number') m.speakerCount = Number.isInteger(patch.speakerCount) && patch.speakerCount >= 2 && patch.speakerCount <= 12 ? patch.speakerCount : undefined;
    if (patch.speakerNames && typeof patch.speakerNames === 'object') {
      m.speakerNames = Object.fromEntries(Object.entries(patch.speakerNames).filter(([k, v]) => /^\d{1,3}$/.test(k) && typeof v === 'string' && v.trim()).slice(0, 50).map(([k, v]) => [k, String(v).trim().slice(0, 40)]));
    }
    this.write(m);
    return m;
  }

  /** 새로 만든 회의록 초안을 넣는다(앞 초안은 바뀐다). lines 는 초안을 만들 때 쓴 문장 수 */
  setMinutes(id: string, text: string, lines: number, now = new Date(), hints: LinkHints = { todo: [], decision: [] }, targets: LinkTargets = NO_TARGETS, shots: number[] = []): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    const { prev: _older, ...prev } = m.minutes ?? { text: '', createdAt: '', lines: 0 };
    m.minutes = { text: clip(text, MAX_MINUTES), createdAt: now.toISOString(), lines, ...(shots.length ? { shots } : {}), ...(prev.text ? { prev } : {}) };
    m.items = syncItems(m.items ?? [], m.minutes.text, hints, targets, dateOf(m));
    this.write(m);
    return m;
  }

  /** 바로 앞 회의록으로 되돌린다. 다시 누르면 새 회의록으로 돌아온다 */
  undoMinutes(id: string): Meeting | null {
    const m = this.get(id);
    if (!m?.minutes?.prev) return m;
    const { prev, ...now } = m.minutes;
    m.minutes = { ...prev, prev: now };
    m.items = syncItems(m.items ?? [], m.minutes.text, null, NO_TARGETS, dateOf(m));
    this.write(m);
    return m;
  }

  /** 받아쓴 한 줄의 글·말한 사람을 고친다. before 가 지금 글과 다르면(그 사이 바뀜) 그대로 둔다 */
  editLine(id: string, index: number, before: string, patch: { text?: unknown; speaker?: unknown }): Meeting | null {
    const m = this.get(id);
    const s = m?.segments[index];
    if (!m || !s || s.text !== before) return m;
    const text = typeof patch.text === 'string' ? patch.text.replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
    if (text && text !== s.text) {
      s.text = text;
      s.edited = true;
    }
    if (patch.speaker === null) delete s.speaker;
    else if (typeof patch.speaker === 'number' && Number.isInteger(patch.speaker) && patch.speaker >= 1 && patch.speaker <= 999) s.speaker = patch.speaker;
    else if (typeof patch.speaker === 'string') {
      const name = patch.speaker.replace(/\s+/g, ' ').trim().slice(0, 40);
      const known = Object.entries(m.speakerNames ?? {}).find(([, v]) => v === name)?.[0];
      const used = [...m.segments.map((x) => x.speaker ?? 0), ...Object.keys(m.speakerNames ?? {}).map(Number)];
      s.speaker = known ? Number(known) : Math.max(0, ...used) + 1;
      if (name && !known) m.speakerNames = { ...m.speakerNames, [String(s.speaker)]: name };
    }
    this.write(m);
    return m;
  }

  /** 이 회의의 받아쓴 글과 회의록에서 같은 말을 모두 바꾼다 */
  replaceText(id: string, from: string, to: string, now = new Date()): { count: number; meeting: Meeting | null } {
    const m = this.get(id);
    const a = from.trim().slice(0, 100);
    const b = to.trim().slice(0, 100);
    if (!m || !a || !b || a === b) return { count: 0, meeting: m };
    let count = 0;
    const swap = (t: string) => {
      const parts = t.split(a);
      count += parts.length - 1;
      return parts.join(b);
    };
    for (const s of m.segments) {
      const next = swap(s.text);
      if (next !== s.text) Object.assign(s, { text: next, edited: true });
    }
    if (m.minutes) {
      const next = swap(m.minutes.text);
      if (next !== m.minutes.text) {
        m.minutes = { ...m.minutes, text: clip(next, MAX_MINUTES), editedAt: now.toISOString() };
        m.items = syncItems(m.items ?? [], m.minutes.text, null, NO_TARGETS, dateOf(m));
      }
    }
    if (count) this.write(m);
    return { count, meeting: m };
  }

  /** 받아쓰기가 끊긴 곳을 남긴다 */
  addBreak(id: string, b: MeetingBreak): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    m.breaks = [...(m.breaks ?? []), { ...b, at: round(b.at) }].slice(-50);
    this.write(m);
    return m;
  }

  /** 녹음 파일로 만든 회의: 파일 이름과 그 파일의 날짜 */
  setFile(id: string, name: string, at: Date): void {
    const m = this.get(id);
    if (!m) return;
    m.fromFile = name.slice(0, 200);
    if (!m.segments.length) m.startedAt = at.toISOString();
    this.write(m);
  }

  /** 회의를 지운다(받아쓴 글·메모·회의록·그림) */
  remove(id: string): boolean {
    const f = this.file(id);
    if (!f || !existsSync(f)) return false;
    rmSync(path.join(this.dir, `${id}-shots`), { recursive: true, force: true });
    rmSync(f, { force: true });
    return true;
  }

  /** 회의에서 나온 일 한 줄을 바꾼다(갈 곳 고르기, 옮긴 표시) */
  setItem(id: string, itemId: string, change: (item: MeetingItem) => MeetingItem): Meeting | null {
    const m = this.get(id);
    if (!m?.items) return m;
    m.items = m.items.map((x) => (x.id === itemId ? change(x) : x));
    this.write(m);
    return m;
  }

  private shotFile(id: string, shot: MeetingShot): string | null {
    const ext = SHOT_EXT[shot.mime];
    return ID_RE.test(id) && ID_RE.test(shot.id) && ext ? path.join(this.dir, `${id}-shots`, `${shot.id}.${ext}`) : null;
  }

  /** 회의 중에 본 자료 그림을 넣는다. late 는 녹음 중이 아닐 때 넣은 것(받아쓴 글 맨 뒤에 둔다) */
  addShot(id: string, input: { mime?: unknown; data?: unknown; at?: unknown }, late = false): { ok: true; meeting: Meeting } | { ok: false; message: string } {
    const m = this.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    if ((m.shots?.length ?? 0) >= MAX_SHOTS) return { ok: false, message: `그림은 회의 하나에 ${MAX_SHOTS}장까지 넣을 수 있어요.` };
    const mime = String(input.mime ?? '');
    const buf = Buffer.from(typeof input.data === 'string' ? input.data : '', 'base64');
    if (!SHOT_EXT[mime] || !looksLike(mime, buf)) return { ok: false, message: '그림으로 읽지 못했어요.' };
    if (buf.length > MAX_SHOT_BYTES) return { ok: false, message: '그림이 너무 커요. 필요한 곳만 캡처해 주세요.' };
    const at = late ? lastEnd(m) : typeof input.at === 'number' && Number.isFinite(input.at) ? Math.max(0, round(input.at)) : lastEnd(m);
    const n = (m.shotSeq ?? 0) + 1;
    const shot: MeetingShot = { id: randomUUID(), n, at, mime, ...(late ? { late: true } : {}) };
    const f = this.shotFile(id, shot);
    if (!f) return { ok: false, message: '그림을 저장하지 못했어요.' };
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, buf);
    m.shotSeq = n;
    m.shots = [...(m.shots ?? []), shot].sort((a, b) => a.at - b.at || a.n - b.n);
    this.write(m);
    return { ok: true, meeting: m };
  }

  /** 회의록에 쓸지 고르기 · 지우기(그림 파일도 지운다) */
  setShot(id: string, shotId: string, change: unknown): Meeting | null {
    const m = this.get(id);
    const shot = m?.shots?.find((x) => x.id === shotId);
    if (!m || !shot) return m;
    if (change === 'remove') {
      const f = this.shotFile(id, shot);
      if (f) rmSync(f, { force: true });
      m.shots = m.shots!.filter((x) => x !== shot);
    } else if (change === 'skip') shot.skip = true;
    else if (change === 'use') delete shot.skip;
    this.write(m);
    return m;
  }

  private readShot(id: string, shot: MeetingShot): string | null {
    const f = this.shotFile(id, shot);
    try {
      return f ? readFileSync(f).toString('base64') : null;
    } catch {
      return null;
    }
  }

  shotUrl(id: string, shotId: string): string | null {
    const shot = this.get(id)?.shots?.find((x) => x.id === shotId);
    const data = shot ? this.readShot(id, shot) : null;
    return shot && data ? `data:${shot.mime};base64,${data}` : null;
  }

  /** 회의록을 만들 때 함께 보낼 그림(「회의록에 쓰기」를 끈 것은 뺀다) */
  shotImages(m: Meeting): ShotImage[] {
    return (m.shots ?? []).filter((x) => !x.skip).flatMap((x) => {
      const data = this.readShot(m.id, x);
      return data ? [{ n: x.n, at: x.at, mime: x.mime, data, ...(x.late ? { late: true } : {}) }] : [];
    });
  }

  /** 말한 사람을 (다시) 나눈 문장으로 바꾼다. lo~hi 초 사이의 문장이 그 녹음의 것이다 */
  replaceRange(id: string, lo: number, hi: number, next: MeetingSegment[], names?: Record<string, string>): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    const from = m.segments.findIndex((s) => inRange(s, lo, hi));
    if (from >= 0) this.splice(m, from, m.segments.filter((s) => inRange(s, lo, hi)).length, next);
    if (names) m.speakerNames = names;
    this.write(m);
    return m;
  }

  private splice(m: Meeting, from: number, count: number, next: MeetingSegment[]): void {
    m.segments.splice(from, count, ...next.map((s) => ({ ...s, start: round(s.start), end: round(s.end) })));
  }

  /** 말한 사람을 나눈 문장으로 바꾼다. from 번째부터 count 개가 그 녹음의 문장이다 */
  replaceSegments(id: string, from: number, count: number, next: MeetingSegment[]): Meeting | null {
    const m = this.get(id);
    if (!m || m.segments.length < from + count) return m;
    this.splice(m, from, count, next);
    this.write(m);
    return m;
  }

  /** 제목·참석자·메모·회의록·받아쓴 글에서 찾는다. 최근 회의 먼저, 찾은 곳 둘레 글과 받아쓴 글의 그 줄을 함께 */
  search(query: string): { id: string; snippet: string; line?: number }[] {
    const q = query.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100);
    if (!q) return [];
    const out: { id: string; snippet: string; line?: number }[] = [];
    for (const s of this.list()) {
      const m = this.get(s.id);
      if (!m) continue;
      const names = Object.values(m.speakerNames ?? {}).join(', ');
      for (const part of [m.title, m.attendees, names, m.minutes?.text ?? '', m.notes, m.segments.map((x) => x.text).join(' ')]) {
        const text = part.replace(/\s+/g, ' ');
        const at = text.toLowerCase().indexOf(q);
        if (at < 0) continue;
        const line = m.segments.findIndex((x) => x.text.replace(/\s+/g, ' ').toLowerCase().includes(q));
        out.push({ id: m.id, snippet: `${at > 20 ? '…' : ''}${text.slice(Math.max(0, at - 20), at + q.length + 40).trim()}`, ...(line >= 0 ? { line } : {}) });
        break;
      }
    }
    return out;
  }

  setState(id: string, state: MeetingState, now = new Date()): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    m.state = state;
    if (state === 'recording') {
      if (!m.startedAt) m.startedAt = now.toISOString();
      const last = m.breaks?.at(-1);
      if (m.interrupted && last?.why === 'app' && !last.to) last.to = now.toISOString();
      delete m.interrupted; // 이어서 녹음하면 끊긴 기록(breaks)만 남긴다
    }
    if (state === 'ended') m.endedAt = now.toISOString();
    this.write(m);
    return m;
  }

  /** 확정된 문장 하나를 더한다. 바로 앞과 같은 문장(같은 시작·같은 글)은 두 번 넣지 않는다. 이어서 녹음하면 offset 만큼 뒤로 민다. */
  addSegment(id: string, seg: MeetingSegment, offset = 0): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    const text = seg.text.trim();
    if (!text) return m;
    const s = { start: round(seg.start + offset), end: round(seg.end + offset), text: text.slice(0, 4000) };
    const last = m.segments[m.segments.length - 1];
    if (last && last.start === s.start && last.text === s.text) return m;
    m.segments.push(s);
    this.write(m);
    return m;
  }

  /** 앱을 켤 때: 녹음 중이던 회의는 끊긴 것으로 끝낸다 */
  closeInterrupted(now = new Date()): number {
    let n = 0;
    for (const s of this.list()) {
      if (s.state !== 'recording') continue;
      const m = this.get(s.id);
      if (!m) continue;
      let when = now;
      try {
        when = statSync(path.join(this.dir, `${m.id}.json`)).mtime; // 마지막으로 저장한 때 = 끊긴 때에 가장 가까운 때
      } catch {
        // 모르면 지금
      }
      m.state = 'ended';
      m.endedAt = when.toISOString();
      m.interrupted = true;
      m.breaks = [...(m.breaks ?? []), { at: lastEnd(m), from: when.toISOString(), why: 'app' as const }].slice(-50);
      this.write(m);
      n++;
    }
    return n;
  }
}

function inRange(s: MeetingSegment, lo: number, hi: number): boolean {
  return s.start >= lo - 0.06 && s.end <= hi + 0.06;
}

/** 회의한 날("금요일" 같은 기한의 기준) */
export function dateOf(m: Pick<Meeting, 'startedAt' | 'createdAt'>): Date {
  return new Date(m.startedAt ?? m.createdAt);
}

function round(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

function defaultTitle(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())} 회의`;
}

/** 받아쓴 글 끝 시각(초) — 이어서 녹음할 때 시각을 이어 붙이는 데 쓴다 */
export function lastEnd(m: Meeting): number {
  return m.segments.reduce((a, s) => Math.max(a, s.end), 0);
}
