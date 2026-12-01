// 오래된 임시 파일 정리 (0.9.22): 미션 임시 폴더(runs/tmp/<미션>)는 앱이 자동으로 지우지 않아 계속 쌓인다.
// 설정 화면에서 사용자가 누를 때만, 정한 날수보다 오래된 파일을 휴지통으로 옮긴다(되살릴 수 있게 지우지 않고 옮긴다).
// 여기서는 대상 파일만 고른다. 옮기는 일은 main.ts 가 한다(electron 없이 시험할 수 있게).
import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

export interface TmpScan {
  totalBytes: number; // 임시 폴더 전체 크기
  totalFiles: number;
  oldBytes: number; // 그중 days 일보다 오래된 파일
  oldFiles: string[]; // 절대 경로
  days: number;
}

/**
 * runs/tmp 아래 미션 폴더들을 훑어 오래된 파일을 고른다.
 * - 보통 파일만 센다. 바로가기(링크)는 따라가지 않고 건드리지 않는다.
 * - skipMissions: 지금 과제가 돌고 있는 미션은 오래된 파일도 고르지 않는다(쓰는 중일 수 있음).
 */
export function scanTmp(runsDir: string, days = 14, skipMissions: string[] = [], now = Date.now()): TmpScan {
  const root = path.join(runsDir, 'tmp');
  const out: TmpScan = { totalBytes: 0, totalFiles: 0, oldBytes: 0, oldFiles: [], days };
  const cutoff = now - days * 86_400_000;
  const walk = (dir: string, pick: boolean, depth: number) => {
    if (depth > 8) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const full = path.join(dir, n);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full, pick, depth + 1);
      else if (st.isFile()) {
        out.totalBytes += st.size;
        out.totalFiles++;
        if (pick && st.mtimeMs < cutoff) {
          out.oldBytes += st.size;
          out.oldFiles.push(full);
        }
      }
    }
  };
  let missions: string[] = [];
  try {
    missions = readdirSync(root);
  } catch {
    return out;
  }
  for (const m of missions) {
    const dir = path.join(root, m);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    walk(dir, !skipMissions.includes(m), 0);
  }
  return out;
}

export function mb(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)}MB` : `${Math.max(bytes ? 1 : 0, Math.round(bytes / 1024))}KB`;
}
