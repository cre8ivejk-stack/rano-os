// 현황판 사무실의 코너 장식·벽 깃발줄·창밖 풍경. 무엇을 보일지는 seasonRules.ts, 좌표는 방 그림(1344×756)의 픽셀.
// 그림: assets/office/season.webp(장식 4×2칸 + 숫자 풍선 한 줄), views.webp(봄·여름·가을·겨울), glass.webp(방 그림에서 유리만 뚫은 창)
import { PLAN_H, PLAN_W } from './floorPlan.js';
import { decorOf, parseLook, seasonOf, welcomeYear, type Decor, type OfficeLook, type Season } from './seasonRules.js';

type Sky = 'day' | 'dusk' | 'night';

const LOOK_KEY = 'rano.officeLook';
/** 설정 창에서 모습을 바꾸면 window 에 알리는 이름. 사무실이 듣고 바로 다시 그린다 */
export const LOOK_EVENT = 'rano:office-look';

export function loadLook(): OfficeLook {
  try {
    return parseLook(localStorage.getItem(LOOK_KEY));
  } catch {
    return parseLook(null);
  }
}

export function saveLook(look: OfficeLook): boolean {
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(look));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(LOOK_EVENT));
  return true;
}

const art = (name: string) => new URL(`../../assets/office/${name}.webp`, import.meta.url).href;
const SHEET = art('season');
const VIEWS = art('views');
const GLASS = art('glass');

/** 코너(두 벽이 만나는 안쪽 구석, 큰 화분 앞) 바닥 가운데 */
const CORNER_X = 674;
const CORNER_Y = 272;

const DECOR: Record<Decor, { cell: number; w: number; scale: number; lit?: boolean; flags: [string, string, string] }> = {
  tree: { cell: 0, w: 80, scale: 0.4, lit: true, flags: ['#a8443a', '#3f6f4e', '#e3b85a'] },
  newyear: { cell: 1, w: 63, scale: 0.3, lit: true, flags: ['#e3b85a', '#f3e6c4', '#3f6f4e'] },
  seollal: { cell: 2, w: 69, scale: 0.3, flags: ['#b8433c', '#3d5a8c', '#e8c66a'] },
  blossom: { cell: 3, w: 83, scale: 0.33, flags: ['#f0c9c4', '#f7ead8', '#a9bf86'] },
  summer: { cell: 4, w: 86, scale: 0.32, flags: ['#4f8f8b', '#f3e6c4', '#d9694f'] },
  chuseok: { cell: 5, w: 72, scale: 0.28, lit: true, flags: ['#d9a441', '#8a5a3a', '#f3e6c4'] },
  pumpkin: { cell: 6, w: 53, scale: 0.29, lit: true, flags: ['#d9772e', '#4a3a4f', '#e8c66a'] },
  maple: { cell: 7, w: 84, scale: 0.325, flags: ['#c0562f', '#dd9a3c', '#8a4a2f'] },
};
const DIGIT_W = [105, 70, 98, 98, 108, 95, 100, 98, 98, 100]; // 숫자 풍선 폭(칸 110)
const VIEW_AT: Record<Season, number> = { spring: 0, summer: 1, autumn: 2, winter: 3 };

// 창문: 왼쪽 위 모서리, 폭 52, 높이 94. 벽을 따라 비스듬하다
const WINDOWS = [0, 1, 2, 3].map((i) => ({ x: 575 - i * 120.5, y: 109 + i * 60.5 }));
const WIN_W = 52;
const WIN_H = 94;

function piece(x: number, y: number, w: number, h: number, box: [number, number, number, number]): string {
  return `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${box.join(' ')}"><image href="${SHEET}" width="1160" height="810"/></svg>`;
}

