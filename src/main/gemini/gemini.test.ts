// 이미지 만들기(Gemini 구독 계정, 0.9.29) 시험: 설정 값, 요청 글·파일 이름 정리, 창이 갈 수 있는 주소, 새 그림 고르기,
// make_image 몸통(가짜 만들기로 시안 폴더 저장), 설정 저장, 팀원 도구 목록.
// 실행: 빌드 후 `node --test dist/main/gemini/gemini.test.js`
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MemoryServiceApi, MissionConfig, RanoConfig } from '../../shared/types.js';
import { loadConfig } from '../config.js';
import { createSetup } from '../setup.js';
import { loadRoles } from '../mission/roles.js';
import { MAKE_IMAGE_TOOL } from '../mission/leaderPermissions.js';
import { CHROME_AUTO_ARGS, CHROME_IGNORE_DEFAULT_ARGS, chromeCandidates, chromeLoginArgs, loginStateFrom } from './geminiRules.js';
import { cleanImagePrompt, extFromMime, geminiNavAllowed, imageAIFrom, imageFilePath, looksLoggedIn, pickNewImage, PROMPT_MAX, sniffImageMime } from './geminiRules.js';
import { makeImageToFile, type ImageMaker } from './imageMaker.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);

test('설정 값: imageAI 는 gemini 일 때만 켜짐, 나머지는 off', () => {
  assert.equal(imageAIFrom({ imageAI: 'gemini' }), 'gemini');
  assert.equal(imageAIFrom({ imageAI: ' Gemini ' }), 'gemini');
  for (const raw of [{}, { imageAI: 'openai' }, { imageAI: 1 }, null, undefined]) assert.equal(imageAIFrom(raw), 'off');
});

test('요청 글 정리: 제어 문자 빼기·자르기', () => {
  assert.equal(cleanImagePrompt('  파란 배너\u0007  '), '파란 배너');
  assert.equal(cleanImagePrompt(undefined), '');
  assert.equal(cleanImagePrompt('가'.repeat(PROMPT_MAX + 50)).length, PROMPT_MAX);
  assert.equal(cleanImagePrompt('줄1\n줄2'), '줄1\n줄2');
});

test('그림 종류: 표시와 앞머리 둘 다 확인', () => {
  assert.equal(extFromMime('image/png'), '.png');
  assert.equal(extFromMime('image/jpeg; q=1'), '.jpg');
  assert.equal(extFromMime('image/svg+xml'), null);
  assert.equal(extFromMime('text/html'), null);
  assert.equal(sniffImageMime(PNG), 'image/png');
  assert.equal(sniffImageMime(JPG), 'image/jpeg');
  assert.equal(sniffImageMime(new TextEncoder().encode('<html>')), null);
});

test('파일 이름: 폴더 밖으로 못 나가고, 같은 이름이면 -2', () => {
  const dir = '/x/drafts';
  const none = () => false;
  assert.equal(imageFilePath(dir, '겨울 세일 배너.png', '.png', none), '/x/drafts/겨울-세일-배너.png');
  assert.equal(imageFilePath(dir, '../../etc/passwd', '.png', none), '/x/drafts/etc-passwd.png');
  assert.equal(path.dirname(imageFilePath(dir, '/abs/a', '.jpg', none)), dir);
  assert.match(path.basename(imageFilePath(dir, '', '.png', none, new Date(2026, 11, 18, 9, 5, 7))), /^image-20261218-090507\.png$/);
  const taken = new Set(['/x/drafts/a.png', '/x/drafts/a-2.png']);
  assert.equal(imageFilePath(dir, 'a', '.png', (p) => taken.has(p)), '/x/drafts/a-3.png');
});

test('Gemini 창이 열 수 있는 주소: https 구글 주소만', () => {
  for (const ok of ['https://gemini.google.com/app', 'https://accounts.google.com/signin', 'https://lh3.googleusercontent.com/a.png', 'https://accounts.google.co.kr/', 'https://accounts.youtube.com/x'])
    assert.equal(geminiNavAllowed(ok), true, ok);
  for (const no of ['http://gemini.google.com/', 'https://google.com.evil.io/', 'https://evilgoogle.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://example.com/'])
    assert.equal(geminiNavAllowed(no), false, no);
});

test('라노 전용 크롬(0.9.30): 로그인은 조종 없이, 그림 만들기는 자동 조종 표시를 빼고 같은 키체인으로', () => {
  const prof = '/Users/x/Library/Application Support/라노 OS/gemini-chrome';
  const login = chromeLoginArgs(prof);
  assert.ok(login.includes(`--user-data-dir=${prof}`));
  assert.equal(login[login.length - 1], 'https://gemini.google.com/app');
  // 로그인 크롬에는 조종 통로·자동 조종 표시·가짜 키체인이 없어야 구글이 막지 않는다
  assert.equal(login.some((a) => /remote-debugging|enable-automation|mock-keychain/.test(a)), false);
  // 평소 크롬 프로필을 가리키지 않는다
  assert.equal(login.some((a) => a.includes('Google/Chrome')), false);
  assert.ok(CHROME_AUTO_ARGS.includes('--disable-blink-features=AutomationControlled'));
  assert.equal(CHROME_AUTO_ARGS.some((a) => /remote-debugging-port/.test(a)), false); // 포트를 열지 않는다(pipe)
  assert.deepEqual([...CHROME_IGNORE_DEFAULT_ARGS].sort(), ['--enable-automation', '--use-mock-keychain']);
  assert.deepEqual(chromeCandidates('/Users/x'), ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Users/x/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);
  assert.equal(loginStateFrom({ loggedIn: true }), true);
  for (const no of [null, {}, { loggedIn: 'true' }, 'x', []]) assert.equal(loginStateFrom(no), false);
});

