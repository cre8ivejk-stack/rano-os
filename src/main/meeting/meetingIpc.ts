// 회의 탭과 본체를 잇는 통로 (0.9.36). 녹음은 한 번에 한 회의만 한다.
// 화면이 소리를 16kHz 조각으로 보내면, 맥 안 받아쓰기 프로그램에 흘려 넣고 받아쓴 글을 화면에 돌려준다.
// 받아쓰기 프로그램이 멈추면 마지막 문장 뒤의 소리부터 새 프로그램에 다시 넣어 이어 간다.
import { execFile } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MeetingBefore, MeetingCarry, MeetingEvent, MeetingShot, TodoItem } from '../../shared/types.js';
import { applyItems, editItem, seriesKey, type ApplyDeps, type LinkTargets } from './links.js';
import { lastEnd, type Meeting, type MeetingStore } from './meetingStore.js';
import type { MinutesExtra, MinutesMaker } from './minutes.js';
import { fileName, shareDocx, shareHtml, shareText } from './share.js';
import { assignSpeakers, AudioKeep, mergeHeard, WavFile, type HeardSegment, type SpeakerTool } from './speakers.js';
import { LiveTranscriber, type SpawnSpec, type TranscribeEvent } from './transcriber.js';
import { suggestWords, type WordStore } from './words.js';

export const MEETING_CH = {
  list: 'meetings:list',
  get: 'meetings:get',
  create: 'meetings:create',
  update: 'meetings:update',
  start: 'meetings:start',
  audio: 'meetings:audio',
  stop: 'meetings:stop',
  minutes: 'meetings:minutes',
  search: 'meetings:search',
  shotAdd: 'meetings:shot-add',
  shotData: 'meetings:shot-data',
  shotSet: 'meetings:shot-set',
  item: 'meetings:item',
  apply: 'meetings:apply',
  carry: 'meetings:carry',
  speakerTool: 'meetings:speaker-tool',
  speakerPrepare: 'meetings:speaker-prepare',
  remove: 'meetings:remove',
  editLine: 'meetings:edit-line',
  replace: 'meetings:replace',
  words: 'meetings:words',
  wordsSave: 'meetings:words-save',
  suggest: 'meetings:suggest',
  minutesUndo: 'meetings:minutes-undo',
  share: 'meetings:share',
  export: 'meetings:export',
  import: 'meetings:import',
  resplit: 'meetings:resplit',
  audioKept: 'meetings:audio-kept',
  mic: 'meetings:mic',
  warn: 'meetings:warn',
  clipboard: 'meetings:clipboard',
  event: 'meetings:event',
} as const;

export type { MeetingEvent };

interface IpcLike {
  handle(channel: string, fn: (e: unknown, ...args: any[]) => unknown): void;
  on(channel: string, fn: (e: unknown, ...args: any[]) => void): void;
}

export interface MeetingIpcDeps {
  ipc: IpcLike;
  store: MeetingStore;
  helper: SpawnSpec;
  helperReady: () => boolean; // 받아쓰기 프로그램이 있는지(맥·파일)
  askMic: () => Promise<boolean>; // 마이크 허락(처음 한 번 맥이 묻는다)
  makeMinutes: MinutesMaker; // 회의록 초안(받아쓴 글이 Claude 로 나간다)
  send: (e: MeetingEvent) => void;
  links?: { targets: () => LinkTargets; apply: ApplyDeps; todos: () => TodoItem[]; forget?: (meetingId: string) => void }; // 회의에서 나온 일을 업무로 잇기
  speakers?: { tool: Pick<SpeakerTool, 'ready' | 'prepare' | 'split'>; audioDir: string }; // 말한 사람 나누기
  words?: WordStore; // 자주 쓰는 이름·용어
  tmpDir?: string; // 녹음 파일을 바꾸는 동안 쓰는 임시 폴더
  // 맥 기능(시험에서는 뺀다)
  notify?: (title: string, body: string) => void;
  awake?: (on: boolean) => void; // 녹음하는 동안 맥이 잠들지 않게
  hotkeys?: (on: boolean, press: (key: 'mark' | 'pause' | 'shot') => void) => void; // 녹음하는 동안만 쓰는 단축키
  pickAudio?: () => Promise<string | null>;
  pickSave?: (name: string, kind: 'pdf' | 'docx') => Promise<string | null>;
  pdf?: (html: string) => Promise<Buffer>;
  clipboardPng?: () => Promise<string | null>;
  retryMs?: number[]; // 받아쓰기가 멈췄을 때 다시 띄우기까지 기다리는 시간
}

