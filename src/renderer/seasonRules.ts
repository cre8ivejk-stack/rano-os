// 사무실 코너 장식과 창밖 풍경을 날짜로 정하는 규칙(화면 없이 시험할 수 있게 따로 둔다). 시기를 바꾸려면 decorOf 만 고친다.
export type Decor = 'tree' | 'newyear' | 'seollal' | 'blossom' | 'summer' | 'chuseok' | 'pumpkin' | 'maple';
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

const dangi = new Intl.DateTimeFormat('en-u-ca-dangi', { month: 'numeric', day: 'numeric' });

/** 음력 "월/일". 윤달은 "4bis/1" 처럼 나와 명절과 섞이지 않는다 */
export function lunarOf(d: Date): string {
  const p = dangi.formatToParts(d);
  const of = (type: string) => p.find((x) => x.type === type)?.value ?? '';
  return `${of('month')}/${of('day')}`;
}

/** 명절 이레 전부터 다음 날(연휴 끝)까지인지 */
function nearHoliday(d: Date, lunar: string): boolean {
  for (let k = -1; k <= 7; k++) if (lunarOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + k, 12)) === lunar) return true;
  return false;
}

/** 그날 코너에 놓을 장식. 없으면 null(원래 화분만) */
export function decorOf(d: Date): Decor | null {
  const md = (d.getMonth() + 1) * 100 + d.getDate();
  if (md >= 1201 && md <= 1226) return 'tree';
  if (md >= 1227 || md <= 110) return 'newyear';
  if (md <= 301 && nearHoliday(d, '1/1')) return 'seollal';
  if (md >= 320 && md <= 420) return 'blossom';
  if (md >= 701 && md <= 831) return 'summer';
  if (md >= 901 && md <= 1015 && nearHoliday(d, '8/15')) return 'chuseok';
  if (md >= 1020 && md <= 1031) return 'pumpkin';
  if (md >= 1101 && md <= 1130) return 'maple';
  return null;
}

/** 연초 장식에 적을 해: 하반기에는 다가올 해(설정에서 일찍 골랐을 때도 맞게) */
export function welcomeYear(d: Date): number {
  return d.getFullYear() + (d.getMonth() >= 6 ? 1 : 0);
}

/** 설정 창에서 고를 수 있는 것과 화면에 보일 이름. 칸마다 'auto'(자동)가 기본 */
export const LOOKS = {
  decor: { none: '장식 없음', tree: '크리스마스 트리', newyear: '새해 Welcome', seollal: '설', blossom: '벚꽃', summer: '여름', chuseok: '추석', pumpkin: '호박등', maple: '단풍' },
  season: { spring: '봄', summer: '여름', autumn: '가을', winter: '겨울' },
  weather: { clear: '맑음', cloud: '흐림', rain: '비', snow: '눈' },
  sky: { day: '낮', dusk: '저녁', night: '밤' },
} as const;
export type LookKey = keyof typeof LOOKS;
export type OfficeLook = { [K in LookKey]: keyof (typeof LOOKS)[K] | 'auto' };

/** 저장해 둔 값을 읽는다. 없거나 모르는 값이면 그 칸은 자동 */
export function parseLook(saved: string | null): OfficeLook {
  let raw: Record<string, unknown> = {};
  try {
    raw = Object(JSON.parse(saved ?? '{}'));
  } catch {
    // 깨진 값은 모두 자동으로
  }
  const of = (key: LookKey) => (Object.keys(LOOKS[key]).includes(String(raw[key])) ? raw[key] : 'auto');
  return { decor: of('decor'), season: of('season'), weather: of('weather'), sky: of('sky') } as OfficeLook;
}

/** 실제 시각에 맞는 방의 밝기 */
export function skyOf(d: Date): 'day' | 'dusk' | 'night' {
  const h = d.getHours();
  return h >= 7 && h < 17 ? 'day' : h >= 17 && h < 20 ? 'dusk' : 'night';
}

export function seasonOf(d: Date): Season {
  const m = d.getMonth() + 1;
  return m >= 3 && m <= 5 ? 'spring' : m >= 6 && m <= 8 ? 'summer' : m >= 9 && m <= 11 ? 'autumn' : 'winter';
}
