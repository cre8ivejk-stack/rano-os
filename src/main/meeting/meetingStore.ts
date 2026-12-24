// 회의 기록 보관함 (회의 탭, 0.9.36).
// 회의 하나 = 데이터 폴더 meetings/<id>.json 파일 하나. 받아쓴 글·내 메모·참석자를 담는다.
// 소리 자체는 저장하지 않는다(받아쓰기는 녹음하는 동안 맥 안에서 바로 글로 바뀐다).
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Meeting, MeetingItem, MeetingSegment, MeetingState, MeetingSummary } from '../../shared/types.js';
import { syncItems, type LinkHints, type LinkTargets } from './links.js';

export type { Meeting, MeetingSegment, MeetingState, MeetingSummary };

const ID_RE = /^[0-9a-f-]{36}$/;
const MAX_TEXT = 20000;
const MAX_MINUTES = 60000;
const NO_TARGETS: LinkTargets = { missions: [], works: [], todos: [] };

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
      if (m.minutes && !m.items) m.items = syncItems([], m.minutes.text, null, NO_TARGETS); // 이 기능 전에 만든 회의록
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
  update(id: string, patch: { title?: unknown; attendees?: unknown; consent?: unknown; notes?: unknown; minutes?: unknown; marks?: unknown; split?: unknown; speakerCount?: unknown; speakerNames?: unknown }, now = new Date()): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    if (typeof patch.title === 'string') m.title = clip(patch.title, 120).trim() || m.title;
    if (typeof patch.attendees === 'string') m.attendees = clip(patch.attendees, 500);
    if (typeof patch.consent === 'boolean') m.consent = patch.consent;
    if (typeof patch.notes === 'string') m.notes = clip(patch.notes, MAX_TEXT);
    if (typeof patch.minutes === 'string' && m.minutes && patch.minutes !== m.minutes.text) {
      m.minutes = { ...m.minutes, text: clip(patch.minutes, MAX_MINUTES), editedAt: now.toISOString() };
      m.items = syncItems(m.items ?? [], m.minutes.text, null, NO_TARGETS);
    }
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
  setMinutes(id: string, text: string, lines: number, now = new Date(), hints: LinkHints = { todo: [], decision: [] }, targets: LinkTargets = NO_TARGETS): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    m.minutes = { text: clip(text, MAX_MINUTES), createdAt: now.toISOString(), lines };
    m.items = syncItems(m.items ?? [], m.minutes.text, hints, targets);
    this.write(m);
    return m;
  }

  /** 회의에서 나온 일 한 줄을 바꾼다(갈 곳 고르기, 옮긴 표시) */
  setItem(id: string, itemId: string, change: (item: MeetingItem) => MeetingItem): Meeting | null {
    const m = this.get(id);
    if (!m?.items) return m;
    m.items = m.items.map((x) => (x.id === itemId ? change(x) : x));
    this.write(m);
    return m;
  }

  /** 말한 사람을 나눈 문장으로 바꾼다. from 번째부터 count 개가 그 녹음의 문장이다 */
  replaceSegments(id: string, from: number, count: number, next: MeetingSegment[]): Meeting | null {
    const m = this.get(id);
    if (!m || m.segments.length < from + count) return m;
    m.segments.splice(from, count, ...next.map((s) => ({ ...s, start: round(s.start), end: round(s.end) })));
    this.write(m);
    return m;
  }

  /** 제목·참석자·메모·회의록·받아쓴 글에서 찾는다. 최근 회의 먼저, 찾은 곳 둘레 글을 함께 */
  search(query: string): { id: string; snippet: string }[] {
    const q = query.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100);
    if (!q) return [];
    const out: { id: string; snippet: string }[] = [];
    for (const s of this.list()) {
      const m = this.get(s.id);
      if (!m) continue;
      const names = Object.values(m.speakerNames ?? {}).join(', ');
      for (const part of [m.title, m.attendees, names, m.minutes?.text ?? '', m.notes, m.segments.map((x) => x.text).join(' ')]) {
        const text = part.replace(/\s+/g, ' ');
        const at = text.toLowerCase().indexOf(q);
        if (at < 0) continue;
        out.push({ id: m.id, snippet: `${at > 20 ? '…' : ''}${text.slice(Math.max(0, at - 20), at + q.length + 40).trim()}` });
        break;
      }
    }
    return out;
  }

  setState(id: string, state: MeetingState, now = new Date()): Meeting | null {
    const m = this.get(id);
    if (!m) return null;
    m.state = state;
    if (state === 'recording' && !m.startedAt) m.startedAt = now.toISOString();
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
      m.state = 'ended';
      m.endedAt = now.toISOString();
      m.interrupted = true;
      this.write(m);
      n++;
    }
    return n;
  }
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
