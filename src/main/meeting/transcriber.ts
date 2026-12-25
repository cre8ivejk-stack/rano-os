// 맥 안 받아쓰기 보조 프로그램(native/rano-transcribe)을 띄우고 소리를 흘려 넣는다 (회의 탭, 0.9.36).
// 보조 프로그램은 맥에 들어 있는 받아쓰기(SpeechAnalyzer)를 써서 소리를 이 맥 밖으로 보내지 않는다.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** 낱말과 시각(말한 사람을 나눌 때 문장을 자르는 데 쓴다). text 는 앞뒤 빈칸까지 그대로 */
export interface Word {
  start: number;
  end: number;
  text: string;
}

export type TranscribeEvent =
  | { type: 'status'; state: 'downloading' | 'ready' }
  | { type: 'text'; final: boolean; start: number; end: number; text: string; words?: Word[] }
  | { type: 'error'; code: string; message: string }
  | { type: 'done' };

/** 보조 프로그램이 낸 한 줄을 읽는다. 모르는 줄은 null */
export function parseLine(line: string): TranscribeEvent | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  let o: any;
  try {
    o = JSON.parse(t);
  } catch {
    return null;
  }
  if (o?.type === 'status' && (o.state === 'downloading' || o.state === 'ready')) return { type: 'status', state: o.state };
  if (o?.type === 'text' && typeof o.text === 'string') {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const words = Array.isArray(o.words) ? o.words.filter((w: any) => w && typeof w.text === 'string').map((w: any): Word => ({ start: num(w.start), end: num(w.end), text: w.text })) : [];
    return { type: 'text', final: o.final === true, start: num(o.start), end: num(o.end), text: o.text, ...(words.length ? { words } : {}) };
  }
  if (o?.type === 'error') return { type: 'error', code: String(o.code ?? 'unknown'), message: String(o.message ?? '받아쓰기에 문제가 생겼어요.') };
  if (o?.type === 'done') return { type: 'done' };
  return null;
}

/** 조각으로 오는 출력을 줄 단위로 자른다 */
export class LineSplitter {
  private rest = '';
  push(chunk: string): string[] {
    this.rest += chunk;
    const lines = this.rest.split('\n');
    this.rest = lines.pop() ?? '';
    return lines.filter((l) => l.trim());
  }
}

/** 보조 프로그램 위치: 개발 중엔 app/native/bin, 포장 뒤엔 app.asar.unpacked/native/bin */
export function helperPath(appPath: string): string {
  const base = path.basename(appPath) === 'app.asar' ? path.join(path.dirname(appPath), 'app.asar.unpacked') : appPath;
  return path.join(base, 'native', 'bin', 'rano-transcribe');
}

export interface SpawnSpec {
  command: string;
  args: string[];
}

/** 녹음 한 번 동안 보조 프로그램 하나를 띄워 둔다 */
export class LiveTranscriber {
  private child: ChildProcess | null = null;
  private finished: Promise<void> | null = null;
  private sawDone = false;
  private sawError = false;

  constructor(private readonly spec: SpawnSpec, private readonly onEvent: (e: TranscribeEvent) => void) {}

  static available(command: string): boolean {
    return process.platform === 'darwin' && existsSync(command);
  }

  start(): void {
    const child = spawn(this.spec.command, this.spec.args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    const split = new LineSplitter();
    child.stdout?.setEncoding('utf-8');
    child.stdout?.on('data', (d: string) => {
      for (const line of split.push(d)) {
        const e = parseLine(line);
        if (!e) continue;
        if (e.type === 'done') this.sawDone = true;
        if (e.type === 'error') this.sawError = true;
        this.onEvent(e);
      }
    });
    child.stderr?.on('data', () => undefined); // 보조 프로그램의 진단 글은 화면에 내지 않는다
    child.stdin?.on('error', () => undefined); // 프로그램이 먼저 끝났을 때 쓰기 오류는 무시
    this.finished = new Promise((resolve) => {
      child.on('error', (err) => {
        if (!this.sawError) this.onEvent({ type: 'error', code: 'spawn', message: `받아쓰기 프로그램을 띄우지 못했어요: ${err.message}` });
        this.sawError = true;
        resolve();
      });
      child.on('exit', (code) => {
        if (!this.sawDone && !this.sawError && code !== 0) this.onEvent({ type: 'error', code: 'exit', message: `받아쓰기 프로그램이 멈췄어요(종료 번호 ${code ?? '없음'}).` });
        this.child = null;
        resolve();
      });
    });
  }

  /** 16kHz·한 채널·16비트 소리 조각 */
  write(pcm: Buffer): void {
    const s = this.child?.stdin;
    if (s && !s.destroyed && s.writable) s.write(pcm);
  }

  /** 파일을 한꺼번에 넣을 때: 받아쓰기 프로그램이 따라올 때까지 기다린다 */
  async feed(pcm: Buffer): Promise<void> {
    const s = this.child?.stdin;
    if (!s || s.destroyed || !s.writable || s.write(pcm)) return;
    await new Promise<void>((resolve) => {
      const go = () => {
        s.off('drain', go);
        s.off('close', go);
        resolve();
      };
      s.on('drain', go);
      s.on('close', go);
    });
  }

  /** 바로 끈다(멈춰서 새로 띄울 때·취소할 때) */
  kill(): void {
    this.child?.kill();
  }

  /** 입력을 닫아 남은 글을 마무리하게 하고, 끝날 때까지 기다린다. 오래 걸리면 끈다. */
  async stop(timeoutMs = 20000): Promise<void> {
    const child = this.child;
    if (child?.stdin && !child.stdin.destroyed) child.stdin.end();
    if (!this.finished) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.finished,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.child?.kill();
          resolve();
        }, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
}
