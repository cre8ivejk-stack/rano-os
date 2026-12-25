// 사무실 이름표 자리 정하기: 발밑이 기본이고, 다른 이름표·말풍선·이름판과 겹치면 가장 가까운 빈자리로 비켜 준다.
// 말풍선도 같은 방법으로 머리 위에서 비켜 준다(up).
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const GAP = 3; // 이름표 사이 틈(px)
const SIDE = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1]; // 이름표 너비의 몇 배만큼 옆으로
const DOWN = [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, -0.5, -1, -2]; // 이름표 높이의 몇 배만큼 아래로

export function overlap(a: Box, b: Box, gap = 0): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap;
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap;
  return w > 0 && h > 0 ? w * h : 0;
}

/** tags 는 기본 자리. 앞에서부터 자리를 잡고, 옮길 거리 [dx, dy] 를 돌려준다. blocks 는 가리면 안 되는 것, faces 는 되도록 피할 얼굴. up 이면 아래 대신 위로 비킨다(말풍선) */
export function layoutTags(tags: Box[], blocks: Box[], faces: Box[], bounds: Box, up = false): [number, number][] {
  const taken = [...blocks];
  return tags.map((t) => {
    let best: [number, number] = [0, 0];
    let bestBox = t;
    let bestCost = Infinity;
    for (const v of DOWN) {
      for (const s of SIDE) {
        const dx = Math.round(s * t.w);
        const dy = Math.round((up ? -v : v) * (t.h + GAP));
        const far = Math.hypot(dx, dy);
        if (far >= bestCost) continue;
        const box = { x: t.x + dx, y: t.y + dy, w: t.w, h: t.h };
        let cost = far;
        for (const b of taken) {
          const o = overlap(box, b, GAP);
          if (o) cost += 1000 + o;
        }
        for (const f of faces) cost += (overlap(box, f) / Math.min(t.w * t.h, f.w * f.h)) * 300;
        const outside = t.w * t.h - overlap(box, bounds);
        if (outside > 1) cost += 1000 + outside;
        if (cost < bestCost) {
          bestCost = cost;
          best = [dx, dy];
          bestBox = box;
        }
      }
    }
    taken.push(bestBox);
    return best;
  });
}
