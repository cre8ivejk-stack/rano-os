// 말한 사람 나누기 (회의 탭 3단계): 맥 안에서 도는 공개 도구(sherpa-onnx)로 목소리를 구분한다. 소리는 이 맥 밖으로 나가지 않는다.
// 도구와 모델(약 65MB)은 사용자가 [준비하기]를 눌렀을 때 한 번 받아 데이터 폴더 tools/speakers 에 둔다. 받은 파일은 지문(sha256)이 맞을 때만 쓴다.
// 나누려면 소리가 필요해, 켠 회의만 소리를 임시 파일에 둔다. 다시 나눌 수 있게 회의록을 만들 때까지 두고, 늦어도 하루 뒤에는 지운다(12/25 사용자 결정).
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { MeetingSegment } from '../../shared/types.js';
import type { Word } from './transcriber.js';

const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
export interface ToolPart {
  url: string;
  sha256: string;
  size: number;
  files: { from: string; to: string }[]; // 압축 안 위치 → 둘 위치. from 이 빈 글이면 받은 파일 그대로
}
/** 쓰는 판을 고정한다(새 판으로 올릴 때는 지문도 함께 바꾼다) */
export const PARTS: ToolPart[] = [
  {
    url: `${BASE}/v2.0.4/sherpa-onnx-v2.0.4-osx-arm64-shared-no-tts.tar.bz2`,
    sha256: '3cc8adbcccd438e6246c830ad27dff1bae7606fe83353a0af513b4c920dda824',
    size: 30081908,
    files: [
      { from: 'bin/sherpa-onnx-offline-speaker-diarization', to: 'bin/split' },
      { from: 'lib/libonnxruntime.dylib', to: 'lib/libonnxruntime.dylib' },
    ],
  },
  {
    url: `${BASE}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`,
    sha256: '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488',
    size: 6958444,
    files: [
      { from: 'model.onnx', to: 'segment.onnx' },
      { from: 'LICENSE', to: 'segment-LICENSE.txt' },
    ],
  },
  {
    url: `${BASE}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`,
    sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b',
    size: 28281165,
    files: [{ from: '', to: 'voice.onnx' }],
  },
];

export interface Turn {
  start: number;
  end: number;
  speaker: number;
}

/** 도구가 낸 "0.318 -- 6.865 speaker_00" 줄을 읽는다 */
export function parseTurns(out: string): Turn[] {
  return [...out.matchAll(/^\s*([\d.]+)\s+--\s+([\d.]+)\s+speaker_(\d+)\s*$/gm)].map((m) => ({ start: Number(m[1]), end: Number(m[2]), speaker: Number(m[3]) })).sort((a, b) => a.start - b.start);
}

export class SpeakerTool {
  constructor(
    private readonly dir: string,
    private readonly parts: ToolPart[] = PARTS,
    private readonly get: (url: string, signal: AbortSignal) => Promise<Response> = (url, signal) => fetch(url, { signal }),
  ) {}

  ready(): boolean {
    return process.platform === 'darwin' && process.arch === 'arm64' && this.parts.every((p) => p.files.every((f) => existsSync(path.join(this.dir, f.to))));
  }

