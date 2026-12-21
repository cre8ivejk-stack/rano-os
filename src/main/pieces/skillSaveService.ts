// 스킬 저장 제안 (2026-12-21 사용자 결정): 같은 종류의 일을 두 번 이상 잘 끝낸 리더가 "이 방법을 스킬로 저장할까요?" 카드를 대화에 내요.
// 사용자가 카드에서 [저장]을 눌러야 스킬 보관함(데이터 폴더 skills/<이름>)에 들어가요. 승인함에는 쌓지 않아요(요령 고침안과 같은 길).
//
// 언제 내나: 리더가 보고 직전에, 이번 일이 막힘·반려·수정 요청 없이 끝났고 지난 보고에 같은 종류의 일을 잘 끝낸 기록이 있을 때. 한 과제에 한 장.
// 지키는 선: 이미 있는 스킬(기본 스킬 포함)은 덮어쓰지 않아요. 스킬은 SKILL.md 한 장만 만들고 실행 파일은 넣지 않아요.
// 저장한 스킬은 "직접 만듦" 표시(폴더 안 .rano-made)가 붙고, 모든 리더·팀원의 스킬 목록에 떠서 필요할 때 골라 써요.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MissionConfig, RanoConfig, RanoUiEvent, SkillSaveProposal } from '../../shared/types.js';
import { englishFields } from '../mission/koreanCheck.js';

const KEEP_PROPOSALS = 30;
const KEEP_REJECTED = 200;
const MAX_BODY = 20000;
const MAX_DESC = 200;
const MAX_WHY = 300;
const MAX_EVIDENCE = 600;
const NAME_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
/** 직접 만든 스킬 표시 파일(점으로 시작해 스킬 목록·가져오기에는 보이지 않아요) */
export const MADE_MARK = '.rano-made';
/** 미션 기억 폴더에 남기는 기록 파일(리더가 다음에 읽고 버린 안을 다시 내지 않게) */
export const SKILL_SAVE_LOG = '스킬저장-기록.md';

type Result = { ok: boolean; message: string };
type ProposeResult = { ok: true; proposal: SkillSaveProposal } | { ok: false; message: string };

export interface SkillSaveInput {
  missionId: string;
  taskId?: string;
  name: string; // 스킬 이름(영문 소문자·숫자·-)
  description: string; // 한 줄 설명: 어떤 일에 쓰는지
  body: string; // SKILL.md 본문(맨 위 --- 설정 줄 없이)
  why: string;
  evidence: string; // 근거: 어느 과제들에서 잘 끝났는지
}

export interface SkillSaveDeps {
  config: () => RanoConfig;
  emit: (e: RanoUiEvent) => void;
  now?: () => Date;
}

