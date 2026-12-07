// 저장소 묶음에서 스킬 폴더만 꺼내기 시험 (인터넷 없이, 만든 묶음으로 본다).
// 실행: 빌드 후 `node --test dist/main/skills/tarball.test.js`
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { extractTarSubdir } from './tarball.js';

function entry(name: string, data: string, type = '0', prefix = ''): Buffer {
  const head = Buffer.alloc(512);
  head.write(name, 0, 100, 'utf-8');
  head.write('0000644\0', 100);
  const body = Buffer.from(data, 'utf-8');
  head.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
  head.write(type, 156);
  head.write('ustar\0', 257);
  head.write(prefix, 345, 155, 'utf-8');
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([head, body, pad]);
}
function pax(p: string): Buffer {
  const rec = ` path=${p}\n`;
  let len = rec.length + 1;
  while (String(len).length + rec.length !== len) len = String(len).length + rec.length;
  return entry('pax', `${len}${rec}`, 'x');
}
function tgz(...parts: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}
function tmp(): string {
  return mkdtempSync(path.join(tmpdir(), 'rano-tar-'));
}
const LIM = { maxFiles: 80, maxTotal: 3 * 1024 * 1024 };

test('고른 폴더의 파일만 꺼낸다', () => {
  const dst = tmp();
  const longPath = `repo-main/skills/a/${'d'.repeat(120)}/deep.txt`;
  const n = extractTarSubdir(
    tgz(
      entry('pax_global_header', '52 comment=abc\n', 'g'),
      entry('repo-main/', '', '5'),
      entry('repo-main/skills/a/SKILL.md', '# a'),
      entry('repo-main/skills/a/scripts/run.sh', 'echo hi'),
      entry('repo-main/skills/a/.hidden', 'x'),
      entry('repo-main/skills/a/link', '', '2'),
      entry('repo-main/skills/ab/SKILL.md', '# ab'),
      entry('repo-main/README.md', 'top'),
      entry('pre.txt', 'p', '0', 'repo-main/skills/a'),
      pax(longPath),
      entry('short', 'deep'),
    ),
    'skills/a',
    dst,
    LIM,
  );
  assert.equal(n, 4);
  assert.equal(readFileSync(path.join(dst, 'SKILL.md'), 'utf-8'), '# a');
  assert.equal(readFileSync(path.join(dst, 'scripts', 'run.sh'), 'utf-8'), 'echo hi');
  assert.equal(readFileSync(path.join(dst, 'pre.txt'), 'utf-8'), 'p');
  assert.equal(readFileSync(path.join(dst, 'd'.repeat(120), 'deep.txt'), 'utf-8'), 'deep');
  assert.ok(!existsSync(path.join(dst, '.hidden')));
  assert.ok(!existsSync(path.join(dst, 'link')));
  rmSync(dst, { recursive: true, force: true });
});

test('폴더 밖을 가리키는 경로는 받지 않는다', () => {
  const dst = tmp();
  const n = extractTarSubdir(tgz(entry('repo-main/skills/a/../../evil.txt', 'x'), entry('repo-main/skills/a/ok.txt', 'ok')), 'skills/a', dst, LIM);
  assert.equal(n, 1);
  assert.ok(!existsSync(path.join(dst, '..', 'evil.txt')));
  rmSync(dst, { recursive: true, force: true });
});

test('없는 폴더면 0, 한도를 넘으면 멈춘다', () => {
  const dst = tmp();
  assert.equal(extractTarSubdir(tgz(entry('repo-main/x/SKILL.md', 'x')), 'skills/a', dst, LIM), 0);
  assert.throws(() => extractTarSubdir(tgz(entry('r/s/1', 'a'), entry('r/s/2', 'b')), 's', dst, { maxFiles: 1, maxTotal: 100 }), /너무 많아요/);
  assert.throws(() => extractTarSubdir(tgz(entry('r/s/1', 'aaaaaaaaaa')), 's', dst, { maxFiles: 5, maxTotal: 5 }), /너무 커요/);
  rmSync(dst, { recursive: true, force: true });
});
