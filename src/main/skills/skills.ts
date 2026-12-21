// 스킬 보관함: 데이터 폴더 skills/<이름>/SKILL.md (+ 딸린 파일).
// - 기본 스킬(앱의 defaults/skills)은 없을 때만 데이터 폴더로 복사한다(사용자가 고친 것은 덮어쓰지 않음)
// - 역할마다 쓸 스킬은 rano.json roleSkills 에 둔다. 리더가 팀원을 부를 때 그 역할 지침 끝에 스킬 안내(SKILL.md)를 붙인다
// - 가져오기는 폴더나 GitHub 주소에서 받아 먼저 보여 주고(미리 보기), 사용자가 승인하면 넣는다
// - 문서 도구(파이썬)는 데이터 폴더 tools/python 에 따로 설치한다(맥 전체 설치가 아님)
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RanoConfig, SkillInfo, SkillPreview, SkillSuggestion, ToolsStatus } from '../../shared/types.js';
import { readRaw, writeRaw } from '../admin/paths.js';
import { extractTarSubdir } from './tarball.js';

const NAME_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
const MAX_FILES = 80;
const MAX_TOTAL = 3 * 1024 * 1024;
const SCRIPT_RE = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd|command|applescript|scpt)$/i;
export const TOOL_PACKAGES = ['openpyxl', 'python-docx', 'python-pptx', 'pypdf', 'reportlab'];

let cfg: RanoConfig | null = null;
let defaultsSkills = '';
let roleMap: Record<string, string[]> = {};
const staged = new Map<string, { dir: string; info: SkillPreview }>();

function skillsDir(): string {
  return path.join(cfg!.rootDir, 'skills');
}
export function skillsRoot(config: RanoConfig): string {
  return path.join(config.rootDir, 'skills');
}
function toolsDir(): string {
  return path.join(cfg!.rootDir, 'tools', 'python');
}
/** 웹 화면 확인용 브라우저 보관 위치 (데이터 폴더 안) */
export function browsersDir(config: RanoConfig): string {
  return path.join(config.rootDir, 'tools', 'browsers');
}
function browserInstalled(config: RanoConfig): boolean {
  try {
    return readdirSync(browsersDir(config)).some((n) => n.startsWith('chromium'));
  } catch {
    return false;
  }
}

/** 문서 도구 파이썬 경로 (설치돼 있으면) */
export function ranoPython(config: RanoConfig): string | null {
  const p = path.join(config.rootDir, 'tools', 'python', 'bin', 'python3');
  return existsSync(p) ? p : null;
}

function frontmatter(text: string): { name?: string; description?: string; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!m) return { body: text };
  const get = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(m[1])?.[1]?.trim().replace(/^["']|["']$/g, '');
  return { name: get('name'), description: get('description'), body: text.slice(m[0].length) };
}

function builtinNames(): string[] {
  try {
    return readdirSync(defaultsSkills).filter((n) => existsSync(path.join(defaultsSkills, n, 'SKILL.md')));
  } catch {
    return [];
  }
}

export function initSkills(config: RanoConfig, defaultsDir: string): void {
  cfg = config;
  defaultsSkills = path.join(defaultsDir, 'skills');
  registryDir = defaultsDir;
  // 기본 스킬: 데이터 폴더에 없을 때만 복사
  mkdirSync(skillsDir(), { recursive: true });
  for (const n of builtinNames()) {
    const dst = path.join(skillsDir(), n);
    if (!existsSync(dst)) {
      try {
        cpSync(path.join(defaultsSkills, n), dst, { recursive: true });
      } catch (e) {
        console.error('[skills] 기본 스킬 복사 실패:', n, e);
      }
    }
  }
  const raw = (config.raw ?? {}) as { roleSkills?: unknown; skills?: { auto?: unknown } };
  autoPick = raw.skills?.auto !== false;
  roleMap = {};
  if (raw.roleSkills && typeof raw.roleSkills === 'object')
    for (const [k, v] of Object.entries(raw.roleSkills as Record<string, unknown>))
      if (Array.isArray(v)) roleMap[k] = v.filter((x): x is string => typeof x === 'string' && NAME_RE.test(x));
}

function walk(dir: string, base = dir, out: { rel: string; size: number }[] = []): { rel: string; size: number }[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile()) out.push({ rel: path.relative(base, full), size: statSync(full).size });
    if (out.length > MAX_FILES + 1) break;
  }
  return out;
}

