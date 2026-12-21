// 요령 고침안 (0.9.33, 2026-12-21 사용자 결정): 일하는 방식을 적은 글(역할 글 본문·팀 표)을 고치자는 안을 대화 카드로 보여 주고,
// 사용자가 카드에서 [반영]을 눌러야 그 글을 고쳐요. 승인함에는 쌓지 않아요(급한 카드와 섞이지 않게).
//
// 누가 내나: ① 라노 — 사용자가 일하는 방식을 바로잡는 말을 했을 때 ② 리더 — 과제를 끝낼 때, 같은 걸림이 지난 과제에도 있었을 때(한 과제에 한 장).
// 지키는 선: 역할 글은 본문만 바꿔요(맨 위 --- 사이의 이름·도구·모델 줄은 앱이 그대로 둬요). 라노 데이터 폴더 밖의 역할(회사 공용 역할 폴더)은 고치지 않아요.
// 승인 규칙·권한은 이 길로 바꿀 수 없어요(그건 앱의 판단 코드와 조직 탭 설정이 정해요. 글에 무엇을 적든 앱이 묻던 일은 그대로 물어요).
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MissionConfig, RanoConfig, RanoUiEvent, RoleFixProposal } from '../../shared/types.js';
import { englishFields } from '../mission/koreanCheck.js';
import { findRoleFile, isOwnRoleFile } from '../mission/roles.js';

const KEEP_PROPOSALS = 30;
const MAX_TEXT = 20000; // 새 글 길이 한도
const MAX_WHY = 300;
const MAX_EVIDENCE = 600;
const KEEP_REJECTED = 200;
/** 미션 기억 폴더에 남기는 기록 파일(리더가 다음에 읽고 같은 안을 다시 내지 않게) */
export const ROLE_FIX_LOG = '고침안-기록.md';

type Result = { ok: boolean; message: string };
type ProposeResult = { ok: true; proposal: RoleFixProposal } | { ok: false; message: string };

export interface RoleFixInput {
  missionId: string;
  target: string; // 'team' 또는 역할 이름
  newText: string; // 고친 뒤의 글 전체(역할은 본문만)
  why: string; // 왜 고치는지 한두 문장
  evidence: string; // 근거: 어느 과제에서 어떤 말·어떤 걸림이 있었는지
  from: 'rano' | 'leader';
  taskId?: string; // 리더가 낸 안이면 그 과제
}

export interface RoleFixDeps {
  config: () => RanoConfig;
  emit: (e: RanoUiEvent) => void;
  now?: () => Date;
}

