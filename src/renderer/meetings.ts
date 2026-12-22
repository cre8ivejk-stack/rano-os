// 회의 탭 (0.9.36, 1단계): 대면 회의를 맥 마이크로 듣고, 맥 안에서 받아쓴 글을 실시간으로 보여 준다.
// 소리는 16kHz 조각으로 본체에 넘기고, 본체가 맥 안 받아쓰기 프로그램에 흘려 넣는다. 소리 자체는 저장하지 않는다.
// 글은 모두 textContent 로 넣는다.
import { el, formatWhen } from './dom.js';

const rano = window.rano;
const RATE = 16000;

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`;
}

/** 마이크 소리를 16kHz·16비트 조각으로 바꿔 넘긴다 */
class MicRecorder {
  paused = false;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;

  constructor(private readonly onChunk: (pcm: Uint8Array) => void, private readonly onLevel: (v: number) => void) {}

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.ctx = new AudioContext({ sampleRate: RATE });
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = this.ctx.createScriptProcessor(4096, 1, 1);
    const ratio = this.ctx.sampleRate / RATE; // 맥이 16kHz 를 그대로 주지 않을 때 줄여 맞춘다
    this.node.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const len = Math.floor(input.length / ratio);
      const out = new Int16Array(len);
      let sum = 0;
      for (let i = 0; i < len; i++) {
        const v = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)]));
        out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
        sum += v * v;
      }
      this.onLevel(len ? Math.sqrt(sum / len) : 0);
      if (!this.paused && len) this.onChunk(new Uint8Array(out.buffer));
    };
    src.connect(this.node);
    this.node.connect(this.ctx.destination);
  }

  async stop(): Promise<void> {
    this.node?.disconnect();
    this.node = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    await this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}

export class MeetingsView {
  private list: MeetingSummary[] = [];
  private current: Meeting | null = null;
  private rec: MicRecorder | null = null;
  private recId: string | null = null;
  private busy = false;
  private tick: number | null = null;
  private runStart = 0; // 이번 녹음을 시작한 시각(ms)
  private runBase = 0; // 이번 녹음 전까지 받아쓴 시각(초)
  private pausedAt = 0;
  private pausedTotal = 0;
  private noteTimer: number | null = null;

  private readonly listBox = el('div', 'meet-items');
  private readonly main = el('section', 'meet-main');
  private readonly notesBox = el('aside', 'meet-notes');
  private readonly notes = el('textarea', 'meet-notes-input');
  private readonly notesState = el('span', 'meet-muted');
  private readonly lines = el('div', 'meet-lines');
  private readonly partial = el('div', 'meet-partial');
  private readonly statusText = el('span', 'meet-status');
  private readonly timer = el('span', 'meet-timer');
  private readonly level = el('span', 'meet-level-bar');
  private readonly message = el('p', 'meet-message');

  constructor(private readonly root: HTMLElement, private readonly tabDot: HTMLElement) {
    const side = el('aside', 'meet-list');
    side.appendChild(el('h2', 'meet-heading', '회의'));
    const add = el('button', 'btn btn-confirm meet-new', '+ 새 회의');
    add.type = 'button';
    add.addEventListener('click', () => void this.create());
    side.append(add, this.listBox);

    this.notesBox.appendChild(el('h3', 'meet-subhead', '내 메모'));
    this.notesBox.appendChild(el('p', 'meet-muted', '회의 중에 짧게 적어 두세요. 받아쓴 글과 함께 보관돼요.'));
    this.notes.placeholder = '- 견적 금요일\n- 내가 정리할 것';
    this.notes.addEventListener('input', () => this.saveNotesSoon());
    this.notesBox.append(this.notes, this.notesState);

    root.append(side, this.main, this.notesBox);
    rano.onMeetingEvent((e) => this.onEvent(e));
    this.renderMain();
  }

  /** 탭을 열 때 */
  shown(): void {
    void this.refreshList();
  }

  private async refreshList(): Promise<void> {
    this.list = await rano.meetingsList().catch(() => []);
    this.listBox.replaceChildren();
    if (!this.list.length) this.listBox.appendChild(el('p', 'meet-muted', '아직 회의가 없어요. [+ 새 회의]로 시작해요.'));
    for (const m of this.list) {
      const b = el('button', 'meet-item');
      b.type = 'button';
      if (m.id === this.current?.id) b.classList.add('meet-item-on');
      b.appendChild(el('span', 'meet-item-title', m.title));
      const state = m.id === this.recId ? '녹음 중' : m.state === 'ended' ? `받아쓴 문장 ${m.lines}개` : '시작 전';
      b.appendChild(el('span', 'meet-muted', `${formatWhen(m.createdAt)} · ${state}`));
      b.addEventListener('click', () => void this.open(m.id));
      this.listBox.appendChild(b);
    }
  }

  private async create(): Promise<void> {
    if (this.recId) return this.say('녹음 중에는 새 회의를 만들 수 없어요. 지금 회의를 먼저 끝내 주세요.');
    const m = await rano.meetingCreate({});
    this.current = m;
    this.renderMain();
    await this.refreshList();
  }

  private async open(id: string): Promise<void> {
    if (this.recId && this.recId !== id) return this.say('녹음 중에는 다른 회의로 옮길 수 없어요. 지금 회의를 먼저 끝내 주세요.');
    await this.flushNotes();
    this.current = await rano.meetingGet(id);
    this.renderMain();
    await this.refreshList();
  }

  private say(text: string): void {
    this.message.textContent = text;
    this.message.hidden = !text;
  }

  private renderMain(): void {
    const m = this.current;
    this.main.replaceChildren();
    this.notesBox.hidden = !m;
    if (!m) {
      const empty = el('div', 'meet-empty');
      empty.appendChild(el('p', 'empty-title', '대면 회의를 맥 마이크로 받아써요.'));
      empty.appendChild(el('p', 'empty-example', '왼쪽 [+ 새 회의]를 누르고, 참석자에게 녹음을 알린 뒤 [녹음 시작]을 눌러요.'));
      empty.appendChild(el('p', 'meet-muted', '받아쓰기는 이 맥 안에서 해요. 소리는 밖으로 나가지 않고 저장하지도 않아요.'));
      this.main.appendChild(empty);
      return;
    }
    const recording = this.recId === m.id;

    const head = el('div', 'meet-head');
    const title = el('input', 'meet-title');
    title.value = m.title;
    title.maxLength = 120;
    title.setAttribute('aria-label', '회의 제목');
    title.addEventListener('change', () => void rano.meetingUpdate(m.id, { title: title.value }).then(() => this.refreshList()));
    const who = el('input', 'meet-attendees');
    who.value = m.attendees;
    who.placeholder = '참석자 (예: 나, 김OO, 이OO)';
    who.maxLength = 500;
    who.setAttribute('aria-label', '참석자');
    who.addEventListener('change', () => void rano.meetingUpdate(m.id, { attendees: who.value }));
    head.append(title, who);

    const consent = el('label', 'meet-consent');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = m.consent;
    box.disabled = recording;
    box.addEventListener('change', async () => {
      this.current = (await rano.meetingUpdate(m.id, { consent: box.checked })) ?? this.current;
      this.renderMain();
    });
    consent.append(box, document.createTextNode(' 참석자에게 녹음한다고 알렸어요'));

    const bar = el('div', 'meet-bar');
    if (recording) {
      const pause = el('button', 'btn', this.rec?.paused ? '다시 듣기' : '잠시 멈춤');
      pause.type = 'button';
      pause.addEventListener('click', () => this.togglePause());
      const end = el('button', 'btn btn-reject', '회의 끝내기');
      end.type = 'button';
      end.disabled = this.busy;
      end.addEventListener('click', () => void this.stop());
      const lv = el('span', 'meet-level');
      lv.appendChild(this.level);
      bar.append(el('span', 'meet-rec-dot'), this.timer, lv, pause, end, this.statusText);
    } else {
      const start = el('button', 'btn btn-confirm', m.segments.length ? '이어서 녹음' : '녹음 시작');
      start.type = 'button';
      start.disabled = this.busy || !m.consent;
      start.addEventListener('click', () => void this.start());
      bar.append(start);
      if (m.segments.length || m.notes) {
        const copy = el('button', 'btn', '받아쓴 글과 메모 복사');
        copy.type = 'button';
        copy.addEventListener('click', () => void this.copyAll());
        bar.append(copy);
      }
      bar.append(el('span', 'meet-muted', m.consent ? '받아쓰기는 이 맥 안에서 해요. 소리는 밖으로 나가지 않아요.' : '위 칸을 표시하면 녹음을 시작할 수 있어요.'));
    }

    this.message.hidden = !this.message.textContent;
    if (m.interrupted) this.say('녹음 중에 앱이 꺼져서 그때까지 받아쓴 글만 남았어요.');

    this.lines.replaceChildren();
    for (const s of m.segments) this.addLine(s);
    this.partial.textContent = '';
    const scroll = el('div', 'meet-transcript');
    if (!m.segments.length && !recording) scroll.appendChild(el('p', 'meet-muted', '받아쓴 글이 여기에 보여요.'));
    scroll.append(this.lines, this.partial);

    this.main.append(head, consent, bar, this.message, scroll);
    if (document.activeElement !== this.notes) this.notes.value = m.notes;
    this.notesState.textContent = '';
  }

  private addLine(s: MeetingSegment): void {
    const row = el('div', 'meet-line');
    row.appendChild(el('span', 'meet-at', clock(s.start)));
    row.appendChild(el('span', 'meet-text', s.text));
    this.lines.appendChild(row);
  }

  private scrollDown(): void {
    const box = this.lines.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }

  private async start(): Promise<void> {
    const m = this.current;
    if (!m || this.busy || this.recId) return;
    this.busy = true;
    this.say('');
    try {
      const r = await rano.meetingStart(m.id);
      if (!r.ok) return this.say(r.message ?? '녹음을 시작하지 못했어요.');
      this.recId = m.id;
      this.rec = new MicRecorder(
        (pcm) => rano.meetingAudio(m.id, pcm),
        (v) => (this.level.style.width = `${Math.min(100, Math.round(v * 400))}%`),
      );
      try {
        await this.rec.start();
      } catch {
        this.rec = null;
        this.recId = null;
        await rano.meetingStop(m.id).catch(() => undefined);
        this.current = await rano.meetingGet(m.id);
        this.renderMain();
        return this.say('마이크를 쓸 수 없어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 마이크」에서 라노 OS 를 켜 주세요.');
      }
      this.runStart = Date.now();
      this.runBase = m.segments.reduce((a, s) => Math.max(a, s.end), 0);
      this.pausedTotal = 0;
      this.pausedAt = 0;
      this.statusText.textContent = '받아쓰기를 준비하고 있어요…';
      this.tabDot.hidden = false;
      this.tick = window.setInterval(() => this.updateTimer(), 500);
      this.renderMain();
      this.updateTimer();
      await this.refreshList();
    } finally {
      this.busy = false;
    }
  }

  private updateTimer(): void {
    const pausedNow = this.pausedAt ? Date.now() - this.pausedAt : 0;
    this.timer.textContent = clock(this.runBase + (Date.now() - this.runStart - this.pausedTotal - pausedNow) / 1000);
  }

  private togglePause(): void {
    if (!this.rec) return;
    this.rec.paused = !this.rec.paused;
    if (this.rec.paused) this.pausedAt = Date.now();
    else {
      this.pausedTotal += Date.now() - this.pausedAt;
      this.pausedAt = 0;
    }
    this.statusText.textContent = this.rec.paused ? '잠시 멈췄어요. 이 동안의 말은 받아쓰지 않아요.' : '듣고 있어요.';
    this.renderMain();
  }

  private async stop(): Promise<void> {
    const id = this.recId;
    if (!id || this.busy) return;
    this.busy = true;
    this.statusText.textContent = '마지막 말을 받아쓰고 있어요…';
    try {
      await this.rec?.stop();
      this.rec = null;
      const r = await rano.meetingStop(id);
      this.recId = null;
      if (this.tick) window.clearInterval(this.tick);
      this.tick = null;
      this.tabDot.hidden = true;
      if (r.meeting && this.current?.id === id) this.current = r.meeting;
      if (!r.ok) this.say(r.message ?? '회의를 끝내지 못했어요.');
    } finally {
      this.busy = false;
      this.renderMain();
      await this.refreshList();
    }
  }

  private onEvent(e: MeetingEvent): void {
    if (!this.current || e.meetingId !== this.current.id) return;
    if (e.kind === 'status') {
      this.statusText.textContent = e.state === 'downloading' ? '처음 한 번 한국어 받아쓰기 자료를 내려받고 있어요(1~2분)…' : '듣고 있어요.';
    } else if (e.kind === 'partial') {
      this.partial.textContent = e.text;
      this.scrollDown();
    } else if (e.kind === 'final') {
      this.current.segments.push(e.segment);
      this.addLine(e.segment);
      this.partial.textContent = '';
      this.scrollDown();
    } else if (e.kind === 'error') {
      this.say(`${e.message} [회의 끝내기]를 누르면 그때까지 받아쓴 글은 남아요.`);
    }
  }

  private saveNotesSoon(): void {
    if (this.noteTimer) window.clearTimeout(this.noteTimer);
    this.notesState.textContent = '적는 중…';
    this.noteTimer = window.setTimeout(() => void this.flushNotes(), 800);
  }

  private async flushNotes(): Promise<void> {
    if (!this.noteTimer || !this.current) return;
    window.clearTimeout(this.noteTimer);
    this.noteTimer = null;
    const saved = await rano.meetingUpdate(this.current.id, { notes: this.notes.value });
    if (saved && this.current?.id === saved.id) this.current.notes = saved.notes;
    this.notesState.textContent = saved ? '저장했어요' : '저장하지 못했어요';
  }

  private async copyAll(): Promise<void> {
    const m = this.current;
    if (!m) return;
    await this.flushNotes();
    const text = [
      `# ${m.title}`,
      m.attendees ? `참석자: ${m.attendees}` : '',
      '',
      '## 내 메모',
      this.notes.value || '(없음)',
      '',
      '## 받아쓴 글',
      ...m.segments.map((s) => `[${clock(s.start)}] ${s.text}`),
    ]
      .filter((x, i) => x !== '' || i > 1)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      this.say('받아쓴 글과 메모를 복사했어요.');
    } catch {
      this.say('복사하지 못했어요.');
    }
  }
}
