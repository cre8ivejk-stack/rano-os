// 0.9.39 시험: 믿는 미션에서 보기만 하는 명령은 묻지 않는다 (2026-12-24 사용자 결정). 12/18~12/24 rano os 카드에서 되풀이된 꼴
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import type { MissionConfig, RanoConfig } from '../../shared/types.js';
import { WRITE_LABEL } from '../admin/trustLog.js';
import { tagListing } from './bashRules.js';
import { installedAppFiles, LeaderGuard } from './leaderPermissions.js';
import { missionTmpDir } from './missionTmp.js';

const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'rano-0939-')));
const TARGET = path.join(ROOT, 'repo');
const OTHER = path.join(ROOT, 'other');
const HOME = path.join(ROOT, 'home');
for (const d of [path.join(TARGET, '.git'), path.join(TARGET, 'out'), path.join(TARGET, 'scripts'), OTHER, HOME]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(TARGET, '.git', 'config'), '[remote "origin"]\n\turl = https://example.com/a.git\n');
writeFileSync(path.join(TARGET, 'package.json'), '{"version":"1"}');
writeFileSync(path.join(TARGET, 'scripts', 't.sh'), 'echo hi\n');
const base: MissionConfig = {
  id: 'm1', name: '시험', zone: 'personal', home: HOME, targets: [TARGET], readonlyRefs: [], rulesFiles: [], rolesDir: path.join(HOME, 'roles'),
  roleDirs: [], roles: ['w'], reviewerRoles: [], stagePolicy: 'approval', directWriteDirs: [], trustRepo: true,
};
const untrusted: MissionConfig = { ...base, trustRepo: false };
const runsDir = path.join(ROOT, 'rano', 'runs');
const configOf = (missions: MissionConfig[]) =>
  ({
    rootDir: path.join(ROOT, 'rano'), authMethod: 'max', models: { rano: 'x', repoLeader: 'x', member: 'x' }, blocked: ['**/.env'],
    memoryDir: path.join(ROOT, 'rano', 'memory'), memoryFiles: [], autoCommit: false, runsDir, missions, raw: {},
  }) as unknown as RanoConfig;
for (const f of ['permissions.jsonl', 'approvals.json', 'secrets/x.bin', 'missions/m1/conversation.json', 'missions/m2/outputs.json']) {
  mkdirSync(path.dirname(path.join(runsDir, f)), { recursive: true });
  writeFileSync(path.join(runsDir, f), '[]');
}
const T = missionTmpDir(configOf([base]), 'm1');
mkdirSync(T, { recursive: true });
const APP = '/Applications/라노OS.app/Contents';
const OLD_APP = '/Applications/라노 OS.app/Contents'; // 예전 이름으로 설치한 앱
const ENGINE = `${APP}/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-${process.arch}`;

type V = 'allow' | 'ask' | 'deny';
async function judgeTool(m: MissionConfig, tool: string, input: Record<string, unknown>, opt: { readOnly?: boolean; missions?: MissionConfig[] } = {}): Promise<V> {
  const g = new LeaderGuard({ config: configOf(opt.missions ?? [m]), mission: m, log: () => {} });
  g.setTask({ id: 't1', title: '시험 과제' });
  if (opt.readOnly) g.markReadOnly('t1', true);
  const r = await (g.canUseTool as CanUseTool)(tool, input, { signal: new AbortController().signal, suggestions: [], toolUseID: 'x' } as never);
  if (!r || r.behavior === 'allow') return 'allow';
  return 'message' in r && String(r.message).includes('승인함이 연결되지 않아') ? 'ask' : 'deny';
}
const judge = (command: string, m = base, opt = {}) => judgeTool(m, 'Bash', { command }, opt);

