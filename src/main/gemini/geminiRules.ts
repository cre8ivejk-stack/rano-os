// Gemini 이미지 만들기 (0.9.29): 구독 중인 구글 계정으로 로그인한 Gemini 화면에서 그림을 만든다(사용량 요금 없음).
// 2026-12-18부터 그림은 평소 크롬의 라노 확장(chrome-extension/, extensionBridge.ts)으로만 만든다. 예전 라노 전용 크롬 방식은 없앴다.
// 이 파일은 Electron 없이 시험할 수 있는 규칙만 둔다: 설정 값, 요청 글 정리, 파일 이름, 그림 종류 확인.
// Gemini 화면 조작(입력 칸·보내기 단추·그림 찾기)은 chrome-extension/background.js 안에 있다 — 구글 화면이 바뀌면 거기를 고친다.
import path from 'node:path';

/** 이미지 일을 맡을 AI: 'gemini' = 구독 계정 Gemini(평소 크롬 확장), 'off' = 쓰지 않음(기본) */
export type ImageAI = 'gemini' | 'off';
export const IMAGE_AI_CHOICES: readonly ImageAI[] = ['gemini', 'off'];

/** rano.json 맨 위 imageAI 값 → 'gemini' | 'off'. 없거나 다른 값이면 'off' */
export function imageAIFrom(raw: unknown): ImageAI {
  const v = typeof (raw as { imageAI?: unknown })?.imageAI === 'string' ? String((raw as { imageAI: string }).imageAI).trim().toLowerCase() : '';
  return v === 'gemini' ? 'gemini' : 'off';
}

/** 요청 글 한도. 너무 긴 글은 잘라서 넣는다 */
export const PROMPT_MAX = 2000;

/** 요청 글 정리: 앞뒤 빈칸, 제어 문자 빼기, 길이 자르기. 빈 글이면 '' */
export function cleanImagePrompt(s: unknown): string {
  // eslint-disable-next-line no-control-regex
  const t = String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return t.length > PROMPT_MAX ? t.slice(0, PROMPT_MAX) : t;
}

/** Gemini 에 넣을 글. 그림을 만들라는 말을 앞에 붙여 글 답만 오는 일을 줄인다 */
export function geminiRequestText(prompt: string): string {
  return `아래 설명대로 이미지를 생성해 줘. 설명 글 없이 이미지만 보여 줘.\n\n${prompt}`;
}

/** 그림 종류 → 확장자. 모르는 종류면 null(저장하지 않음) */
export function extFromMime(mime: string): '.png' | '.jpg' | '.webp' | null {
  const m = String(mime ?? '').toLowerCase().split(';')[0].trim();
  if (m === 'image/png') return '.png';
  if (m === 'image/jpeg' || m === 'image/jpg') return '.jpg';
  if (m === 'image/webp') return '.webp';
  return null;
}

/** 파일 앞머리로 그림 종류를 다시 확인한다(받은 종류 표시를 그대로 믿지 않는다) */
export function sniffImageMime(data: Uint8Array): string | null {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && String.fromCharCode(...data.slice(0, 4)) === 'RIFF' && String.fromCharCode(...data.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** 그림 파일 이름: 글자·숫자·한글·-·_ 만 남기고 60자까지. 비면 image-<시각>. 같은 이름이 있으면 -2, -3 … */
export function imageFilePath(dir: string, name: unknown, ext: string, exists: (p: string) => boolean, now = new Date()): string {
  let base = String(name ?? '')
    .replace(/\.(png|jpe?g|webp|gif)$/i, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 60);
  if (!base) {
    const p = (n: number) => String(n).padStart(2, '0');
    base = `image-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  }
  let file = path.join(dir, `${base}${ext}`);
  for (let i = 2; exists(file) && i < 1000; i++) file = path.join(dir, `${base}-${i}${ext}`);
  return file;
}
