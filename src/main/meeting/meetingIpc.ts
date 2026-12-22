// 회의 탭과 본체를 잇는 통로 (0.9.36). 녹음은 한 번에 한 회의만 한다.
// 화면이 마이크 소리를 16kHz 조각으로 보내면, 맥 안 받아쓰기 프로그램에 흘려 넣고 받아쓴 글을 화면에 돌려준다.
import type { MeetingEvent } from '../../shared/types.js';
import { lastEnd, type Meeting, type MeetingStore } from './meetingStore.js';
import { LiveTranscriber, type SpawnSpec, type TranscribeEvent } from './transcriber.js';

export const MEETING_CH = {
  list: 'meetings:list',
  get: 'meetings:get',
  create: 'meetings:create',
  update: 'meetings:update',
  start: 'meetings:start',
  audio: 'meetings:audio',
  stop: 'meetings:stop',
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
  send: (e: MeetingEvent) => void;
}

const MIC_HELP = '마이크를 쓸 수 없어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 마이크」에서 라노 OS 를 켜 주세요.';

export function registerMeetingIpc(d: MeetingIpcDeps): { close: () => void } {
  let live: { id: string; t: LiveTranscriber } | null = null;
  const sid = (v: unknown) => (typeof v === 'string' ? v : '');

  d.ipc.handle(MEETING_CH.list, () => d.store.list());
  d.ipc.handle(MEETING_CH.get, (_e, id) => d.store.get(sid(id)));
  d.ipc.handle(MEETING_CH.create, (_e, input) => d.store.create(input && typeof input === 'object' ? input : {}));
  d.ipc.handle(MEETING_CH.update, (_e, id, patch) => d.store.update(sid(id), patch && typeof patch === 'object' ? patch : {}));

  d.ipc.handle(MEETING_CH.start, async (_e, rawId) => {
    const id = sid(rawId);
    if (live) return { ok: false, message: live.id === id ? '이미 녹음하고 있어요.' : '다른 회의를 녹음하고 있어요. 그 회의를 먼저 끝내 주세요.' };
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    if (!m.consent) return { ok: false, message: '참석자에게 녹음을 알렸다는 칸을 먼저 표시해 주세요.' };
    if (!d.helperReady()) return { ok: false, message: '맥 안 받아쓰기 프로그램이 없어요. macOS 26 이상 맥에서 포장한 라노 OS 가 필요해요.' };
    if (!(await d.askMic())) return { ok: false, message: MIC_HELP };
    if (live) return { ok: false, message: '다른 회의를 녹음하고 있어요.' };
    const offset = lastEnd(m);
    const t = new LiveTranscriber(d.helper, (ev: TranscribeEvent) => onHelper(id, offset, ev));
    live = { id, t };
    t.start();
    d.store.setState(id, 'recording');
    return { ok: true };
  });

  function onHelper(id: string, offset: number, ev: TranscribeEvent): void {
    if (ev.type === 'status') d.send({ meetingId: id, kind: 'status', state: ev.state });
    else if (ev.type === 'error') d.send({ meetingId: id, kind: 'error', message: ev.message });
    else if (ev.type === 'text') {
      if (!ev.final) {
        d.send({ meetingId: id, kind: 'partial', text: ev.text });
        return;
      }
      const before = d.store.get(id)?.segments.length ?? 0;
      const m = d.store.addSegment(id, { start: ev.start, end: ev.end, text: ev.text }, offset);
      if (m && m.segments.length > before) d.send({ meetingId: id, kind: 'final', segment: m.segments[m.segments.length - 1] });
    }
  }

  d.ipc.on(MEETING_CH.audio, (_e, id, data) => {
    if (!live || live.id !== id || !(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > 512 * 1024) return;
    live.t.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  });

  d.ipc.handle(MEETING_CH.stop, async (_e, rawId): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }> => {
    const id = sid(rawId);
    if (live && live.id === id) {
      const t = live.t;
      await t.stop();
      live = null;
    }
    const m = d.store.get(id);
    if (!m) return { ok: false, message: '그 회의를 찾지 못했어요.' };
    const ended = m.state === 'ended' ? m : d.store.setState(id, 'ended');
    d.send({ meetingId: id, kind: 'ended' });
    return { ok: true, meeting: ended };
  });

  return {
    close: () => {
      if (live) void live.t.stop(1000);
      live = null;
    },
  };
}
