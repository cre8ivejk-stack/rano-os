// 회의 탭 (0.9.36, 1단계): 대면 회의를 맥 마이크로 듣고, 맥 안에서 받아쓴 글을 실시간으로 보여 준다.
// 소리는 16kHz 조각으로 본체에 넘기고, 본체가 맥 안 받아쓰기 프로그램에 흘려 넣는다. 소리는 남기지 않는다(말한 사람을 나눌 때만 끝날 때까지 임시로 둔다).
// 글은 모두 textContent 로 넣는다.
import { el, formatWhen, renderRich } from './dom.js';
import { clock, renderLinks, type LinkContext } from './meetingLinks.js';

const rano = window.rano;
const RATE = 16000;

/** 중요 표시한 시각이 가리키는 줄(minutes.ts markedLines 와 같은 규칙): 그 시각에 하던 말, 없으면 바로 앞 말 */
function markedLine(segments: MeetingSegment[], t: number): number {
  let hit = -1;
  segments.forEach((s, i) => {
    if (s.start <= t) hit = i;
  });
  return hit;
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

  // 회의록 초안 (2단계): 받아쓴 글 옆에 나란히 보인다
  private readonly making = new Set<string>(); // 초안을 만드는 중인 회의
  private editing = false;
  private minutesTimer: number | null = null;
  private readonly minutesBox = el('section', 'meet-minutes');
  private readonly minutesInput = el('textarea', 'meet-notes-input meet-minutes-input');
  private readonly minutesMsg = el('p', 'meet-message');
  private readonly minutesState = el('span', 'meet-muted');

  // 업무로 잇기·말한 사람·찾기 (3단계)
  private view: 'minutes' | 'links' = 'minutes';
  private applying = false;
  private context: LinkContext = { missions: [], works: [], todos: [] };
  private carry: MeetingCarry[] = [];
  private toolReady = false;
  private toolPercent: number | null = null; // 말한 사람 나누기 도구를 받는 중이면 몇 %
  private readonly splitting = new Set<string>();
  private found: Map<string, string> | null = null; // 찾는 중이면 회의 id → 찾은 글
  private searchTimer: number | null = null;
  private readonly search = el('input', 'meet-search');
  private readonly carryBox = el('section', 'meet-carry');
  /** 업무 방 열기 · 해야할 일 보기 */
  onOpenRoom: (workId: string) => void = () => {};
  onOpenTodos: () => void = () => {};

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
    this.search.type = 'search';
    this.search.placeholder = '회의 찾기';
    this.search.setAttribute('aria-label', '제목·참석자·메모·회의록·받아쓴 글에서 찾기');
    this.search.addEventListener('input', () => {
      if (this.searchTimer) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => void this.refreshList(), 250);
    });
    side.append(add, this.search, this.listBox);

    this.minutesInput.setAttribute('aria-label', '회의록 고치기');
    this.minutesInput.maxLength = 60000;
    this.minutesInput.addEventListener('input', () => {
      if (this.minutesTimer) window.clearTimeout(this.minutesTimer);
      this.minutesState.textContent = '적는 중…';
      this.minutesTimer = window.setTimeout(() => void this.flushMinutes(), 800);
    });
    this.notesBox.append(this.carryBox, this.minutesBox);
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
    void rano.meetingSpeakerTool().then((r) => {
      if (this.toolReady === r.ready) return;
      this.toolReady = r.ready;
      if (!this.recId) this.renderMain();
    }).catch(() => undefined);
    void this.refreshContext();
  }

  /** 다른 화면(할 일 목록)에서 그 회의를 연다 */
  async openMeeting(id: string): Promise<void> {
    await this.open(id);
  }

  /** 할 일·업무·미션의 지금 상태와 지난 회의에서 남은 일 */
  private async refreshContext(): Promise<void> {
    const id = this.current?.id;
    const [missions, works, todos, carry] = await Promise.all([
      rano.missionList().catch(() => []),
      rano.worksList().catch(() => []),
      rano.todosList().catch(() => []),
      id ? rano.meetingCarry(id).catch(() => []) : Promise.resolve([]),
    ]);
    this.context = { missions: missions.map((m) => ({ id: m.missionId, name: m.name })), works: works.filter((w) => !w.archived), todos };
    if (this.current?.id !== id) return;
    this.carry = carry;
    this.renderCarry();
    if (this.view === 'links') this.renderMinutes();
  }

  private renderCarry(): void {
    this.carryBox.replaceChildren();
    this.carryBox.hidden = !this.carry.length;
    if (!this.carry.length) return;
    const LABEL: Record<TodoStatus, string> = { waiting: '대기', active: '진행 중', review: '확인 요청', hold: '기다리는 중', done: '완료' };
    this.carryBox.appendChild(el('h3', 'meet-subhead', `지난 회의에서 남은 일 ${this.carry.length}건`));
    const ul = el('ul', 'meet-carry-list');
    for (const c of this.carry) {
      const li = el('li', undefined, c.title);
      li.appendChild(el('span', 'meet-muted', ` ${LABEL[c.status]} · ${formatWhen(c.at)}`));
      ul.appendChild(li);
    }
    this.carryBox.appendChild(ul);
  }

  private async refreshList(): Promise<void> {
    const q = this.search.value.trim();
    const [list, hits] = await Promise.all([rano.meetingsList().catch(() => []), q ? rano.meetingsSearch(q).catch(() => []) : Promise.resolve(null)]);
    if (q !== this.search.value.trim()) return; // 그 사이 찾는 말이 바뀌었다
    this.found = hits ? new Map(hits.map((h) => [h.id, h.snippet])) : null;
    this.list = this.found ? list.filter((m) => this.found!.has(m.id)) : list;
    this.listBox.replaceChildren();
    if (!this.list.length) this.listBox.appendChild(el('p', 'meet-muted', this.found ? '찾는 말이 든 회의가 없어요.' : '아직 회의가 없어요. [+ 새 회의]로 시작해요.'));
    for (const m of this.list) {
      const b = el('button', 'meet-item');
      b.type = 'button';
      if (m.id === this.current?.id) b.classList.add('meet-item-on');
      b.appendChild(el('span', 'meet-item-title', m.title));
      const state = m.id === this.recId ? '녹음 중' : m.state === 'ended' ? m.minutes ? '회의록 있음' : `받아쓴 문장 ${m.lines}개` : '시작 전';
      b.appendChild(el('span', 'meet-muted', `${formatWhen(m.createdAt)} · ${state}`));
      const snippet = this.found?.get(m.id);
      if (snippet) b.appendChild(el('span', 'meet-muted meet-snippet', snippet));
      b.addEventListener('click', () => void this.open(m.id));
      this.listBox.appendChild(b);
    }
  }

  private async create(): Promise<void> {
    if (this.recId) return this.say('녹음 중에는 새 회의를 만들 수 없어요. 지금 회의를 먼저 끝내 주세요.');
    await this.flushNotes();
    if (!(await this.flushMinutes())) return this.say('고친 회의록을 저장하지 못했어요. 잠시 뒤에 다시 해 주세요.');
    const m = await rano.meetingCreate({});
    this.current = m;
    this.view = 'minutes';
    this.carry = [];
    this.search.value = '';
    this.editing = false;
    this.minutesMsg.textContent = '';
    this.renderMain();
    void this.refreshContext();
    await this.refreshList();
  }

  private async open(id: string): Promise<void> {
    if (this.recId && this.recId !== id) return this.say('녹음 중에는 다른 회의로 옮길 수 없어요. 지금 회의를 먼저 끝내 주세요.');
    await this.flushNotes();
    if (!(await this.flushMinutes())) return this.say('고친 회의록을 저장하지 못했어요. 잠시 뒤에 다시 해 주세요.');
    if (this.current?.id !== id) {
      this.view = 'minutes';
      this.carry = [];
    }
    this.current = await rano.meetingGet(id);
    this.editing = false;
    this.minutesMsg.textContent = '';
    this.renderMain();
    void this.refreshContext();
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
    this.renderCarry();
    this.renderMinutes();
    if (!m) {
      const empty = el('div', 'meet-empty');
      empty.appendChild(el('p', 'empty-title', '대면 회의를 맥 마이크로 받아써요.'));
      empty.appendChild(el('p', 'empty-example', '왼쪽 [+ 새 회의]를 누르고, 참석자에게 녹음을 알린 뒤 [녹음 시작]을 눌러요.'));
      empty.appendChild(el('p', 'meet-muted', '받아쓰기는 이 맥 안에서 해요. 소리는 밖으로 나가지 않고, 회의가 끝나면 남기지 않아요. 회의록 초안을 만들 때만 받아쓴 글이 Claude 로 보내져요.'));
      this.main.appendChild(empty);
      return;
    }
    const recording = this.recId === m.id;

    const head = el('div', 'meet-head');
    const title = el('input', 'meet-title');
    title.value = m.title;
    title.maxLength = 120;
    title.setAttribute('aria-label', '회의 제목');
    title.addEventListener('change', () => void rano.meetingUpdate(m.id, { title: title.value }).then((x) => {
      if (x && this.current?.id === x.id) this.current.title = x.title;
      void this.refreshContext();
      return this.refreshList();
    }));
    const who = el('input', 'meet-attendees');
    who.value = m.attendees;
    who.placeholder = '참석자 (예: 나, 김OO, 이OO)';
    who.maxLength = 500;
    who.setAttribute('aria-label', '참석자');
    who.addEventListener('change', () => void rano.meetingUpdate(m.id, { attendees: who.value }).then((x) => {
      if (x && this.current?.id === x.id) this.current.attendees = x.attendees;
    }));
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
      const mark = el('button', 'btn', '★ 중요');
      mark.type = 'button';
      mark.title = '방금 한 말을 중요하다고 표시해요';
      mark.addEventListener('click', () => {
        this.setMarks([...(this.current?.marks ?? []), this.seconds()]);
        this.statusText.textContent = `${clock(this.seconds())} 를 중요하다고 표시했어요.`;
      });
      const lv = el('span', 'meet-level');
      lv.appendChild(this.level);
      bar.append(el('span', 'meet-rec-dot'), this.timer, lv, mark, pause, end, this.statusText);
    } else {
      const start = el('button', 'btn btn-confirm', m.segments.length ? '이어서 녹음' : '녹음 시작');
      start.type = 'button';
      start.disabled = this.busy || !m.consent || this.splitting.has(m.id);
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

    this.main.append(head, consent, this.speakerRow(m, recording), bar, this.message, scroll);
    this.refreshStars();
    if (document.activeElement !== this.notes) this.notes.value = m.notes;
    this.notesState.textContent = '';
  }

  private addLine(s: MeetingSegment): void {
    const row = el('div', 'meet-line');
    const star = el('button', 'meet-star', '☆');
    star.type = 'button';
    star.addEventListener('click', () => this.toggleStar(Array.from(this.lines.children).indexOf(row)));
    row.append(star, el('span', 'meet-at', clock(s.start)));
    if (s.speaker) {
      const who = el('span', `meet-who meet-who-${(s.speaker - 1) % 6}`, this.speakerName(s.speaker));
      who.dataset.speaker = String(s.speaker);
      row.appendChild(who);
    }
    row.appendChild(el('span', 'meet-text', s.text));
    this.lines.appendChild(row);
  }

  private speakerName(n: number): string {
    return this.current?.speakerNames?.[String(n)] ?? `사람 ${n}`;
  }

  // ---- 중요 표시 ----
  private setMarks(marks: number[]): void {
    const m = this.current;
    if (!m) return;
    m.marks = marks;
    void rano.meetingUpdate(m.id, { marks }).catch(() => this.say('중요 표시를 저장하지 못했어요.'));
    this.refreshStars();
  }

  private toggleStar(i: number): void {
    const m = this.current;
    const seg = m?.segments[i];
    if (!m || !seg) return;
    const marks = m.marks ?? [];
    const rest = marks.filter((t) => markedLine(m.segments, t) !== i);
    this.setMarks(rest.length < marks.length ? rest : [...marks, seg.start]);
  }

  private refreshStars(): void {
    const m = this.current;
    if (!m) return;
    const on = new Set((m.marks ?? []).map((t) => markedLine(m.segments, t)));
    Array.from(this.lines.children).forEach((row, i) => {
      const star = row.querySelector('.meet-star');
      if (!star) return;
      row.classList.toggle('meet-line-star', on.has(i));
      star.textContent = on.has(i) ? '★' : '☆';
      star.setAttribute('aria-label', on.has(i) ? '중요 표시 풀기' : '중요하다고 표시');
    });
  }

  // ---- 말한 사람 나누기 ----
  /** 녹음 전에는 켜고 끄기, 나눈 뒤에는 이름 적기 */
  private speakerRow(m: Meeting, recording: boolean): HTMLElement {
    const row = el('div', 'meet-speakers');
    if (this.splitting.has(m.id)) {
      row.appendChild(el('span', 'meet-muted', '말한 사람을 나누고 있어요. 끝나면 임시로 둔 소리를 바로 지워요.'));
      return row;
    }
    const numbers = [...new Set(m.segments.map((s) => s.speaker).filter((n): n is number => !!n))].sort((a, b) => a - b);
    if (numbers.length && !recording) {
      row.appendChild(el('span', 'meet-muted', '말한 사람'));
      const names = el('datalist');
      names.id = 'meet-names';
      for (const n of new Set(m.attendees.split(/[,、\n]/).map((x) => x.trim()).filter(Boolean))) {
        const o = el('option');
        o.value = n;
        names.appendChild(o);
      }
      row.appendChild(names);
      for (const n of numbers) {
        const input = el('input', `meet-who-name meet-who-${(n - 1) % 6}`);
        input.value = m.speakerNames?.[String(n)] ?? '';
        input.placeholder = `사람 ${n}`;
        input.maxLength = 40;
        input.setAttribute('list', 'meet-names');
        input.setAttribute('aria-label', `사람 ${n}의 이름`);
        input.addEventListener('change', () => void this.rename(n, input.value));
        row.appendChild(input);
      }
      row.appendChild(el('span', 'meet-muted', '이름을 적고 회의록을 만들면 담당도 이름으로 나와요.'));
    }
    if (this.toolPercent !== null) {
      row.appendChild(el('span', 'meet-muted', `말한 사람 나누기를 준비하고 있어요… ${this.toolPercent}%`));
    } else if (!this.toolReady) {
      if (recording || m.state === 'ended') return row;
      const get = el('button', 'btn', '말한 사람 나누기 준비하기');
      get.type = 'button';
      get.addEventListener('click', () => void this.prepareTool());
      row.append(get, el('span', 'meet-muted', '처음 한 번 공개 도구 약 65MB를 내려받아요. 목소리는 이 맥 안에서만 구분해요.'));
    } else {
      const label = el('label', 'meet-consent');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = !!m.split;
      box.disabled = recording;
      box.addEventListener('change', async () => {
        this.current = (await rano.meetingUpdate(m.id, { split: box.checked })) ?? this.current;
        this.renderMain();
      });
      label.append(box, document.createTextNode(' 말한 사람 나누기'));
      row.appendChild(label);
      if (m.split) {
        const count = el('select', 'meet-link-select');
        count.setAttribute('aria-label', '말한 사람 수');
        for (const n of [0, 2, 3, 4, 5, 6, 7, 8]) {
          const o = el('option', undefined, n ? `${n}명` : '몇 명인지 자동');
          o.value = String(n);
          count.appendChild(o);
        }
        count.value = String(m.speakerCount ?? 0);
        count.addEventListener('change', () => void rano.meetingUpdate(m.id, { speakerCount: Number(count.value) }).then((x) => {
          if (x && this.current?.id === x.id) this.current.speakerCount = x.speakerCount;
        }));
        row.append(count);
        if (recording || !numbers.length) row.append(el('span', 'meet-muted', recording ? '끝낼 때 나눠요. 말한 사람 수를 알면 골라 주세요.' : '녹음하는 동안만 소리를 이 맥에 임시로 두고, 나눈 뒤 바로 지워요.'));
      }
    }
    return row;
  }

  private async rename(n: number, name: string): Promise<void> {
    const m = this.current;
    if (!m) return;
    const names = { ...m.speakerNames, [String(n)]: name.trim() };
    const x = await rano.meetingUpdate(m.id, { speakerNames: names }).catch(() => null);
    if (!x) return this.say('이름을 저장하지 못했어요.');
    if (this.current?.id !== x.id) return;
    this.current.speakerNames = x.speakerNames;
    for (const who of Array.from(this.lines.querySelectorAll<HTMLElement>('.meet-who'))) who.textContent = this.speakerName(Number(who.dataset.speaker));
  }

  private async prepareTool(): Promise<void> {
    if (this.toolPercent !== null) return;
    this.toolPercent = 0;
    this.say('');
    this.renderMain();
    const r = await rano.meetingSpeakerPrepare().catch(() => ({ ok: false, message: '준비하지 못했어요. 잠시 뒤에 다시 눌러 주세요.' }));
    this.toolPercent = null;
    this.toolReady = r.ok;
    if (!r.ok) this.say(r.message ?? '준비하지 못했어요.');
    else if (this.current && this.current.state === 'ready') this.current = (await rano.meetingUpdate(this.current.id, { split: true }).catch(() => null)) ?? this.current;
    this.renderMain();
  }

  /** 근거 시각을 누르면 받아쓴 글의 그 줄로 */
  private jump(sec: number): void {
    const m = this.current;
    // 회의록의 시각은 초 아래를 버린 값이라, 그 초 안에 시작한 줄까지 본다
    const row = m ? this.lines.children[markedLine(m.segments, sec + 0.99)] : undefined;
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.remove('meet-line-flash');
    void (row as HTMLElement).offsetWidth; // 다시 눌러도 반짝이게
    row.classList.add('meet-line-flash');
  }

  /** 회의록 글의 [12:40] 을 누를 수 있게 바꾼다 */
  private linkTimes(view: HTMLElement): void {
    const walk = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walk.nextNode()) texts.push(walk.currentNode as Text);
    for (const t of texts) {
      const parts = t.data.split(/((?:\d+:)?\d{1,2}:\d{2}(?=[^\[\]]*\]))/);
      if (parts.length < 2) continue;
      t.replaceWith(...parts.map((p, i) => {
        if (i % 2 === 0) return document.createTextNode(p);
        const b = el('button', 'meet-time', p);
        b.type = 'button';
        b.title = '받아쓴 글의 이 자리로';
        b.addEventListener('click', () => this.jump(p.split(':').reduce((a, n) => a * 60 + Number(n), 0)));
        return b;
      }));
    }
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

  /** 지금 녹음 시각(초) */
  private seconds(): number {
    const pausedNow = this.pausedAt ? Date.now() - this.pausedAt : 0;
    return Math.max(0, this.runBase + (Date.now() - this.runStart - this.pausedTotal - pausedNow) / 1000);
  }

  private updateTimer(): void {
    this.timer.textContent = clock(this.seconds());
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
    if (e.kind === 'speakerTool') {
      if (this.toolPercent === null) return;
      this.toolPercent = e.percent;
      const text = this.main.querySelector('.meet-speakers .meet-muted:last-child');
      if (text) text.textContent = `말한 사람 나누기를 준비하고 있어요… ${e.percent}%`;
      return;
    }
    if (e.kind === 'speakers') {
      if (e.state === 'working') this.splitting.add(e.meetingId);
      else this.splitting.delete(e.meetingId);
      void this.afterSplit(e.meetingId, e.message ?? '');
      return;
    }
    if (!this.current || e.meetingId !== this.current.id) return;
    if (e.kind === 'status') {
      this.statusText.textContent = e.state === 'downloading' ? '처음 한 번 한국어 받아쓰기 자료를 내려받고 있어요(1~2분)…' : '듣고 있어요.';
    } else if (e.kind === 'partial') {
      this.partial.textContent = e.text;
      this.scrollDown();
    } else if (e.kind === 'final') {
      this.current.segments.push(e.segment);
      this.addLine(e.segment);
      this.refreshStars();
      this.partial.textContent = '';
      this.scrollDown();
    } else if (e.kind === 'error') {
      this.say(`${e.message} [회의 끝내기]를 누르면 그때까지 받아쓴 글은 남아요.`);
    }
  }

  private async afterSplit(id: string, message: string): Promise<void> {
    if (this.current?.id !== id || this.recId === id) return;
    await this.flushNotes();
    const m = await rano.meetingGet(id).catch(() => null);
    if (!m || this.current?.id !== id) return;
    this.current = m;
    if (message) this.say(message);
    this.renderMain();
  }

  // ---- 업무로 잇기 ----
  private async setItem(itemId: string, patch: Parameters<typeof rano.meetingSetItem>[2]): Promise<void> {
    const id = this.current?.id;
    if (!id) return;
    const m = await rano.meetingSetItem(id, itemId, patch).catch(() => null);
    if (m && this.current?.id === id) this.current.items = m.items;
    this.renderMinutes();
  }

  private async applyItems(ids: string[]): Promise<void> {
    const id = this.current?.id;
    if (!id || this.applying || !ids.length) return;
    this.applying = true;
    this.minutesMsg.textContent = '';
    this.renderMinutes();
    const r = await rano.meetingApply(id, ids).catch(() => ({ ok: false, message: '반영하지 못했어요. 잠시 뒤에 다시 눌러 주세요.', meeting: null }));
    this.applying = false;
    if (this.current?.id === id) {
      if (r.meeting) this.current.items = r.meeting.items;
      this.minutesMsg.textContent = r.message ?? '';
      this.renderMinutes();
    }
    await this.refreshContext();
  }

  private async showView(view: 'minutes' | 'links'): Promise<void> {
    if (this.view === view) return;
    if (!(await this.flushMinutes())) return;
    this.editing = false;
    this.view = view;
    this.renderMinutes();
    if (view === 'links') void this.refreshContext();
  }

  /** 회의록 칸: 끝난 회의에서만 보인다. 녹음 중에는 예전처럼 메모만 보인다 */
  private renderMinutes(): void {
    const m = this.current;
    const show = !!m && this.recId !== m.id && (m.segments.length > 0 || m.state === 'ended' || !!m.minutes);
    this.minutesBox.hidden = !show;
    this.root.classList.toggle('meet-wide', show);
    this.minutesBox.replaceChildren();
    if (!m || !show) return;
    const making = this.making.has(m.id);
    const button = (text: string, cls: string, fn: () => void) => {
      const b = el('button', cls, text);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    };
    const waiting = (m.items ?? []).filter((x) => !x.done && x.to !== 'skip').length;
    const tabs = el('div', 'meet-views');
    for (const [key, name] of [['minutes', '회의록'], ['links', waiting ? `업무로 잇기 ${waiting}` : '업무로 잇기']] as const) {
      const b = button(name, `meet-view${this.view === key ? ' meet-view-on' : ''}`, () => void this.showView(key));
      b.setAttribute('aria-pressed', String(this.view === key));
      tabs.appendChild(b);
    }
    this.minutesBox.appendChild(tabs);
    if (this.view === 'links' && !making) {
      this.minutesMsg.hidden = !this.minutesMsg.textContent;
      this.minutesBox.appendChild(this.minutesMsg);
      renderLinks(this.minutesBox, m, this.context, {
        set: (itemId, patch) => void this.setItem(itemId, patch),
        apply: (ids) => void this.applyItems(ids),
        jump: (sec) => this.jump(sec),
        openRoom: (id) => this.onOpenRoom(id),
        openTodos: () => this.onOpenTodos(),
      }, this.applying);
      return;
    }
    const bar = el('div', 'meet-bar');
    const make = button(making ? '만드는 중…' : m.minutes ? '다시 만들기' : '회의록 초안 만들기', m.minutes ? 'btn' : 'btn btn-confirm', () => void this.makeMinutes());
    make.disabled = making || this.splitting.has(m.id);
    bar.appendChild(make);
    if (m.minutes && !making) {
      bar.append(
        button(this.editing ? '고치기 끝' : '고치기', 'btn', () => void this.toggleEdit()),
        button('회의록 복사', 'btn', () => void this.copyMinutes()),
      );
    }
    bar.appendChild(this.minutesState);
    this.minutesState.textContent = '';
    this.minutesMsg.hidden = !this.minutesMsg.textContent;
    this.minutesBox.append(bar, this.minutesMsg);
    if (m.minutes && this.editing && !making) {
      this.minutesInput.value = m.minutes.text;
      this.minutesBox.appendChild(this.minutesInput);
    } else {
      const view = el('div', 'meet-minutes-text');
      if (making) view.appendChild(el('p', 'meet-muted', '받아쓴 글과 메모를 읽고 정리하고 있어요. 다른 화면을 봐도 돼요.'));
      else if (m.minutes) {
        renderRich(view, m.minutes.text);
        this.linkTimes(view);
      }
      else view.appendChild(el('p', 'meet-muted', '요약·결정·할 일로 정리한 초안이 여기에 보여요.'));
      this.minutesBox.appendChild(view);
    }
    const foot = !m.minutes || making
      ? '누르면 받아쓴 글·메모·참석자·제목과, 갈 곳을 고르는 데 쓸 미션·업무·할 일 이름이 Claude 로 보내져요. 소리는 보내지 않아요.'
      : m.segments.length > m.minutes.lines
        ? '이 회의록을 만든 뒤에 더 녹음한 글이 있어요. 넣으려면 [다시 만들기]를 눌러 주세요.'
        : 'AI 가 쓴 초안이에요. 이름·숫자·날짜는 받아쓴 글과 맞는지 확인해 주세요.';
    this.minutesBox.appendChild(el('p', 'meet-muted meet-minutes-foot', foot));
  }

  private async makeMinutes(): Promise<void> {
    const m = this.current;
    if (!m || this.making.has(m.id)) return;
    await this.flushNotes();
    await this.flushMinutes();
    if (this.current?.id !== m.id || this.making.has(m.id)) return;
    if (this.current.minutes?.editedAt && !window.confirm('직접 고친 회의록이 있어요. 다시 만들면 고친 내용이 새 초안으로 바뀌어요. 계속할까요?')) return;
    this.making.add(m.id);
    this.editing = false;
    this.minutesMsg.textContent = '';
    this.renderMinutes();
    let message = '';
    try {
      const r = await rano.meetingMakeMinutes(m.id);
      if (!r.ok) message = r.message ?? '회의록을 만들지 못했어요.';
      else if (r.meeting && this.current?.id === m.id) Object.assign(this.current, { minutes: r.meeting.minutes, items: r.meeting.items });
    } catch {
      message = '회의록을 만들지 못했어요. 잠시 뒤에 다시 눌러 주세요.';
    }
    this.making.delete(m.id);
    if (this.current?.id === m.id) {
      this.minutesMsg.textContent = message;
      this.renderMinutes();
    }
    await this.refreshList();
  }

  private async toggleEdit(): Promise<void> {
    if (this.editing && !(await this.flushMinutes())) return; // 저장하지 못했으면 고친 글을 그대로 둔다
    this.editing = !this.editing;
    this.renderMinutes();
    if (this.editing) this.minutesInput.focus();
  }

  /** 고친 회의록 저장. 저장할 것이 없거나 저장했으면 true */
  private async flushMinutes(): Promise<boolean> {
    if (!this.minutesTimer || !this.current) return true;
    window.clearTimeout(this.minutesTimer);
    this.minutesTimer = null;
    const saved = await rano.meetingUpdate(this.current.id, { minutes: this.minutesInput.value }).catch(() => null);
    if (saved && this.current?.id === saved.id) Object.assign(this.current, { minutes: saved.minutes, items: saved.items });
    this.minutesState.textContent = saved ? '저장했어요' : '저장하지 못했어요';
    if (!saved) this.minutesTimer = window.setTimeout(() => void this.flushMinutes(), 5000); // 잠시 뒤 다시 저장
    return !!saved;
  }

  private async copyMinutes(): Promise<void> {
    await this.flushMinutes();
    const m = this.current;
    if (!m?.minutes) return;
    const text = [`# ${m.title}`, `일시: ${new Date(m.startedAt ?? m.createdAt).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' })}`, ...(m.attendees ? [`참석자: ${m.attendees}`] : []), '', this.editing ? this.minutesInput.value : m.minutes.text].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      this.minutesState.textContent = '복사했어요';
    } catch {
      this.minutesState.textContent = '복사하지 못했어요';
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
      ...m.segments.map((s) => `[${clock(s.start)}] ${s.speaker ? `${this.speakerName(s.speaker)}: ` : ''}${s.text}`),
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
