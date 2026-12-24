// 현황판의 사무실: 큰 방 하나에 모두 모이고, 미션마다 파티션 한 칸을 쓴다(한 층에 여섯 칸, 넘으면 2층).
// 일하는 리더와 팀원은 자기 칸에 서고, 쉬는 리더는 가운데 광장을 돌아다니며 혼잣말을 한다. 말풍선 색으로 상태를 나눈다.
// 승인을 기다리는 과제는 사무실 아래 띠에서 일반 명령·폴더 밖 쓰기만 그 자리에서 승인·반려하고, 커밋·지우기 등은 빨간 표와 [열어서 정하기]로 승인함에서 본다.
import { canQuickApprove, carefulTag, commandOf, filesOf } from './approvalSafety.js';
import { el, formatTime, roleLabel } from './dom.js';
import { BELL_SPOT, BOOTHS, LAMP_SPOT, NODES, PLAN_H, PLAN_W, RANO_SPOT, REST_NODES, SHELF_SPOT, distance, route, type Point } from './floorPlan.js';
import { layoutTags, type Box } from './tagLayout.js';

type ActorState = 'type' | 'review' | 'wait' | 'rest';
type SayKind = 'ok' | 'warn' | 'work' | 'think';
interface Say {
  kind: SayKind;
  title: string;
  sub?: string;
}
interface ActorSpec {
  key: string;
  sprite: number;
  name: string;
  icon?: string; // 팀원: 이름 앞 표시. 방이 좁으면 이름표에 이것만 남는다
  state: ActorState;
  say?: Say;
  spot?: Point; // 정해진 자리. 없으면 광장을 돌아다닌다
  home?: Point; // 쉴 때 들를 수 있는 자기 칸
  missionId?: string;
  selected?: boolean;
  hint: string;
}
interface Actor {
  spec: ActorSpec;
  node: HTMLElement;
  tag: HTMLElement;
  at: Point;
  rest: string | null; // 쉬는 점 이름(자기 칸이면 'home')
  timer: number | null; // 걷는 중이면 다음 걸음 예약
  think: Say | null;
  thinkTimer: number | null;
}

const PER_FLOOR = BOOTHS.length;
const DONE_GLOW_MS = 90_000; // 끝난 뒤 "끝났어요" 말풍선이 머무는 시간
const CONFETTI_MS = 2600;
const ROAM_MS = 3200;
const WALK_MS_PER_PX = 20;

// 캐릭터 그림(assets/office/people.webp, 5칸×2줄): 0 안경 1 단발 2 모자 3 긴 머리 4 곱슬머리 5 고양이 6 토끼 7 곰 8 여우 9 부엉이
const LEADERS = [0, 5, 6, 2, 8, 3];
const MEMBERS = [1, 7, 3];
const REVIEWER = 9;
const RANO = 4;

// 쉬는 리더의 혼잣말(앱에 넣어 둔 문장이라 사용량이 들지 않는다)
const THOUGHTS = [
  '풀냄새 맡으러 가요.', '한 바퀴 돌고 올게요!', '커피 한 잔 할까?', '책 좀 골라 볼까?', '꽃향기가 너무 좋아~', '우아하게 걸어 볼까?',
  '소파가 폭신하네.', '화분에 물 줘야지.', '다음 일은 뭘까?', '기지개 쭉~', '오늘 원두 향 좋다.', '책상 정리나 할까?',
];
const DAY_THOUGHTS = ['창밖이 참 좋네~', '햇살이 따뜻해요.'];
const NIGHT_THOUGHTS = ['밤공기가 좋네요.', '별이 떴어요.', '하암~ 졸려요.'];