export function listSkills(): SkillInfo[] {
  if (!cfg) return [];
  const builtin = new Set(builtinNames());
  const out: SkillInfo[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(skillsDir()).filter((n) => NAME_RE.test(n) && existsSync(path.join(skillsDir(), n, 'SKILL.md')));
  } catch {
    names = [];
  }
  for (const n of names.sort()) {
    const dir = path.join(skillsDir(), n);
    const fm = frontmatter(readFileSync(path.join(dir, 'SKILL.md'), 'utf-8'));
    const files = walk(dir);
    out.push({
      name: n,
      description: fm.description ?? '',
      builtin: builtin.has(n),
      files: files.length,
      hasScripts: files.some((f) => SCRIPT_RE.test(f.rel)),
      usedBy: Object.entries(roleMap).filter(([, v]) => v.includes(n)).map(([k]) => k),
      ...(!builtin.has(n) && existsSync(path.join(dir, '.rano-made')) ? { made: true } : {}),
    });
  }
  return out;
}

export function readSkill(name: string): { name: string; description: string; body: string; files: string[] } | null {
  if (!cfg || !NAME_RE.test(name)) return null;
  const dir = path.join(skillsDir(), name);
  const f = path.join(dir, 'SKILL.md');
  if (!existsSync(f)) return null;
  const fm = frontmatter(readFileSync(f, 'utf-8'));
  return { name, description: fm.description ?? '', body: fm.body, files: walk(dir).map((x) => x.rel) };
}

export function roleSkills(): Record<string, string[]> {
  return JSON.parse(JSON.stringify(roleMap));
}

export async function setRoleSkills(role: string, names: string[]): Promise<{ ok: boolean; message: string }> {
  if (!cfg) return { ok: false, message: '준비되지 않았어요' };
  if (!/^[A-Za-z0-9][\w.-]{0,60}$/.test(role)) return { ok: false, message: '역할 이름을 읽지 못했어요' };
  const have = new Set(listSkills().map((s) => s.name));
  const clean = [...new Set(names.filter((n) => have.has(n)))];
  try {
    const raw = await readRaw(cfg.rootDir);
    raw.roleSkills = raw.roleSkills && typeof raw.roleSkills === 'object' ? raw.roleSkills : {};
    if (clean.length) raw.roleSkills[role] = clean;
    else delete raw.roleSkills[role];
    await writeRaw(cfg.rootDir, raw);
  } catch {
    return { ok: false, message: '설정 파일을 저장하지 못했어요' };
  }
  if (clean.length) roleMap[role] = clean;
  else delete roleMap[role];
  return { ok: true, message: clean.length ? `${role} 역할이 쓸 스킬: ${clean.join(', ')}` : `${role} 역할의 스킬을 모두 뺐어요` };
}

/** 역할이 스스로 골라 쓰기 켜짐 여부 (rano.json skills.auto, 기본 켜짐) */
let autoPick = true;
export function autoSkills(): boolean {
  return autoPick;
}
export async function setAutoSkills(on: boolean): Promise<{ ok: boolean; message: string }> {
  if (!cfg) return { ok: false, message: '준비되지 않았어요' };
  try {
    const raw = await readRaw(cfg.rootDir);
    raw.skills = { ...(raw.skills && typeof raw.skills === 'object' ? raw.skills : {}), auto: !!on };
    await writeRaw(cfg.rootDir, raw);
  } catch {
    return { ok: false, message: '설정 파일을 저장하지 못했어요' };
  }
  autoPick = !!on;
  return { ok: true, message: on ? '리더와 팀원이 필요한 스킬을 스스로 골라 써요' : '역할에 체크한 스킬만 써요' };
}

