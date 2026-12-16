// 맞춤 조각 ② 때맞춰 하는 일 실행: 데이터 폴더 automations/<id>.json 에 자동 일을 하나씩 두고, 계기가 오면 정해진 행동을 해요.
// 규칙: 라노는 구성안만 내요. 사용자가 카드에서 [넣기]를 눌러야 저장되고, 끄기·지우기도 사용자가 화면에서 해요.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AutomationProposal, AutomationSpec, AutomationView, RanoUiEvent } from '../../shared/types.js';
import {
  actionText,
  allowRun,
  AUTOMATION_ID,
  buildAutoView,
  dailyDue,
  dueSlot,
  localDay,
  matches,
  MAX_AUTOMATIONS,
  newAutomationId,
  normalizeAutomation,
  presetSpec,
  AUTO_PRESETS,
  reviveAutomation,
  type AutoEvent,
} from './automationRules.js';

export interface AutomationDeps {
  rootDir: string; // 데이터 폴더. 자동 일은 그 아래 automations/<id>.json
  runsDir: string; // 실행 기록은 그 아래 automations-state.json (오늘 횟수, 마지막 결과, 매일 하는 일을 마지막으로 한 날)
  missionIds: () => string[];
  missionName: (id: string) => string;
  emit: (e: RanoUiEvent) => void;
  actions: {
    tellRano: (text: string) => void | Promise<void>;
    phone: (text: string) => Promise<boolean> | boolean; // false = 휴대폰이 연결돼 있지 않거나 보내지 못함
    todo: (missionId: string | null, title: string) => void; // 실패하면 던질 수 있어요
  };
  now?: () => Date; // 시험용 시계
  tickMs?: number; // 시계를 보는 간격 (기본 30초)
}

interface RunState {
  day: string;
  count: number;
  lastRunAt?: string;
  lastNote?: string;
  lastFiredDay?: string; // 매일 하는 일을 마지막으로 한 날
  lastFiredSlot?: string; // 그날 마지막으로 한 시각('HH:MM'). 하루 여러 번 하는 일에 써요
}

