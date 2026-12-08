// 맞춤 조각 ③ 승인 규칙 보관 (0.9.24): 미션마다 "꼭 묻기"·"막기" 규칙을 더하고 빼고, 믿는 미션이 묻지 않는 꼴을 다시 묻게 끄고 켜요.
// 저장은 조직 관리(orgAdmin)가 rano.json 의 그 미션 approvalRules 만 바꿔서 해요.
//
// 라노의 구성안(propose → install)은 조이는 쪽만 할 수 있어요: 꼭 묻기 규칙 더하기, 막기 규칙 더하기, 묻지 않는 꼴 끄기.
// 규칙 빼기(remove)와 꼴 다시 켜기(setShape 의 on)는 구성안에서 닿는 길이 없어요. 사용자가 조직 탭에서 직접 누를 때만 써요.
import { randomUUID } from 'node:crypto';
import type { MissionApprovalRules, MissionRulesView, RanoUiEvent, RuleProposal, UserRule } from '../../shared/types.js';
import type { OrgAdminApi } from '../admin/orgAdmin.js';
import { emptyRules, isShapeKey, MAX_RULES, normalizeRule, RULE_TOOL_LABEL, ruleSummary, TRUST_SHAPES } from '../mission/userRules.js';

const KEEP_PROPOSALS = 20; // 기억해 둘 구성안 수
const WHY_MAX = 200;

export interface RuleServiceDeps {
  org: Pick<OrgAdminApi, 'getApprovalRules' | 'setApprovalRules'>;
  missions: () => { id: string; name: string; trusted: boolean }[];
  emit: (e: RanoUiEvent) => void;
}

type Result = { ok: boolean; message: string };
type Kind = 'ask' | 'deny';
const KIND_LABEL: Record<Kind, string> = { ask: '꼭 묻기', deny: '막기' };
const isKind = (k: unknown): k is Kind => k === 'ask' || k === 'deny';

/** 꼴이 별표·빈칸뿐인지(모든 것에 걸리는 꼴) */
const onlyWild = (pattern: string) => pattern.replace(/[*\s/]/g, '') === '';

