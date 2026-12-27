// 사무실 배경 그림(assets/office/office.webp, 1344×756)의 자리표: 미션 파티션, 휴식 공간, 걸어 다니는 길.
// 좌표는 모두 그림의 픽셀이고, 사람은 발끝 위치다. 배경 그림을 바꾸면 이 파일의 숫자도 함께 맞춘다.
export type Point = [number, number];

export const PLAN_W = 1344;
export const PLAN_H = 756;

export interface Booth {
  color: string; // 깔개 색 = 미션 색
  plate: Point; // 벽에 거는 이름판
  rug: Point; // 일할 때 은은하게 빛나는 자리
  lead: Point; // 서서 기다리는 자리(쉬는 중에 승인할 것이 남았을 때)
  chair: Point; // 책상 의자 바퀴의 아래 끝. 일하는 리더가 앉는다
  empty: Point; // 방 그림에 그려진 빈 의자를 지우는 조각(nochair.webp 한 칸, 60×76)의 왼쪽 위
  front?: Point[]; // 의자보다 앞에 있는 칸막이. 앉은 리더 앞에 다시 그린다
  team: Point[]; // 리더가 하나일 때 팀원이 서는 자리. 앞에서부터 쓴다
  side: Point; // 둘째 리더가 앉는 보조 책상의 의자(둘째 리더가 있을 때만 책상이 생긴다)
  sideTeam: Point[]; // 보조 책상이 있을 때 팀원이 서는 자리
}

export const BOOTHS: Booth[] = [
  { color: '#5b8fc9', plate: [264, 265], rug: [300, 442], lead: [322, 452], chair: [301, 444], empty: [267, 375], team: [[346, 474], [246, 482], [296, 504]], side: [335, 499], sideTeam: [[212, 484], [256, 512]] },
  { color: '#e08a3c', plate: [370, 212], rug: [425, 378], lead: [462, 388], chair: [422, 383], empty: [388, 314], front: [[350, 329], [404, 353.5], [404, 434], [350, 457]], team: [[482, 420], [528, 444], [420, 452]], side: [488, 429], sideTeam: [[529, 430], [561, 466]] },
  { color: '#6fae4f', plate: [490, 152], rug: [545, 320], lead: [566, 336], chair: [541, 325], empty: [507, 256], front: [[470, 268], [524, 293.5], [524, 375], [470, 397]], team: [[602, 360], [646, 378], [548, 396]], side: [607, 371], sideTeam: [[655, 350], [585, 408]] },
  { color: '#8e62b8', plate: [858, 150], rug: [800, 312], lead: [790, 334], chair: [810, 322], empty: [784, 253], front: [[827.5, 296], [880, 270], [880, 397], [827.5, 376]], team: [[751, 360], [707, 378], [805, 396]], side: [744, 368], sideTeam: [[700, 350], [766, 408]] },
  { color: '#c9504f', plate: [980, 210], rug: [920, 378], lead: [910, 396], chair: [930, 383], empty: [904, 314], front: [[947, 356], [1000, 330], [1000, 457], [947, 435]], team: [[871, 420], [825, 444], [933, 452]], side: [864, 429], sideTeam: [[822, 430], [790, 466]] },
  { color: '#3f9f8d', plate: [1080, 260], rug: [1055, 436], lead: [1042, 452], chair: [1052, 443], empty: [1026, 374], team: [[1007, 474], [1118, 460], [1057, 504]], side: [1018, 498], sideTeam: [[1118, 460], [1076, 518]] },
];