/** 스스로 골라 쓸 수 있는 스킬 목록(이름·설명·안내 위치). exclude 는 이미 붙은 스킬 */
export function skillCatalog(exclude: string[] = [], forLeader = false): string {
  if (!cfg || !autoPick) return '';
  const list = listSkills().filter((s) => !exclude.includes(s.name));
  if (!list.length) return '';
  const lines = list.map((s) => `- ${s.name}: ${s.description} — 안내: ${path.join(skillsDir(), s.name, 'SKILL.md')}`);
  const py = ranoPython(cfg);
  return forLeader
    ? `\n\n## 스킬 목록 (팀원이 필요할 때 골라 씀)\n${lines.join('\n')}\n- 팀원에게 일을 맡길 때 맞는 스킬이 있으면 "○○ 스킬 안내를 읽고 따라 하라"고 이름과 안내 위치를 함께 적는다. 엑셀·워드·PPT·PDF 같은 파일 결과물이나 디버깅·검증처럼 일하는 법이 정해진 일에 쓴다.${py ? '' : '\n- 문서 도구(파이썬)가 아직 설치되지 않아 문서 스킬은 쓸 수 없다. 필요하면 보고에 "라노 OS 조직 탭에서 문서 도구 설치 필요"라고 적는다.'}`
    : `\n\n## 골라 쓸 수 있는 스킬\n- 일에 맞는 스킬이 아래에 있으면 먼저 그 안내(SKILL.md)를 Read 로 열어 읽고 그대로 따른다. 맞는 스킬이 없으면 쓰지 않는다.\n- 스킬을 썼으면 보고에 어떤 스킬을 썼는지 적는다.\n${lines.join('\n')}`;
}

/** 역할 지침 끝에 붙일 스킬 안내. 없으면 '' */
export function skillPromptFor(role: string, draftsHint = '이 과제의 시안 폴더'): string {
  if (!cfg) return '';
  const names = roleMap[role] ?? [];
  const parts: string[] = [];
  for (const n of names) {
    const s = readSkill(n);
    if (!s) continue;
    const extra = s.files.filter((f) => f !== 'SKILL.md');
    parts.push(
      `### 스킬: ${n}\n스킬 폴더(읽기만): ${path.join(skillsDir(), n)}${extra.length ? `\n딸린 파일: ${extra.slice(0, 20).join(', ')}` : ''}\n\n${s.body.trim()}`,
    );
  }
  if (!parts.length) return '';
  const py = ranoPython(cfg);
  return `\n\n## 쓸 수 있는 스킬\n- 결과 파일과 스크립트는 ${draftsHint}에 먼저 만든다. 명령 실행은 승인함을 거친다.\n- 문서 도구 파이썬: ${py ? `$RANO_PY (${py})` : '아직 설치되지 않음 — 파일 만들기가 필요하면 보고에 "라노 OS 설정에서 문서 도구 설치 필요"라고 적는다'}\n\n${parts.join('\n\n')}`;
}

// ---------- 추천 목록 ----------
interface RegEntry {
  name: string;
  url: string;
  license: string;
  licenseUrl?: string;
  why: string;
  tags: string[];
}
let registryDir = '';
function registry(): RegEntry[] {
  try {
    const j = JSON.parse(readFileSync(path.join(registryDir, 'skill-registry.json'), 'utf-8'));
    return (Array.isArray(j?.skills) ? j.skills : []).filter((e: RegEntry) => e && NAME_RE.test(e.name) && /^https:\/\/github\.com\//.test(e.url));
  } catch {
    return [];
  }
}

/** 추천 목록 전체 (설치 여부 포함) */
export function registryList(): SkillSuggestion[] {
  const have = new Set(listSkills().map((s) => s.name));
  return registry().map((e) => ({ name: e.name, url: e.url, license: e.license, why: e.why, installed: have.has(e.name), matched: [] }));
}

/** 하려는 일(글)에 맞는, 아직 없는 스킬을 고른다 */
export function recommendSkills(need: string, limit = 5): SkillSuggestion[] {
  const text = String(need ?? '').toLowerCase();
  const have = new Set(listSkills().map((s) => s.name));
  const scored = registry()
    .filter((e) => !have.has(e.name))
    .map((e) => {
      const matched = e.tags.filter((t) => text.includes(t.toLowerCase()));
      return { e, matched, score: matched.length * 2 + (text.includes(e.name) ? 3 : 0) };
    })
    .filter((x) => !text.trim() || x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map(({ e, matched }) => ({ name: e.name, url: e.url, license: e.license, why: e.why, installed: false, matched }));
}

// ---------- 가져오기 ----------
async function fetchJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'rano-os' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) {
    if (r.status === 403 || r.status === 429) throw new GithubBusy();
    if (r.status === 404) throw new Error('그 GitHub 주소를 찾지 못했어요. 주소를 다시 확인해 주세요');
    throw new Error(`GitHub 에서 받지 못했어요 (응답 ${r.status})`);
  }
  return r.json();
}