/** 녹음 한 번 */
interface Run {
  id: string;
  t: LiveTranscriber | null; // 멈춰서 다시 띄우는 중이면 null
  offset: number; // 앞 녹음까지의 시각(초)
  heard: HeardSegment[];
  audio?: WavFile; // 말한 사람을 나눌 때만 두는 임시 소리
  fed: number; // 지금까지 받은 소리(바이트)
  recent: { at: number; pcm: Buffer }[]; // 아직 문장으로 확정되지 않은 소리. 멈추면 여기부터 다시 받아쓴다
  lost: boolean; // 다시 받아쓸 소리가 넘쳐 일부를 버렸는지
  fails: number;
  timer?: NodeJS.Timeout;
  file?: { seconds: number; error?: string; cancelled?: boolean }; // 녹음 파일을 받아쓰는 중
  ending?: Promise<void>;
}

const BYTES = 32000; // 1초
const RECENT_MAX = 180 * BYTES;
const NO_RETRY = ['unavailable', 'locale']; // 다시 띄워도 안 되는 것
export const AUDIO_EXT = ['m4a', 'mp3', 'wav', 'aac', 'aif', 'aiff', 'caf', 'mp4', 'flac'];
const WARN: Record<string, [string, string]> = {
  quiet: ['소리가 들리지 않아요', '1분 넘게 소리가 들어오지 않아요. 마이크를 확인해 주세요.'],
  paused: ['녹음이 멈춰 있어요', '잠시 멈춘 지 10분이 됐어요. 계속하려면 [다시 듣기]를 눌러 주세요.'],
  mic: ['마이크가 끊겼어요', '녹음하던 마이크를 쓸 수 없어요. 연결을 확인해 주세요.'],
};
const MIC_HELP = '마이크를 쓸 수 없어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 마이크」에서 라노 OS 를 켜 주세요.';

export interface MeetingControl {
  close: () => void;
  live: () => { id: string; title: string } | null; // 지금 녹음(또는 파일 받아쓰기) 중인 회의
  finish: () => Promise<void>; // 마지막 말까지 저장하고 끝낸다(앱을 끄기 전)
  slept: (from: Date, to: Date) => void; // 맥이 잠들었다 깨어남
}

