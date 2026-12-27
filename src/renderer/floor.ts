// 현황판의 사무실: 큰 방 하나에 모두 모이고, 미션마다 파티션 한 칸을 쓴다(한 층에 여섯 칸, 넘으면 2층).
// 일하는 리더는 자기 칸 책상, 둘째 리더는 칸 앞 보조 책상, 셋째부터는 가운데 탁자에 앉고, 팀원은 노트북이나 서류를 들고 곁에 서며, 쉬는 리더는 커피 바와 소파가 있는 휴식 공간에 모여 앉아 있는다(돌아다니거나 혼잣말하지 않는다). 말풍선 색으로 상태를 나눈다.
// 승인을 기다리는 과제는 사무실 아래 띠에서 일반 명령·폴더 밖 쓰기만 그 자리에서 승인·반려하고, 커밋·지우기 등은 빨간 표와 [열어서 정하기]로 승인함에서 본다.
import { canQuickApprove, carefulTag, commandOf, filesOf } from './approvalSafety.js';
import { el, formatTime, roleLabel } from './dom.js';
import { BELL_SPOT, BOOTHS, LAMP_SPOT, LOUNGE_PROPS, LOUNGE_RUG, PLAN_H, PLAN_W, RANO_SPOT, SEATS, SHELF_SPOT, TABLE_SEATS, distance, route, type Point, type Seat } from './floorPlan.js';
import { LOOK_EVENT, loadLook, SeasonView, WeatherWatch } from './season.js';
import { skyOf } from './seasonRules.js';
import { layoutTags, type Box } from './tagLayout.js';

type ActorState = 'type' | 'review' | 'wait' | 'rest';
type SayKind = 'ok' | 'warn' | 'work';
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
  spot: Point;
  hold?: number; // 일하는 팀원: 노트북이나 서류를 든 그림(assets/office/team.webp)의 칸
  seat?: Seat; // 휴식 공간의 자리나 책상 의자면 닿았을 때 앉는다
  missionId?: string;
  selected?: boolean;
  hint: string;
}
interface Actor {
  spec: ActorSpec;
  node: HTMLElement;
  tag: HTMLElement;
  at: Point;
  goal: Point; // 가고 있거나 머무는 자리
  timer: number | null; // 걷는 중이면 다음 걸음 예약
  bubble: HTMLElement | null; // 말풍선도 이름표처럼 사람들보다 앞에 그린다
  sayText: string;
}

const PER_FLOOR = BOOTHS.length;
const DONE_GLOW_MS = 90_000; // 끝난 뒤 "끝났어요" 말풍선이 머무는 시간
const CONFETTI_MS = 2600;
const WALK_MS_PER_PX = 20;

// 캐릭터 그림(assets/office/people.webp, 5칸×2줄): 0 거북 1 파란 개구리 2 악어 3 도롱뇽 4 (빈칸) 5 턱수염도마뱀 6 청개구리 7 스킨크 8 우파루파 9 카멜레온. 라노(4)는 rano.webp 를 따로 쓴다.
// 옆구리의 하얀 가로줄 한 획은 라노만의 표식이라 친구들 그림에는 넣지 않는다
// 앉은 리더 그림(assets/office/sit.webp, desk.webp)은 LEADERS 와 같은 순서다
const LEADERS = [0, 5, 6, 2, 8, 3];
// 팀원은 리더와 다른 얼굴만 쓴다. hold 는 일할 때 든 그림: 0 파란 개구리+노트북 1 스킨크+노트북 2 카멜레온+서류판 3 파란 개구리+서류
const MEMBERS = [{ sprite: 1, hold: 0 }, { sprite: 7, hold: 1 }, { sprite: 1, hold: 3 }];
const REVIEWER = { sprite: 9, hold: 2 };
const RANO = 4;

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

