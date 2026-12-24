// 회의 탭과 본체를 잇는 통로 (0.9.36). 녹음은 한 번에 한 회의만 한다.
// 화면이 마이크 소리를 16kHz 조각으로 보내면, 맥 안 받아쓰기 프로그램에 흘려 넣고 받아쓴 글을 화면에 돌려준다.
import path from 'node:path';
import type { MeetingCarry, MeetingEvent, MeetingShot, TodoItem } from '../../shared/types.js';
import { applyItems, editItem, seriesKey, type ApplyDeps, type LinkTargets } from './links.js';
import { lastEnd, type Meeting, type MeetingStore } from './meetingStore.js';
import type { MinutesMaker } from './minutes.js';
import { assignSpeakers, clearAudio, WavFile, type HeardSegment, type SpeakerTool } from './speakers.js';
import { LiveTranscriber, type SpawnSpec, type TranscribeEvent } from './transcriber.js';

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
  links?: { targets: () => LinkTargets; apply: ApplyDeps; todos: () => TodoItem[] }; // 회의에서 나온 일을 업무로 잇기
  speakers?: { tool: Pick<SpeakerTool, 'ready' | 'prepare' | 'split'>; audioDir: string }; // 말한 사람 나누기
}

/** 녹음 한 번 */
interface Run {
  id: string;
  t: LiveTranscriber;
  offset: number; // 앞 녹음까지의 시각(초)
  from: number; // 이 녹음의 첫 문장이 몇 번째인지
  heard: HeardSegment[];
  audio?: WavFile; // 말한 사람을 나눌 때만 두는 임시 소리
}

const MIC_HELP = '마이크를 쓸 수 없어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 마이크」에서 라노 OS 를 켜 주세요.';