/** GitHub 목록 조회 한도(로그인 없이 한 시간 60번, 같은 인터넷 주소끼리 함께 셈)에 걸렸을 때 */
class GithubBusy extends Error {}

const MAX_TARBALL = 60 * 1024 * 1024;

/** 목록 조회 한도에 걸렸을 때: 한도가 없는 저장소 묶음을 받아 그 폴더만 꺼낸다 */
async function fetchGithubTarball(owner: string, repo: string, ref: string, sub: string, dst: string): Promise<void> {
  const r = await fetch(`https://codeload.github.com/${owner}/${repo}/tar.gz/${encodeURIComponent(ref)}`, {
    headers: { 'User-Agent': 'rano-os' },
    signal: AbortSignal.timeout(60_000),
  });
  if (r.status === 404) throw new Error('그 GitHub 주소를 찾지 못했어요. 주소를 다시 확인해 주세요');
  if (!r.ok || !r.body) throw new Error('GitHub 가 지금 요청을 받지 않아요. 잠시 뒤 다시 눌러 주세요');
  const chunks: Buffer[] = [];
  let got = 0;
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    got += c.length;
    if (got > MAX_TARBALL) throw new Error('저장소가 너무 커서 받지 못했어요. 스킬 폴더를 내려받아 "폴더 고르기"로 넣어 주세요');
    chunks.push(Buffer.from(c));
  }
  const n = extractTarSubdir(Buffer.concat(chunks), sub, dst, { maxFiles: MAX_FILES, maxTotal: MAX_TOTAL });
  if (!n) throw new Error('그 주소에서 스킬 폴더를 찾지 못했어요. 주소를 다시 확인해 주세요');
}

/** github.com/<owner>/<repo>/tree/<ref>/<path> 를 받아 임시 폴더에 내려받는다 */
async function fetchGithub(url: string, dst: string): Promise<void> {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/tree\/([^/]+)\/(.+?)\/?$/.exec(url.trim());
  if (!m) throw new Error('GitHub 주소는 https://github.com/<계정>/<저장소>/tree/<가지>/<스킬 폴더> 모양이어야 해요');
  const [, owner, repo, ref, sub] = m;
  let count = 0;
  let total = 0;
  const get = async (p: string, out: string) => {
    const items = await fetchJson(`https://api.github.com/repos/${owner}/${repo}/contents/${p}?ref=${encodeURIComponent(ref)}`);
    if (!Array.isArray(items)) throw new Error('폴더 주소가 아니에요');
    mkdirSync(out, { recursive: true });
    for (const it of items) {
      if (it.type === 'dir') await get(`${p}/${it.name}`, path.join(out, it.name));
      else if (it.type === 'file' && !it.name.startsWith('.')) {
        if (++count > MAX_FILES) throw new Error(`파일이 너무 많아요 (${MAX_FILES}개까지)`);
        total += it.size ?? 0;
        if (total > MAX_TOTAL) throw new Error('스킬이 너무 커요 (3MB 까지)');
        const r = await fetch(it.download_url, { signal: AbortSignal.timeout(20_000) });
        if (!r.ok) throw new Error(`${it.name} 을 받지 못했어요`);
        writeFileSync(path.join(out, it.name), Buffer.from(await r.arrayBuffer()));
      }
    }
  };
  try {
    await get(sub, dst);
  } catch (e) {
    if (!(e instanceof GithubBusy)) throw e;
    rmSync(dst, { recursive: true, force: true });
    await fetchGithubTarball(owner, repo, ref, sub, dst);
  }
}