test('앱 기록·설치된 앱 정보: 정해 둔 파일만 읽기는 묻지 않는다', async () => {
  for (const c of [
    `tail -n 3 ${runsDir}/permissions.jsonl | cut -c1-900`,
    `jq -r '.[] | .title' ${runsDir}/approvals.json > ${T}/cards.txt; wc ${T}/cards.txt`,
    `grep make_image ${runsDir}/permissions.jsonl | tail -5`,
    `grep -A1 CFBundleShortVersionString "${APP}/Info.plist"; ls -la "${APP}/Resources"`,
    `grep -m1 '"version"' "${ENGINE}/package.json"`,
    `grep -aoE "claude-(opus|sonnet)-[0-9]+" "${ENGINE}/claude" | sort | uniq -c | sort -rn | head -30`,
    `/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "${APP}/Info.plist"`,
    `git status -sb | head -20 && git tag --sort=-creatordate | head -3 && grep '"version"' package.json && defaults read "${APP}/Info.plist" CFBundleShortVersionString 2>/dev/null`,
    '/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" out/a.app/Contents/Info.plist',
    `/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "${OLD_APP}/Info.plist"`,
  ])
    assert.equal(await judge(c), 'allow', c);
  assert.equal(await judgeTool(base, 'Read', { file_path: path.join(runsDir, 'approvals.json') }), 'allow');
  for (const f of installedAppFiles()) assert.ok([APP, OLD_APP].some((a) => f.normalize('NFC').startsWith(`${a}/`)), f);
});

test('앱 기록·설치된 앱 정보: 정해 두지 않은 파일·바꾸는 명령은 그대로', async () => {
  for (const c of [
    `cat ${runsDir}/secrets/x.bin`,
    `cat ${runsDir}/permissions.jsonl/../secrets/x.bin`,
    `cat ${runsDir}/missions/m1/conversation.json`,
    `cat ${runsDir}/missions/m2/outputs.json`,
    `grep -r x ${runsDir}`,
    `cat ${ROOT}/rano/config/rano.json`,
    `echo x > ${runsDir}/approvals.json`,
    `rm ${runsDir}/approvals.json`,
    `mv ${runsDir}/approvals.json ${T}/a.json`,
    `"${ENGINE}/claude" -p hi`, // 읽기가 아니라 실행
    `cat "${APP}/Resources/other.txt"`,
    `/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString 1" "${APP}/Info.plist"`,
    `/usr/libexec/PlistBuddy -c "Print" -c "Delete :X" "${APP}/Info.plist"`,
    '/usr/libexec/PlistBuddy -c "Print" /Applications/Other.app/Contents/Info.plist',
    `./PlistBuddy -c "Print" "${APP}/Info.plist"`,
    `defaults write "${APP}/Info.plist" X 1`,
    'defaults read com.apple.finder',
    'defaults read',
    `echo a | xargs defaults read "${APP}/Info.plist"`,
  ])
    assert.notEqual(await judge(c), 'allow', c);
  // 다른 구역 미션이 함께 있으면 앱 전체 기록은 그대로 묻는다
  assert.equal(await judge(`tail -3 ${runsDir}/permissions.jsonl`, base, { missions: [base, { ...base, id: 'w', zone: 'work' }] }), 'ask');
  assert.equal(await judge(`tail -3 ${runsDir}/permissions.jsonl`, untrusted), 'ask');
  assert.equal(await judge(`defaults read "${APP}/Info.plist"`, untrusted), 'ask');
});

test('GitHub: 작업 폴더 저장소의 릴리즈·목록 보기는 묻지 않는다', async () => {
  for (const c of [
    'gh release list --limit 2; gh release view v0.9.38 --json isDraft,assets,url; git status -sb',
    'gh release list --limit 3; git ls-remote --heads --tags origin main v0.9.38 v0.9.37',
    'gh pr list --state all --limit 20; gh issue list --state all --limit 20; gh release list --limit 6',
    `gh release view v0.9.37 --json isDraft,assets,url > ${T}/rel.txt 2>&1; cat ${T}/rel.txt`,
    `gh release view v0.9.37 --json isDraft,assets --jq '{isDraft,n:(.assets|length)}'; grep '"version"' package.json`,
    `git status -sb && gh release view v0.9.30 --json tagName,name -q '.tagName+" | "+.name'`,
    'gh release view',
    'timeout 30 gh release list -L 5',
  ])
    assert.equal(await judge(c), 'allow', c);
});