test('로그인 판단과 새 그림 고르기', () => {
  assert.equal(looksLoggedIn(['NID', '__Secure-1PSID']), true);
  assert.equal(looksLoggedIn(['NID', 'AEC']), false);
  const before = ['https://lh3.googleusercontent.com/old'];
  assert.equal(pickNewImage(before, [{ src: before[0], w: 1024, h: 1024 }, { src: 'blob:x', w: 40, h: 40 }]), null);
  assert.deepEqual(pickNewImage(before, [{ src: 'blob:new', w: 1024, h: 768 }]), { src: 'blob:new', w: 1024, h: 768 });
});

test('make_image 몸통: 시안 폴더에 저장하고 위치를 알려 줌', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rano-img-'));
  let got = '';
  const fake: ImageMaker = async (req) => {
    got = req.prompt;
    return { ok: true, data: PNG, mime: 'image/png' };
  };
  const r = await makeImageToFile(fake, dir, { prompt: ' 파란 배너 ', fileName: '배너' });
  assert.equal(r.ok, true);
  assert.equal(got, '파란 배너');
  assert.equal(r.file, path.join(dir, '배너.png'));
  assert.deepEqual(new Uint8Array(readFileSync(r.file!)), PNG);
  const r2 = await makeImageToFile(fake, dir, { prompt: 'x', fileName: '배너' });
  assert.equal(r2.file, path.join(dir, '배너-2.png')); // 덮어쓰지 않음
});

test('make_image 몸통: 빈 요청·과제 없음·실패·로그인 필요는 저장하지 않음', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rano-img-'));
  let called = 0;
  const fail: ImageMaker = async () => {
    called++;
    return { ok: false, needsLogin: true, message: '로그인 필요' };
  };
  assert.equal((await makeImageToFile(fail, dir, { prompt: '  ' })).ok, false);
  assert.equal((await makeImageToFile(fail, undefined, { prompt: 'x' })).ok, false);
  assert.equal(called, 0);
  const r = await makeImageToFile(fail, dir, { prompt: 'x' });
  assert.equal(r.ok, false);
  assert.match(r.text, /로그인 필요/);
  const weird: ImageMaker = async () => ({ ok: true, data: PNG, mime: 'image/svg+xml' });
  assert.equal((await makeImageToFile(weird, dir, { prompt: 'x', fileName: 'w' })).ok, false);
  assert.equal(existsSync(path.join(dir, 'w.png')), false);
});

const freshConfig = (extra: Record<string, unknown> = {}) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rano-imgcfg-'));
  mkdirSync(path.join(root, 'config'), { recursive: true });
  writeFileSync(path.join(root, 'config', 'rano.json'), JSON.stringify({ blocked: [], models: { rano: 'claude-opus-5-5', repoLeader: 'claude-opus-5-5' }, ...extra }, null, 2));
  const config = loadConfig(root) as RanoConfig;
  return { root, config, setup: createSetup(config, {} as MemoryServiceApi), saved: () => JSON.parse(readFileSync(path.join(root, 'config', 'rano.json'), 'utf-8')) };
};

test('설정 저장: 이미지 AI 를 켜고 끄면 rano.json 과 켜진 앱 설정이 함께 바뀜', async () => {
  const { config, setup, saved } = freshConfig();
  assert.equal(imageAIFrom(config.raw), 'off');
  const r = await setup.saveModels({ rano: 'keep', repoLeader: 'keep', image: 'gemini' });
  assert.equal(r.ok, true);
  assert.equal(saved().imageAI, 'gemini');
  assert.equal(imageAIFrom(config.raw), 'gemini');
  assert.equal(saved().models.rano, 'claude-opus-5-5');
  assert.equal((await setup.saveModels({ rano: 'keep', repoLeader: 'keep', image: 'midjourney' })).ok, false);
  assert.equal(imageAIFrom(config.raw), 'gemini');
  assert.equal((await setup.saveModels({ rano: 'keep', repoLeader: 'keep', image: 'off' })).ok, true);
  assert.equal(saved().imageAI, 'off');
  assert.equal(imageAIFrom(config.raw), 'off');
});

test('팀원 도구: 이미지 AI 를 켰을 때만 make_image 가 붙음', () => {
  const { root, config } = freshConfig();
  const roles = path.join(root, 'roles');
  mkdirSync(roles, { recursive: true });
  writeFileSync(path.join(roles, 'worker.md'), '---\nname: worker\ndescription: 작업\ntools: Read, Write, Bash\n---\n본문');
  const mission = {
    id: 'm1',
    name: '시험',
    zone: 'personal',
    home: root,
    targets: [root],
    readonlyRefs: [],
    rulesFiles: [],
    rolesDir: roles,
    roleDirs: [roles],
    roles: ['worker'],
    reviewerRoles: [],
    stagePolicy: 'approval',
    directWriteDirs: [],
    trustRepo: false,
    connectors: [],
    approvalRules: [],
  } as unknown as MissionConfig;
  assert.equal(loadRoles(config, mission).worker.tools?.includes(MAKE_IMAGE_TOOL), false);
  (config.raw as { imageAI?: string }).imageAI = 'gemini';
  assert.equal(loadRoles(config, mission).worker.tools?.includes(MAKE_IMAGE_TOOL), true);
});
