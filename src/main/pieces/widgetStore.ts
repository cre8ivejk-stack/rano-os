// 맞춤 조각 ① 화면 조각 보관: 데이터 폴더 widgets/<id>.json 에 조각 하나씩 저장해요.
// 규칙: 라노는 구성안만 내요. 사용자가 카드에서 [넣기]를 눌러야 저장되고, 끄기·지우기도 사용자가 화면에서 해요.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RanoUiEvent, WidgetProposal, WidgetSpec, WidgetView } from '../../shared/types.js';
import { buildView, failedView, newWidgetId, normalizeSpec, reviveSpec, viewAsText, WIDGET_ID, type WidgetSources } from './widgetData.js';

export interface WidgetStoreDeps {
  rootDir: string; // 데이터 폴더. 조각은 그 아래 widgets/<id>.json
  sources: () => Promise<WidgetSources>; // 지금 자료 모으기
  missionIds: () => string[];
  missionName: (id: string) => string;
  emit: (e: RanoUiEvent) => void;
  mask?: (s: string) => string; // 목록 글에서 비밀로 보이는 값 가리기 (안 주면 가리지 않아요)
}

/** 넣을 수 있는 조각 수 */
export const MAX_WIDGETS = 12;
const KEEP_PROPOSALS = 20; // 기억해 둘 구성안 수
const REFRESH_MS = 300;
const MAX_FILE = 20_000; // 조각 파일 하나의 크기 한도(글자)

export class WidgetStore {
  private readonly dir: string;
  private readonly proposals = new Map<string, WidgetProposal>();
  private timer: NodeJS.Timeout | null = null;
  private lastAt = 0; // 마지막 구성안에 적은 만든 시각(ms)

  constructor(private readonly deps: WidgetStoreDeps) {
    this.dir = path.join(deps.rootDir, 'widgets');
  }

  /** 저장된 조각을 모두 읽어요. 깨진 파일은 건너뛰어요(하나가 깨져도 나머지는 보여요) */
  private load(): WidgetSpec[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const specs: WidgetSpec[] = [];
    for (const name of names) {
      const spec = this.read(name.slice(0, -'.json'.length));
      if (spec) specs.push(spec);
    }
    return specs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(0, MAX_WIDGETS);
  }

  /** 조각 하나 읽기. id 모양이 맞고, 파일 안의 id 가 파일 이름과 같아야 해요 */
  private read(id: string): WidgetSpec | null {
    if (typeof id !== 'string' || !WIDGET_ID.test(id)) return null;
    try {
      const raw = readFileSync(path.join(this.dir, `${id}.json`), 'utf-8');
      if (raw.length > MAX_FILE) return null;
      const r = reviveSpec(JSON.parse(raw));
      return r.ok && r.spec.id === id ? r.spec : null;
    } catch {
      return null;
    }
  }