export async function previewSkill(source: string): Promise<{ ok: true; preview: SkillPreview } | { ok: false; message: string }> {
  if (!cfg) return { ok: false, message: '준비되지 않았어요' };
  const src = String(source ?? '').trim();
  if (!src) return { ok: false, message: '폴더나 GitHub 주소를 넣어 주세요' };
  const token = randomUUID();
  const dir = path.join(cfg.runsDir, 'skill-staging', token);
  try {
    if (/^https?:\/\//.test(src)) await fetchGithub(src, dir);
    else {
      const abs = path.resolve(src.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
      if (!existsSync(path.join(abs, 'SKILL.md'))) return { ok: false, message: '그 폴더에 SKILL.md 가 없어요' };
      const files = walk(abs);
      if (files.length > MAX_FILES) return { ok: false, message: `파일이 너무 많아요 (${MAX_FILES}개까지)` };
      if (files.reduce((t, f) => t + f.size, 0) > MAX_TOTAL) return { ok: false, message: '스킬이 너무 커요 (3MB 까지)' };
      cpSync(abs, dir, { recursive: true, filter: (p) => !path.basename(p).startsWith('.') });
    }
    const skillMd = path.join(dir, 'SKILL.md');
    if (!existsSync(skillMd)) throw new Error('SKILL.md 가 없어요');
    // 추천 목록에 있는 스킬인데 폴더에 라이선스 파일이 없으면 원 저장소 라이선스를 함께 넣는다(MIT 등 저작권 표시)
    const reg = registry().find((e) => e.url === src);
    if (reg?.licenseUrl && !['LICENSE', 'LICENSE.txt', 'LICENSE.md'].some((f) => existsSync(path.join(dir, f)))) {
      try {
        const r = await fetch(reg.licenseUrl, { signal: AbortSignal.timeout(15_000) });
        if (r.ok) writeFileSync(path.join(dir, 'LICENSE'), Buffer.from(await r.arrayBuffer()));
      } catch {
        // 라이선스를 못 받아도 미리 보기는 이어 간다
      }
    }
    const text = readFileSync(skillMd, 'utf-8');
    const fm = frontmatter(text);
    const name = (fm.name ?? path.basename(src)).toLowerCase();
    if (!NAME_RE.test(name)) throw new Error(`스킬 이름 "${fm.name ?? ''}" 은 영문 소문자·숫자·- 만 쓸 수 있어요`);
    const files = walk(dir);
    const lic = ['LICENSE', 'LICENSE.txt', 'LICENSE.md'].map((f) => path.join(dir, f)).find((f) => existsSync(f));
    const preview: SkillPreview = {
      token,
      name,
      description: fm.description ?? '',
      source: src,
      files: files.map((f) => ({ path: f.rel, size: f.size, script: SCRIPT_RE.test(f.rel) })),
      skillMd: text.slice(0, 20_000),
      license: lic ? readFileSync(lic, 'utf-8').slice(0, 1200) : undefined,
      exists: existsSync(path.join(skillsDir(), name)),
      builtin: builtinNames().includes(name),
    };
    staged.set(token, { dir, info: preview });
    return { ok: true, preview };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    return { ok: false, message: e instanceof Error ? e.message : '가져오지 못했어요' };
  }
}

export function installSkill(token: string): { ok: boolean; message: string; name?: string } {
  const s = staged.get(String(token));
  if (!s || !cfg) return { ok: false, message: '미리 보기를 다시 해 주세요' };
  if (s.info.builtin) return { ok: false, message: '기본 스킬과 같은 이름이라 넣을 수 없어요' };
  const dst = path.join(skillsDir(), s.info.name);
  try {
    rmSync(dst, { recursive: true, force: true });
    cpSync(s.dir, dst, { recursive: true });
    rmSync(s.dir, { recursive: true, force: true });
    staged.delete(String(token));
  } catch {
    return { ok: false, message: '스킬을 넣지 못했어요' };
  }
  return { ok: true, message: `${s.info.name} 스킬을 넣었어요. 조직 탭에서 쓸 역할을 골라 주세요`, name: s.info.name };
}

export async function removeSkill(name: string): Promise<{ ok: boolean; message: string }> {
  if (!cfg || !NAME_RE.test(name)) return { ok: false, message: '스킬 이름을 읽지 못했어요' };
  if (builtinNames().includes(name)) return { ok: false, message: '기본 스킬은 지울 수 없어요 (역할에서 빼면 쓰지 않아요)' };
  const dir = path.join(skillsDir(), name);
  if (!existsSync(dir)) return { ok: false, message: '그 스킬이 없어요' };
  rmSync(dir, { recursive: true, force: true });
  for (const role of Object.keys(roleMap)) if (roleMap[role].includes(name)) await setRoleSkills(role, roleMap[role].filter((n) => n !== name));
  return { ok: true, message: `${name} 스킬을 지웠어요` };
}

// ---------- 문서 도구(파이썬) ----------
let installing = false;
let lastLog = '';

function run(cmd: string, args: string[], onLine: (s: string) => void): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
    const feed = (d: Buffer) => {
      for (const l of String(d).split('\n')) if (l.trim()) onLine(l.trim());
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('close', (c) => resolve(c ?? 1));
    p.on('error', () => resolve(1));
  });
}

