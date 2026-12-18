// 이미지 만들기 연결 자리 (0.9.29): 실제로 그림을 만드는 쪽(평소 크롬의 라노 확장, extensionBridge.ts pickImageMaker)을 main.ts 가 여기에 꽂는다.
// leaderTools.ts 의 make_image 는 이 자리만 보므로 Electron 없이 가짜로 시험할 수 있다.
import { promises as fs, existsSync } from 'node:fs';
import { cleanImagePrompt, extFromMime, imageFilePath } from './geminiRules.js';

export type ImageMakeResult = { ok: true; data: Uint8Array; mime: string; manual?: boolean } | { ok: false; message: string; needsLogin?: boolean };

export interface ImageMakeRequest {
  prompt: string; // 정리된 요청 글(cleanImagePrompt)
  signal?: AbortSignal; // 과제가 멈추면 기다리기를 그만둔다
  onNote?: (text: string) => void; // 진행 안내(현황판 활동 줄)
}

export type ImageMaker = (req: ImageMakeRequest) => Promise<ImageMakeResult>;

let maker: ImageMaker | null = null;

export function setImageMaker(fn: ImageMaker | null): void {
  maker = fn;
}

export function imageMaker(): ImageMaker | null {
  return maker;
}

/** make_image 도구 몸통: 요청 글을 정리해 그림을 만들고, 이 과제의 시안 폴더(dir)에 저장한 뒤 안내 글을 돌려준다 */
export async function makeImageToFile(
  make: ImageMaker,
  dir: string | undefined,
  args: { prompt?: unknown; fileName?: unknown },
  opts: { signal?: AbortSignal; onNote?: (t: string) => void } = {},
): Promise<{ ok: boolean; text: string; file?: string }> {
  if (!dir) return { ok: false, text: '진행 중인 과제가 없어 그림을 저장할 곳이 없어요.' };
  const prompt = cleanImagePrompt(args.prompt);
  if (!prompt) return { ok: false, text: 'prompt(무엇을 그릴지)가 비어 있어요.' };
  const r = await make({ prompt, signal: opts.signal, onNote: opts.onNote });
  if (!r.ok) return { ok: false, text: `${r.message}${r.needsLogin ? '' : ' 그림 없이 일을 이어 가고, 보고에 "이미지 만들기 실패"와 요청 글을 적어 주세요.'}` };
  const ext = extFromMime(r.mime);
  if (!ext) return { ok: false, text: '받아 온 그림 종류를 알 수 없어 저장하지 않았어요.' };
  await fs.mkdir(dir, { recursive: true });
  const file = imageFilePath(dir, args.fileName, ext, (p) => existsSync(p));
  await fs.writeFile(file, r.data, { flag: 'wx' });
  return {
    ok: true,
    file,
    text: `그림을 만들어 저장했어요: ${file}${r.manual ? ' (자동으로 안 돼 사용자가 Gemini 창에서 직접 만든 그림이에요)' : ''}\n이 파일은 이 과제의 시안 폴더에 있어 사용자가 결과물함·[시안 열기]로 볼 수 있어요. 그림은 Read 로 볼 수 있어요. 작업 폴더에 넣어야 하면 cp 로 복사하세요(평소 쓰기 규칙대로).`,
  };
}