export function registerMeetingIpc(d: MeetingIpcDeps): { close: () => void } {
  let live: Run | null = null;
  let preparing: AbortController | null = null; // 말한 사람 나누기 도구를 받는 중
  const splitting = new Map<string, AbortController>(); // 말한 사람을 나누는 중인 회의
  const applying = new Set<string>();
  const making = new Map<string, AbortController>(); // 회의록 초안을 만드는 중인 회의
  const sid = (v: unknown) => (typeof v === 'string' ? v : '');

  if (d.speakers) {
    try {
      clearAudio(d.speakers.audioDir);
    } catch (e) {
      console.error('[meeting] 남은 임시 소리 지우기 실패:', e);
    }
  }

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
    const offset = lastEnd(m);
    const t = new LiveTranscriber(d.helper, (ev: TranscribeEvent) => onHelper(run, ev));
    const run: Run = { id, t, offset, from: d.store.get(id)?.segments.length ?? 0, heard: [] };
    if (m.split && d.speakers?.tool.ready()) {
      try {
        run.audio = new WavFile(path.join(d.speakers.audioDir, `${id}.wav`));
      } catch (e) {
        console.error('[meeting] 임시 소리 파일을 만들지 못함:', e); // 받아쓰기는 그대로 한다
      }
    }
    live = run;
    t.start();
    d.store.setState(id, 'recording');
    return { ok: true };
  });

  function onHelper(run: Run, ev: TranscribeEvent): void {
    const { id, offset } = run;
    if (ev.type === 'status') d.send({ meetingId: id, kind: 'status', state: ev.state });
    else if (ev.type === 'error') d.send({ meetingId: id, kind: 'error', message: ev.message });
    else if (ev.type === 'text') {
      if (!ev.final) {
        d.send({ meetingId: id, kind: 'partial', text: ev.text });
        return;
      }
      const before = d.store.get(id)?.segments.length ?? 0;
      const m = d.store.addSegment(id, { start: ev.start, end: ev.end, text: ev.text }, offset);
      if (!m || m.segments.length <= before) return;
      const segment = m.segments[m.segments.length - 1];
      run.heard.push({ ...segment, words: (ev.words ?? []).map((w) => ({ ...w, start: w.start + offset, end: w.end + offset })) });
      d.send({ meetingId: id, kind: 'final', segment });
    }
  }

  d.ipc.on(MEETING_CH.audio, (_e, id, data) => {
    if (!live || live.id !== id || !(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > 512 * 1024) return;
    const pcm = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    live.t.write(pcm);
    try {
      live.audio?.write(pcm);
    } catch (e) {
      console.error('[meeting] 임시 소리 적기 실패:', e); // 디스크가 찬 경우 등: 나누기만 그만두고 받아쓰기는 이어 간다
      dropAudio(live);
    }
  });

  function dropAudio(run: Run): void {
    try {
      run.audio?.remove();
    } catch (e) {
      console.error('[meeting] 임시 소리 지우기 실패:', e);
    }
    run.audio = undefined;
  }

  /** 녹음이 끝난 뒤 말한 사람을 나눈다. 잘되든 안되든 임시 소리는 지운다 */
  async function splitSpeakers(run: Run): Promise<void> {
    const { id, audio } = run;
    if (!audio || !d.speakers) return;
    if (!run.heard.length) return dropAudio(run);
    const abort = new AbortController();
    splitting.set(id, abort);
    d.send({ meetingId: id, kind: 'speakers', state: 'working' });
    let end: MeetingEvent = { meetingId: id, kind: 'speakers', state: 'failed', message: '말한 사람을 나누지 못했어요. 받아쓴 글은 그대로 있어요.' };
    try {
      audio.close();
      const m = d.store.get(id);
      const turns = (await d.speakers.tool.split(audio.file, m?.speakerCount, audio.seconds, abort.signal)).map((x) => ({ ...x, start: x.start + run.offset, end: x.end + run.offset }));
      const first = (d.store.get(id)?.segments ?? []).slice(0, run.from).reduce((a, s) => Math.max(a, s.speaker ?? 0), 0) + 1;
      const next = assignSpeakers(run.heard, turns, first);
      d.store.replaceSegments(id, run.from, run.heard.length, next);
      end = { meetingId: id, kind: 'speakers', state: 'done', ...(next.some((s) => s.speaker) ? {} : { message: '한 사람의 목소리로 들려서 나누지 않았어요.' }) };
    } catch (e) {
      if (!abort.signal.aborted) console.error('[meeting] 말한 사람 나누기 실패:', e);
    } finally {
      dropAudio(run);
      splitting.delete(id);
    }
    if (!abort.signal.aborted) d.send(end);
  }

  d.ipc.handle(MEETING_CH.stop, async (_e, rawId): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
    const id = sid(rawId);
    let run: Run | null = null;
    if (live && live.id === id) {
      run = live;
      await run.t.stop();
      live = null;
    }
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    const ended = m.state === 'ended' ? m : d.store.setState(id, 'ended');
    d.send({ meetingId: id, kind: 'ended' });
    if (run) void splitSpeakers(run);
    return { ok: true, meeting: ended };
  });

  // 회의록 초안: 사용자가 단추를 눌렀을 때만. 녹음 중에는 만들지 않는다
  d.ipc.handle(MEETING_CH.minutes, async (_e, rawId): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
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
      const r = await d.makeMinutes(m, abort, targets, shots);
      if (!r.ok) return { ok: false, message: r.message };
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
  d.ipc.handle(MEETING_CH.carry, (_e, rawId): MeetingCarry[] => {
    const m = d.store.get(sid(rawId));
    const key = m ? seriesKey(m.title) : '';
    if (!m || !key || !d.links) return [];
    const before = new Map(d.store.list().filter((x) => x.id !== m.id && x.createdAt < m.createdAt && seriesKey(x.title) === key).map((x) => [x.id, x]));
    return d.links
      .todos()
      .filter((t) => t.status !== 'done' && t.meetingId && before.has(t.meetingId))
      .slice(0, 30)
      .map((t) => ({ todoId: t.id, title: t.title, status: t.status, meetingId: t.meetingId!, meetingTitle: before.get(t.meetingId!)!.title, at: before.get(t.meetingId!)!.createdAt }));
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
      if (live) dropAudio(live);
      if (live) void live.t.stop(1000);
      live = null;
    },
  };
}