  /** 도구를 받아 둔다. progress 는 0~100. 하나라도 틀리면 아무것도 남기지 않는다 */
  async prepare(progress: (percent: number) => void, signal: AbortSignal): Promise<void> {
    const work = `${this.dir}.${randomUUID().slice(0, 8)}`;
    const total = this.parts.reduce((a, p) => a + p.size, 0);
    let got = 0;
    try {
      const made = path.join(work, 'made');
      for (const [i, p] of this.parts.entries()) {
        const res = await this.get(p.url, signal);
        if (!res.ok || !res.body) throw new Error('내려받지 못했어요');
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
          chunks.push(c);
          size += c.byteLength;
          if (size > p.size) break;
          got += c.byteLength;
          progress(Math.min(99, Math.floor((got / total) * 100)));
        }
        const data = Buffer.concat(chunks);
        if (createHash('sha256').update(data).digest('hex') !== p.sha256) throw new Error('받은 파일이 알려진 파일과 달라서 쓰지 않았어요');
        const box = path.join(work, String(i));
        mkdirSync(box, { recursive: true });
        const file = path.join(box, 'download');
        writeFileSync(file, data);
        if (p.files.some((f) => f.from)) {
          await new Promise<void>((ok, no) => execFile('/usr/bin/tar', ['-xjf', file, '-C', box, '--strip-components', '1'], (e) => (e ? no(new Error('받은 파일을 풀지 못했어요')) : ok())));
        }
        for (const f of p.files) {
          const to = path.join(made, f.to);
          mkdirSync(path.dirname(to), { recursive: true });
          copyFileSync(f.from ? path.join(box, f.from) : file, to);
        }
      }
      rmSync(this.dir, { recursive: true, force: true });
      renameSync(made, this.dir);
      progress(100);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  /** 소리 파일에서 누가 언제 말했는지 나눈다. count 를 주면 그 수로 맞춘다 */
  split(wav: string, count: number | undefined, seconds: number, signal: AbortSignal): Promise<Turn[]> {
    const args = [
      // 0.4: 비슷한 목소리를 한 사람으로 묶으면 되돌릴 수 없지만, 더 나뉜 것은 같은 이름을 적어 합칠 수 있다
      count ? `--clustering.num-clusters=${count}` : '--clustering.cluster-threshold=0.4',
      '--segmentation.num-threads=4',
      '--embedding.num-threads=4',
      `--segmentation.pyannote-model=${path.join(this.dir, 'segment.onnx')}`,
      `--embedding.model=${path.join(this.dir, 'voice.onnx')}`,
      wav,
    ];
    return new Promise((ok, no) => {
      const child = spawn(path.join(this.dir, 'bin', 'split'), args, { stdio: ['ignore', 'pipe', 'pipe'], signal, timeout: Math.max(120, seconds) * 1000 });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', () => undefined);
      child.on('error', no);
      child.on('close', (code) => (code === 0 ? ok(parseTurns(out)) : no(new Error(`나누기 프로그램이 멈췄어요(${code ?? '중단'})`))));
    });
  }
}

/** 16kHz·한 채널·16비트 소리를 임시 wav 파일에 적는다 */
export class WavFile {
  private readonly fd: number;
  private bytes = 0;
  private open = true;
  constructor(readonly file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.fd = openSync(file, 'w', 0o600);
    writeSync(this.fd, this.header());
  }
  private header(): Buffer {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(36 + this.bytes, 4);
    h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24);
    h.writeUInt32LE(32000, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(this.bytes, 40);
    return h;
  }
  write(pcm: Buffer): void {
    if (!this.open) return;
    writeSync(this.fd, pcm);
    this.bytes += pcm.length;
  }
  get seconds(): number {
    return this.bytes / 32000;
  }
  close(): void {
    if (!this.open) return;
    this.open = false;
    writeSync(this.fd, this.header(), 0, 44, 0);
    closeSync(this.fd);
  }
  remove(): void {
    this.close();
    rmSync(this.file, { force: true });
  }
}

export type HeardSegment = MeetingSegment & { words: Word[] };

export const KEEP_MS = 24 * 60 * 60_000;

/** 말한 사람을 다시 나눌 수 있게 남겨 둔 녹음 한 번의 소리와 받아쓴 원래 문장 */
export interface KeptAudio {
  file: string;
  offset: number; // 회의 시각으로 이 녹음이 시작한 곳(초)
  end: number; // 이 녹음의 마지막 문장이 끝난 곳(초)
  seconds: number;
  heard: HeardSegment[];
  until: string;
}

export class AudioKeep {
  constructor(private readonly dir: string) {}

  /** 새 녹음의 소리를 적을 파일 */
  file(id: string): string {
    return path.join(this.dir, `${id}.${Date.now()}.wav`);
  }

  save(audio: WavFile, k: Pick<KeptAudio, 'offset' | 'end' | 'heard'>, now = Date.now()): void {
    writeFileSync(audio.file.replace(/\.wav$/, '.json'), JSON.stringify({ ...k, seconds: audio.seconds, until: new Date(now + KEEP_MS).toISOString() }), { encoding: 'utf-8', mode: 0o600 });
  }

  list(id: string, now = Date.now()): KeptAudio[] {
    if (!existsSync(this.dir)) return [];
    const out: KeptAudio[] = [];
    for (const n of readdirSync(this.dir)) {
      if (!n.startsWith(`${id}.`) || !n.endsWith('.wav')) continue;
      const k = this.read(path.join(this.dir, n));
      if (k && Date.parse(k.until) > now) out.push(k);
    }
    return out.sort((a, b) => a.offset - b.offset);
  }

  private read(file: string): KeptAudio | null {
    try {
      const k = JSON.parse(readFileSync(file.replace(/\.wav$/, '.json'), 'utf-8'));
      return Array.isArray(k?.heard) && typeof k.until === 'string' ? { ...k, file } : null;
    } catch {
      return null;
    }
  }