const SECRET_LIKE = /(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(password|passwd|비밀번호|token|토큰|secret|api[_-]?key)\s*[:=]\s*[^\s"'`]{8,})/i;

function clean(v: unknown, max: number, oneLine = false): string {
  const CONTROL = new RegExp('[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029]', 'g');
  let t = typeof v === 'string' ? v.replace(CONTROL, ' ') : '';
  if (oneLine) t = t.replace(/\n/g, ' ');
  t = t.replace(/[ \t]+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** 저장할 SKILL.md 전체 글(설정 줄 + 본문) */
export function skillMarkdown(name: string, description: string, body: string): string {
  const desc = description.replace(/["\n]/g, ' ').replace(/\s+/g, ' ').trim();
  return `---\nname: ${name}\ndescription: ${desc}\n---\n${body.trim()}\n`;
}

const fingerprint = (name: string, text: string) => createHash('sha256').update(`${name}\n${text.trim()}`).digest('hex').slice(0, 24);

export class SkillSaveService {
  private readonly proposals = new Map<string, SkillSaveProposal & { fp: string }>();
  private readonly taskUsed = new Set<string>();

  constructor(private readonly deps: SkillSaveDeps) {}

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

  private skillsDir(): string {
    return path.join(this.deps.config().rootDir, 'skills');
  }

  private stateFile(): string {
    return path.join(this.deps.config().runsDir, 'skill-saves.json');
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

  /** 제안 카드 만들기. 아무것도 저장하지 않고 기억만 해 두었다가, 사용자가 [저장]을 누르면 save 가 넣어요 */
  propose(input: SkillSaveInput): ProposeResult {
    try {
      const mission = this.mission(input?.missionId);
      if (!mission) return { ok: false, message: `'${String(input?.missionId ?? '').slice(0, 40)}' 미션을 찾지 못했어요.` };
      const taskKey = input.taskId ? `${mission.id}:${input.taskId}` : '';
      if (taskKey && this.taskUsed.has(taskKey)) return { ok: false, message: '스킬 저장 제안은 한 과제에 한 장까지예요. 더 남길 만한 방법은 보고에 적어 주세요.' };

      const name = String(input.name ?? '').trim().toLowerCase();
      if (!NAME_RE.test(name)) return { ok: false, message: '스킬 이름(name)은 영문 소문자·숫자·- 로 2~61자여야 해요(예: weekly-status-report).' };
      if (existsSync(path.join(this.skillsDir(), name))) return { ok: false, message: `'${name}' 스킬이 이미 있어요. 다른 이름으로 내거나, 이미 있는 스킬로 되면 제안하지 않아요.` };
      if ([...this.proposals.values()].some((p) => p.name === name)) return { ok: false, message: `'${name}' 이름의 제안 카드가 이미 대화에 있어요.` };

      const description = clean(input.description, MAX_DESC, true);
      const why = clean(input.why, MAX_WHY);
      const evidence = clean(input.evidence, MAX_EVIDENCE);
      if (!description) return { ok: false, message: '한 줄 설명(description)을 적어 주세요: 어떤 일에 쓰는 스킬인지.' };
      if (!why) return { ok: false, message: '왜 남기면 좋은지(why)를 한두 문장으로 적어 주세요.' };
      if (!evidence) return { ok: false, message: '근거(evidence)를 적어 주세요: 어느 과제들에서 같은 일을 잘 끝냈는지.' };
      const eng = englishFields({ '한 줄 설명(description)': description, '왜(why)': why, '근거(evidence)': evidence });
      if (eng.length) return { ok: false, message: `${eng.join(', ')} 을(를) 한국어로 다시 적어 주세요. 사용자가 읽는 카드예요.` };

      const body = typeof input.body === 'string' ? input.body.replace(/\r\n/g, '\n').trim() : '';
      if (!body) return { ok: false, message: '스킬 본문(body)이 비어 있어요. 일하는 순서를 적어 주세요.' };
      if (body.length > MAX_BODY) return { ok: false, message: `스킬 본문이 너무 길어요(${body.length}자). ${MAX_BODY}자까지 돼요.` };
      if (/^---/.test(body)) return { ok: false, message: '본문에는 맨 위 --- 설정 줄을 넣지 않아요. 이름과 설명은 앱이 붙여요.' };
      if (SECRET_LIKE.test(body) || SECRET_LIKE.test(description)) return { ok: false, message: '스킬 글에 비밀 값으로 보이는 글자가 있어요. 비밀 값은 빼고 다시 올려 주세요.' };

      const skillMd = skillMarkdown(name, description, body);
      const fp = fingerprint(name, skillMd);
      if (this.rejected().includes(fp)) return { ok: false, message: '사용자가 전에 버린 제안과 같아요. 다시 올리지 않아요.' };

      const proposal: SkillSaveProposal & { fp: string } = {
        token: randomUUID(),
        missionId: mission.id,
        missionName: mission.name,
        name,
        description,
        skillMd,
        why,
        evidence,
        fp,
      };
      this.proposals.set(proposal.token, proposal);
      while (this.proposals.size > KEEP_PROPOSALS) {
        const oldest = this.proposals.keys().next().value;
        if (oldest === undefined) break;
        this.proposals.delete(oldest);
      }
      if (taskKey) this.taskUsed.add(taskKey);
      const { fp: _fp, ...view } = proposal;
      try {
        this.deps.emit({ kind: 'skillSaveProposal', proposal: view, at: this.now().toISOString() });
      } catch {
        // 화면에 못 알려도 제안은 기억해 둬요
      }
      return { ok: true, proposal: view };
    } catch {
      return { ok: false, message: '스킬 저장 제안을 만들지 못했어요.' };
    }
  }

  private record(p: { missionId: string; name: string; why: string }, verdict: '저장' | '버림'): void {
    try {
      const mission = this.mission(p.missionId);
      if (!mission) return;
      const dir = path.join(mission.home, 'memory');
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, SKILL_SAVE_LOG);
      const d = this.now();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!existsSync(file)) writeFileSync(file, '# 스킬 저장 기록\n\n사용자가 저장하거나 버린 스킬 저장 제안이에요. 버린 것과 같은 안은 다시 올리지 않아요.\n\n');
      appendFileSync(file, `- ${day} ${verdict} · ${p.name} · ${p.why.replace(/\n/g, ' ')}\n`);
    } catch {
      // 기록을 못 남겨도 저장·버리기는 된다
    }
  }

  /** 카드의 [저장]: 스킬 보관함에 SKILL.md 한 장으로 넣어요. 그 사이 같은 이름이 생겼으면 덮어쓰지 않아요 */
  async save(token: string): Promise<Result> {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '이 제안은 더 쓸 수 없어요(앱을 다시 켰거나 이미 처리했어요). 필요하면 다시 만들어 달라고 해 주세요.' };
    const dst = path.join(this.skillsDir(), p.name);
    if (existsSync(dst)) return { ok: false, message: `그 사이 '${p.name}' 스킬이 생겼어요. 덮어쓰지 않았어요.` };
    const tmp = path.join(this.skillsDir(), `.saving-${randomUUID().slice(0, 8)}`);
    try {
      mkdirSync(tmp, { recursive: true });
      writeFileSync(path.join(tmp, 'SKILL.md'), p.skillMd);
      writeFileSync(path.join(tmp, MADE_MARK), JSON.stringify({ savedAt: this.now().toISOString(), missionId: p.missionId }) + '\n');
      renameSync(tmp, dst);
    } catch {
      rmSync(tmp, { recursive: true, force: true });
      return { ok: false, message: '스킬을 저장하지 못했어요. 잠시 뒤 다시 해 주세요.' };
    }
    this.proposals.delete(token);
    this.record(p, '저장');
    return { ok: true, message: `${p.name} 스킬을 저장했어요. 다음 과제부터 리더와 팀원이 맞는 일에 골라 써요. 조직 탭 › 스킬에서 보거나 지울 수 있어요.` };
  }

  /** 카드의 [버리기]: 아무것도 저장하지 않고, 같은 안이 다시 올라오지 않게 적어 둬요 */
  async dismiss(token: string): Promise<Result> {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '이 제안은 이미 처리했어요.' };
    this.proposals.delete(token);
    this.addRejected(p.fp);
    this.record(p, '버림');
    return { ok: true, message: '버렸어요. 같은 안은 다시 올리지 않아요.' };
  }
}

// 리더 도구(미션 대화마다 따로 만들어짐)가 앱에 하나뿐인 이 보관소를 찾는 길
let shared: SkillSaveService | null = null;
export function setSkillSaveService(s: SkillSaveService | null): void {
  shared = s;
}
export function skillSaveService(): SkillSaveService | null {
  return shared;
}
