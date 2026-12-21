// 꼭 알릴 파일 (0.9.34, 2026-12-21 사용자 결정): 미션 설정 watchPaths 에 적은 파일·폴더가 바뀐 채로 커밋·push·배포 카드를 올리면
// 카드 맨 위에 "주의: …이(가) 바뀌어요"를 따로 적는다. 라노 OS 로 라노 OS 를 고칠 때, 승인 규칙을 정하는 코드가 바뀌는 것을 사용자가 놓치지 않게 하려는 것.
// 알리기만 한다. 묻던 일을 풀거나 막지 않는다.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { MissionConfig } from '../../shared/types.js';

const MAX_PATHS = 30;
const MAX_SHOWN = 6;

/** 설정 값 다듬기: 작업 폴더 기준 상대 경로만(.. · 절대 경로 · 빈 값은 버림) */
export function cleanWatchPaths(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const p = x.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!p || p.startsWith('/') || p.startsWith('~') || p.split('/').includes('..') || p.length > 200) continue;
    if (!out.includes(p)) out.push(p);
    if (out.length >= MAX_PATHS) break;
  }
  return out;
}

/** 바뀐 파일(작업 폴더 기준 상대 경로) 가운데 꼭 알릴 것만. 폴더를 적었으면 그 아래 모두 */
export function matchWatched(files: readonly string[], watchPaths: readonly string[]): string[] {
  const hit = new Set<string>();
  for (const f of files) {
    const rel = f.replace(/\\/g, '/').replace(/^\.\//, '');
    if (watchPaths.some((w) => rel === w || rel.startsWith(`${w}/`))) hit.add(rel);
  }
  return [...hit].sort();
}

function git(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf-8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
}

/** 작업 폴더에서 아직 커밋하지 않은 변경 + 아직 올리지 않은 커밋에 든 파일 */
export function pendingFiles(target: string): string[] {
  const files = new Set<string>();
  // -z: 이름을 따옴표로 감싸지 않는다. 이름 바꾸기(R)는 새 이름 뒤에 옛 이름이 한 칸 더 온다
  const parts = git(target, ['status', '--porcelain', '-z', '--untracked-files=all']).split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    files.add(p.slice(3));
    if (p[0] === 'R' || p[0] === 'C') {
      const old = parts[++i];
      if (old) files.add(old);
    }
  }
  for (const f of git(target, ['diff', '--name-only', '-z', '@{upstream}...HEAD']).split('\0')) if (f) files.add(f);
  return [...files];
}

/** 카드에 덧붙일 주의 글. 알릴 것이 없으면 '' */
export function watchNote(mission: Pick<MissionConfig, 'watchPaths' | 'watchLabel' | 'targets'>, read: (target: string) => string[] = pendingFiles): string {
  const watch = mission.watchPaths ?? [];
  if (!watch.length) return '';
  const hits: string[] = [];
  for (const t of mission.targets) {
    try {
      for (const f of matchWatched(read(path.resolve(t)), watch)) if (!hits.includes(f)) hits.push(f);
    } catch {
      // 못 읽으면 알릴 것이 없는 것으로 둔다(카드는 그대로 올라간다)
    }
  }
  if (!hits.length) return '';
  const label = (mission.watchLabel ?? '').trim() || '꼭 알리기로 한 파일';
  const shown = hits.slice(0, MAX_SHOWN).join(', ');
  return `주의: ${label}이(가) 바뀌어요: ${shown}${hits.length > MAX_SHOWN ? ` 외 ${hits.length - MAX_SHOWN}개` : ''}. 무엇이 달라지는지 "왜" 칸이나 보고에서 확인하고 승인해 주세요.`;
}