function minutesSince(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
}
function elapsedText(iso: string): string {
  const m = minutesSince(iso);
  return m < 1 ? '방금 시작' : m < 60 ? `${m}분째` : `${Math.floor(m / 60)}시간 ${m % 60}분째`;
}
function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export class FloorView {
  private statuses: MissionStatus[] = [];
  private pending: ApprovalRequest[] = [];
  private doneToday = 0;
  private outputsCount = 0;
  private ranoBusy = false;
  private visible = false;
  private selected: string | null = null;
  private page = 0; // 보고 있는 층(0 이 1층)
  private roamTimer: number | null = null;
  private clockTimer: number | null = null;
  private busy = new Set<string>(); // 승인·반려를 보내는 중인 카드
  private prevRunning = new Map<string, Set<string>>(); // 미션 → 지난번에 돌던 과제 id
  private lastDone = new Map<string, number>(); // 미션 → 과제가 끝난 시각(ms)
  private confetti = new Map<string, number>(); // 미션 → 폭죽을 터뜨린 시각(ms)
  private actors = new Map<string, Actor>();
  private readonly still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  private readonly sumEl = el('div', 'fl-sum');
  private readonly stageEl = el('div', 'fl-stage'); // 화면을 꽉 채우는 틀
  private readonly roomEl = el('div', 'fl-room'); // 틀보다 크게 그려 가장자리가 잘리는 방. 좌표는 이 안에서 잰다
  private readonly fixedEl = el('div', 'fl-fixed'); // 이름판·불빛·창구: 그릴 때마다 새로
  private readonly tagsEl = el('div', 'fl-tags'); // 이름표는 사람들보다 앞에 모아 그린다(다른 사람 몸에 안 가리게)
  private readonly barsEl = el('div', 'fl-bars');
  private tagFrame: number | null = null;

  /** 미션이 없을 때 "+ 새 미션"을 보일지 */
  showVacant = true;
  onLeaderClick: (missionId: string) => void = () => {};
  onApprovalsClick: (id?: string) => void = () => {};
  onOutputsClick: () => void = () => {};
  onNewMission: () => void = () => {};
  onUsageClick: () => void = () => {};

  constructor(private readonly root: HTMLElement) {
    root.classList.add('floor');
    const lamp = el('div', 'fl-lamp');
    this.put(lamp, LAMP_SPOT);
    this.roomEl.append(el('div', 'fl-sky'), lamp, this.fixedEl, this.tagsEl);
    // Gemini 별 표시: 방 그림의 것은 가장자리에서 잘리므로 덮고, 같은 별을 화면 안쪽 구석에 온전히 보인다
    this.roomEl.prepend(el('div', 'fl-star-cover'), el('div', 'fl-star'));
    this.stageEl.appendChild(this.roomEl);
    new ResizeObserver(() => this.tidyTags()).observe(this.stageEl);
    root.replaceChildren(this.sumEl, this.stageEl, this.barsEl);
  }

  update(statuses: MissionStatus[]): void {
    // 과제가 끝난 칸을 알아챈다(폭죽·끝났어요 말풍선)
    for (const s of statuses) {
      const now = new Set(this.runningOf(s).map((t) => t.id));
      const before = this.prevRunning.get(s.missionId);
      if (before) {
        const ended = [...before].some((id) => !now.has(id));
        if (ended && s.currentTask?.status === 'done') {
          this.lastDone.set(s.missionId, Date.now());
          this.confetti.set(s.missionId, Date.now());
          window.setTimeout(() => this.render(), CONFETTI_MS + 50);
          window.setTimeout(() => this.render(), DONE_GLOW_MS + 50);
        }
      }
      this.prevRunning.set(s.missionId, now);
    }
    this.statuses = statuses;
    this.render();
  }

  setApprovals(items: ApprovalRequest[]): void {
    if (!Array.isArray(items)) return;
    this.pending = items.filter((a) => a.status === 'pending').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    this.render();
  }

  /** 결과물 기록: 책장 숫자와 "오늘 끝난 과제" */
  setOutputs(items: TaskOutput[]): void {
    if (!Array.isArray(items)) return;
    const today = new Date().toDateString();
    this.outputsCount = items.filter((x) => x.status === 'done').length;
    this.doneToday = items.filter((x) => x.status === 'done' && x.endedAt && new Date(x.endedAt).toDateString() === today).length;
    this.render();
  }

  setOutputsCount(n: number): void {
    this.outputsCount = n;
    this.render();
  }

  setRanoBusy(busy: boolean): void {
    if (this.ranoBusy === busy) return;
    this.ranoBusy = busy;
    this.render();
  }

  setSelected(id: string | null): void {
    if (this.selected === id) return;
    this.selected = id;
    const i = this.statuses.findIndex((s) => s.missionId === id);
    if (i >= 0) this.page = Math.floor(i / PER_FLOOR); // 고른 미션이 있는 층으로
    this.render();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible && !this.still && this.roamTimer === null) this.roamTimer = window.setInterval(() => this.roam(), ROAM_MS);
    if (!visible && this.roamTimer !== null) {
      window.clearInterval(this.roamTimer);
      this.roamTimer = null;
    }
    // 걸린 시간·창밖은 30초마다 새로
    if (visible && this.clockTimer === null) this.clockTimer = window.setInterval(() => this.render(), 30_000);
    if (!visible && this.clockTimer !== null) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
    if (visible) this.render();
  }

  private runningOf(s: MissionStatus): MissionTask[] {
    return s.running?.length ? s.running : s.leaderState === 'working' && s.currentTask?.status === 'running' ? [s.currentTask] : [];
  }

  private pendingOf(missionId: string): ApprovalRequest[] {
    return this.pending.filter((a) => a.missionId === missionId);
  }

  private sky(): 'day' | 'dusk' | 'night' {
    const h = new Date().getHours();
    return h >= 7 && h < 17 ? 'day' : h >= 17 && h < 20 ? 'dusk' : 'night';
  }

  private async decide(a: ApprovalRequest, decision: 'approve' | 'reject') {
    if (this.busy.has(a.id)) return;
    this.busy.add(a.id);
    this.render();
    try {
      await window.rano.approvalDecide(a.id, { decision });
    } catch {
      // 실패하면 띠가 그대로 남아 다시 누를 수 있다
    }
    this.busy.delete(a.id);
    this.render();
  }

  // ---------- 캐릭터 ----------
  private put(node: HTMLElement, [x, y]: Point) {
    node.style.left = `${(x / PLAN_W) * 100}%`;
    node.style.top = `${(y / PLAN_H) * 100}%`;
  }

  private place(a: Actor, p: Point, ms: number) {
    a.node.style.transition = ms ? `left ${ms}ms linear, top ${ms}ms linear` : 'none';
    a.node.style.zIndex = String(Math.round(Math.max(p[1], ms ? a.at[1] : 0)));
    this.put(a.node, p);
    a.at = p;
    this.tidyTags();
  }

  /** 다음 화면 그리기 때 이름표 자리를 맞춘다. 걷는 사람이 있으면 멈출 때까지 따라간다 */
  private tidyTags() {
    if (this.tagFrame !== null || !this.visible) return;
    this.tagFrame = window.requestAnimationFrame(() => {
      this.tagFrame = null;
      this.placeTags();
      if ([...this.actors.values()].some((a) => a.timer !== null)) this.tidyTags();
    });
  }

  private placeTags() {
    const room = this.roomEl.getBoundingClientRect();
    if (!this.visible || !room.width) return;
    const boxOf = (n: Element): Box => {
      const r = n.getBoundingClientRect();
      return { x: r.left - room.left, y: r.top - room.top, w: r.width, h: r.height };
    };
    const list = [...this.actors.values()].map((a) => ({ a, foot: boxOf(a.node) })).sort((p, q) => p.foot.y - q.foot.y || p.foot.x - q.foot.x);
    const drop = room.width * 0.0055; // 발끝과 이름표 사이
    const tall = room.width * 0.0615; // 캐릭터 키(styles.css --w 4.7cqw 의 314/240)
    const tags = list.map(({ a, foot }) => {
      const w = a.tag.offsetWidth;
      return { x: foot.x - w / 2, y: foot.y + drop, w, h: a.tag.offsetHeight };
    });
    const faces = list.map(({ foot }) => ({ x: foot.x - tall * 0.33, y: foot.y - tall, w: tall * 0.66, h: tall * 0.6 }));
    const blocks = [...this.roomEl.querySelectorAll('.fl-say, .fl-plate, .fl-spot')].map(boxOf);
    layoutTags(tags, blocks, faces, boxOf(this.stageEl)).forEach(([dx, dy], i) => {
      const { a, foot } = list[i];
      a.tag.style.left = `${(foot.x / room.width) * 100}%`;
      a.tag.style.top = `${((foot.y + drop) / room.height) * 100}%`;
      a.tag.style.translate = `${dx}px ${dy}px`;
    });
  }

  /** 걷는 도중이면 지금 보이는 자리에서 멈춘다 */
  private halt(a: Actor) {
    if (a.timer === null) return;
    window.clearTimeout(a.timer);
    a.timer = null;
    const w = this.roomEl.clientWidth;
    const h = this.roomEl.clientHeight;
    if (w && h) this.place(a, [(a.node.offsetLeft / w) * PLAN_W, (a.node.offsetTop / h) * PLAN_H], 0);
    a.node.classList.remove('fl-walk');
  }

  private walk(a: Actor, path: Point[]) {
    const next = path.shift();
    if (!next) {
      a.timer = null;
      a.node.classList.remove('fl-walk', 'fl-flip');
      window.setTimeout(() => this.tidyTags(), 80); // 마지막 걸음이 다 그려진 자리로
      return;
    }
    const ms = Math.max(120, distance(a.at, next) * WALK_MS_PER_PX);
    a.node.classList.add('fl-walk');
    a.node.classList.toggle('fl-flip', next[0] > a.at[0]); // 그림은 왼쪽을 본다
    this.place(a, next, ms);
    a.timer = window.setTimeout(() => this.walk(a, path), ms);
  }

  private goTo(a: Actor, p: Point) {
    this.halt(a);
    if (distance(a.at, p) < 2) return;
    if (this.still) this.place(a, p, 0);
    else {
      void a.node.offsetWidth; // 멈춘 자리에서 다시 걷기 시작하도록
      this.walk(a, route(a.at, p));
    }
  }

  private freeRest(): string {
    const taken = new Set([...this.actors.values()].map((a) => a.rest));
    return REST_NODES.find((k) => !taken.has(k)) ?? REST_NODES[0];
  }

  /** 쉬는 리더 한 명이 옆 자리로 걸어가며 가끔 혼잣말을 한다 */
  private roam() {
    const idle = [...this.actors.values()].filter((a) => a.rest && a.timer === null);
    if (!idle.length) return;
    const a = idle[Math.floor(Math.random() * idle.length)];
    // 가까운 빈자리 세 곳이나 자기 칸 가운데 하나로
    const taken = new Set([...this.actors.values()].map((x) => x.rest));
    const options = REST_NODES.filter((k) => !taken.has(k)).sort((x, y) => distance(NODES[x], a.at) - distance(NODES[y], a.at)).slice(0, 3);
    if (a.spec.home && a.rest !== 'home') options.push('home');
    if (options.length) {
      a.rest = options[Math.floor(Math.random() * options.length)];
      this.goTo(a, a.rest === 'home' && a.spec.home ? a.spec.home : NODES[a.rest]);
    }
    if (!a.spec.say && Math.random() < 0.6) {
      const pool = [...THOUGHTS, ...(this.sky() === 'day' ? DAY_THOUGHTS : this.sky() === 'night' ? NIGHT_THOUGHTS : [])];
      a.think = { kind: 'think', title: pool[Math.floor(Math.random() * pool.length)] };
      this.drawSay(a);
      if (a.thinkTimer !== null) window.clearTimeout(a.thinkTimer);
      a.thinkTimer = window.setTimeout(() => {
        a.think = null;
        a.thinkTimer = null;
        this.drawSay(a);
      }, 5200);
    }
  }

  private drawSay(a: Actor) {
    const say = a.spec.say ?? a.think;
    const text = say ? `${say.kind}|${say.title}|${say.sub ?? ''}` : '';
    if (a.node.dataset.say === text) return;
    a.node.dataset.say = text;
    this.tidyTags();
    a.node.querySelector('.fl-say')?.remove();
    if (!say) return;
    const b = el('div', `fl-say fl-say-${say.kind}`);
    b.appendChild(el('span', 'fl-say-title', say.title));
    if (say.sub) b.appendChild(el('small', undefined, say.sub));
    a.node.appendChild(b);
  }

  private newActor(spec: ActorSpec): Actor {
    const node = el('div', 'fl-actor');
    const tag = el('span', 'fl-tag');
    const body = el('span', 'fl-person');
    body.style.setProperty('--col', String(spec.sprite % 5));
    body.style.setProperty('--row', String(Math.floor(spec.sprite / 5)));
    node.append(el('span', 'fl-shade'), el('span', 'fl-ring'), body);
    const id = spec.missionId;
    if (id) {
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      node.addEventListener('click', () => this.onLeaderClick(id));
      tag.addEventListener('click', () => this.onLeaderClick(id));
      tag.classList.add('fl-tag-link');
      node.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        this.onLeaderClick(id);
      });
    }
    return { spec, node, tag, at: [0, 0], rest: null, timer: null, think: null, thinkTimer: null };
  }

  private dropActor(key: string, a: Actor) {
    if (a.timer !== null) window.clearTimeout(a.timer);
    if (a.thinkTimer !== null) window.clearTimeout(a.thinkTimer);
    a.node.remove();
    a.tag.remove();
    this.actors.delete(key);
  }

  /** 있는 사람은 그대로 두고 상태만 바꾼다(걷던 사람이 끊기지 않게) */
  private syncActors(specs: ActorSpec[]) {
    const keep = new Set(specs.map((s) => s.key));
    for (const [key, a] of [...this.actors]) if (!keep.has(key)) this.dropActor(key, a);
    for (const spec of specs) {
      let a = this.actors.get(spec.key);
      const isNew = !a;
      if (!a) {
        a = this.newActor(spec);
        this.actors.set(spec.key, a);
        this.roomEl.appendChild(a.node);
        this.tagsEl.appendChild(a.tag);
      }
      a.spec = spec;
      if (spec.spot) {
        const moved = a.rest !== null || distance(a.at, spec.spot) >= 2;
        a.rest = null;
        a.think = null;
        if (isNew) this.place(a, spec.spot, 0);
        else if (moved) this.goTo(a, spec.spot);
      } else if (!a.rest) {
        a.rest = this.freeRest();
        if (isNew) this.place(a, NODES[a.rest], 0);
        else this.goTo(a, NODES[a.rest]);
      }
      a.node.dataset.state = spec.state;
      a.node.classList.toggle('fl-sel', !!spec.selected);
      a.tag.classList.toggle('fl-sel', !!spec.selected);
      a.node.title = spec.hint;
      a.tag.title = spec.hint;
      if (spec.missionId) a.node.setAttribute('aria-label', `${spec.name}. ${spec.hint}. 누르면 자세한 내용과 리더 대화가 열려요`);
      const text = `${spec.icon ?? ''}|${spec.name}`;
      if (a.tag.dataset.text !== text) {
        a.tag.dataset.text = text;
        a.tag.replaceChildren(...(spec.icon ? [spec.icon, el('span', 'fl-tag-name', ` ${spec.name}`)] : [spec.name]));
      }
      this.drawSay(a);
    }
    this.tidyTags();
  }

  // ---------- 미션 한 칸 ----------
  private missionActors(s: MissionStatus, index: number): { specs: ActorSpec[]; hidden: number } {
    const booth = BOOTHS[index % PER_FLOOR];
    const running = this.runningOf(s);
    const mine = this.pendingOf(s.missionId);
    const sprite = LEADERS[index % LEADERS.length];
    const selected = s.missionId === this.selected;
    const name = short(s.name, 12);
    const lead = `lead:${s.missionId}`;

    if (!running.length) {
      const last = s.currentTask;
      const lastText = last ? `마지막 과제: ${last.title}${last.endedAt ? ` (${formatTime(last.endedAt)} ${last.status === 'failed' ? '중단' : '끝남'})` : ''}` : '아직 한 과제가 없어요';
      const justDone = Date.now() - (this.lastDone.get(s.missionId) ?? 0) < DONE_GLOW_MS;
      const say: Say | undefined = mine.length
        ? { kind: 'warn', title: '! 승인 대기!' }
        : justDone && last
          ? { kind: 'ok', title: '✔ 끝났어요!', sub: short(last.title, 24) }
          : undefined;
      return { specs: [{ key: lead, sprite, name: `☕ ${name}`, state: mine.length ? 'wait' : 'rest', say, spot: mine.length ? booth.lead : undefined, home: booth.lead, missionId: s.missionId, selected, hint: `쉬는 중. ${lastText}` }], hidden: 0 };
    }

    const leaders: ActorSpec[] = [];
    const members: ActorSpec[] = [];
    running.forEach((t, i) => {
      const waiting = mine.some((a) => a.taskId === t.id) || (running.length === 1 && mine.length > 0);
      const team = (s.members ?? []).filter((m) => (m.taskId ? m.taskId === t.id : i === 0));
      const active = team.filter((m) => m.state === 'working' || m.state === 'reviewing');
      const what = active.some((m) => m.state === 'reviewing') ? '검수 중' : active.length ? `팀원 ${active.length}명 작업 중` : '';
      const time = `${elapsedText(t.startedAt)}${what ? ` · ${what}` : ''}`;
      leaders.push({
        key: i ? `${lead}:${t.id}` : lead,
        sprite,
        name: `👑 ${name}${running.length > 1 ? ` ${i + 1}` : ''}`,
        state: waiting ? 'wait' : 'type',
        say: waiting ? { kind: 'warn', title: '! 승인 대기!', sub: running.length > 1 ? undefined : short(t.title, 24) } : { kind: 'work', title: short(t.title, 24), sub: running.length > 1 ? undefined : time },
        missionId: s.missionId,
        selected,
        hint: `${t.title} (${time}${waiting ? ' · 승인 기다리는 중' : ''})`,
      });
      team.forEach((m, k) => {
        const reviewing = m.state === 'reviewing';
        const label = roleLabel(m.role) || m.role.replace(/^(personal|work)-/, ''); // 구역 이름은 빼야 서로 구분된다
        const icon = m.state === 'working' ? '🔧' : reviewing ? '🔍' : m.state === 'done' ? '✔' : '⏸';
        const stateText = m.state === 'working' ? '작업 중' : reviewing ? '검수 중' : m.state === 'done' ? '끝남' : '대기';
        members.push({
          key: `member:${s.missionId}:${t.id}:${k}:${m.role}`,
          sprite: reviewing || /review/i.test(m.role) ? REVIEWER : MEMBERS[k % MEMBERS.length],
          name: short(label, 12),
          icon,
          state: m.state === 'working' ? 'type' : reviewing ? 'review' : 'rest',
          missionId: s.missionId,
          hint: `${label} · ${stateText}${m.task ? `: ${m.task}` : ''}`,
        });
      });
    });
    // 자리는 리더 → 일하는 팀원 → 나머지 순서. 모자라거나, 리더가 둘 이상이라 붐비면 나머지는 이름판에 "+N명"으로 보인다
    const free = [...booth.team];
    const specs: ActorSpec[] = [];
    leaders.forEach((x, i) => {
      const spot = i ? free.pop() : booth.lead;
      if (spot) specs.push({ ...x, spot });
    });
    for (const x of [...members.filter((m) => m.state !== 'rest'), ...(leaders.length > 1 ? [] : members.filter((m) => m.state === 'rest'))]) {
      const spot = free.shift();
      if (spot) specs.push({ ...x, spot });
    }
    return { specs, hidden: leaders.length + members.length - specs.length };
  }

  private drawBooth(s: MissionStatus, index: number, hidden: number) {
    const booth = BOOTHS[index % PER_FLOOR];
    const working = this.runningOf(s).length > 0;
    if (working) {
      const glow = el('span', 'fl-glow');
      glow.style.setProperty('--c', booth.color);
      this.put(glow, booth.rug);
      this.fixedEl.appendChild(glow);
    }
    const plate = el('button', `fl-plate${working ? ' on' : ''}${s.missionId === this.selected ? ' fl-sel' : ''}`);
    plate.type = 'button';
    plate.dataset.key = `plate:${s.missionId}`;
    plate.style.setProperty('--c', booth.color);
    plate.appendChild(el('b', undefined, short(s.name, 14)));
    const extra = [hidden ? `+${hidden}명` : '', s.queued?.length ? `다음 ${s.queued.length}` : ''].filter(Boolean).join(' · ');
    if (extra) plate.appendChild(el('small', undefined, extra));
    plate.title = `${s.name} · ${working ? '일하는 중' : '쉬는 중'}${s.queued?.length ? ` · 다음 과제 ${s.queued.length}건` : ''}`;
    plate.addEventListener('click', () => this.onLeaderClick(s.missionId));
    this.put(plate, booth.plate);
    this.fixedEl.appendChild(plate);

    const since = Date.now() - (this.confetti.get(s.missionId) ?? 0);
    if (!this.still && since < CONFETTI_MS) {
      const burst = el('div', 'fl-confetti');
      for (let n = 0; n < 14; n++) {
        const p = el('i');
        p.style.setProperty('--x', `${(n * 37) % 100}%`);
        p.style.setProperty('--d', `${(n % 5) * 0.12 - since / 1000}s`); // 다시 그려도 처음부터 터지지 않게
        p.style.setProperty('--c', ['#e0a92b', '#c96a4a', '#5d8fbf', '#6fa06a'][n % 4]);
        burst.appendChild(p);
      }
      this.put(burst, booth.rug);
      this.fixedEl.appendChild(burst);
    }
  }

  private spotButton(text: string, title: string, at: Point, cls: string, onClick: () => void) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.title = title;
    b.dataset.key = title;
    b.addEventListener('click', onClick);
    this.put(b, at);
    this.fixedEl.appendChild(b);
  }

  /** 승인을 기다리는 미션마다 한 줄: 일반 명령·폴더 밖 쓰기는 그 자리에서 승인·반려(명령 한 줄을 보임), 그 밖은 빨간 표 + [열어서 정하기] */
  private approvalBar(s: MissionStatus, mine: ApprovalRequest[]): HTMLElement {
    const a = mine[0];
    const bar = el('div', 'fl-actbar');
    const simple = canQuickApprove(a);
    const say = el('span', 'fl-act-text');
    say.appendChild(el('b', undefined, s.name));
    say.appendChild(document.createTextNode(` · ${a.who}가 승인을 기다려요: `));
    const risk = carefulTag(a.kind, a);
    if (risk) say.appendChild(el('span', 'now-tag now-tag-risk', risk));
    say.appendChild(document.createTextNode(`${a.title}${mine.length > 1 ? ` (외 ${mine.length - 1}건)` : ''}`));
    const cmd = simple ? commandOf(a.detail, 140) : '';
    const file = simple && !cmd ? filesOf(a, 140) : '';
    if (cmd || file) {
      const line = el('span', 'now-cmd', cmd ? `명령: ${cmd}` : `파일: ${file}`);
      line.title = cmd ? commandOf(a.detail, 2000) : filesOf(a, 2000);
      say.appendChild(line);
    }
    bar.appendChild(say);
    if (simple) {
      const ok = el('button', 'now-btn now-btn-main', '승인');
      ok.type = 'button';
      ok.disabled = this.busy.has(a.id);
      ok.addEventListener('click', () => void this.decide(a, 'approve'));
      const no = el('button', 'now-btn', '반려');
      no.type = 'button';
      no.disabled = this.busy.has(a.id);
      no.addEventListener('click', () => void this.decide(a, 'reject'));
      bar.append(ok, no);
    }
    const more = el('button', `now-btn${simple ? '' : ' now-btn-main'}`, simple ? '자세히' : '열어서 정하기');
    more.type = 'button';
    more.addEventListener('click', () => this.onApprovalsClick(a.id));
    bar.appendChild(more);
    return bar;
  }

  private chip(text: string, n: number | null, cls: string, onClick?: () => void): HTMLElement {
    const c = el(onClick ? 'button' : 'span', `fl-chip ${cls}`);
    if (onClick) {
      (c as HTMLButtonElement).type = 'button';
      c.dataset.key = `chip:${text}`;
      c.addEventListener('click', onClick);
    }
    c.appendChild(document.createTextNode(text));
    if (n !== null) {
      c.appendChild(el('b', undefined, String(n)));
      c.appendChild(document.createTextNode('건'));
    }
    return c;
  }

  private render() {
    if (!this.visible) return;
    const active = document.activeElement;
    const focusKey = active instanceof HTMLElement && this.root.contains(active) ? active.dataset.key : undefined;

    const pages = Math.max(1, Math.ceil(this.statuses.length / PER_FLOOR));
    this.page = Math.min(this.page, pages - 1);
    const first = this.page * PER_FLOOR;
    const here = this.statuses.slice(first, first + PER_FLOOR);
    this.stageEl.dataset.sky = this.sky();

    // 맨 위 숫자(왼쪽 구석)와 오늘 끝난 과제·층 단추(오른쪽 구석). 가운데 이름판을 가리지 않게 나눠 둔다
    const runningAll = this.statuses.reduce((n, s) => n + this.runningOf(s).length, 0);
    const sum: HTMLElement[] = [
      this.chip('진행 중 ', runningAll, runningAll ? 'run' : ''),
      this.chip('승인 대기 ', this.pending.length, this.pending.length ? 'wait' : '', () => this.onApprovalsClick()),
    ];
    const side = el('span', 'fl-side');
    side.appendChild(this.chip('오늘 끝난 과제 ', this.doneToday, '', () => this.onOutputsClick()));
    if (pages > 1) {
      const floors = el('span', 'fl-floors');
      for (let p = 0; p < pages; p++) {
        const group = this.statuses.slice(p * PER_FLOOR, (p + 1) * PER_FLOOR);
        const run = group.reduce((n, s) => n + this.runningOf(s).length, 0);
        const wait = group.reduce((n, s) => n + this.pendingOf(s.missionId).length, 0);
        const b = this.chip(`${p + 1}층${run ? ` · 진행 ${run}` : ''}${wait ? ` · 승인 ${wait}` : ''}`, null, `${p === this.page ? 'on' : ''}${wait ? ' wait' : ''}`, () => {
          this.page = p;
          this.render();
        });
        b.dataset.key = `floor:${p}`;
        b.setAttribute('aria-pressed', String(p === this.page));
        floors.appendChild(b);
      }
      side.appendChild(floors);
    }
    // 빈 칸이 있으면 그 칸에서, 없으면 여기서 새 미션을 만든다
    if (this.showVacant && here.length === PER_FLOOR) side.appendChild(this.chip('+ 새 미션', null, '', () => this.onNewMission()));
    sum.push(side);
    this.sumEl.replaceChildren(...sum);

    // 칸(이름판·불빛)과 사람
    this.fixedEl.replaceChildren();
    const specs: ActorSpec[] = [];
    here.forEach((s, i) => {
      const got = this.missionActors(s, first + i);
      specs.push(...got.specs);
      this.drawBooth(s, first + i, got.hidden);
    });
    if (this.showVacant && here.length < PER_FLOOR) this.spotButton('+ 새 미션', '새 미션 만들기', BOOTHS[here.length].plate, 'fl-plate fl-vacant', () => this.onNewMission());
    specs.push({
      key: 'rano',
      sprite: RANO,
      name: '🎧 라노',
      state: this.ranoBusy ? 'type' : 'rest',
      say: this.ranoBusy ? { kind: 'work', title: '생각하는 중' } : { kind: 'ok', title: '▶ 준비 완료' },
      spot: RANO_SPOT,
      hint: this.ranoBusy ? '곧 답해요' : '대화 탭에서 말을 걸어 주세요',
    });
    this.spotButton(`🔔 승인 창구${this.pending.length ? ` ${this.pending.length}` : ''}`, '승인함으로 가기', BELL_SPOT, `fl-spot${this.pending.length ? ' ringing' : ''}`, () => this.onApprovalsClick());
    this.spotButton(`📚 결과물 ${this.outputsCount}`, '결과물함으로 가기', SHELF_SPOT, 'fl-spot', () => this.onOutputsClick());
    this.syncActors(specs);

    // 승인 띠: 다른 층의 것도 모두 보인다
    this.barsEl.replaceChildren(
      ...this.statuses.flatMap((s) => {
        const mine = this.pendingOf(s.missionId);
        return mine.length ? [this.approvalBar(s, mine)] : [];
      }),
    );

    if (focusKey) for (const n of Array.from(this.root.querySelectorAll<HTMLElement>('[data-key]'))) if (n.dataset.key === focusKey) n.focus({ preventScroll: true });
  }
}
