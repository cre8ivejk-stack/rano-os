// 0.9.34: 꼭 알릴 파일(watchPaths) — 커밋·배포 카드에 따로 알리기, 새 판으로 바꿀 때 예전 앱 한 벌 남기기
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SWAP_SCRIPT } from '../engine/localBuild.js';
import { cleanWatchPaths, matchWatched, pendingFiles, watchNote } from './watchPaths.js';

test('설정 다듬기: 작업 폴더 기준 상대 경로만 받는다', () => {
  assert.deepEqual(cleanWatchPaths(['src/main/mission/', './a.ts', '/etc/passwd', '../x', '~/y', 'a/../b', '', 3, 'a.ts']), ['src/main/mission', 'a.ts']);
  assert.deepEqual(cleanWatchPaths('src'), []);
});

test('고르기: 적은 파일과 적은 폴더 아래만. 이름이 비슷한 다른 폴더는 아님', () => {
  const w = ['src/main/mission', 'src/main/config.ts'];
  assert.deepEqual(matchWatched(['src/main/mission/bashRules.ts', 'src/main/mission2/x.ts', 'src/main/config.ts', 'src/main/config.ts.bak', 'README.md'], w), ['src/main/config.ts', 'src/main/mission/bashRules.ts']);
});

test('주의 글: 걸린 것이 있을 때만, 이름을 붙여서', () => {
  const m = { targets: ['/x/repo'], watchPaths: ['rules'], watchLabel: '승인 규칙을 정하는 파일' };
  assert.equal(watchNote(m, () => ['README.md']), '');
  assert.equal(watchNote({ ...m, watchPaths: [] }, () => ['rules/a.ts']), '');
  const note = watchNote(m, () => ['rules/a.ts', 'README.md']);
  assert.match(note, /^주의: 승인 규칙을 정하는 파일이\(가\) 바뀌어요: rules\/a\.ts\./);
  assert.match(watchNote({ ...m, watchLabel: undefined }, () => ['rules/a.ts']), /꼭 알리기로 한 파일/);
  const many = watchNote(m, () => Array.from({ length: 9 }, (_, i) => `rules/f${i}.ts`));
  assert.match(many, /외 3개/);
  assert.equal(watchNote(m, () => { throw new Error('x'); }), '');
});

test('실제 저장소에서: 고친 파일·새 파일·이름 바꾼 파일을 찾는다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rano-watch-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  mkdirSync(path.join(dir, 'rules'));
  writeFileSync(path.join(dir, 'rules', 'a.ts'), '1\n');
  writeFileSync(path.join(dir, 'rules', '옛 이름.ts'), '아주 긴 내용이라 이름 바꾸기로 잡힌다\n'.repeat(5));
  writeFileSync(path.join(dir, 'b.ts'), '1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  assert.deepEqual(pendingFiles(dir), []);
  writeFileSync(path.join(dir, 'rules', 'a.ts'), '2\n');
  writeFileSync(path.join(dir, 'rules', 'new.ts'), '1\n');
  writeFileSync(path.join(dir, 'b.ts'), '2\n');
  git('mv', 'rules/옛 이름.ts', 'rules/새 이름.ts');
  const hits = matchWatched(pendingFiles(dir), ['rules']);
  assert.deepEqual(hits, ['rules/a.ts', 'rules/new.ts', 'rules/새 이름.ts', 'rules/옛 이름.ts']);
  assert.equal(pendingFiles(path.join(dir, 'none')).length, 0); // 없는 폴더는 빈 목록
});

test('바꾸는 셸 글을 실제로 돌린다: 새 판이 들어가고 예전 앱은 한 벌 남는다', (t) => {
  // 가짜 .app 이 맥 앱 검색에 나오지 않게 .noindex 폴더에 만들고, 끝나면 지운다
  const tmp = mkdtempSync(path.join(tmpdir(), 'rano-swap-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'apps.noindex');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  // open 은 가짜로 바꿔 실제 앱을 켜지 않는다
  writeFileSync(path.join(bin, 'open'), '#!/bin/sh\necho "$1" > "$(dirname "$0")/opened"\n');
  chmodSync(path.join(bin, 'open'), 0o755);
  const src = path.join(dir, 'out', '앱 이름.app');
  const dst = path.join(dir, 'Applications', '앱 이름.app');
  const bak = path.join(dir, 'backups', '앱 이름.app');
  for (const [d, v] of [[src, 'new'], [dst, 'old'], [bak, 'older']] as const) {
    mkdirSync(path.join(d, 'Contents'), { recursive: true });
    writeFileSync(path.join(d, 'Contents', 'v'), v);
  }
  const run = (...args: string[]) => execFileSync('/bin/sh', ['-c', SWAP_SCRIPT, 'rano-swap', '999999', ...args], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
  run(src, dst, bak);
  assert.equal(readFileSync(path.join(dst, 'Contents', 'v'), 'utf-8'), 'new');
  assert.equal(readFileSync(path.join(bak, 'Contents', 'v'), 'utf-8'), 'old'); // 더 예전 것은 지워지고 방금 것만 남는다
  assert.equal(readFileSync(path.join(bin, 'opened'), 'utf-8').trim(), dst);
  assert.equal(readFileSync(path.join(src, 'Contents', 'v'), 'utf-8'), 'new'); // 포장한 원본은 그대로
  // 남길 자리를 주지 않으면 예전 방식대로 치운 앱을 지운다
  writeFileSync(path.join(src, 'Contents', 'v'), 'newer');
  run(src, dst);
  assert.equal(readFileSync(path.join(dst, 'Contents', 'v'), 'utf-8'), 'newer');
  assert.equal(readFileSync(path.join(bak, 'Contents', 'v'), 'utf-8'), 'old');
  assert.ok(!existsSync(`${dst}.old`));
  // 새 판이 없으면(복사 실패) 원래 앱을 되돌린다
  run(path.join(dir, 'out', '없는 앱.app'), dst, bak);
  assert.equal(readFileSync(path.join(dst, 'Contents', 'v'), 'utf-8'), 'newer');
});