test('GitHub: 만들기·고치기·받기·다른 저장소·환경 변수 보기는 그대로 묻는다', async () => {
  for (const c of [
    'gh release create v1 out/x.zip',
    'gh release edit v1 --draft=false',
    'gh release delete v1',
    'gh release upload v1 a.zip',
    'gh release download v1',
    'gh release list; gh release create v1',
    'gh release list && git push origin main',
    'gh release list && curl https://example.com',
    'gh pr create',
    'gh pr merge 1',
    'gh issue create',
    'gh api repos/x/y',
    'gh auth token',
    'gh auth status',
    'gh repo delete x/y',
    'gh release view v1 --web',
    'gh release list --repo other/repo',
    'gh release list -R other/repo',
    'gh release view https://example.com/x',
    `gh release list --json name --jq 'env.GH_TOKEN'`,
    `gh release list --json name -q '$ENV'`,
    `gh release list --json name --template '{{.}}'`,
    'GH_HOST=example.com gh release list',
    'GH_REPO=a/b gh release list',
    'GH_HOST=example.com timeout 9 gh release list',
    'export GH_HOST=example.com; gh release list',
    'env GH_HOST=example.com gh release list',
    'echo v1 | xargs gh release view',
    './gh release list',
    'npx gh release list',
    `cd ${OTHER} && gh release list`,
    `cd ${T} && gh release list`,
    'gh release view "$(cat package.json)"',
    `gh release view v1 > ${OTHER}/x.txt`,
    'gh release view v1 | sh',
  ])
    assert.equal(await judge(c), 'ask', c);
  assert.equal(await judge('gh release list', untrusted), 'ask');
});

test('읽기만 하는 과제에서도 보기 명령만 있으면 묻지 않는다', async () => {
  const opt = { readOnly: true };
  assert.equal(await judge('gh release list --limit 3; git ls-remote --tags origin v1', base, opt), 'allow');
  assert.equal(await judge(`defaults read "${APP}/Info.plist" CFBundleShortVersionString`, base, opt), 'allow');
  assert.equal(await judge('gh release list; zsh scripts/t.sh', base, opt), 'ask');
  assert.equal(await judge('gh release create v1', base, opt), 'ask');
  assert.equal(await judge('gh release list > a.txt', base, opt), 'deny');
  assert.equal(await judge('gh release list', untrusted, opt), 'ask');
});

test('판 이름표(태그) 목록 보기는 읽기, 만들기·지우기는 커밋', async () => {
  for (const c of [[], ['--sort=-creatordate'], ['-n3'], ['-l', 'v*'], ['--contains', 'HEAD'], ['--points-at=HEAD'], ['--sort=-v:refname', '-l']]) assert.equal(tagListing(c), true, c.join(' '));
  for (const c of [['v1'], ['--sort=-creatordate', 'v1'], ['-n3', 'v1'], ['-d', 'v1'], ['-l', '-d', 'v1'], ['-a', 'v1', '-m', 'x'], ['-f', 'v1'], ['-s', 'v1'], ['--contains', 'HEAD', '-d', 'v1']]) assert.equal(tagListing(c), false, c.join(' '));
  for (const m of [base, untrusted]) {
    assert.equal(await judge('git tag --sort=-creatordate | head -3 && git status -s', m), 'allow');
    assert.equal(await judge('git tag --sort=-creatordate v1', m), 'ask');
    assert.equal(await judge('git tag v1', m), 'ask');
  }
  assert.equal(await judge('git fetch && git status -sb && git tag --sort=-creatordate | head -3'), 'allow');
  for (const c of ['git ls-remote origin +x', 'git ls-remote other v1', 'git ls-remote --upload-pack=x origin v1', 'git ls-remote v1']) assert.equal(await judge(c), 'ask', c);
});

test('라노의 조직 살펴보기가 믿는 미션을 읽기 전용으로 적지 않는다', () => {
  // ranoOrgTools 는 electron 이 있어야 불러올 수 있어, 쓰기 방식 이름표(WRITE_LABEL)를 그대로 쓰는지 빌드된 글로 본다
  const src = readFileSync(new URL('../admin/ranoOrgTools.js', import.meta.url), 'utf-8');
  assert.ok(src.includes('WRITE_LABEL[m.writeMode]'));
  assert.ok(!src.includes("'읽기 전용'"));
  assert.match(WRITE_LABEL.trusted, /믿는 미션/);
  assert.match(WRITE_LABEL.approval, /승인함을 거쳐 쓰기/);
  assert.match(WRITE_LABEL.readOnly, /읽기만/);
});
