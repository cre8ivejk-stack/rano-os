// 현황판 사무실의 창밖 날씨. Open-Meteo(가입·열쇠 없음)에 위치를 소수 첫째 자리(약 10km)로 뭉뚱그려 보내고 날씨 번호만 받는다.
import type { Weather } from '../../shared/types.js';

/** 날씨 번호(WMO weather code) → 창밖에 보일 네 가지. 모르는 번호면 null */
export function weatherKind(code: unknown): Weather | null {
  if (typeof code !== 'number' || !Number.isInteger(code)) return null;
  if (code >= 0 && code <= 2) return 'clear'; // 맑음~구름 조금
  if (code === 3 || code === 45 || code === 48) return 'cloud'; // 흐림·안개
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99)) return 'rain';
  return null;
}

/** 보낼 주소. 위치가 이상하면 null */
export function weatherUrl(lat: unknown, lon: unknown): string | null {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(1)}&longitude=${lon.toFixed(1)}&current=weather_code`;
}

/** 지금 날씨. 연결이 안 되거나 답이 이상하면 null */
export async function fetchWeather(lat: unknown, lon: unknown, get: (url: string) => Promise<Response> = (url) => fetch(url, { signal: AbortSignal.timeout(15_000) })): Promise<Weather | null> {
  const url = weatherUrl(lat, lon);
  if (!url) return null;
  try {
    const res = await get(url);
    if (!res.ok) return null;
    return weatherKind(((await res.json()) as { current?: { weather_code?: unknown } })?.current?.weather_code);
  } catch {
    return null;
  }
}