function oneLine(v: unknown, max: number): string {
  const t = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export class RuleService {
  private readonly proposals = new Map<string, RuleProposal>();
  private readonly pending = new Map<string, string>(); // 미션 → 아직 반영을 기다린다는 안내
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: RuleServiceDeps) {}

  /** 바꾸는 일은 하나씩 차례로 해요(읽고 고쳐 쓰는 사이에 다른 바꾸기가 끼지 않게) */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  private mission(id: unknown): { id: string; name: string; trusted: boolean } | null {
    if (typeof id !== 'string' || !id) return null;
    try {
      return this.deps.missions().find((m) => m.id === id) ?? null;
    } catch {
      return null;
    }
  }

  private rulesOf(id: string): MissionApprovalRules | null {
    try {
      return this.deps.org.getApprovalRules(id);
    } catch {
      return null;
    }
  }

  /** 모든 미션의 승인 규칙. 묻지 않는 꼴 스위치는 믿는 미션에만 채워요(on = 지금처럼 묻지 않음) */
  list(): MissionRulesView[] {
    let missions: { id: string; name: string; trusted: boolean }[] = [];
    try {
      missions = this.deps.missions();
    } catch {
      missions = [];
    }
    return missions.map((m) => {
      const r = this.rulesOf(m.id) ?? emptyRules();
      const pending = this.pending.get(m.id);
      return {
        missionId: m.id,
        missionName: m.name,
        trusted: !!m.trusted,
        ask: r.ask,
        deny: r.deny,
        shapes: m.trusted ? TRUST_SHAPES.map((s) => ({ key: s.key, label: s.label, hint: s.hint, on: !r.off.includes(s.key) })) : [],
        ...(pending ? { pending } : {}),
      };
    });
  }

  /** 기다리던 설정이 반영됐을 때(진행 중이던 과제가 끝남) 본체가 불러요: 안내를 지우고 화면에 알려요 */
  applied(missionId: string): void {
    if (this.pending.delete(missionId)) this.emitRules();
  }

  private emitRules() {
    try {
      this.deps.emit({ kind: 'rules', items: this.list() });
    } catch {
      // 화면에 못 알려도 저장은 됐어요
    }
  }

  /** 저장하고, 언제 반영되는지 안내를 붙여 돌려줘요 */
  private async save(missionId: string, next: MissionApprovalRules, did: string): Promise<Result> {
    let r;
    try {
      r = await this.deps.org.setApprovalRules(missionId, next);
    } catch {
      return { ok: false, message: '승인 규칙을 저장하지 못했어요. 잠시 뒤 다시 해 주세요' };
    }
    if (!r.ok) return { ok: false, message: r.message };
    // 바로 반영됐으면 안내를 지우고, 과제가 끝나기를 기다리거나 다시 시작해야 하면 그 안내를 남겨요
    if (r.needsRestart === false && /바로 반영/.test(r.message)) this.pending.delete(missionId);
    else if (r.needsRestart === true) this.pending.set(missionId, '앱을 다시 시작하면 반영돼요');
    else if (r.needsRestart === false) this.pending.set(missionId, '진행 중인 과제가 끝나면 반영돼요');
    this.emitRules();
    return { ok: true, message: `${did} ${r.message}` };
  }

  /** 규칙을 더할 수 있는지 살펴요(더하기와 구성안 만들기가 함께 써요) */
  private checkAdd(missionId: unknown, kind: unknown, input: unknown): { ok: true; missionId: string; missionName: string; kind: Kind; rule: UserRule; rules: MissionApprovalRules } | { ok: false; message: string } {
    const m = this.mission(missionId);
    if (!m) return { ok: false, message: '그 미션을 찾을 수 없어요' };
    if (!isKind(kind)) return { ok: false, message: '규칙 종류는 꼭 묻기(ask)와 막기(deny)뿐이에요' };
    const n = normalizeRule(input);
    if (!n.ok) return { ok: false, message: n.message };
    if (kind === 'deny' && onlyWild(n.rule.pattern)) return { ok: false, message: '막기 규칙의 꼴이 별표뿐이면 모든 일이 막혀요. 막을 낱말이나 경로를 적어 주세요' };
    const rules = this.rulesOf(m.id);
    if (!rules) return { ok: false, message: '그 미션의 설정을 읽지 못했어요' };
    if (rules[kind].some((r) => r.name === n.rule.name)) return { ok: false, message: `${KIND_LABEL[kind]}에 같은 이름의 규칙 「${n.rule.name}」이 이미 있어요` };
    if (rules[kind].length >= MAX_RULES) return { ok: false, message: `${KIND_LABEL[kind]} 규칙은 미션마다 ${MAX_RULES}개까지 둘 수 있어요` };
    return { ok: true, missionId: m.id, missionName: m.name, kind, rule: n.rule, rules };
  }

  /** 규칙 하나 더하기(조이는 쪽) */
  add(missionId: string, kind: Kind, rule: unknown): Promise<Result> {
    return this.serial(async () => {
      const c = this.checkAdd(missionId, kind, rule);
      if (!c.ok) return c;
      const next: MissionApprovalRules = { ...c.rules, [c.kind]: [...c.rules[c.kind], c.rule] };
      return this.save(c.missionId, next, `${KIND_LABEL[c.kind]} 규칙 「${c.rule.name}」을 넣었어요.`);
    });
  }

  /** 규칙 하나 빼기(푸는 쪽). 사용자가 조직 탭에서 직접 누를 때만 써요 */
  remove(missionId: string, kind: Kind, name: string): Promise<Result> {
    return this.serial(async () => {
      const m = this.mission(missionId);
      if (!m) return { ok: false, message: '그 미션을 찾을 수 없어요' };
      if (!isKind(kind)) return { ok: false, message: '규칙 종류는 꼭 묻기(ask)와 막기(deny)뿐이에요' };
      const rules = this.rulesOf(m.id);
      if (!rules) return { ok: false, message: '그 미션의 설정을 읽지 못했어요' };
      if (typeof name !== 'string' || !rules[kind].some((r) => r.name === name)) return { ok: false, message: '그 이름의 규칙을 찾을 수 없어요' };
      const next: MissionApprovalRules = { ...rules, [kind]: rules[kind].filter((r) => r.name !== name) };
      return this.save(m.id, next, `${KIND_LABEL[kind]} 규칙 「${name}」을 뺐어요.`);
    });
  }

  /** 꼴 스위치를 바꿀 수 있는지 살펴요 */
  private checkShape(missionId: unknown, key: unknown): { ok: true; missionId: string; missionName: string; key: string; label: string; rules: MissionApprovalRules } | { ok: false; message: string } {
    const m = this.mission(missionId);
    if (!m) return { ok: false, message: '그 미션을 찾을 수 없어요' };
    if (!m.trusted) return { ok: false, message: '묻지 않는 꼴 스위치는 믿는 미션에만 있어요' };
    if (!isShapeKey(key)) return { ok: false, message: '그런 꼴은 없어요' };
    const rules = this.rulesOf(m.id);
    if (!rules) return { ok: false, message: '그 미션의 설정을 읽지 못했어요' };
    return { ok: true, missionId: m.id, missionName: m.name, key, label: TRUST_SHAPES.find((s) => s.key === key)?.label ?? key, rules };
  }

  /** 묻지 않는 꼴을 꺼서 다시 묻게 해요(조이는 쪽) */
  private shapeOff(missionId: unknown, key: unknown): Promise<Result> {
    return this.serial(async () => {
      const c = this.checkShape(missionId, key);
      if (!c.ok) return c;
      if (c.rules.off.includes(c.key)) return { ok: true, message: `‘${c.label}’은(는) 이미 다시 묻게 되어 있어요` };
      return this.save(c.missionId, { ...c.rules, off: [...c.rules.off, c.key] }, `‘${c.label}’을(를) 다시 묻게 했어요.`);
    });
  }

  /** 꺼 둔 꼴을 다시 켜서 묻지 않게 해요(푸는 쪽). setShape 에서만 불러요 */
  private shapeOn(missionId: unknown, key: unknown): Promise<Result> {
    return this.serial(async () => {
      const c = this.checkShape(missionId, key);
      if (!c.ok) return c;
      if (!c.rules.off.includes(c.key)) return { ok: true, message: `‘${c.label}’은(는) 이미 묻지 않게 되어 있어요` };
      return this.save(c.missionId, { ...c.rules, off: c.rules.off.filter((k) => k !== c.key) }, `‘${c.label}’을(를) 다시 묻지 않게 했어요.`);
    });
  }

  /** 묻지 않는 꼴 켜고 끄기(on = 묻지 않음). 사용자가 조직 탭에서 직접 누를 때만 써요 */
  setShape(missionId: string, key: string, on: boolean): Promise<Result> {
    if (typeof on !== 'boolean') return Promise.resolve({ ok: false, message: '켤지 끌지를 알 수 없어요' });
    return on ? this.shapeOn(missionId, key) : this.shapeOff(missionId, key);
  }

  /**
   * 구성안 카드 만들기. 아무것도 저장하지 않고 기억만 해 두었다가(스무 개까지) 사용자가 [넣기]를 누르면 install 이 넣어요.
   * 조이는 쪽 세 가지(ask·deny·shapeOff)만 받아요. 그 밖의 종류(빼기·다시 켜기 등)는 거절해요.
   */
  propose(input: unknown, why: string): { ok: true; proposal: RuleProposal } | { ok: false; message: string } {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: '구성안 내용이 비어 있어요' };
      const i = input as Record<string, unknown>;
      const reason = oneLine(why, WHY_MAX);
      let proposal: RuleProposal;
      if (i.kind === 'ask' || i.kind === 'deny') {
        const pattern = typeof i.pattern === 'string' ? i.pattern : '';
        const name = typeof i.name === 'string' && i.name.trim() ? i.name : oneLine(pattern, 40);
        const c = this.checkAdd(i.missionId, i.kind, { name, tool: i.tool, pattern });
        if (!c.ok) return c;
        proposal = { token: randomUUID(), missionId: c.missionId, missionName: c.missionName, kind: c.kind, rule: c.rule, summary: ruleSummary(c.kind, c.rule), why: reason };
      } else if (i.kind === 'shapeOff') {
        const c = this.checkShape(i.missionId, i.shapeKey);
        if (!c.ok) return c;
        if (c.rules.off.includes(c.key)) return { ok: false, message: `‘${c.label}’은(는) 이미 다시 묻게 되어 있어요` };
        proposal = { token: randomUUID(), missionId: c.missionId, missionName: c.missionName, kind: 'shapeOff', shapeKey: c.key, shapeLabel: c.label, summary: `‘${c.label}’을(를) 다시 물어요`, why: reason };
      } else {
        return { ok: false, message: '구성안으로는 조이는 것만 할 수 있어요: 꼭 묻기(ask), 막기(deny), 묻지 않는 꼴 끄기(shapeOff). 규칙을 빼거나 꼴을 다시 켜는 것은 사용자가 조직 › 맞춤에서 직접 해요' };
      }
      this.proposals.set(proposal.token, proposal);
      while (this.proposals.size > KEEP_PROPOSALS) {
        const oldest = this.proposals.keys().next().value;
        if (oldest === undefined) break;
        this.proposals.delete(oldest);
      }
      try {
        this.deps.emit({ kind: 'ruleProposal', proposal, at: new Date().toISOString() });
      } catch {
        // 화면에 못 알려도 구성안은 기억해 둬요
      }
      return { ok: true, proposal };
    } catch {
      return { ok: false, message: '구성안을 만들지 못했어요' };
    }
  }

  /**
   * 구성안 카드의 [넣기]. 구성안에 적힌 대로 규칙을 더하거나(add) 꼴을 꺼요(shapeOff). 이 두 가지 말고는 부르지 않아요.
   * 넣은 구성안은 지워서 한 번만 쓸 수 있어요.
   */
  async install(token: string): Promise<Result> {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '이 구성안은 더 쓸 수 없어요. 라노에게 다시 만들어 달라고 해 주세요' };
    let r: Result;
    if ((p.kind === 'ask' || p.kind === 'deny') && p.rule) r = await this.add(p.missionId, p.kind, p.rule);
    else if (p.kind === 'shapeOff' && p.shapeKey) r = await this.shapeOff(p.missionId, p.shapeKey);
    else r = { ok: false, message: '이 구성안은 넣을 수 없어요' };
    if (r.ok) this.proposals.delete(token);
    return r;
  }

  /** 미션마다 규칙을 글로 풀어요(라노의 rules_show 도구) */
  describe(): string {
    const items = this.list();
    if (!items.length) return '미션이 없어요';
    return items
      .map((m) => {
        const lines = [`■ ${m.missionName} (${m.missionId})${m.trusted ? ' · 믿는 미션' : ''}`];
        if (!m.ask.length && !m.deny.length) lines.push('  맞춤 규칙 없음');
        for (const r of m.ask) lines.push(`  꼭 묻기 「${r.name}」: ${RULE_TOOL_LABEL[r.tool]} · ${r.pattern}`);
        for (const r of m.deny) lines.push(`  막기 「${r.name}」: ${RULE_TOOL_LABEL[r.tool]} · ${r.pattern}`);
        const off = m.shapes.filter((s) => !s.on);
        if (m.trusted) lines.push(off.length ? `  다시 묻게 끈 꼴: ${off.map((s) => `${s.label}(${s.key})`).join(', ')}` : '  묻지 않는 꼴은 모두 켜져 있어요');
        if (m.pending) lines.push(`  안내: ${m.pending}`);
        return lines.join('\n');
      })
      .join('\n\n');
  }
}
