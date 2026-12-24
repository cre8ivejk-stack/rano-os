// 사무실 배경 그림(assets/office/office.webp, 1344×756)의 자리표: 미션 파티션, 쉬는 곳, 걸어 다니는 길.
// 좌표는 모두 그림의 픽셀이고, 사람은 발끝 위치다. 배경 그림을 바꾸면 이 파일의 숫자도 함께 맞춘다.
export type Point = [number, number];

export const PLAN_W = 1344;
export const PLAN_H = 756;

export interface Booth {
  color: string; // 깔개 색 = 미션 색
  plate: Point; // 벽에 거는 이름판
  rug: Point; // 일할 때 은은하게 빛나는 자리
  lead: Point;
  team: Point[]; // 팀원은 앞에서부터, 두 번째 리더는 뒤에서부터(리더 앞쪽 자리) 쓴다
}

export const BOOTHS: Booth[] = [
  { color: '#5b8fc9', plate: [250, 272], rug: [300, 442], lead: [322, 452], team: [[262, 466], [206, 484], [352, 496]] },
  { color: '#e08a3c', plate: [370, 212], rug: [425, 378], lead: [462, 388], team: [[516, 412], [402, 436], [462, 448]] },
  { color: '#6fae4f', plate: [490, 152], rug: [545, 320], lead: [566, 336], team: [[620, 362], [530, 394], [592, 410]] },
  { color: '#8e62b8', plate: [858, 150], rug: [800, 312], lead: [790, 334], team: [[740, 362], [694, 344], [812, 396]] },
  { color: '#c9504f', plate: [980, 210], rug: [920, 378], lead: [910, 396], team: [[856, 412], [806, 432], [942, 438]] },
  { color: '#3f9f8d', plate: [1100, 270], rug: [1055, 436], lead: [1042, 452], team: [[1092, 478], [1140, 452], [998, 488]] },
];

/** 바닥에서 걸어 다닐 수 있는 점 */
export const NODES: Record<string, Point> = {
  sofa: [600, 555],
  barFront: [598, 490],
  barSide: [548, 440],
  tableLeft: [592, 424],
  tableBack: [672, 365],
  aisle: [668, 275],
  tableRight: [750, 420],
  tableFront: [672, 512],
  plaza: [752, 478],
  shelf: [806, 478],
  desk: [722, 565],
  door: [712, 640],
  // 파티션으로 가는 길목(쉴 때는 서 있지 않는다)
  left: [462, 432],
  farLeft: [345, 474],
  right: [866, 422],
  farRight: [974, 470],
};
/** 쉴 때 서 있는 점(서로 가리지 않고 라노 말풍선에도 안 가리는 곳만). 처음 자리는 이 순서로 고른다 */
export const REST_NODES = ['barFront', 'tableBack', 'door', 'tableRight', 'barSide', 'aisle', 'tableFront'];

const EDGES: [string, string][] = [
  ['sofa', 'barFront'], ['sofa', 'tableFront'], ['barFront', 'barSide'], ['barFront', 'tableFront'], ['barFront', 'tableLeft'],
  ['barSide', 'tableLeft'], ['tableLeft', 'tableBack'], ['tableBack', 'aisle'], ['tableBack', 'tableRight'], ['tableRight', 'plaza'], ['tableRight', 'shelf'],
  ['plaza', 'shelf'], ['plaza', 'tableFront'], ['tableFront', 'desk'], ['desk', 'door'], ['sofa', 'desk'],
  ['barSide', 'left'], ['left', 'farLeft'], ['tableRight', 'right'], ['right', 'farRight'],
];

export const RANO_SPOT: Point = [768, 562];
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
