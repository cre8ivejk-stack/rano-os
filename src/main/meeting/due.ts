// 기한 (회의 탭·해야할 일): "금요일" 같은 말을 회의 날짜 기준의 날로 바꾸고, 다가온 기한을 고른다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { TodoItem } from '../../shared/types.js';

export const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const WEEK = '월화수목금토일';

export function dayText(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "금요일", "다음 주 화요일", "12월 30일", "3일 뒤", "월말" → 날. 모르겠으면 undefined(짐작하지 않는다) */
export function dueDateOf(said: string | undefined, base: Date): string | undefined {
  const t = (said ?? '').replace(/\s+/g, ' ').trim();
  if (!t || Number.isNaN(base.getTime())) return undefined;
  const y = base.getFullYear();
  const mo = base.getMonth();
  const today = base.getDate();
  const plus = (n: number) => dayText(new Date(y, mo, today + n));
  const make = (yy: number, mm: number, dd: number) => {
    const d = new Date(yy, mm - 1, dd);
    return d.getMonth() === mm - 1 && d.getDate() === dd ? d : undefined;
  };
  let m = /(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/.exec(t);
  if (m) {
    const d = make(Number(m[1]), Number(m[2]), Number(m[3]));
    return d && dayText(d);
  }
  m = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(t) ?? /(?<!\d)(\d{1,2})\/(\d{1,2})(?!\d)/.exec(t);
  if (m) {
    let d = make(y, Number(m[1]), Number(m[2]));
    if (d && d.getTime() < base.getTime() - 60 * 86_400_000) d = make(y + 1, Number(m[1]), Number(m[2])); // 12월 회의의 "1월 5일"은 내년
    return d && dayText(d);
  }
  m = /(\d{1,2})\s*월\s*말/.exec(t);
  if (m) return dayText(new Date(Number(m[1]) - 1 < mo ? y + 1 : y, Number(m[1]), 0));
  if (/다음\s*달\s*말/.test(t)) return dayText(new Date(y, mo + 2, 0));
  if (/월말|이번\s*달\s*말|이달\s*말/.test(t)) return dayText(new Date(y, mo + 1, 0));
  if (/오늘/.test(t)) return plus(0);
  if (/내일\s*모레|모레/.test(t)) return plus(2);
  if (/내일/.test(t)) return plus(1);
  m = /(\d{1,3})\s*일\s*(?:뒤|후|안|이내|내)/.exec(t);
  if (m) return plus(Number(m[1]));
  m = /(\d{1,2})\s*주\s*(?:일\s*)?(?:뒤|후|안|이내|내)/.exec(t);
  if (m) return plus(Number(m[1]) * 7);
  const now = (base.getDay() + 6) % 7; // 월요일 0
  const day = /([월화수목금토일])요일/.exec(t)?.[1];
  const week = /다다음\s*주/.test(t) ? 2 : /다음\s*주|차주/.test(t) ? 1 : /이번\s*주|금주/.test(t) ? 0 : undefined;
  if (week !== undefined) {
    const want = day ? WEEK.indexOf(day) : 4; // 요일 없이 "이번 주 안에"면 금요일
    const n = want - now + week * 7;
    return n < 0 ? (day ? undefined : plus(6 - now)) : plus(n);
  }
  if (day) return plus((WEEK.indexOf(day) - now + 7) % 7 || 7);
  m = /(?<!\d)(\d{1,2})\s*일(?!\s*(?:간|정도|동안|차))/.exec(t);
  if (m) {
    const n = Number(m[1]);
    const d = n >= today ? make(y, mo + 1, n) : make(mo === 11 ? y + 1 : y, ((mo + 1) % 12) + 1, n);
    return d && dayText(d);
  }
  return undefined;
}

export type DueWhen = 'before' | 'day' | 'late';

/** 지금 알릴 기한: 하루 전·그날·지난 뒤에 한 번씩, 아침 9시부터. seen 은 이미 알린 것 */
export function dueNow(items: readonly TodoItem[], seen: ReadonlySet<string>, now = new Date()): { key: string; when: DueWhen; item: TodoItem }[] {
  if (now.getHours() < 9) return [];
  const today = dayText(now);
  const tomorrow = dayText(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  return items.flatMap((item) => {
    if (item.status === 'done' || !item.due) return [];
    const when: DueWhen | null = item.due < today ? 'late' : item.due === today ? 'day' : item.due === tomorrow ? 'before' : null;
    const key = `${item.id}:${item.due}:${when}`;
    return when && !seen.has(key) ? [{ key, when, item }] : [];
  });
}

const WHEN: Record<DueWhen, string> = { before: '내일까지', day: '오늘까지', late: '기한 지남' };

export function dueNotice(list: { when: DueWhen; item: TodoItem }[]): { title: string; body: string } {
  const lines = list.slice(0, 3).map((x) => `${WHEN[x.when]}: ${x.item.title}`);
  return { title: `기한을 챙길 할 일 ${list.length}건`, body: lines.join('\n') + (list.length > 3 ? `\n외 ${list.length - 3}건` : '') };
}

/** 기한 알림: 10분마다 본다. 같은 알림은 앱을 다시 켜도 한 번만 */
export class DueAlerts {
  private timer: NodeJS.Timeout | null = null;
  constructor(private readonly file: string, private readonly items: () => TodoItem[], private readonly notify: (title: string, body: string) => void) {}

  check(now = new Date()): number {
    let seen: string[] = [];
    try {
      if (existsSync(this.file)) seen = JSON.parse(readFileSync(this.file, 'utf-8')).seen ?? [];
    } catch {
      seen = [];
    }
    const list = dueNow(this.items(), new Set(seen), now);
    if (!list.length) return 0;
    try {
      writeFileSync(this.file, JSON.stringify({ seen: [...seen, ...list.map((x) => x.key)].slice(-1000) }), 'utf-8');
    } catch {
      return 0; // 알린 기록을 못 남기면 10분마다 되풀이되니 알리지 않는다
    }
    const n = dueNotice(list);
    this.notify(n.title, n.body);
    return list.length;
  }

  start(): void {
    this.check();
    this.timer = setInterval(() => this.check(), 10 * 60_000);
    this.timer.unref?.();
  }
}