const SECRET_LIKE = /(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(password|passwd|비밀번호|token|토큰|secret|api[_-]?key)\s*[:=]\s*[^\s"'`]{8,})/i;

function clean(v: unknown, max: number): string {
  // 보이지 않는 조종 글자(줄바꿈은 두고)를 빈칸으로
  const CONTROL = new RegExp('[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029]', 'g');
  const t = typeof v === 'string' ? v.replace(CONTROL, ' ').replace(/[ \t]+/g, ' ').trim() : '';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** 역할 파일 글을 맨 위 설정 줄(--- … ---)과 본문으로 나눠요 */
export function splitRoleText(text: string): { front: string; body: string } {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---\n[\s\S]*?\n---\n?/.exec(src);
  return m ? { front: m[0].endsWith('\n') ? m[0] : `${m[0]}\n`, body: src.slice(m[0].length) } : { front: '', body: src };
}

const fingerprint = (missionId: string, target: string, after: string) => createHash('sha256').update(`${missionId}\n${target}\n${after}`).digest('hex').slice(0, 24);

export class RoleFixService {
  private readonly proposals = new Map<string, RoleFixProposal & { file: string; fp: string }>();
  private readonly taskUsed = new Set<string>(); // 리더가 이 과제에서 이미 한 장 냈는지

  constructor(private readonly deps: RoleFixDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private mission(id: unknown): MissionConfig | null {
    if (typeof id !== 'string' || !id) return null;
    try {
      return this.deps.config().missions.find((m) => m.id === id) ?? null;
    } catch {
      return null;
    }
  }

  private stateFile(): string {
    return path.join(this.deps.config().runsDir, 'role-fixes.json');
  }

  private rejected(): string[] {
    try {
      const j = JSON.parse(readFileSync(this.stateFile(), 'utf-8')) as { rejected?: unknown };
      return Array.isArray(j.rejected) ? j.rejected.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  private addRejected(fp: string): void {
    try {
      const list = [...this.rejected().filter((x) => x !== fp), fp].slice(-KEEP_REJECTED);
      mkdirSync(path.dirname(this.stateFile()), { recursive: true });
      writeFileSync(this.stateFile(), JSON.stringify({ rejected: list }, null, 2));
    } catch {
      // 기억하지 못해도 버리기는 된다
    }
  }

  /** 고칠 글 찾기: 팀 표(미션 홈의 team.md) 또는 이 미션이 쓰는 역할의 글(라노 데이터 폴더 안의 것만) */
  private locate(mission: MissionConfig, target: string): { ok: true; file: string; text: string; label: string; isRole: boolean } | { ok: false; message: string } {
    const config = this.deps.config();
    if (target === 'team') {
      const file = path.join(mission.home, 'team.md');
      try {
        return { ok: true, file, text: readFileSync(file, 'utf-8'), label: '팀 표', isRole: false };
      } catch {
        return { ok: false, message: '이 미션의 팀 표(team.md)를 찾지 못했어요.' };
      }
    }
    if (!/^[A-Za-z0-9][\w.-]*$/.test(target) || !mission.roles.includes(target)) {
      return { ok: false, message: `'${target.slice(0, 40)}' 은(는) 이 미션의 역할이 아니에요. target 은 team 또는 이 미션의 역할 이름(${mission.roles.join(', ') || '없음'})이어야 해요.` };
    }
    const found = findRoleFile(mission, target);
    if (!found) return { ok: false, message: `'${target}' 역할 글을 찾지 못했어요.` };
    if (!isOwnRoleFile(config, found.file)) {
      return { ok: false, message: `'${target}' 은(는) 라노 데이터 폴더 밖의 역할(회사 공용 역할)이라 고칠 수 없어요. 이 미션에서만 달리 하게 하려면 팀 표(target: team)에 덧붙이는 안으로 올려 주세요.` };
    }
    return { ok: true, file: found.file, text: found.text, label: `역할 글: ${target}`, isRole: true };
  }

  /** 이 글을 지금 읽어 볼 때(라노의 role_text_show 도구, 리더는 파일을 직접 읽어요). 역할은 본문만 돌려줘요 */
  show(missionId: string, target: string): Result {
    const mission = this.mission(missionId);
    if (!mission) return { ok: false, message: `'${String(missionId).slice(0, 40)}' 미션을 찾지 못했어요.` };
    const loc = this.locate(mission, String(target ?? ''));
    if (!loc.ok) return loc;
    const body = loc.isRole ? splitRoleText(loc.text).body : loc.text;
    return { ok: true, message: `[${mission.name} · ${loc.label}] 지금 글(고침안의 newText 에는 이 글을 고친 "전체"를 넣어요):\n\n${body}` };
  }

  /** 고침안 카드 만들기. 아무것도 고치지 않고 기억만 해 두었다가, 사용자가 [반영]을 누르면 apply 가 고쳐요 */
  propose(input: RoleFixInput): ProposeResult {
    try {
      const mission = this.mission(input?.missionId);
      if (!mission) return { ok: false, message: `'${String(input?.missionId ?? '').slice(0, 40)}' 미션을 찾지 못했어요.` };
      const from = input.from === 'leader' ? 'leader' : 'rano';
      const taskKey = from === 'leader' && input.taskId ? `${mission.id}:${input.taskId}` : '';
      if (taskKey && this.taskUsed.has(taskKey)) return { ok: false, message: '고침안은 한 과제에 한 장까지예요. 더 고칠 점은 보고에 "고치면 좋을 점"으로 적어 주세요.' };
      const loc = this.locate(mission, String(input.target ?? ''));
      if (!loc.ok) return loc;

      const why = clean(input.why, MAX_WHY);
      const evidence = clean(input.evidence, MAX_EVIDENCE);
      if (!why) return { ok: false, message: '왜 고치는지(why)를 한두 문장으로 적어 주세요.' };
      if (!evidence) return { ok: false, message: '근거(evidence)를 적어 주세요: 어느 과제에서 어떤 말이나 어떤 걸림이 있었는지.' };
      const eng = englishFields({ '왜(why)': why, '근거(evidence)': evidence });
      if (eng.length) return { ok: false, message: `${eng.join(', ')} 을(를) 한국어로 다시 적어 주세요. 사용자가 읽는 카드예요.` };

      const raw = typeof input.newText === 'string' ? input.newText.replace(/\r\n/g, '\n') : '';
      if (!raw.trim()) return { ok: false, message: '고친 뒤의 글 전체(newText)가 비어 있어요.' };
      if (raw.length > MAX_TEXT) return { ok: false, message: `고친 글이 너무 길어요(${raw.length}자). ${MAX_TEXT}자까지 돼요.` };
      if (SECRET_LIKE.test(raw)) return { ok: false, message: '고친 글에 비밀 값으로 보이는 글자가 있어요. 비밀 값은 빼고 다시 올려 주세요.' };

      let before = loc.text.replace(/\r\n/g, '\n');
      let after: string;
      if (loc.isRole) {
        if (/^\s*---/.test(raw)) return { ok: false, message: '역할 글은 본문만 고칠 수 있어요. 맨 위 --- 사이의 줄(이름·도구·모델)은 빼고 본문 전체만 newText 에 넣어 주세요.' };
        const { front, body } = splitRoleText(before);
        before = front + body;
        after = `${front}${raw.trim()}\n`;
      } else {
        after = `${raw.trim()}\n`;
      }
      if (after.trim() === before.trim()) return { ok: false, message: '지금 글과 같아요. 바뀐 곳이 없어요.' };
      const fp = fingerprint(mission.id, input.target, after.trim());
      if (this.rejected().includes(fp)) return { ok: false, message: '사용자가 전에 버린 고침안과 같아요. 다시 올리지 않아요.' };

      const config = this.deps.config();
      const sharedWith = loc.isRole ? config.missions.filter((m) => m.id !== mission.id && m.roles.includes(input.target) && findRoleFile(m, input.target)?.file === loc.file).map((m) => m.name) : [];
      const proposal: RoleFixProposal & { file: string; fp: string } = {
        token: randomUUID(),
        missionId: mission.id,
        missionName: mission.name,
        target: input.target,
        targetLabel: loc.label,
        sharedWith,
        before,
        after,
        why,
        evidence,
        from,
        file: loc.file,
        fp,
      };
      this.proposals.set(proposal.token, proposal);
      while (this.proposals.size > KEEP_PROPOSALS) {
        const oldest = this.proposals.keys().next().value;
        if (oldest === undefined) break;
        this.proposals.delete(oldest);
      }
      if (taskKey) this.taskUsed.add(taskKey);
      const { file: _file, fp: _fp, ...view } = proposal;
      try {
        this.deps.emit({ kind: 'roleFixProposal', proposal: view, at: this.now().toISOString() });
      } catch {
        // 화면에 못 알려도 고침안은 기억해 둬요
      }
      return { ok: true, proposal: view };
    } catch {
      return { ok: false, message: '고침안을 만들지 못했어요.' };
    }
  }

  private record(p: { missionId: string; targetLabel: string; why: string }, verdict: '반영' | '버림'): void {
    try {
      const mission = this.mission(p.missionId);
      if (!mission) return;
      const dir = path.join(mission.home, 'memory');
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, ROLE_FIX_LOG);
      const d = this.now();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!existsSync(file)) writeFileSync(file, '# 요령 고침안 기록\n\n사용자가 반영하거나 버린 고침안이에요. 버린 것과 같은 안은 다시 올리지 않아요.\n\n');
      appendFileSync(file, `- ${day} ${verdict} · ${p.targetLabel} · ${p.why.replace(/\n/g, ' ')}\n`);
    } catch {
      // 기록을 못 남겨도 반영·버리기는 된다
    }
  }

  /** 카드의 [반영]: 그 글을 고친 글로 바꿔요. 카드를 만든 뒤 글이 달라졌으면 고치지 않아요 */
  async apply(token: string): Promise<Result> {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '이 고침안은 더 쓸 수 없어요(앱을 다시 켰거나 이미 처리했어요). 필요하면 다시 만들어 달라고 해 주세요.' };
    try {
      const mission = this.mission(p.missionId);
      if (!mission) return { ok: false, message: '그 미션을 찾지 못했어요.' };
      const loc = this.locate(mission, p.target);
      if (!loc.ok) return loc;
      if (loc.file !== p.file) return { ok: false, message: '그 사이 고칠 글의 위치가 바뀌었어요. 다시 만들어 달라고 해 주세요.' };
      if (loc.text.replace(/\r\n/g, '\n').trim() !== p.before.trim()) return { ok: false, message: '카드를 만든 뒤에 그 글이 바뀌었어요. 지금 글을 기준으로 다시 만들어 달라고 해 주세요.' };
      const tmp = `${p.file}.${randomUUID().slice(0, 8)}.tmp`;
      writeFileSync(tmp, p.after);
      renameSync(tmp, p.file);
      this.proposals.delete(token);
      this.record(p, '반영');
      return { ok: true, message: `${p.targetLabel}을(를) 고쳤어요. 다음 과제부터 적용돼요(돌고 있는 과제는 그대로 끝내요).` };
    } catch {
      return { ok: false, message: '글을 고치지 못했어요. 잠시 뒤 다시 해 주세요.' };
    }
  }

  /** 카드의 [버리기]: 아무것도 고치지 않고, 같은 안이 다시 올라오지 않게 적어 둬요 */
  async dismiss(token: string): Promise<Result> {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '이 고침안은 이미 처리했어요.' };
    this.proposals.delete(token);
    this.addRejected(p.fp);
    this.record(p, '버림');
    return { ok: true, message: '버렸어요. 같은 안은 다시 올리지 않아요.' };
  }
}

// 리더 도구(미션 대화마다 따로 만들어짐)가 앱에 하나뿐인 이 보관소를 찾는 길
let shared: RoleFixService | null = null;
export function setRoleFixService(s: RoleFixService | null): void {
  shared = s;
}
export function roleFixService(): RoleFixService | null {
  return shared;
}
