// GitHub 저장소 묶음(tar.gz)에서 스킬 폴더 하나만 꺼낸다.
// GitHub 목록 조회(api.github.com)는 로그인 없이 한 시간에 60번까지만 받아 주어서,
// 그 한도에 걸렸을 때 한도가 없는 묶음 내려받기로 같은 폴더를 받는다.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

export interface TarLimits {
  maxFiles: number;
  maxTotal: number;
}

const MAX_UNPACKED = 300 * 1024 * 1024;

function str(buf: Buffer, start: number, len: number): string {
  const s = buf.subarray(start, start + len);
  const end = s.indexOf(0);
  return s.subarray(0, end < 0 ? len : end).toString('utf-8');
}

/** pax 확장 머리말("길이 키=값\n" 반복)에서 path 를 읽는다 */
function paxPath(data: Buffer): string | undefined {
  let i = 0;
  let found: string | undefined;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    if (sp < 0) break;
    const len = Number(data.subarray(i, sp).toString('ascii'));
    if (!Number.isInteger(len) || len <= 0) break;
    const rec = data.subarray(sp + 1, i + len - 1).toString('utf-8');
    const eq = rec.indexOf('=');
    if (eq > 0 && rec.slice(0, eq) === 'path') found = rec.slice(eq + 1);
    i += len;
  }
  return found;
}

/**
 * 묶음 안의 `<맨 위 폴더>/<sub>/…` 파일을 dst 아래에 푼다. 꺼낸 파일 수를 돌려준다.
 * 보통 파일만 꺼내고(링크·장치 파일은 건너뜀), 점으로 시작하는 파일과 폴더 밖을 가리키는 경로는 받지 않는다.
 */
export function extractTarSubdir(tgz: Buffer, sub: string, dst: string, limits: TarLimits): number {
  const tar = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED });
  const want = sub.replace(/^\/+|\/+$/g, '') + '/';
  let off = 0;
  let count = 0;
  let total = 0;
  let longName: string | undefined;
  while (off + 512 <= tar.length) {
    const head = tar.subarray(off, off + 512);
    if (head.every((b) => b === 0)) break;
    const size = parseInt(str(head, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('묶음 파일을 읽지 못했어요');
    const type = String.fromCharCode(head[156] || 0x30);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      longName = paxPath(body) ?? longName;
      continue;
    }
    if (type === 'L') {
      longName = str(body, 0, body.length);
      continue;
    }
    if (type === 'g') continue;
    const prefix = str(head, 345, 155);
    const name = longName ?? (prefix ? `${prefix}/${str(head, 0, 100)}` : str(head, 0, 100));
    longName = undefined;
    if (type !== '0') continue;
    const slash = name.indexOf('/');
    if (slash < 0) continue;
    const inner = name.slice(slash + 1);
    if (!inner.startsWith(want)) continue;
    const rel = inner.slice(want.length);
    const segs = rel.split('/');
    if (!rel || segs.some((s) => !s || s === '.' || s === '..')) continue;
    if (segs[segs.length - 1].startsWith('.')) continue;
    if (++count > limits.maxFiles) throw new Error(`파일이 너무 많아요 (${limits.maxFiles}개까지)`);
    total += size;
    if (total > limits.maxTotal) throw new Error('스킬이 너무 커요 (3MB 까지)');
    const out = path.join(dst, ...segs);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, body);
  }
  return count;
}