  private write(spec: WidgetSpec): void {
    mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${spec.id}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(spec, null, 2)}\n`, 'utf-8');
    renameSync(tmp, file);
  }

  private async views(specs: WidgetSpec[]): Promise<WidgetView[]> {
    if (!specs.length) return [];
    let src: WidgetSources;
    try {
      src = await this.deps.sources();
    } catch {
      return specs.map((s) => failedView(s, this.deps.missionName));
    }
    const now = new Date();
    return specs.map((s) => buildView(s, src, now, this.deps.missionName, this.deps.mask));
  }

  /** 모든 조각(꺼 둔 것 포함), 만든 순서 */
  async list(): Promise<WidgetView[]> {
    return this.views(this.load());
  }

  /** 구성안 만들기: 검사하고 지금 자료로 미리 보기를 채워 카드로 보내요. 아무것도 저장하지 않아요 */
  async propose(input: unknown, why: string): Promise<{ ok: true; proposal: WidgetProposal } | { ok: false; message: string }> {
    let ids: string[] = [];
    try {
      ids = this.deps.missionIds();
    } catch {
      ids = [];
    }
    // 만든 시각이 겹치면 순서가 id(무작위)로 정해지므로, 앞 구성안보다 늘 1ms 이상 뒤로 적어요
    this.lastAt = Math.max(Date.now(), this.lastAt + 1);
    const r = normalizeSpec(input, ids, new Date(this.lastAt));
    if (!r.ok) return r;
    const [view] = await this.views([r.spec]);
    const reason = String(why ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    const proposal: WidgetProposal = { token: randomUUID(), spec: r.spec, view, why: reason };
    this.proposals.set(proposal.token, proposal);
    while (this.proposals.size > KEEP_PROPOSALS) {
      const oldest = this.proposals.keys().next().value;
      if (oldest === undefined) break;
      this.proposals.delete(oldest);
    }
    try {
      this.deps.emit({ kind: 'widgetProposal', proposal, at: new Date().toISOString() });
    } catch {
      // 화면에 못 보내도 구성안은 남겨 둬요
    }
    return { ok: true, proposal };
  }

  /** 사용자가 카드에서 [넣기]를 눌렀을 때: 그 구성안을 저장해요 */
  async install(token: string): Promise<{ ok: boolean; message: string }> {
    const p = typeof token === 'string' ? this.proposals.get(token) : undefined;
    if (!p) return { ok: false, message: '그 구성안을 찾지 못했어요. 앱을 다시 켰다면 라노에게 다시 만들어 달라고 해 주세요.' };
    try {
      let count = 0;
      try {
        count = readdirSync(this.dir).filter((n) => n.endsWith('.json')).length;
      } catch {
        count = 0;
      }
      if (count >= MAX_WIDGETS) return { ok: false, message: `맞춤 칸은 ${MAX_WIDGETS}개까지 넣을 수 있어요. 안 쓰는 칸을 지운 뒤 다시 넣어 주세요.` };
      let id = p.spec.id;
      for (let i = 0; i < 5 && existsSync(path.join(this.dir, `${id}.json`)); i++) id = newWidgetId();
      if (existsSync(path.join(this.dir, `${id}.json`))) return { ok: false, message: '맞춤 칸을 넣지 못했어요. 다시 눌러 주세요.' };
      this.write({ ...p.spec, id, on: true });
    } catch {
      return { ok: false, message: '맞춤 칸을 저장하지 못했어요.' };
    }
    this.proposals.delete(token);
    this.refresh();
    return { ok: true, message: `'${p.spec.title}' 칸을 넣었어요.` };
  }

  /** 켜기·끄기 */
  async setOn(id: string, on: boolean): Promise<{ ok: boolean; message: string }> {
    const spec = this.read(id);
    if (!spec) return { ok: false, message: '그 칸을 찾지 못했어요.' };
    try {
      this.write({ ...spec, on: !!on });
    } catch {
      return { ok: false, message: '바꾼 내용을 저장하지 못했어요.' };
    }
    this.refresh();
    return { ok: true, message: on ? `'${spec.title}' 칸을 켰어요.` : `'${spec.title}' 칸을 껐어요.` };
  }

  /** 사용자가 [지우기]를 눌렀을 때: 그 조각 파일 하나만 지워요 */
  async remove(id: string): Promise<{ ok: boolean; message: string }> {
    if (typeof id !== 'string' || !WIDGET_ID.test(id)) return { ok: false, message: '그 칸을 찾지 못했어요.' };
    const file = path.join(this.dir, `${id}.json`);
    if (!existsSync(file)) return { ok: false, message: '그 칸을 찾지 못했어요.' };
    try {
      rmSync(file);
    } catch {
      return { ok: false, message: '그 칸을 지우지 못했어요.' };
    }
    this.refresh();
    return { ok: true, message: '칸을 지웠어요.' };
  }

  /** 켜 둔 조각의 혼자 끝내기 단추: 맡길 미션과 보낼 말. 그런 단추가 아니면 null */
  alone(id: string): { missionId: string; say: string } | null {
    const spec = this.read(id);
    const b = spec && spec.on ? spec.button : undefined;
    return b && b.alone === true && b.missionId ? { missionId: b.missionId, say: b.say } : null;
  }

  /** 켜 둔 조각의 단추가 보낼 말. 꺼 둔 조각이거나 단추가 없으면 null */
  say(id: string): string | null {
    const spec = this.read(id);
    return spec && spec.on && spec.button ? spec.button.say : null;
  }

  /** 자료가 바뀌었을 때 불러요. 잠깐 모았다가 한 번만 다시 계산해 화면으로 보내요 */
  refresh(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.list()
        .then((items) => this.deps.emit({ kind: 'widgets', items }))
        .catch(() => undefined);
    }, REFRESH_MS);
    this.timer.unref?.();
  }

  /** 켜 둔 조각을 글로 (휴대폰·라노용) */
  async describe(): Promise<string> {
    try {
      return viewAsText(await this.list());
    } catch {
      return '맞춤 칸을 읽지 못했어요';
    }
  }
}