/** 캐릭터·가구에 입히는 빛(styles.css 의 --tone, --light 가 부른다). warm 은 방 그림에 맞춘 캐릭터 색(채도를 낮추고 따뜻하게), 나머지는 .fl-front 의 --tint 와 같은 색을 곱한다 */
const TONES: Record<string, string> = {
  warm: '0.779 0.182 0.019 0 0  0.051 0.861 0.018 0 0  0.046 0.154 0.63 0 0  0 0 0 1 0',
  cloud: '0.867 0 0 0 0  0 0.878 0 0 0  0 0 0.898 0 0  0 0 0 1 0',
  dusk: '1 0 0 0 0  0 0.863 0 0 0  0 0 0.765 0 0  0 0 0 1 0',
  night: '0.522 0 0 0 0  0 0.537 0 0 0  0 0 0.69 0 0  0 0 0 1 0',
};
function toneFilters(): SVGSVGElement {
  const make = (tag: string, attrs: Record<string, string>) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const svg = make('svg', { width: '0', height: '0', 'aria-hidden': 'true' }) as SVGSVGElement;
  for (const [id, values] of Object.entries(TONES)) {
    const f = make('filter', { id: `fl-tone-${id}`, x: '0', y: '0', width: '1', height: '1', 'color-interpolation-filters': 'sRGB' });
    f.appendChild(make('feColorMatrix', { type: 'matrix', values }));
    svg.appendChild(f);
  }
  return svg;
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
  private readonly tagsEl = el('div', 'fl-tags'); // 이름표·말풍선은 사람들보다 앞에 모아 그린다(다른 사람 몸에 안 가리게)
  private readonly barsEl = el('div', 'fl-bars');
  private readonly noChairs: HTMLElement[]; // 칸마다, 리더가 앉으면 방 그림의 빈 의자를 지우는 조각(앉은 그림에 의자가 있어 둘로 보인다)
  private tagFrame: number | null = null;
  private readonly season = new SeasonView(); // 코너 장식·깃발줄·창밖
  private readonly weather = new WeatherWatch(() => this.render());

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
    const lampOn = el('div', 'fl-lamp fl-lamp-on'); // 등불 곁의 사람들에게 비치는 빛
    this.put(lampOn, LAMP_SPOT);
    const rug = el('div', 'fl-rug');
    this.put(rug, LOUNGE_RUG);
    const props = LOUNGE_PROPS.map((p) => {
      const n = el('span', 'fl-prop');
      n.style.setProperty('--col', String(p.col));
      n.style.width = `${(p.w / PLAN_W) * 100}%`;
      n.style.zIndex = String(p.at[1] - 5); // 앉은 사람보다 뒤
      this.put(n, p.at);
      return n;
    });
    // 의자 앞의 칸막이: 앉은 리더의 손이 칸막이 위로 나오지 않게 방 그림의 그 부분을 앞에 다시 그린다
    const fronts = BOOTHS.flatMap((b) => {
      if (!b.front) return [];
      const n = el('span', 'fl-front');
      n.style.clipPath = `polygon(${b.front.map(([x, y]) => `${(x / PLAN_W) * 100}% ${(y / PLAN_H) * 100}%`).join(', ')})`;
      n.style.zIndex = String(b.chair[1] + 1);
      return [n];
    });
    this.noChairs = BOOTHS.map((b, i) => {
      const n = el('span', 'fl-nochair');
      n.style.setProperty('--i', String(i));
      n.hidden = true;
      this.put(n, b.empty);
      return n;
    });
    window.addEventListener(LOOK_EVENT, () => this.render());
    this.roomEl.append(toneFilters(), this.season.el, ...this.noChairs, rug, el('div', 'fl-sky'), this.season.glow, lamp, this.fixedEl, ...props, ...fronts, lampOn, this.tagsEl);
    // Gemini 별 표시: 방 그림의 것은 가장자리에서 잘리므로 덮고, 같은 별을 화면 안쪽 구석에 온전히 보인다
    this.roomEl.prepend(el('div', 'fl-star-cover'), el('div', 'fl-star'));
    this.stageEl.append(this.roomEl, this.barsEl);
    new ResizeObserver(() => this.tidyTags()).observe(this.stageEl);
    root.replaceChildren(this.sumEl, this.stageEl);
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
    // 걷는 동안은 두 점 중 앞쪽 순서로. 책상 의자를 오갈 때는 칸막이(의자보다 앞)를 뚫고 나오지 않게 의자 순서로
    const chair = ms ? BOOTHS.find((b) => b.chair === p || b.chair === a.at)?.chair : undefined;
    a.node.style.zIndex = String(Math.round(chair ? chair[1] : Math.max(p[1], ms ? a.at[1] : 0)));
    this.put(a.node, p);
    a.at = p;
    this.tidyTags();
  }

  /** 다음 화면 그리기 때 이름표 자리를 맞춘다. 걷는 사람이 있으면 멈출 때까지 따라간다 */
  private tidyTags() {
    if (this.tagFrame !== null || !this.visible) return;
    this.tagFrame = window.requestAnimationFrame(() => {
      this.tagFrame = null;
      this.hideChairs();
      this.placeTags();
      if ([...this.actors.values()].some((a) => a.timer !== null)) this.tidyTags();
    });
  }

  private hideChairs() {
    const sitting = [...this.actors.values()].filter((a) => a.timer === null && a.spec.seat?.desk).map((a) => a.at);
    BOOTHS.forEach((b, i) => (this.noChairs[i].hidden = !sitting.includes(b.chair)));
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
    const under = (a: Actor) => drop - (a.timer === null ? (room.width * (a.spec.seat?.tagUp ?? 0)) / PLAN_W : 0);
    const tags = list.map(({ a, foot }) => {
      const w = a.tag.offsetWidth;
      return { x: foot.x - w / 2, y: foot.y + under(a), w, h: a.tag.offsetHeight };
    });
    // 책상에 앉으면 의자 높이만큼 머리가 위에 있고, 라노는 키가 더 크다
    const topOf = (a: Actor) => tall * (a.node.classList.contains('fl-desk') || a.spec.sprite === RANO ? 1.25 : 1);
    const faces = list.map(({ a, foot }) => ({ x: foot.x - tall * 0.33, y: foot.y - topOf(a), w: tall * 0.66, h: tall * 0.6 }));
    const bounds = boxOf(this.stageEl);
    const blocks = [...this.roomEl.querySelectorAll('.fl-plate, .fl-spot')].map(boxOf);
    if (this.barsEl.childElementCount) blocks.push(boxOf(this.barsEl)); // 승인 카드 뒤에 가리지 않게
    // 말풍선 먼저(머리 위), 그다음 이름표(발밑). 서로도, 남의 얼굴도 되도록 가리지 않는다
    const talk = list.flatMap(({ a, foot }) => (a.bubble ? [{ a, foot, top: topOf(a), b: a.bubble, w: a.bubble.offsetWidth, h: a.bubble.offsetHeight }] : []));
    // 라노의 말풍선은 머리 옆(창구 쪽)에 띄운다. 머리 위는 뒤쪽 휴식 자리의 이름표 자리다
    const says = talk.map(({ a, foot, top, w, h }) => (a.spec.sprite === RANO ? { x: foot.x + tall * 0.42, y: foot.y - top * 0.95, w, h } : { x: foot.x - w / 2, y: foot.y - top * 1.02 - h, w, h }));
    layoutTags(says, blocks, faces, bounds, true).forEach(([dx, dy], i) => {
      const { b, w } = talk[i];
      b.style.left = `${((says[i].x + w / 2) / room.width) * 100}%`;
      b.style.top = `${(says[i].y / room.height) * 100}%`;
      b.style.translate = `${dx}px ${dy}px`;
      blocks.push({ ...says[i], x: says[i].x + dx, y: says[i].y + dy });
    });
    layoutTags(tags, blocks, faces, bounds).forEach(([dx, dy], i) => {
      const { a, foot } = list[i];
      a.tag.style.left = `${(foot.x / room.width) * 100}%`;
      a.tag.style.top = `${((foot.y + under(a)) / room.height) * 100}%`;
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
      a.node.classList.remove('fl-walk');
      this.place(a, a.at, 0); // 걷느라 앞으로 올린 순서를 자리의 것으로 되돌린다
      this.settle(a);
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
    a.goal = p;
    if (this.still || distance(a.at, p) < 2) {
      this.place(a, p, 0);
      this.settle(a);
    } else {
      a.node.classList.remove('fl-sit', 'fl-desk');
      void a.node.offsetWidth; // 멈춘 자리에서 다시 걷기 시작하도록
      this.walk(a, route(a.at, p));
    }
  }

  /** 자리에 닿으면 앉은 그림으로 바꾼다: 휴식 공간은 커피, 책상 의자는 타자 치는 모습 */
  private settle(a: Actor) {
    const seat = a.spec.seat;
    a.node.classList.toggle('fl-sit', !!seat && !seat.desk);
    a.node.classList.toggle('fl-desk', !!seat?.desk);
    a.node.classList.toggle('fl-flip', !!seat?.flip);
  }

  private drawSay(a: Actor) {
    const say = a.spec.say;
    const text = say ? `${say.kind}|${say.title}|${say.sub ?? ''}` : '';
    if (a.sayText === text) return;
    a.sayText = text;
    this.tidyTags();
    a.bubble?.remove();
    a.bubble = null;
    if (!say) return;
    const b = el('div', `fl-say fl-say-${say.kind}`);
    b.appendChild(el('span', 'fl-say-title', say.title));
    if (say.sub) b.appendChild(el('small', undefined, say.sub));
    const id = a.spec.missionId;
    if (id) {
      b.classList.add('fl-tag-link');
      b.addEventListener('click', () => this.onLeaderClick(id));
    }
    a.bubble = b;
    this.tagsEl.appendChild(b);
  }

  private newActor(spec: ActorSpec): Actor {
    const node = el('div', `fl-actor${spec.sprite === RANO ? ' fl-rano' : ''}`);
    const tag = el('span', 'fl-tag');
    const body = el('span', 'fl-person');
    body.style.setProperty('--col', String(spec.sprite % 5));
    body.style.setProperty('--row', String(Math.floor(spec.sprite / 5)));
    body.style.setProperty('--sit', String(Math.max(0, LEADERS.indexOf(spec.sprite))));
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
    return { spec, node, tag, at: spec.spot, goal: spec.spot, timer: null, bubble: null, sayText: '' };
  }

  private dropActor(key: string, a: Actor) {
    if (a.timer !== null) window.clearTimeout(a.timer);
    a.node.remove();
    a.bubble?.remove();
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
      // 가던 길이면 그대로 두고, 갈 곳이 바뀌었을 때만 새로 걷는다
      if (isNew) {
        this.place(a, spec.spot, 0);
        this.settle(a);
      } else if (distance(a.goal, spec.spot) >= 2) this.goTo(a, spec.spot);
      a.node.dataset.state = spec.state;
      a.node.classList.toggle('fl-sel', !!spec.selected);
      a.node.classList.toggle('fl-hold', spec.hold !== undefined);
      a.node.style.setProperty('--hold', String(spec.hold ?? 0));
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
  private missionActors(s: MissionStatus, index: number, table: Seat[]): { specs: ActorSpec[]; hidden: number } {
    const booth = BOOTHS[index % PER_FLOOR];
    const running = this.runningOf(s);
    const mine = this.pendingOf(s.missionId);
    const sprite = LEADERS[index % LEADERS.length];
    const selected = s.missionId === this.selected;
    const name = short(s.name, 12);
    const lead = `lead:${s.missionId}`;
    const seat = SEATS[index % SEATS.length];

    if (!running.length) {
      const last = s.currentTask;
      const lastText = last ? `마지막 과제: ${last.title}${last.endedAt ? ` (${formatTime(last.endedAt)} ${last.status === 'failed' ? '중단' : '끝남'})` : ''}` : '아직 한 과제가 없어요';
      const justDone = Date.now() - (this.lastDone.get(s.missionId) ?? 0) < DONE_GLOW_MS;
      const say: Say | undefined = mine.length
        ? { kind: 'warn', title: '! 승인 대기!' }
        : justDone && last
          ? { kind: 'ok', title: '✔ 끝났어요!' }
          : undefined;
      return { specs: [{ key: lead, sprite, name: `☕ ${name}`, state: mine.length ? 'wait' : 'rest', say, ...(mine.length ? { spot: booth.lead } : { spot: seat.at, seat }), missionId: s.missionId, selected, hint: `쉬는 중. ${lastText}` }], hidden: 0 };
    }

    const leaders: Omit<ActorSpec, 'spot'>[] = [];
    const members: Omit<ActorSpec, 'spot'>[] = [];
    running.forEach((t, i) => {
      const waiting = mine.some((a) => a.taskId === t.id) || (running.length === 1 && mine.length > 0);
      const team = (s.members ?? []).filter((m) => (m.taskId ? m.taskId === t.id : i === 0));
      const active = team.filter((m) => m.state === 'working' || m.state === 'reviewing');
      const what = active.some((m) => m.state === 'reviewing') ? '검수 중' : active.length ? `팀원 ${active.length}명 작업 중` : '';
      const time = `${elapsedText(t.startedAt)}${what ? ` · ${what}` : ''}`;
      leaders.push({
        key: i ? `${lead}:${t.id}` : lead,
        sprite,
        // 여럿이면 짧게: 자기 칸에는 이름판이 있어 순서만, 가운데 탁자(셋째부터)는 미션 이름까지
        name: running.length === 1 ? `👑 ${name}` : i < 2 ? `👑 리더 ${i + 1}` : `👑 ${name} ${i + 1}`,
        state: waiting ? 'wait' : 'type',
        say: waiting ? { kind: 'warn', title: '! 승인 대기!', sub: running.length > 1 ? undefined : short(t.title, 24) } : { kind: 'work', title: short(t.title, 24), sub: running.length > 1 ? undefined : time },
        missionId: s.missionId,
        selected,
        hint: `${t.title} (${time}${waiting ? ' · 승인 기다리는 중' : ''})`,
      });
      team.forEach((m, k) => {
        const reviewing = m.state === 'reviewing';
        const who = reviewing || /review/i.test(m.role) ? REVIEWER : MEMBERS[k % MEMBERS.length];
        const label = roleLabel(m.role) || m.role.replace(/^(personal|work)-/, ''); // 구역 이름은 빼야 서로 구분된다
        const icon = m.state === 'working' ? '🔧' : reviewing ? '🔍' : m.state === 'done' ? '✔' : '⏸';
        const stateText = m.state === 'working' ? '작업 중' : reviewing ? '검수 중' : m.state === 'done' ? '끝남' : '대기';
        members.push({
          key: `member:${s.missionId}:${t.id}:${k}:${m.role}`,
          sprite: who.sprite,
          hold: m.state === 'working' || reviewing ? who.hold : undefined,
          name: short(label, 12),
          icon,
          state: m.state === 'working' ? 'type' : reviewing ? 'review' : 'rest',
          missionId: s.missionId,
          hint: `${label} · ${stateText}${m.task ? `: ${m.task}` : ''}`,
        });
      });
    });
    // 자리는 리더 → 일하는 팀원 → 나머지 순서. 모자라거나, 리더가 둘 이상이라 붐비면 나머지는 이름판에 "+N명"으로 보인다
    const free = [...(leaders.length > 1 ? booth.sideTeam : booth.team)];
    const specs: ActorSpec[] = [];
    leaders.forEach((x, i) => {
      // 첫째는 자기 책상, 둘째는 보조 책상, 셋째부터는 모든 칸이 함께 쓰는 가운데 탁자
      const at = i ? booth.side : booth.chair;
      // 안쪽 두 칸(2·3)의 보조 책상 바로 앞은 가운데 탁자라, 이름표가 탁자에 앉은 사람 것으로 보이지 않게 위로 올린다
      const inner = i === 1 && [2, 3].includes(index % PER_FLOOR);
      const seat = i < 2 ? { desk: true, at, flip: index % PER_FLOOR >= 3, tagUp: inner ? 50 : 0 } : table.shift();
      if (seat) specs.push({ ...x, spot: seat.at, seat });
    });
    for (const x of [...members.filter((m) => m.state !== 'rest'), ...(leaders.length > 1 ? [] : members.filter((m) => m.state === 'rest'))]) {
      const spot = free.shift();
      if (spot) specs.push({ ...x, spot });
    }
    return { specs, hidden: leaders.length + members.length - specs.length };
  }

  /** 리더가 여럿일 때만 꺼내 놓는 보조 책상·노트북 */
  private gear(cls: string, at: Point, z: number, flip: boolean) {
    const n = el('span', `fl-gear ${cls}${flip ? ' fl-flip' : ''}`);
    n.style.zIndex = String(z);
    this.put(n, at);
    this.fixedEl.appendChild(n);
  }

  private drawBooth(s: MissionStatus, index: number, hidden: number) {
    const booth = BOOTHS[index % PER_FLOOR];
    const running = this.runningOf(s).length;
    const working = running > 0;
    if (running > 1) this.gear('fl-sidedesk', booth.side, booth.side[1] - 1, index % PER_FLOOR >= 3);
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

  /** 승인을 기다리는 미션마다 카드 한 장: 일반 명령·폴더 밖 쓰기는 그 자리에서 승인·반려(명령 한 줄을 보임), 그 밖은 빨간 표 + [열어서 정하기] */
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
    // 모습은 자동이 기본. 설정 창에서 고른 칸만 그 값으로 보인다(날씨를 직접 골랐으면 위치도 묻지 않는다)
    const look = loadLook();
    const now = new Date();
    const sky = look.sky === 'auto' ? skyOf(now) : look.sky;
    if (look.weather === 'auto') this.weather.check();
    const weather = look.weather === 'auto' ? this.weather.now : look.weather;
    this.stageEl.dataset.sky = sky;
    this.stageEl.dataset.weather = weather ?? '';
    this.season.draw(now, sky, weather, look);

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
    const table = [...TABLE_SEATS];
    here.forEach((s, i) => {
      const got = this.missionActors(s, first + i, table);
      specs.push(...got.specs);
      this.drawBooth(s, first + i, got.hidden);
    });
    for (const t of TABLE_SEATS) if (!table.includes(t)) this.gear('fl-laptop', t.laptop, t.at[1] - 1, t.flip);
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

    // 승인 카드: 방 위에 겹쳐 띄워 방 크기는 그대로 둔다. 다른 층의 것도 모두 보이고, 먼저 온 것이 맨 아래에 있어 새 카드가 와도 밀리지 않는다
    const waiting = [...new Set(this.pending.map((a) => a.missionId))];
    this.barsEl.replaceChildren(
      ...waiting.flatMap((id) => {
        const s = this.statuses.find((x) => x.missionId === id);
        return s ? [this.approvalBar(s, this.pendingOf(id))] : [];
      }),
    );
    this.tidyTags();

    if (focusKey) for (const n of Array.from(this.root.querySelectorAll<HTMLElement>('[data-key]'))) if (n.dataset.key === focusKey) n.focus({ preventScroll: true });
  }
}