function decorSvg(name: Decor, year: number): string {
  const { cell, w, scale } = DECOR[name];
  const left = CORNER_X - 145 * scale;
  const top = CORNER_Y - 328 * scale;
  let s = `<ellipse cx="${CORNER_X}" cy="${CORNER_Y - 5}" rx="${w / 2}" ry="9" fill="#1e0f05" opacity=".28"/>`;
  if (name === 'newyear') {
    // 숫자 풍선은 입간판 위에 떠 있고 끈이 간판 꼭대기에 묶여 있다
    const h = 28;
    const digits = [...String(year)].map(Number);
    const widths = digits.map((n) => (DIGIT_W[n] * h) / 146);
    let x = CORNER_X - (widths.reduce((a, b) => a + b, 0) + digits.length - 1) / 2;
    digits.forEach((n, i) => {
      const y = top - 18 - (i % 2) * 2.5;
      s += `<path d="M${x + widths[i] / 2} ${y + h}Q${x + widths[i] / 2} ${y + h + 10} ${CORNER_X} ${top + 20}" stroke="#e9d3a0" stroke-width=".7" fill="none"/>`;
      s += piece(x, y, widths[i], h, [n * 110 + 55 - DIGIT_W[n] / 2, 662, DIGIT_W[n], 146]);
      x += widths[i] + 1;
    });
  }
  s += piece(left, top, 290 * scale, 330 * scale, [(cell % 4) * 290, Math.floor(cell / 4) * 330, 290, 330]);
  if (name === 'newyear') {
    s += `<text transform="matrix(.93 .35 -.13 .99 ${left + 130 * scale} ${top + 153 * scale})" text-anchor="middle" font-family="Georgia, serif" font-style="italic" font-weight="700" fill="#fff3cf"><tspan x="0" font-size="7.2">Welcome</tspan><tspan x="0" dy="12" font-size="11.5">${year}</tspan></text>`;
  }
  return s;
}

/** 오른쪽 벽을 따라 늘어진 깃발줄 */
function flagsSvg(colors: [string, string, string]): string {
  let s = '';
  let n = 0;
  for (const [x0, x1] of [[684, 812], [812, 940], [940, 1068], [1068, 1180]]) {
    const at = (t: number): [number, number] => {
      const x = x0 + (x1 - x0) * t;
      return [x, x * 0.482 - 247 + 62 * t * (1 - t)];
    };
    s += `<path d="M${[0, 0.25, 0.5, 0.75, 1].map((t) => at(t).join(' ')).join('L')}" stroke="#5a3a1e" stroke-width="1" fill="none"/>`;
    for (let i = 0; i < 8; i++) {
      const a = at(i / 8 + 0.02);
      const b = at(i / 8 + 0.105);
      s += `<path d="M${a.join(' ')}L${b.join(' ')}L${(a[0] + b[0]) / 2} ${(a[1] + b[1]) / 2 + 13}Z" fill="${colors[n++ % 3]}" stroke="#5a3a1e" stroke-width=".5"/>`;
    }
  }
  return s;
}

function viewSvg(season: Season, weather: Weather | null, sky: Sky): string {
  const veil = (color: string, o: number) => `<rect width="${WIN_W}" height="${WIN_H}" fill="${color}" opacity="${o}"/>`;
  let s = `<svg y="-14" width="${WIN_W}" height="118" viewBox="${VIEW_AT[season] * 180} 0 180 400" preserveAspectRatio="none"><image href="${VIEWS}" width="720" height="400"/></svg>`;
  if (weather === 'cloud') s += veil('#9aa3ab', 0.5);
  if (weather === 'rain') s += veil('#6f7f90', 0.55);
  if (weather === 'snow') s += veil('#c3ccd6', 0.5);
  if (sky === 'dusk') s += veil('#f08a4b', 0.3);
  if (sky === 'night') s += veil('#141b46', 0.72);
  if (sky === 'night' && weather !== 'cloud' && weather !== 'rain' && weather !== 'snow') s += '<circle cx="38" cy="16" r="5" fill="#fff3c4"/>';
  for (let i = 0; i < 18; i++) {
    const x = (i * 19.7) % WIN_W;
    const y = (i * 37.3) % WIN_H;
    if (weather === 'rain') s += `<path class="fl-rain" d="M${x} ${y}l-1.6 7" stroke="#dcebf7" stroke-width=".7" opacity=".85"/>`;
    if (weather === 'snow') s += `<circle class="fl-snow" cx="${x}" cy="${y}" r="${0.8 + (i % 3) * 0.35}" fill="#fff"/>`;
  }
  const clip = WINDOWS.map(({ x, y }) => `<path d="M${x} ${y}l${WIN_W} -27v${WIN_H}l-${WIN_W} 27z"/>`).join('');
  return (
    `<defs><clipPath id="fl-win"><rect width="${WIN_W}" height="${WIN_H}"/></clipPath><clipPath id="fl-wins">${clip}</clipPath></defs>` +
    WINDOWS.map(({ x, y }) => `<g transform="matrix(1 ${-27 / WIN_W} 0 1 ${x} ${y})"><g clip-path="url(#fl-win)">${s}</g></g>`).join('') +
    `<g clip-path="url(#fl-wins)"><image href="${GLASS}" x="205" y="75" width="430" height="320"/></g>` // 창살과 창 앞의 모니터·화분을 풍경 앞에 다시 그린다
  );
}

