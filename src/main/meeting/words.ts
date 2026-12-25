// 이름·전문 용어 목록 (회의 탭): 받아쓰기가 잘못 들은 말을 찾아 "바꿀까요?"라고 제안한다. 바꾸는 것은 사용자가 누를 때만.
// 맥 받아쓰기에 낱말을 미리 넣는 방법은 한국어에서 효과가 없어(12/25 시험) 받아쓴 뒤에 바로잡는다.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MeetingWord } from '../../shared/types.js';

const MAX_WORDS = 300;
const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

export function cleanWords(list: unknown): MeetingWord[] {
  const out = new Map<string, MeetingWord>();
  for (const x of Array.isArray(list) ? list : []) {
    const word = clean(x?.word);
    if (!word) continue;
    const hears = (Array.isArray(x.hears) ? x.hears : []).map(clean).filter((h: string) => h.length >= 2 && h !== word);
    out.set(word, { word, hears: [...new Set([...(out.get(word)?.hears ?? []), ...hears])].slice(0, 10) });
    if (out.size >= MAX_WORDS) break;
  }
  return [...out.values()];
}

export class WordStore {
  constructor(private readonly file: string) {}

  list(): MeetingWord[] {
    try {
      return existsSync(this.file) ? cleanWords(JSON.parse(readFileSync(this.file, 'utf-8'))?.words) : [];
    } catch {
      return [];
    }
  }

  save(list: unknown): MeetingWord[] {
    const words = cleanWords(list);
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ words }, null, 2), 'utf-8');
    renameSync(`${this.file}.tmp`, this.file);
    return words;
  }

  /** 바꾼 말을 다음 회의에서도 알아보게 넣는다 */
  learn(from: string, to: string): void {
    this.save([...this.list(), { word: to, hears: [from] }]);
  }
}

/** 한글은 자모로, 그 밖은 글자 그대로 나눈다(소리가 얼마나 비슷한지 재는 데 쓴다) */
function sounds(s: string): string[] {
  const out: string[] = [];
  for (const ch of s.toLowerCase()) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) out.push(ch);
    else {
      out.push(`c${Math.floor(c / 588)}`, `v${Math.floor((c % 588) / 28)}`);
      if (c % 28) out.push(`t${c % 28}`);
    }
  }
  return out;
}

function distance(a: string[], b: string[]): number {
  let row = b.map((_x, j) => j + 1);
  row.unshift(0);
  a.forEach((x, i) => {
    const next = [i + 1];
    b.forEach((y, j) => next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + (x === y ? 0 : 1))));
    row = next;
  });
  return row[b.length];
}

const TAIL = /^(?:에서|에게|으로|이랑|까지|부터|하고|이나|라고|이라|은|는|이|가|을|를|의|와|과|도|만|에|로|랑|나|님|씨)?(?:은|는|도|만)?$/;

/** 받아쓴 글에서 용어와 소리가 비슷하지만 다르게 적힌 말. 많이 나온 것부터 */
export function suggestWords(texts: string[], words: MeetingWord[], max = 12): { from: string; to: string; count: number }[] {
  const all = texts.join('\n');
  const found = new Map<string, { from: string; to: string; score: number }>();
  const known = words.map((w) => w.word.replace(/\s/g, ''));
  for (const w of words) for (const h of w.hears) if (all.includes(h) && !w.word.includes(h)) found.set(h, { from: h, to: w.word, score: 0 });
  const targets = words.map((w) => ({ word: w.word, bare: w.word.replace(/\s/g, '') })).filter((w) => w.bare.length >= 2);
  const tokens = new Set(all.split(/[\s.,?!:;"'“”‘’()[\]·…]+/).filter((t) => t.length >= 2 && t.length <= 20));
  for (const t of tokens) {
    if (known.some((k) => t.includes(k)) || [...found.keys()].some((h) => t.includes(h))) continue;
    let best: { from: string; to: string; score: number } | null = null;
    for (const w of targets) {
      const n = w.bare.length;
      const goal = sounds(w.bare);
      for (const size of n === 2 ? [2] : [n - 1, n, n + 1]) {
        if (size < 2 || size > t.length || !TAIL.test(t.slice(size))) continue;
        const from = t.slice(0, size);
        const d = distance(sounds(from), goal);
        const score = d / goal.length;
        if (d < 1 || d > Math.max(1, Math.floor(goal.length * 0.25))) continue;
        if (!best || score < best.score) best = { from, to: w.word, score };
      }
    }
    if (best && !found.has(best.from)) found.set(best.from, best);
  }
  return [...found.values()]
    .map((x) => ({ from: x.from, to: x.to, count: all.split(x.from).length - 1 }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, max);
}