const KEEP_PROPOSALS = 20; // 기억해 둘 구성안 수
const MAX_FILE = 20_000; // 자동 일 파일 하나의 크기 한도(글자)
const MAX_STATE_FILE = 200_000;
const DEFAULT_TICK_MS = 30_000;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export class AutomationEngine {
  private readonly dir: string;
  private readonly stateFile: string;
  private readonly proposals = new Map<string, AutomationProposal>();
  private state: Record<string, RunState> = {};
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: AutomationDeps) {
    this.dir = path.join(deps.rootDir, 'automations');
    this.stateFile = path.join(deps.runsDir, 'automations-state.json');
    this.state = this.loadState();
  }

  private now(): Date {
    try {
      const d = this.deps.now?.();
      if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
    } catch {
      // 시계를 못 읽으면 지금 시각을 써요
    }
    return new Date();
  }

  // ---------- 자동 일 파일 ----------

  /** 저장된 자동 일을 모두 읽어요. 깨진 파일은 건너뛰어요(하나가 깨져도 나머지는 돌아가요) */
  private load(): AutomationSpec[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const specs: AutomationSpec[] = [];
    for (const name of names) {
      const spec = this.read(name.slice(0, -'.json'.length));
      if (spec) specs.push(spec);
    }
    return specs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(0, MAX_AUTOMATIONS);
  }

  /** 자동 일 하나 읽기. id 모양이 맞고, 파일 안의 id 가 파일 이름과 같아야 해요 */
  private read(id: string): AutomationSpec | null {
    if (typeof id !== 'string' || !AUTOMATION_ID.test(id)) return null;
    try {
      const raw = readFileSync(path.join(this.dir, `${id}.json`), 'utf-8');
      if (raw.length > MAX_FILE) return null;
      const r = reviveAutomation(JSON.parse(raw));
      return r.ok && r.spec.id === id ? r.spec : null;
    } catch {
      return null;
    }
  }

  private write(spec: AutomationSpec): void {
    mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${spec.id}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(spec, null, 2)}\n`, 'utf-8');
    renameSync(tmp, file);
  }

  // ---------- 실행 기록 ----------

  /** 실행 기록 읽기. 없거나 깨졌으면 빈 기록으로 시작해요 */
  private loadState(): Record<string, RunState> {
    const out: Record<string, RunState> = {};
    try {
      const raw = readFileSync(this.stateFile, 'utf-8');
      if (raw.length > MAX_STATE_FILE) return out;
      const o = JSON.parse(raw) as Record<string, unknown>;
      if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
      for (const [id, v] of Object.entries(o)) {
        if (!AUTOMATION_ID.test(id) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
        const s = v as Record<string, unknown>;
        const count = Number(s.count);
        const st: RunState = {
          day: typeof s.day === 'string' && DAY_KEY.test(s.day) ? s.day : '',
          count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
        };
        if (typeof s.lastRunAt === 'string' && !Number.isNaN(Date.parse(s.lastRunAt))) st.lastRunAt = s.lastRunAt;
        if (typeof s.lastNote === 'string') st.lastNote = s.lastNote.slice(0, 200);
        if (typeof s.lastFiredDay === 'string' && DAY_KEY.test(s.lastFiredDay)) st.lastFiredDay = s.lastFiredDay;
        if (typeof s.lastFiredSlot === 'string' && /^\d{2}:\d{2}$/.test(s.lastFiredSlot)) st.lastFiredSlot = s.lastFiredSlot;
        out[id] = st;
      }
    } catch {
      return {};
    }
    return out;
  }

  private saveState(): void {
    try {
      mkdirSync(this.deps.runsDir, { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf-8');
      renameSync(tmp, this.stateFile);
    } catch {
      // 기록을 못 남겨도 자동 일은 계속 돌아가요(기억은 켜져 있는 동안 남아 있어요)
    }
  }

  /** 그 자동 일의 오늘 기록. 날이 바뀌었으면 오늘 횟수를 0으로 되돌려요 */
  private stateFor(id: string, today: string): RunState {
    let st = this.state[id];
    if (!st) {
      st = { day: today, count: 0 };
      this.state[id] = st;
    } else if (st.day !== today) {
      st.day = today;
      st.count = 0;
    }
    return st;
  }

  // ---------- 화면 ----------

  private nameOf(spec: AutomationSpec): string | undefined {
    if (!spec.missionId) return undefined;
    try {
      return this.deps.missionName(spec.missionId);
    } catch {
      return spec.missionId;
    }
  }

  private view(spec: AutomationSpec, today: string): AutomationView {
    return buildAutoView(spec, this.state[spec.id], today, this.nameOf(spec));
  }

  /** 모든 자동 일(꺼 둔 것 포함), 만든 순서 */
  list(): AutomationView[] {
    const today = localDay(this.now());
    return this.load().map((s) => this.view(s, today));
  }

  private push(): void {
    try {
      this.deps.emit({ kind: 'automations', items: this.list() });
    } catch {
      // 화면에 못 보내도 자동 일은 계속 돌아가요
    }
  }

  // ---------- 구성안·넣기·켜고 끄기·지우기 ----------

  /** 구성안 만들기: 검사해서 카드로 보내요. 아무것도 저장하지 않아요 */
  propose(input: unknown, why: string): { ok: true; proposal: AutomationProposal } | { ok: false; message: string } {
    let ids: string[] = [];
    try {
      ids = this.deps.missionIds();
    } catch {
      ids = [];
    }
    const now = this.now();
    const r = normalizeAutomation(input, ids, now);
    if (!r.ok) return r;
    const reason = String(why ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    const proposal: AutomationProposal = {
      token: randomUUID(),
      spec: r.spec,
      view: buildAutoView(r.spec, undefined, localDay(now), this.nameOf(r.spec)),
      why: reason,
    };
    this.proposals.set(proposal.token, proposal);
    while (this.proposals.size > KEEP_PROPOSALS) {
      const oldest = this.proposals.keys().next().value;
      if (oldest === undefined) break;
      this.proposals.delete(oldest);
    }
    try {
      this.deps.emit({ kind: 'automationProposal', proposal, at: now.toISOString() });
    } catch {
      // 화면에 못 보내도 구성안은 남겨 둬요
    }
    return { ok: true, proposal };
  }

  /** 매일 하는 일을 오늘 시각이 지난 뒤에 넣거나 켰으면, 오늘 몫은 한 것으로 쳐서 바로 실행되지 않게 해요 */
  private skipTodayIfLate(spec: AutomationSpec): void {
    const now = this.now();
    const today = localDay(now);
    const on = { ...spec, on: true };
    if (!dailyDue(on, this.state[spec.id]?.lastFiredDay, now, this.state[spec.id]?.lastFiredSlot)) return;
    this.markFired(spec.id, today, dueSlot(on, now));
    this.saveState();
  }

  /** 매일 하는 일의 "이 시각 몫은 했음" 표시 */
  private markFired(id: string, today: string, slot: string | null): void {
    const st = this.stateFor(id, today);
    st.lastFiredDay = today;
    if (slot) st.lastFiredSlot = slot;
    else delete st.lastFiredSlot;
  }

  /** 준비된 자동 일 목록(화면용). 같은 이름이 이미 들어 있으면 added 가 참이에요 */
  presets(): { key: string; title: string; when: string; about: string; added: boolean }[] {
    const have = new Set(this.load().map((s) => s.title));
    return AUTO_PRESETS.map((p) => ({ key: p.key, title: p.title, when: `매일 ${p.time.split(',').join(', ')} 에`, about: p.about, added: have.has(p.title) }));
  }

  /** 사용자가 ‘맞춤’ 화면에서 준비된 자동 일의 [넣기]를 눌렀을 때 */
  installPreset(key: string): { ok: boolean; message: string } {
    const r = presetSpec(String(key ?? ''), this.now());
    if (!r.ok) return { ok: false, message: r.message };
    try {
      const all = this.load();
      if (all.some((s) => s.title === r.spec.title)) return { ok: false, message: `'${r.spec.title}'은 이미 들어 있어요.` };
      let count = 0;
      try {
        count = readdirSync(this.dir).filter((n) => n.endsWith('.json')).length;
      } catch {
        count = 0;
      }
      if (count >= MAX_AUTOMATIONS) return { ok: false, message: `자동 일은 ${MAX_AUTOMATIONS}개까지 넣을 수 있어요. 안 쓰는 것을 지운 뒤 다시 넣어 주세요.` };
      let id = r.spec.id;
      for (let i = 0; i < 5 && existsSync(path.join(this.dir, `${id}.json`)); i++) id = newAutomationId();
      if (existsSync(path.join(this.dir, `${id}.json`))) return { ok: false, message: '자동 일을 넣지 못했어요. 다시 눌러 주세요.' };
      const spec: AutomationSpec = { ...r.spec, id, on: true };
      delete this.state[id];
      this.write(spec);
      this.skipTodayIfLate(spec);
    } catch {
      return { ok: false, message: '자동 일을 저장하지 못했어요.' };
    }
    this.push();
    return { ok: true, message: `'${r.spec.title}' 자동 일을 넣었어요. 시각과 말은 라노에게 말해 새로 만들면 바꿀 수 있어요.` };
  }

  /** 사용자가 카드에서 [넣기]를 눌렀을 때: 그 구성안을 저장해요 */
  install(token: string): { ok: boolean; message: string } {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '그 구성안을 찾지 못했어요. 앱을 다시 켰다면 라노에게 다시 만들어 달라고 해 주세요.' };
    try {
      let count = 0;
      try {
        count = readdirSync(this.dir).filter((n) => n.endsWith('.json')).length;
      } catch {
        count = 0;
      }
      if (count >= MAX_AUTOMATIONS) return { ok: false, message: `자동 일은 ${MAX_AUTOMATIONS}개까지 넣을 수 있어요. 안 쓰는 것을 지운 뒤 다시 넣어 주세요.` };
      let id = p.spec.id;
      for (let i = 0; i < 5 && existsSync(path.join(this.dir, `${id}.json`)); i++) id = newAutomationId();
      if (existsSync(path.join(this.dir, `${id}.json`))) return { ok: false, message: '자동 일을 넣지 못했어요. 다시 눌러 주세요.' };
      const spec: AutomationSpec = { ...p.spec, id, on: true };
      delete this.state[id];
      this.write(spec);
      this.skipTodayIfLate(spec);
    } catch {
      return { ok: false, message: '자동 일을 저장하지 못했어요.' };
    }
    this.proposals.delete(token);
    this.push();
    return { ok: true, message: `'${p.spec.title}' 자동 일을 넣었어요.` };
  }

  /** 켜기·끄기 */
  setOn(id: string, on: boolean): { ok: boolean; message: string } {
    const spec = this.read(id);
    if (!spec) return { ok: false, message: '그 자동 일을 찾지 못했어요.' };
    try {
      const next: AutomationSpec = { ...spec, on: !!on };
      this.write(next);
      if (next.on && !spec.on) this.skipTodayIfLate(next);
    } catch {
      return { ok: false, message: '바꾼 내용을 저장하지 못했어요.' };
    }
    this.push();
    return { ok: true, message: on ? `'${spec.title}' 자동 일을 켰어요.` : `'${spec.title}' 자동 일을 껐어요.` };
  }

  /** 사용자가 [지우기]를 눌렀을 때: 그 자동 일 파일 하나만 지워요 */
  remove(id: string): { ok: boolean; message: string } {
    if (typeof id !== 'string' || !AUTOMATION_ID.test(id)) return { ok: false, message: '그 자동 일을 찾지 못했어요.' };
    const file = path.join(this.dir, `${id}.json`);
    if (!existsSync(file)) return { ok: false, message: '그 자동 일을 찾지 못했어요.' };
    try {
      rmSync(file);
    } catch {
      return { ok: false, message: '그 자동 일을 지우지 못했어요.' };
    }
    if (this.state[id]) {
      delete this.state[id];
      this.saveState();
    }
    this.push();
    return { ok: true, message: '자동 일을 지웠어요.' };
  }

  // ---------- 실행 ----------

  /** 실행이 끝난 뒤 결과를 기록하고 화면에 알려요 */
  private finish(id: string, day: string, done: boolean, note: string): void {
    try {
      const st = this.state[id];
      if (!st) return; // 그사이 지운 자동 일
      if (!done && st.day === day && st.count > 0) st.count -= 1; // 하지 못한 것은 횟수에서 빼요
      st.lastRunAt = this.now().toISOString();
      st.lastNote = note;
      this.saveState();
      this.push();
    } catch {
      // 기록을 못 남겨도 다른 자동 일은 계속 돌아가요
    }
  }

  /** 자동 일 하나 실행. 어떤 일이 있어도 밖으로 던지지 않아요 */
  private run(spec: AutomationSpec, ev: AutoEvent | { kind: 'daily' }): void {
    try {
      const now = this.now();
      const today = localDay(now);
      const st = this.stateFor(spec.id, today);
      const gate = allowRun(spec, st.count);
      if (!gate.ok) {
        if (st.lastNote !== gate.note) {
          st.lastNote = gate.note;
          this.saveState();
          this.push();
        }
        return;
      }
      st.count += 1; // 먼저 세어 둬요(행동이 끝나기 전에 또 와도 한도를 넘지 않게)
      const id = spec.id;
      const fail = () => this.finish(id, today, false, '실행하지 못했어요');
      try {
        const text = actionText(spec, ev, now);
        if (spec.action === 'todo') {
          const evMission = ev.kind !== 'daily' && typeof ev.missionId === 'string' && ev.missionId ? ev.missionId : null;
          this.deps.actions.todo(evMission ?? spec.missionId ?? null, text);
          this.finish(id, today, true, '할 일을 만들었어요');
        } else if (spec.action === 'phone') {
          const r = this.deps.actions.phone(text);
          const after = (sent: boolean) =>
            sent ? this.finish(id, today, true, '휴대폰으로 알렸어요') : this.finish(id, today, false, '휴대폰이 연결돼 있지 않아 보내지 못했어요');
          if (r && typeof (r as Promise<boolean>).then === 'function') (r as Promise<boolean>).then((sent) => after(sent === true), fail);
          else after(r === true);
        } else {
          const r = this.deps.actions.tellRano(text);
          const after = () => this.finish(id, today, true, '라노에게 말했어요');
          if (r && typeof (r as Promise<void>).then === 'function') (r as Promise<void>).then(after, fail);
          else after();
        }
      } catch {
        fail();
      }
    } catch {
      // 자동 일 하나가 잘못돼도 나머지는 계속 돌아가요
    }
  }

  /** 앱 안에서 계기가 생겼을 때 불러요. 맞는 자동 일을 모두 실행하고, 절대 던지지 않아요 */
  onEvent(ev: AutoEvent): void {
    try {
      if (!ev || typeof ev !== 'object') return;
      for (const spec of this.load()) {
        if (matches(spec, ev)) this.run(spec, ev);
      }
    } catch {
      // 자동 일 때문에 앱의 다른 일이 멈추지 않게 해요
    }
  }

  /** 시계를 보고, 오늘 시각이 된 매일 하는 일을 한 번씩 실행해요 */
  tick(): void {
    try {
      const now = this.now();
      const today = localDay(now);
      for (const spec of this.load()) {
        if (!dailyDue(spec, this.state[spec.id]?.lastFiredDay, now, this.state[spec.id]?.lastFiredSlot)) continue;
        // 행동보다 먼저 "이 시각 몫은 했음"을 적어요. 도중에 앱이 꺼져도 두 번 하지 않아요
        this.markFired(spec.id, today, dueSlot(spec, now));
        this.saveState();
        this.run(spec, { kind: 'daily' });
      }
    } catch {
      // 다음 차례에 다시 봐요
    }
  }

  start(): void {
    if (this.timer) return;
    const ms = Number(this.deps.tickMs);
    this.timer = setInterval(() => this.tick(), Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TICK_MS);
    this.timer.unref?.();
    this.tick();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** 켜 둔 자동 일을 글로 (휴대폰·라노용) */
  describe(): string {
    try {
      const all = this.list();
      const on = all.filter((v) => v.on);
      if (!on.length) return all.length ? `켜 둔 자동 일이 없어요 (꺼 둔 것 ${all.length}개)` : '켜 둔 자동 일이 없어요';
      const lines = on.map((v) => {
        const tail = [`오늘 ${v.todayCount}번`, ...(v.lastNote ? [`마지막: ${v.lastNote}`] : [])].join(', ');
        return `- ${v.title}: ${v.when} ${v.does} (${tail})`;
      });
      const off = all.length - on.length;
      return [`켜 둔 자동 일 ${on.length}개${off ? ` (꺼 둔 것 ${off}개)` : ''}`, ...lines].join('\n');
    } catch {
      return '자동 일을 읽지 못했어요';
    }
  }
}