/** 앉는 자리: 발끝(책상이면 의자 바퀴) 위치. SEATS 는 휴식 공간의 것으로, 미션 순서대로 한 자리씩 정해져 있어 쉬는 동안 움직이지 않는다 */
export interface Seat {
  node?: string; // 휴식 공간 자리의 길목 이름
  desk?: boolean; // 자기 칸 책상 의자
  at: Point;
  flip: boolean; // 그림은 왼쪽을 본다. true 면 오른쪽을 보고 앉는다
  tagUp?: number; // 이름표를 발밑보다 이만큼 위에 단다(바로 앞에 쉬는 사람이 앉는 자리)
}
export const SEATS: (Seat & { node: string })[] = [
  { node: 'sofaL', at: [604, 655], flip: true },
  { node: 'sofaR', at: [650, 633], flip: true },
  { node: 'stoolL', at: [500, 590], flip: false },
  { node: 'poufR', at: [722, 533], flip: false },
  { node: 'poufL', at: [630, 533], flip: true }, // 다섯 번째 우파루파는 아가미가 넓어 옆이 빈 자리에 앉는다
  { node: 'stoolR', at: [550, 569], flip: false }, // 옆 의자와 붙어 있어 여섯 번째에만 쓴다
];
/** 셋째 리더부터 함께 쓰는 가운데 둥근 탁자의 두 자리와, 그 앞에 펴는 노트북(자판 가운데) */
export const TABLE_SEATS: (Seat & { laptop: Point })[] = [
  { desk: true, at: [727, 465], flip: false, tagUp: 28, laptop: [696, 420] },
  { desk: true, at: [617, 465], flip: true, tagUp: 28, laptop: [648, 420] },
];
/** 휴식 공간에 더 놓은 가구(assets/office/lounge.webp). at 은 바닥에 닿는 가운데 */
export const LOUNGE_RUG: Point = [676, 530]; // 가운데 탁자에 앉은 리더의 의자(465)와도 떨어져 있어야 한다. 커피 바(오른쪽 끝 571)와 사이에 바닥이 보여야 바 위에 얹힌 것처럼 보이지 않는다
export const LOUNGE_PROPS: { col: number; at: Point; w: number }[] = [
  { col: 0, at: [630, 536], w: 46 },
  { col: 0, at: [722, 536], w: 46 },
  { col: 1, at: [676, 538], w: 50 },
];

/** 바닥에서 걸어 다닐 수 있는 점 */
export const NODES: Record<string, Point> = {
  sofa: [592, 556],
  barFront: [598, 490],
  barSide: [548, 440],
  tableLeft: [592, 424],
  tableBack: [672, 365],
  tableRight: [750, 420],
  tableFront: [660, 490],
  plaza: [752, 478],
  desk: [722, 565],
  door: [712, 640],
  stools: [574, 590],
  sofaFront: [672, 658],
  // 파티션으로 가는 길목
  left: [462, 432],
  farLeft: [345, 474],
  right: [866, 422],
  farRight: [974, 470],
  ...Object.fromEntries(SEATS.map((s) => [s.node, s.at])),
};

const EDGES: [string, string][] = [
  ['sofa', 'barFront'], ['barFront', 'barSide'], ['barFront', 'tableFront'], ['barFront', 'tableLeft'],
  ['barSide', 'tableLeft'], ['tableLeft', 'tableBack'], ['tableBack', 'tableRight'], ['tableRight', 'plaza'],
  ['plaza', 'tableFront'], ['plaza', 'desk'], ['desk', 'door'], ['sofa', 'desk'],
  ['barSide', 'left'], ['left', 'farLeft'], ['tableRight', 'right'], ['right', 'farRight'],
  // 휴식 공간의 자리로
  ['door', 'sofaFront'], ['sofaFront', 'sofaL'], ['sofaFront', 'sofaR'], ['sofa', 'stools'], ['stools', 'stoolL'], ['stools', 'stoolR'],
  ['barFront', 'poufL'], ['plaza', 'poufR'],
];

export const RANO_SPOT: Point = [752, 658]; // 안내 창구 앞 빈 바닥. 소파(오른쪽 끝 684)·승인 창구 단추(왼쪽 끝 795)와 겹치지 않고, 뒤쪽 휴식 자리의 이름표가 얼굴을 가리지 않는다
export const BELL_SPOT: Point = [838, 634];
export const SHELF_SPOT: Point = [985, 592];
export const LAMP_SPOT: Point = [672, 395];

export function neighbors(node: string): string[] {
  return EDGES.flatMap(([a, b]) => (a === node ? [b] : b === node ? [a] : []));
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function nearestNode(p: Point): string {
  return Object.keys(NODES).reduce((best, k) => (distance(NODES[k], p) < distance(NODES[best], p) ? k : best));
}

/** from 근처 점에서 to 근처 점까지 길을 따라가는 점들(마지막은 to) */
export function route(from: Point, to: Point): Point[] {
  const start = nearestNode(from);
  const goal = nearestNode(to);
  const prev = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  while (queue.length && !prev.has(goal)) {
    const cur = queue.shift() as string;
    for (const n of neighbors(cur)) {
      if (prev.has(n)) continue;
      prev.set(n, cur);
      queue.push(n);
    }
  }
  const path: Point[] = [];
  for (let k: string | null | undefined = prev.has(goal) ? goal : null; k; k = prev.get(k)) path.unshift(NODES[k]);
  if (path.length && distance(path[0], from) < 2) path.shift();
  if (!path.length || distance(path[path.length - 1], to) >= 2) path.push(to);
  return path;
}