export async function toolsStatus(): Promise<ToolsStatus> {
  if (!cfg) return { installed: false, installing: false, packages: [] };
  const py = ranoPython(cfg);
  if (!py) return { installed: false, installing, packages: [], log: lastLog || undefined };
  const lines: string[] = [];
  await run(py, ['-c', `import importlib.metadata as m\nfor p in ${JSON.stringify(TOOL_PACKAGES)}:\n  try: print(p, m.version(p))\n  except Exception: print(p, '-')`], (l) => lines.push(l));
  const packages = lines.map((l) => {
    const [name, ver] = l.split(' ');
    return { name, version: ver && ver !== '-' ? ver : undefined };
  });
  const bp = await (async () => {
    const l: string[] = [];
    await run(py, ['-c', 'import importlib.metadata as m; print(m.version("playwright"))'], (x) => l.push(x));
    return /^\d/.test(l[0] ?? '');
  })();
  return { installed: packages.length > 0 && packages.every((p) => p.version), installing, packages, python: py, browser: bp && browserInstalled(cfg), log: lastLog || undefined };
}

export async function installTools(onLine: (s: string) => void, kind: 'docs' | 'browser' = 'docs'): Promise<{ ok: boolean; message: string }> {
  if (!cfg) return { ok: false, message: '준비되지 않았어요' };
  if (installing) return { ok: false, message: '이미 설치하는 중이에요' };
  installing = true;
  lastLog = '';
  const log = (s: string) => {
    lastLog = s.slice(0, 300);
    onLine(s);
  };
  try {
    mkdirSync(path.dirname(toolsDir()), { recursive: true });
    if (!ranoPython(cfg)) {
      log('파이썬 작업 공간 만드는 중…');
      const c = await run('/usr/bin/python3', ['-m', 'venv', toolsDir()], log);
      if (c !== 0 || !ranoPython(cfg)) return { ok: false, message: '파이썬 작업 공간을 만들지 못했어요 (맥에 python3 가 있어야 해요. 없으면 "개발자 도구"를 설치해 주세요)' };
    }
    if (kind === 'browser') {
      log('웹 화면 확인 도구(playwright) 받는 중…');
      const c1 = await run(ranoPython(cfg)!, ['-m', 'pip', 'install', '--upgrade', 'playwright'], log);
      if (c1 !== 0) return { ok: false, message: '웹 화면 확인 도구를 받지 못했어요 (인터넷 연결을 확인해 주세요)' };
      log('브라우저(Chromium) 받는 중… 몇 분 걸릴 수 있어요');
      process.env.PLAYWRIGHT_BROWSERS_PATH = browsersDir(cfg);
      const c2 = await run(ranoPython(cfg)!, ['-m', 'playwright', 'install', 'chromium'], log);
      if (c2 !== 0) return { ok: false, message: '브라우저를 받지 못했어요 (인터넷 연결을 확인해 주세요)' };
      log('설치를 마쳤어요');
      return { ok: true, message: '웹 화면 확인 도구를 설치했어요. webapp-testing 스킬을 쓸 수 있어요' };
    }
    log(`문서 도구 받는 중… (${TOOL_PACKAGES.join(', ')})`);
    const c = await run(ranoPython(cfg)!, ['-m', 'pip', 'install', '--upgrade', ...TOOL_PACKAGES], log);
    if (c !== 0) return { ok: false, message: '문서 도구를 받지 못했어요 (인터넷 연결을 확인해 주세요)' };
    log('설치를 마쳤어요');
    return { ok: true, message: '문서 도구를 설치했어요. 이제 엑셀·워드·파워포인트·PDF 스킬을 쓸 수 있어요' };
  } finally {
    installing = false;
  }
}