export class SeasonView {
  /** 방 그림 바로 위에 깔 층(창밖·깃발줄·장식). 저녁·밤 색은 이 위에 덮인다 */
  readonly el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  /** 밤에 장식 불빛이 번지는 자리 */
  readonly glow = document.createElement('div');
  private drawn = '';

  constructor() {
    this.el.setAttribute('viewBox', `0 0 ${PLAN_W} ${PLAN_H}`);
    this.el.setAttribute('class', 'fl-season');
    this.el.setAttribute('aria-hidden', 'true');
    this.glow.className = 'fl-season-glow';
    this.glow.style.left = `${(CORNER_X / PLAN_W) * 100}%`;
    this.glow.style.top = `${((CORNER_Y - 60) / PLAN_H) * 100}%`;
  }

  /** 바뀐 것이 있을 때만 다시 그린다(내리던 비·눈이 끊기지 않게) */
  draw(now: Date, sky: Sky, weather: Weather | null, look: OfficeLook): void {
    const decor = look.decor === 'auto' ? decorOf(now) : look.decor === 'none' ? null : look.decor;
    const season = look.season === 'auto' ? seasonOf(now) : look.season;
    const year = welcomeYear(now);
    const key = [decor, season, year, sky, weather].join('|');
    if (key === this.drawn) return;
    this.drawn = key;
    this.el.innerHTML = viewSvg(season, weather, sky) + (decor ? flagsSvg(DECOR[decor].flags) + decorSvg(decor, year) : '');
    this.el.querySelectorAll<SVGElement>('.fl-rain').forEach((n, i) => (n.style.animationDelay = `-${(i % 7) * 0.13}s`));
    this.el.querySelectorAll<SVGElement>('.fl-snow').forEach((n, i) => (n.style.animationDelay = `-${(i % 18) * 0.4}s`));
    this.glow.hidden = !(decor && DECOR[decor].lit);
  }
}

const HOUR = 60 * 60_000;

/** 맥의 현재 위치로 지금 날씨를 한 시간에 한 번 알아본다. 위치를 허락하지 않았거나 연결이 안 되면 null(계절 풍경만) */
export class WeatherWatch {
  now: Weather | null = null;
  private nextAt = 0;
  private asking = false;

  constructor(private readonly onChange: () => void) {}

  check(): void {
    if (this.asking || Date.now() < this.nextAt || !navigator.geolocation || !window.rano?.officeWeather) return;
    this.asking = true;
    const done = (w: Weather | null, again: number) => {
      this.asking = false;
      this.nextAt = Date.now() + again;
      if (w === this.now) return;
      this.now = w;
      this.onChange();
    };
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        window.rano.officeWeather(coords.latitude, coords.longitude).then(
          (w) => done(w, w ? HOUR : HOUR / 6),
          () => done(null, HOUR / 6),
        );
      },
      (e) => done(null, e.code === e.PERMISSION_DENIED ? HOUR : HOUR / 6),
      { maximumAge: HOUR, timeout: 30_000 },
    );
  }
}