export function registerMeetingIpc(d: MeetingIpcDeps): MeetingControl {
  let live: Run | null = null;
  let preparing: AbortController | null = null; // 말한 사람 나누기 도구를 받는 중
  const splitting = new Map<string, AbortController>(); // 말한 사람을 나누는 중인 회의
  const applying = new Set<string>();
  const making = new Map<string, AbortController>(); // 회의록 초안을 만드는 중인 회의
  const sid = (v: unknown) => (typeof v === 'string' ? v : '');

  const keep = d.speakers ? new AudioKeep(d.speakers.audioDir) : null;
  const sweep = () => {
    try {
      keep?.sweep(live?.audio?.file);
    } catch (e) {
      console.error('[meeting] 남은 임시 소리 지우기 실패:', e);
    }
  };
  sweep();
  const sweeper = setInterval(sweep, 60 * 60_000);
  sweeper.unref?.();
  const busy = (id: string): string => (live?.id === id ? '녹음하고 있어요. 끝낸 뒤에 해 주세요.' : splitting.has(id) ? '말한 사람을 나누고 있어요. 끝난 뒤에 해 주세요.' : making.has(id) ? '회의록을 만들고 있어요. 끝난 뒤에 해 주세요.' : applying.has(id) ? '업무로 옮기고 있어요. 끝난 뒤에 해 주세요.' : '');

  d.ipc.handle(MEETING_CH.list, () => d.store.list());
  d.ipc.handle(MEETING_CH.get, (_e, id) => d.store.get(sid(id)));
  d.ipc.handle(MEETING_CH.create, (_e, input) => {
    const m = d.store.create(input && typeof input === 'object' ? input : {});
    return d.speakers?.tool.ready() ? d.store.update(m.id, { split: true }) : m; // 도구를 준비해 두었으면 켜고 시작한다(화면에서 끌 수 있음)
  });
  d.ipc.handle(MEETING_CH.search, (_e, q) => d.store.search(sid(q)));
  d.ipc.handle(MEETING_CH.update, (_e, id, patch) => d.store.update(sid(id), patch && typeof patch === 'object' ? patch : {}));

  // 회의 중에 본 자료 그림: 이 맥에만 저장하고, 회의록을 만들 때만 Claude 로 보낸다
  d.ipc.handle(MEETING_CH.shotAdd, (_e, rawId, input): { ok: boolean; message?: string; shots?: MeetingShot[] } => {
    const id = sid(rawId);
    try {
      const r = d.store.addShot(id, input && typeof input === 'object' ? input : {}, live?.id !== id);
      return r.ok ? { ok: true, shots: r.meeting.shots } : r;
    } catch (e) {
      console.error('[meeting] 그림 저장 실패:', e);
      return { ok: false, message: '그림을 저장하지 못했어요.' };
    }
  });
  d.ipc.handle(MEETING_CH.shotData, (_e, id, shotId) => d.store.shotUrl(sid(id), sid(shotId)));
  d.ipc.handle(MEETING_CH.shotSet, (_e, id, shotId, change) => d.store.setShot(sid(id), sid(shotId), change)?.shots ?? null);

  function begin(id: string, m: Meeting, file?: Run['file']): Run {
    const run: Run = { id, t: null, offset: lastEnd(m), heard: [], fed: 0, recent: [], lost: false, fails: 0, ...(file ? { file } : {}) };
    if (m.split && keep && d.speakers?.tool.ready()) {
      try {
        run.audio = new WavFile(keep.file(id));
      } catch (e) {
        console.error('[meeting] 임시 소리 파일을 만들지 못함:', e); // 받아쓰기는 그대로 한다
      }
    }
    live = run;
    d.store.setState(id, 'recording');
    d.awake?.(true);
    return run;
  }

  d.ipc.handle(MEETING_CH.start, async (_e, rawId) => {
    const id = sid(rawId);
    if (live) return { ok: false, message: live.id === id ? '이미 녹음하고 있어요.' : '다른 회의를 녹음하고 있어요. 그 회의를 먼저 끝내 주세요.' };
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    if (splitting.has(id)) return { ok: false, message: '말한 사람을 나누고 있어요. 끝난 뒤에 이어서 녹음해 주세요.' };
    if (!m.consent) return { ok: false, message: '참석자에게 녹음을 알렸다는 칸을 먼저 표시해 주세요.' };
    if (!d.helperReady()) return { ok: false, message: '맥 안 받아쓰기 프로그램이 없어요. macOS 26 이상 맥에서 포장한 라노 OS 가 필요해요.' };
    if (!(await d.askMic())) return { ok: false, message: MIC_HELP };
    if (live) return { ok: false, message: '다른 회의를 녹음하고 있어요.' };
    launch(begin(id, m));
    d.hotkeys?.(true, (key) => d.send({ meetingId: id, kind: 'hotkey', key }));
    return { ok: true };
  });

  /** 받아쓰기 프로그램을 띄우고, 아직 확정되지 않은 소리부터 넣는다 */
  function launch(run: Run): LiveTranscriber {
    const base = run.recent[0]?.at ?? run.fed / BYTES;
    if (run.lost) {
      // 멈춘 사이 소리가 넘쳐 일부를 받아쓰지 못했다
      const now = new Date();
      d.store.addBreak(run.id, { at: run.offset + base, from: now.toISOString(), to: now.toISOString(), why: 'transcriber' });
      run.lost = false;
    }
    const t = new LiveTranscriber(d.helper, (ev) => onHelper(run, t, base, ev));
    run.t = t;
    t.start();
    for (const c of run.recent) t.write(c.pcm);
    return t;
  }

  function onHelper(run: Run, t: LiveTranscriber, base: number, ev: TranscribeEvent): void {
    if (run.t !== t) return; // 멈춰서 바꾼 앞 프로그램의 늦은 말
    const { id } = run;
    const offset = run.offset + base;
    if (ev.type === 'status') {
      d.send({ meetingId: id, kind: 'status', state: ev.state });
      if (ev.state === 'ready' && run.fails) d.send({ meetingId: id, kind: 'trouble', state: 'back' });
    } else if (ev.type === 'error') broke(run, ev.code, ev.message);
    else if (ev.type === 'text') {
      if (!ev.final) {
        d.send({ meetingId: id, kind: 'partial', text: ev.text });
        return;
      }
      run.fails = 0;
      while (run.recent.length && run.recent[0].at + run.recent[0].pcm.length / BYTES <= base + ev.end) run.recent.shift();
      if (run.file) d.send({ meetingId: id, kind: 'import', percent: Math.min(99, Math.floor(((base + ev.end) / Math.max(1, run.file.seconds)) * 100)) });
      const before = d.store.get(id)?.segments.length ?? 0;
      const m = d.store.addSegment(id, { start: ev.start, end: ev.end, text: ev.text }, offset);
      if (!m || m.segments.length <= before) return;
      const segment = m.segments[m.segments.length - 1];
      run.heard.push({ ...segment, words: (ev.words ?? []).map((w) => ({ ...w, start: w.start + offset, end: w.end + offset })) });
      d.send({ meetingId: id, kind: 'final', segment });
    }
  }

  /** 받아쓰기가 멈췄다: 녹음은 이어 가면서 새로 띄운다. 세 번 안 되면 맥 알림으로도 알린다 */
  function broke(run: Run, code: string, message: string): void {
    if (run.file) {
      run.file.error = message;
      run.t?.kill();
      return;
    }
    if (run.ending) return d.send({ meetingId: run.id, kind: 'error', message });
    run.t?.kill();
    run.t = null;
    run.fails++;
    const fatal = NO_RETRY.includes(code);
    if (run.fails === 1 && !fatal) d.send({ meetingId: run.id, kind: 'trouble', state: 'retrying' });
    if (run.fails === 3 || fatal) {
      d.send({ meetingId: run.id, kind: 'error', message });
      d.notify?.('회의 받아쓰기가 멈췄어요', '지금 하는 말이 글로 남지 않고 있어요. 라노 OS 회의 탭을 확인해 주세요.');
    }
    if (fatal) return;
    const waits = d.retryMs ?? [500, 2000, 5000, 15000];
    run.timer = setTimeout(() => {
      if (live === run && !run.ending && !run.t) launch(run);
    }, waits[Math.min(run.fails, waits.length) - 1]);
  }

  d.ipc.on(MEETING_CH.audio, (_e, id, data) => {
    const run = live;
    if (!run || run.id !== id || run.file || run.ending || !(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > 512 * 1024) return;
    const pcm = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    run.recent.push({ at: run.fed / BYTES, pcm: Buffer.from(pcm) });
    run.fed += pcm.length;
    let size = run.fed - Math.round(run.recent[0].at * BYTES);
    while (size > RECENT_MAX) {
      size -= run.recent.shift()!.pcm.length;
      if (!run.t) run.lost = true; // 프로그램이 도는 동안에는 조용한 소리일 뿐이라 버려도 된다
    }
    run.t?.write(pcm);
    writeAudio(run, pcm);
  });

  function writeAudio(run: Run, pcm: Buffer): void {
    try {
      run.audio?.write(pcm);
    } catch (e) {
      console.error('[meeting] 임시 소리 적기 실패:', e); // 디스크가 찬 경우 등: 나누기만 그만두고 받아쓰기는 이어 간다
      dropAudio(run);
    }
  }

  function dropAudio(run: Run): void {
    try {
      run.audio?.remove();
    } catch (e) {
      console.error('[meeting] 임시 소리 지우기 실패:', e);
    }
    run.audio = undefined;
  }

  /** 마지막 말까지 받아쓰고 녹음을 끝낸다. 말한 사람을 나눌 소리는 남겨 둔다 */
  function endRun(run: Run, timeoutMs?: number): Promise<void> {
    run.ending ??= (async () => {
      clearTimeout(run.timer);
      if (!run.file) d.hotkeys?.(false, () => undefined);
      if (!run.t && run.recent.length) launch(run); // 멈춰 있었으면 남은 소리를 한 번 더 받아쓴다
      await run.t?.stop(timeoutMs);
      live = null;
      d.awake?.(false);
      if (run.audio) {
        try {
          run.audio.close();
          if (run.heard.length) keep!.save(run.audio, { offset: run.offset, end: run.heard[run.heard.length - 1].end, heard: run.heard });
          else dropAudio(run);
        } catch (e) {
          console.error('[meeting] 임시 소리 남기기 실패:', e);
          dropAudio(run);
        }
      }
      if (d.store.get(run.id)) d.store.setState(run.id, 'ended');
    })();
    return run.ending;
  }

  /** 말한 사람을 나눈다. again 이면 남겨 둔 소리 모두를 처음부터 다시 나눈다(직접 바꾼 사람 표시와 이름은 새로 적는다) */
  async function splitSpeakers(id: string, again: boolean): Promise<void> {
    const kept = keep?.list(id) ?? [];
    const runs = again ? kept : kept.slice(-1);
    if (!runs.length || !d.speakers || splitting.has(id)) return;
    const abort = new AbortController();
    splitting.set(id, abort);
    d.send({ meetingId: id, kind: 'speakers', state: 'working' });
    let end: MeetingEvent = { meetingId: id, kind: 'speakers', state: 'failed', message: '말한 사람을 나누지 못했어요. 받아쓴 글은 그대로 있어요. [다시 나누기]를 눌러 볼 수 있어요.' };
    try {
      let found = false;
      for (const k of runs) {
        const turns = (await d.speakers.tool.split(k.file, d.store.get(id)?.speakerCount, k.seconds, abort.signal)).map((x) => ({ ...x, start: x.start + k.offset, end: x.end + k.offset }));
        const m = d.store.get(id);
        if (!m) return;
        const first = m.segments.filter((s) => s.start < k.offset - 0.06).reduce((a, s) => Math.max(a, s.speaker ?? 0), 0) + 1;
        const mine = m.segments.filter((s) => s.start >= k.offset - 0.06 && s.end <= k.end + 0.06);
        const next = assignSpeakers(mergeHeard(k.heard, mine), turns, first);
        const names = again ? Object.fromEntries(Object.entries(m.speakerNames ?? {}).filter(([n]) => Number(n) < first)) : undefined;
        d.store.replaceRange(id, k.offset, k.end, next, names);
        found ||= next.some((s) => s.speaker);
      }
      end = { meetingId: id, kind: 'speakers', state: 'done', ...(found ? {} : { message: '한 사람의 목소리로 들려서 나누지 않았어요.' }) };
    } catch (e) {
      if (!abort.signal.aborted) console.error('[meeting] 말한 사람 나누기 실패:', e);
    } finally {
      splitting.delete(id);
    }
    if (!abort.signal.aborted) d.send(end);
  }

  d.ipc.handle(MEETING_CH.stop, async (_e, rawId): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
    const id = sid(rawId);
    const run = live?.id === id ? live : null;
    if (run?.file) {
      run.file.cancelled = true; // 받아쓰던 파일을 그만둔다. 그때까지의 글은 남는다
      run.t?.kill();
      return { ok: true };
    }
    if (run) await endRun(run);
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    const ended = m.state === 'ended' ? m : d.store.setState(id, 'ended');
    d.send({ meetingId: id, kind: 'ended' });
    if (run?.audio) void splitSpeakers(id, false);
    return { ok: true, meeting: ended };
  });

  // ---- 녹음 파일 받아쓰기: 16kHz 소리로 바꿔 녹음과 같은 길로 넣는다 ----
  d.ipc.handle(MEETING_CH.import, async (_e, rawId, rawFile): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
    const id = sid(rawId);
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    if (live) return { ok: false, message: '다른 녹음을 받아쓰고 있어요. 끝난 뒤에 해 주세요.' };
    if (busy(id)) return { ok: false, message: busy(id) };
    if (!m.consent) return { ok: false, message: '참석자에게 녹음을 알렸다는 칸을 먼저 표시해 주세요.' };
    if (!d.helperReady() || !d.tmpDir) return { ok: false, message: '맥 안 받아쓰기 프로그램이 없어요. macOS 26 이상 맥에서 포장한 라노 OS 가 필요해요.' };
    const file = sid(rawFile) || (await d.pickAudio?.()) || '';
    if (!file) return { ok: true, meeting: m }; // 고르지 않음
    if (!AUDIO_EXT.includes(path.extname(file).slice(1).toLowerCase())) return { ok: false, message: `이 파일은 받아쓸 수 없어요. 쓸 수 있는 종류: ${AUDIO_EXT.join(', ')}` };
    if (live) return { ok: false, message: '다른 녹음을 받아쓰고 있어요. 끝난 뒤에 해 주세요.' };
    const wav = path.join(d.tmpDir, `import-${id}.wav`);
    let run: Run | null = null;
    let fd = -1;
    try {
      const st = statSync(file);
      if (!st.isFile()) throw new Error('파일이 아님');
      mkdirSync(d.tmpDir, { recursive: true });
      run = begin(id, m, { seconds: 1 });
      d.send({ meetingId: id, kind: 'import', percent: 0 });
      await new Promise<void>((ok, no) => execFile('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', file, wav], (e) => (e ? no(e) : ok())));
      fd = openSync(wav, 'r');
      const { at, size } = wavData(fd, statSync(wav).size);
      run.file!.seconds = size / BYTES;
      d.store.setFile(id, path.basename(file), st.mtime);
      const t = launch(run);
      const buf = Buffer.alloc(64 * 1024);
      for (let done = 0; done < size && !run.file!.cancelled && !run.file!.error; ) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, size - done), at + done);
        if (n <= 0) break;
        const pcm = Buffer.from(buf.subarray(0, n));
        await t.feed(pcm);
        writeAudio(run, pcm);
        run.fed += n;
        done += n;
      }
      await endRun(run, run.file!.seconds * 1000 + 120_000);
    } catch (e) {
      console.error('[meeting] 녹음 파일 받아쓰기 실패:', e);
      if (run) run.file!.error ??= '이 녹음 파일을 읽지 못했어요. 다른 형식(m4a, mp3, wav)으로 바꿔 다시 해 주세요.';
      if (run) await endRun(run, 1000);
    } finally {
      if (fd >= 0) closeSync(fd);
      rmSync(wav, { force: true });
    }
    if (!run) return { ok: false, message: '이 녹음 파일을 열지 못했어요.' };
    d.send({ meetingId: id, kind: 'ended' });
    if (run.audio) void splitSpeakers(id, false);
    const meeting = d.store.get(id);
    if (run.file!.error && !run.file!.cancelled) return { ok: false, message: run.file!.error, meeting };
    return { ok: true, meeting, ...(run.file!.cancelled ? { message: '그만뒀어요. 그때까지 받아쓴 글은 남아 있어요.' } : run.heard.length ? {} : { message: '이 파일에서 말소리를 찾지 못했어요.' }) };
  });

  d.ipc.handle(MEETING_CH.resplit, (_e, rawId): { ok: boolean; message?: string } => {
    const id = sid(rawId);
    if (busy(id)) return { ok: false, message: busy(id) };
    if (!d.speakers?.tool.ready() || !keep?.list(id).length) return { ok: false, message: '소리가 남아 있지 않아 다시 나눌 수 없어요.' };
    void splitSpeakers(id, true);
    return { ok: true };
  });
  d.ipc.handle(MEETING_CH.audioKept, (_e, id) => keep?.list(sid(id)).map((k) => k.until).sort()[0] ?? null);

  // ---- 회의 지우기·받아쓴 글 고치기·용어 ----
  d.ipc.handle(MEETING_CH.remove, (_e, rawId): { ok: boolean; message?: string } => {
    const id = sid(rawId);
    if (busy(id)) return { ok: false, message: busy(id) };
    try {
      if (!d.store.remove(id)) return { ok: false, message: '그 회의를 찾지 못했어요.' };
      keep?.remove(id);
      d.links?.forget?.(id); // 옮긴 할 일은 남기고, 없어진 회의로 가는 길만 지운다
      return { ok: true };
    } catch (e) {
      console.error('[meeting] 회의 지우기 실패:', e);
      return { ok: false, message: '회의를 지우지 못했어요. 잠시 뒤에 다시 해 주세요.' };
    }
  });
  d.ipc.handle(MEETING_CH.editLine, (_e, id, index, before, patch) => (busy(sid(id)) ? d.store.get(sid(id)) : d.store.editLine(sid(id), Number(index), sid(before), patch && typeof patch === 'object' ? patch : {})));
  d.ipc.handle(MEETING_CH.replace, (_e, id, from, to, learn) => {
    if (busy(sid(id))) return { count: 0, meeting: d.store.get(sid(id)) };
    const r = d.store.replaceText(sid(id), sid(from), sid(to));
    if (learn === true && sid(from).trim().length >= 2 && sid(to).trim()) d.words?.learn(sid(from), sid(to));
    return r;
  });
  d.ipc.handle(MEETING_CH.words, () => d.words?.list() ?? []);
  d.ipc.handle(MEETING_CH.wordsSave, (_e, list) => d.words?.save(list) ?? []);
  d.ipc.handle(MEETING_CH.suggest, (_e, id) => {
    const m = d.store.get(sid(id));
    if (!m) return [];
    const names = m.attendees.split(/[,、\n]/).map((x) => x.trim()).filter((x) => x.length >= 3 && x.length <= 10);
    const words = d.words?.list() ?? [];
    return suggestWords(m.segments.map((s) => s.text), [...words, ...names.filter((n) => !words.some((w) => w.word === n)).map((word) => ({ word, hears: [] }))]);
  });

  // ---- 맥 기능 ----
  d.ipc.handle(MEETING_CH.mic, () => d.askMic());
  d.ipc.handle(MEETING_CH.clipboard, () => d.clipboardPng?.() ?? null);
  d.ipc.handle(MEETING_CH.warn, (_e, id, kind) => {
    const w = live?.id === sid(id) ? WARN[sid(kind)] : undefined;
    if (w) d.notify?.(w[0], w[1]);
  });

  // ---- 회의록 되돌리기·보내기 ----
  d.ipc.handle(MEETING_CH.minutesUndo, (_e, id) => (making.has(sid(id)) ? d.store.get(sid(id)) : d.store.undoMinutes(sid(id))));
  d.ipc.handle(MEETING_CH.share, (_e, id) => {
    const m = d.store.get(sid(id));
    return m?.minutes ? shareText(m) : '';
  });
  d.ipc.handle(MEETING_CH.export, async (_e, rawId, rawKind): Promise<{ ok: boolean; message?: string }> => {
    const m = d.store.get(sid(rawId));
    const kind = rawKind === 'docx' ? 'docx' : 'pdf';
    if (!m?.minutes) return { ok: false, message: '먼저 회의록 초안을 만들어 주세요.' };
    if (!d.pickSave || !d.pdf) return { ok: false, message: '이 맥에서는 쓸 수 없어요.' };
    try {
      const to = await d.pickSave(fileName(m, kind), kind);
      if (!to) return { ok: false, message: '' };
      const shots = d.store.shotImages(m);
      writeFileSync(to, kind === 'docx' ? shareDocx(m, shots) : await d.pdf(shareHtml(m, shots)));
      return { ok: true };
    } catch (e) {
      console.error('[meeting] 회의록 내보내기 실패:', e);
      return { ok: false, message: '파일로 저장하지 못했어요. 다른 폴더를 골라 다시 해 주세요.' };
    }
  });

  // 회의록 초안: 사용자가 단추를 눌렀을 때만. 녹음 중에는 만들지 않는다
  d.ipc.handle(MEETING_CH.minutes, async (_e, rawId, ask): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
    const id = sid(rawId);
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    if (live?.id === id) return { ok: false, message: '회의를 끝낸 뒤에 회의록을 만들 수 있어요.' };
    if (splitting.has(id)) return { ok: false, message: '말한 사람을 나누고 있어요. 끝난 뒤에 만들어 주세요.' };
    if (making.has(id)) return { ok: false, message: '이미 회의록을 만들고 있어요.' };
    const abort = new AbortController();
    making.set(id, abort);
    try {
      const targets = d.links?.targets();
      const shots = d.store.shotImages(m);
      const prev = beforeOf(m);
      const words = d.words?.list().map((w) => w.word) ?? [];
      const extra: MinutesExtra = {
        ...(words.length ? { words } : {}),
        ...(prev.prev ? { before: { ...prev.prev, left: prev.items.map((x) => x.title) } } : {}),
        ...(sid(ask).trim() ? { ask: sid(ask) } : {}),
      };
      const r = await d.makeMinutes(m, abort, targets, shots, extra);
      if (!r.ok) return { ok: false, message: r.message };
      if (!splitting.has(id)) keep?.remove(id); // 말한 사람을 나누려고 둔 소리는 회의록을 만들 때까지만 둔다
      return { ok: true, meeting: d.store.setMinutes(id, r.text, m.segments.length, undefined, r.hints, targets, shots.map((x) => x.n)) };
    } catch {
      return { ok: false, message: '회의록을 저장하지 못했어요. 잠시 뒤에 다시 눌러 주세요.' };
    } finally {
      making.delete(id);
    }
  });

  // 회의에서 나온 일의 갈 곳 고르기 · 고른 것만 옮기기 · 지난 회의에서 남은 일
  d.ipc.handle(MEETING_CH.item, (_e, id, itemId, patch) => d.store.setItem(sid(id), sid(itemId), (x) => editItem(x, patch && typeof patch === 'object' ? patch : {})));
  d.ipc.handle(MEETING_CH.apply, async (_e, rawId, ids): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
    const id = sid(rawId);
    const m = d.store.get(id);
    if (!m || !d.links) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    if (applying.has(id)) return { ok: false, message: '지금 반영하고 있어요.' };
    applying.add(id);
    try {
      const errors = await applyItems(d.links.apply, m, Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [], (item) => void d.store.setItem(id, item.id, () => item));
      return { ok: !errors.length, ...(errors.length ? { message: errors.join('. ') + '.' } : {}), meeting: d.store.get(id) };
    } catch {
      return { ok: false, message: '반영하지 못했어요. 잠시 뒤에 다시 눌러 주세요.', meeting: d.store.get(id) };
    } finally {
      applying.delete(id);
    }
  });
  /** 이어지는 앞 회의들(가까운 것부터): 사용자가 고른 것, 없으면 제목이 같은 것 */
  function earlier(m: Meeting): Meeting[] {
    const all = d.store.list().filter((x) => x.createdAt < m.createdAt && x.id !== m.id);
    const out: Meeting[] = [];
    let cur: Meeting | null = m;
    while (cur && out.length < 30) {
      const now: Meeting = cur;
      const key = seriesKey(now.title);
      const id = now.prevId === 'none' ? undefined : (now.prevId ?? (key ? all.find((x) => x.createdAt < now.createdAt && seriesKey(x.title) === key)?.id : undefined));
      cur = id && id !== m.id && !out.some((x) => x.id === id) ? d.store.get(id) : null;
      if (cur) out.push(cur);
    }
    return out;
  }

  function beforeOf(m: Meeting): MeetingBefore {
    if (!d.links) return { prev: null, items: [] };
    const list = earlier(m);
    const byId = new Map(list.map((x) => [x.id, x]));
    const items: MeetingCarry[] = d.links
      .todos()
      .filter((t) => t.status !== 'done' && t.meetingId && byId.has(t.meetingId))
      .map((t) => ({ todoId: t.id, title: t.title, status: t.status, meetingId: t.meetingId!, meetingTitle: byId.get(t.meetingId!)!.title, at: byId.get(t.meetingId!)!.createdAt, ...(t.due ? { due: t.due } : {}) }));
    const last = list[0];
    // 바로 앞 회의에서 나왔지만 아직 업무로 옮기지 않은 일(사용자가 「옮기지 않음」으로 고른 것은 뺀다)
    for (const x of last?.items ?? []) {
      if (x.kind !== 'todo' || x.done || x.to === 'skip') continue;
      items.push({ todoId: '', title: x.title ?? x.text, status: 'waiting', meetingId: last.id, meetingTitle: last.title, at: last.createdAt, ...((x.fix?.dueDate ?? x.dueDate) ? { due: x.fix?.dueDate ?? x.dueDate } : {}) });
    }
    return {
      prev: last ? { id: last.id, title: last.title, at: last.startedAt ?? last.createdAt, decisions: (last.items ?? []).filter((x) => x.kind === 'decision').map((x) => x.title ?? x.text).slice(0, 20) } : null,
      items: items.slice(0, 40),
    };
  }
  d.ipc.handle(MEETING_CH.carry, (_e, rawId): MeetingBefore => {
    const m = d.store.get(sid(rawId));
    return m ? beforeOf(m) : { prev: null, items: [] };
  });

  // 말한 사람 나누기 도구: 사용자가 [준비하기]를 눌렀을 때만 받는다
  d.ipc.handle(MEETING_CH.speakerTool, () => ({ ready: !!d.speakers?.tool.ready() }));
  d.ipc.handle(MEETING_CH.speakerPrepare, async (): Promise<{ ok: boolean; message?: string }> => {
    if (!d.speakers) return { ok: false, message: '이 맥에서는 쓸 수 없어요.' };
    if (d.speakers.tool.ready()) return { ok: true };
    if (preparing) return { ok: false, message: '이미 준비하고 있어요.' };
    preparing = new AbortController();
    let last = -1;
    try {
      await d.speakers.tool.prepare((percent) => {
        if (percent === last) return;
        last = percent;
        d.send({ meetingId: '', kind: 'speakerTool', percent });
      }, preparing.signal);
      return d.speakers.tool.ready() ? { ok: true } : { ok: false, message: '이 맥에서는 쓸 수 없어요. 애플 실리콘 맥이 필요해요.' };
    } catch (e) {
      console.error('[meeting] 말한 사람 나누기 준비 실패:', e);
      return { ok: false, message: '준비하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.' };
    } finally {
      preparing = null;
    }
  });

  return {
    close: () => {
      for (const a of making.values()) a.abort();
      preparing?.abort();
      for (const a of splitting.values()) a.abort();
      clearInterval(sweeper);
      if (live) {
        clearTimeout(live.timer);
        dropAudio(live);
        void live.t?.stop(1000);
        d.awake?.(false);
        d.hotkeys?.(false, () => undefined);
      }
      live = null;
    },
    live: () => (live ? { id: live.id, title: d.store.get(live.id)?.title ?? '회의' } : null),
    finish: async () => {
      if (!live) return;
      if (live.file) {
        live.file.cancelled = true;
        live.t?.kill();
        for (let i = 0; live && i < 100; i++) await new Promise((r) => setTimeout(r, 50)); // 받아쓰던 쪽이 저장을 마칠 때까지
        return;
      }
      await endRun(live);
    },
    slept: (from, to) => {
      const minutes = Math.round((to.getTime() - from.getTime()) / 60_000);
      if (!live || live.file || to.getTime() - from.getTime() < 20_000) return;
      d.store.addBreak(live.id, { at: live.offset + live.fed / BYTES, from: from.toISOString(), to: to.toISOString(), why: 'sleep' });
      d.send({ meetingId: live.id, kind: 'gap', minutes });
      d.notify?.('회의 녹음이 끊겼어요', `맥이 잠들어 ${minutes ? `약 ${minutes}분` : '1분 안쪽'} 동안 받아쓰지 못했어요. 지금은 다시 듣고 있어요.`);
    },
  };
}

/** wav 파일에서 소리가 시작하는 곳과 길이(바이트) */
function wavData(fd: number, total: number): { at: number; size: number } {
  const h = Buffer.alloc(8);
  for (let at = 12; at + 8 <= total; ) {
    readSync(fd, h, 0, 8, at);
    const size = h.readUInt32LE(4);
    if (h.toString('latin1', 0, 4) === 'data') return { at: at + 8, size: Math.min(size, total - at - 8) };
    at += 8 + size + (size % 2);
  }
  throw new Error('소리를 찾지 못함');
}