  remove(id: string): void {
    if (!existsSync(this.dir)) return;
    for (const n of readdirSync(this.dir)) if (n.startsWith(`${id}.`)) rmSync(path.join(this.dir, n), { force: true });
  }

  /** 하루가 지났거나, 앱이 갑자기 꺼져 짝이 없는 소리를 지운다. skip 은 지금 녹음하는 파일 */
  sweep(skip?: string, now = Date.now()): void {
    if (!existsSync(this.dir)) return;
    for (const n of readdirSync(this.dir)) {
      const wav = path.join(this.dir, n.replace(/\.json$/, '.wav'));
      if (!/\.(wav|json)$/.test(n) || wav === skip) continue;
      const k = existsSync(wav) ? this.read(wav) : null;
      if (k && Date.parse(k.until) > now) continue;
      rmSync(wav, { force: true });
      rmSync(wav.replace(/\.wav$/, '.json'), { force: true });
    }
  }
}

/** 처음 받아쓴 문장(낱말 시각이 있음)에, 그 뒤 사용자가 고친 글을 살려 합친다 */
export function mergeHeard(heard: HeardSegment[], now: MeetingSegment[]): HeardSegment[] {
  const left = new Set(now);
  const out: HeardSegment[] = [];
  for (const h of heard) {
    const pieces = now.filter((s) => left.has(s) && s.start >= h.start - 0.06 && s.end <= h.end + 0.06);
    if (!pieces.length) continue;
    for (const p of pieces) left.delete(p);
    if (pieces.some((p) => p.edited)) for (const { speaker: _s, ...p } of pieces) out.push({ ...p, words: [] });
    else out.push({ start: h.start, end: h.end, text: h.text, words: h.words });
  }
  for (const { speaker: _s, ...p } of left) out.push({ ...p, words: [] });
  return out.sort((a, b) => a.start - b.start);
}

function speakerAt(turns: Turn[], start: number, end: number): number | undefined {
  let best: Turn | undefined;
  let score = -Infinity;
  for (const t of turns) {
    // 겹친 길이가 가장 긴 사람. 겹치지 않으면 1초 안에서 가장 가까운 사람
    const s = Math.min(end, t.end) - Math.max(start, t.start);
    if (s > score && s > -1) {
      best = t;
      score = s;
    }
  }
  return best?.speaker;
}

/**
 * 받아쓴 문장에 말한 사람을 붙인다. 한 문장 안에서 사람이 바뀌면 낱말 시각으로 나눈다.
 * 번호는 말한 순서대로 first 부터. 한 사람만 들렸으면 표시하지 않는다(앞 녹음에 사람 표시가 있을 때는 붙인다)
 */
export function assignSpeakers(segs: HeardSegment[], turns: Turn[], first = 1): MeetingSegment[] {
  const plain = ({ words: _w, ...s }: HeardSegment): MeetingSegment => s;
  if (!turns.length || (first === 1 && new Set(turns.map((t) => t.speaker)).size < 2)) return segs.map(plain);
  const number = new Map<number, number>();
  const label = (raw: number | undefined): number | undefined => {
    if (raw === undefined) return undefined;
    if (!number.has(raw)) number.set(raw, first + number.size);
    return number.get(raw);
  };
  const out: MeetingSegment[] = [];
  for (const s of segs) {
    const words = s.words.filter((w) => w.text);
    if (!words.length) {
      const speaker = label(speakerAt(turns, s.start, s.end));
      out.push({ ...plain(s), ...(speaker ? { speaker } : {}) });
      continue;
    }
    const who = words.map((w) => speakerAt(turns, w.start, w.end));
    // 낱말 하나만 다른 사람으로 튀었고 뒤가 이어지면 앞뒤에 맞춘다
    for (let i = 1; i < who.length - 1; i++) if (who[i] !== who[i - 1] && who[i - 1] === who[i + 1] && (i + 2 >= who.length || who[i + 2] === who[i + 1])) who[i] = who[i - 1];
    let from = 0;
    for (let i = 1; i <= words.length; i++) {
      if (i < words.length && who[i] === who[from]) continue;
      const text = words.slice(from, i).map((w) => w.text).join('').trim();
      const speaker = label(who[from]);
      if (text) out.push({ start: from === 0 ? s.start : words[from].start, end: i === words.length ? s.end : words[i - 1].end, text, ...(speaker ? { speaker } : {}) });
      from = i;
    }
  }
  return out;
}
