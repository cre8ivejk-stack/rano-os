// 현황판 사무실의 시기 장식·계절(renderer/seasonRules.ts)과 창밖 날씨(weather.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decorOf, parseLook, seasonOf, skyOf, welcomeYear } from '../../renderer/seasonRules.js';
import { fetchWeather, weatherKind, weatherUrl } from './weather.js';

const day = (s: string) => new Date(`${s}T12:00:00`);

test('장식은 정한 날에 바뀐다', () => {
  const want: [string, string | null][] = [
    ['2026-11-30', 'maple'], ['2026-12-01', 'tree'], ['2026-12-25', 'tree'], ['2026-12-26', 'tree'], ['2026-12-27', 'newyear'],
    ['2027-01-01', 'newyear'], ['2027-01-10', 'newyear'], ['2027-01-11', null], ['2027-03-19', null], ['2027-03-20', 'blossom'],
    ['2027-04-21', null], ['2027-07-01', 'summer'], ['2027-09-01', null], ['2027-10-20', 'pumpkin'], ['2027-11-01', 'maple'],
  ];
  for (const [d, name] of want) assert.equal(decorOf(day(d)), name, d);
});

test('설과 추석은 음력으로 이레 전부터 다음 날까지', () => {
  // 설날 2027-02-07·2028-01-27, 추석 2026-09-25·2027-09-15
  for (const [holiday, name] of [['2027-02-07', 'seollal'], ['2028-01-27', 'seollal'], ['2026-09-25', 'chuseok'], ['2027-09-15', 'chuseok']]) {
    const at = (k: number) => { const d = day(holiday); d.setDate(d.getDate() + k); return decorOf(d); };
    assert.deepEqual([-8, -7, 0, 1, 2].map(at), [null, name, name, name, null], holiday);
  }
});

test('연초 장식의 해와 계절', () => {
  assert.equal(welcomeYear(day('2026-12-27')), 2027);
  assert.equal(welcomeYear(day('2027-01-05')), 2027);
  assert.deepEqual(['2026-12-25', '2027-03-01', '2027-08-31', '2027-09-01'].map((d) => seasonOf(day(d))), ['winter', 'spring', 'summer', 'autumn']);
});

test('사무실 모습은 자동이 기본이고, 고른 칸만 바뀐다', () => {
  const auto = { decor: 'auto', season: 'auto', weather: 'auto', sky: 'auto' };
  for (const x of [null, '', '깨진 값', 'null', '[]', '{"decor":"용","sky":3}']) assert.deepEqual(parseLook(x), auto, String(x));
  assert.deepEqual(parseLook('{"decor":"none","weather":"snow"}'), { ...auto, decor: 'none', weather: 'snow' });
  assert.deepEqual([6, 7, 16, 17, 19, 20].map((h) => skyOf(new Date(2026, 11, 25, h))), ['night', 'day', 'day', 'dusk', 'dusk', 'night']);
});

test('날씨 번호를 네 가지로 나눈다', () => {
  assert.deepEqual([0, 2, 3, 45, 61, 80, 95, 71, 86].map(weatherKind), ['clear', 'clear', 'cloud', 'cloud', 'rain', 'rain', 'rain', 'snow', 'snow']);
  for (const x of [null, '0', 4, 1.5, undefined]) assert.equal(weatherKind(x), null);
});

test('위치는 약 10km 로 뭉뚱그려 보내고, 안 되면 null', async () => {
  assert.match(weatherUrl(37.56653, 126.97796) ?? '', /latitude=37\.6&longitude=127\.0&current=weather_code$/);
  for (const [a, b] of [[91, 0], [0, 181], [NaN, 0], ['37', 127]]) assert.equal(weatherUrl(a, b), null);
  const reply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
  assert.equal(await fetchWeather(37.5, 127, reply({ current: { weather_code: 73 } })), 'snow');
  assert.equal(await fetchWeather(37.5, 127, reply({})), null);
  assert.equal(await fetchWeather(37.5, 127, reply({}, 500)), null);
  assert.equal(await fetchWeather(37.5, 127, async () => { throw new Error('끊김'); }), null);
});
