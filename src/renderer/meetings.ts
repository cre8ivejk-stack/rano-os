// 회의 탭 (0.9.36, 1단계): 대면 회의를 맥 마이크로 듣고, 맥 안에서 받아쓴 글을 실시간으로 보여 준다.
// 소리는 16kHz 조각으로 본체에 넘기고, 본체가 맥 안 받아쓰기 프로그램에 흘려 넣는다. 소리는 남기지 않는다(말한 사람을 나눌 때만 회의록을 만들 때까지, 늦어도 하루 임시로 둔다).
// 글은 모두 textContent 로 넣는다.
import { openImage } from './attach.js';
import { el, formatWhen, renderRich } from './dom.js';
import { clock, dayLabel, renderLinks, type LinkContext } from './meetingLinks.js';
import { openModal } from './orgCommon.js';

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

const SHOT_SIDE = 2000; // 긴 쪽 픽셀. 작은 글씨가 읽히면서 보내는 양이 너무 커지지 않는 크기
const SHOT_PNG_MAX = 1_600_000; // PNG 가 이보다 크면(사진 같은 화면) JPEG 로 줄인다(base64 글자 수)

/** 붙여 넣은 그림을 알맞은 크기의 png·jpg 로 바꾼다 */
async function shrink(file: Blob): Promise<{ mime: string; data: string }> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, SHOT_SIDE / Math.max(bmp.width, bmp.height));
  const c = el('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d');
  if (!g) throw new Error('canvas');
  g.fillStyle = '#fff'; // 투명한 곳이 JPEG 에서 검게 되지 않게
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  let url = c.toDataURL('image/png');
  if (url.length > SHOT_PNG_MAX) url = c.toDataURL('image/jpeg', 0.88);
  return { mime: url.slice(5, url.indexOf(';')), data: url.slice(url.indexOf(',') + 1) };
}

const imagesIn = (d: DataTransfer | null): File[] => Array.from(d?.files ?? []).filter((f) => f.type.startsWith('image/'));

const MIC_KEY = 'rano-meet-mic'; // 고른 마이크(이 맥에만)
const QUIET_LEVEL = 0.004;
const TEMPLATES: [MeetingTemplate, string][] = [['basic', '기본 모양'], ['regular', '정기 회의'], ['vendor', '업체 상담'], ['idea', '아이디어 회의']];
const PARTICLE = /(?:에서|에게|으로|까지|부터|이랑|하고|은|는|이|가|을|를|의|와|과|도|만|에|로|랑)$/;

/** 고치기 전과 뒤에서 바뀐 낱말을 찾는다(다른 곳도 바꿀지 물을 때 쓴다). 낱말 수가 같으면 낱말마다 따로 본다 */
export function changedWords(before: string, after: string): { from: string; to: string }[] {
  const a = before.split(' ');
  const b = after.split(' ');
  const one = changedWord(before, after);
  if (a.length !== b.length || one?.from.includes(' ') === false) return one ? [one] : [];
  return a.flatMap((x, i) => (x === b[i] ? [] : (changedWord(x, b[i]) ?? [])));
}

function changedWord(before: string, after: string): { from: string; to: string } | null {
  const a = before.split(' ');
  const b = after.split(' ');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  let from = a.slice(i, a.length - j).join(' ').replace(/[.,?!]+$/, '');
  let to = b.slice(i, b.length - j).join(' ').replace(/[.,?!]+$/, '');
  const tail = PARTICLE.exec(from)?.[0];
  if (tail && to.endsWith(tail) && from.length - tail.length >= 2 && to.length > tail.length) {
    from = from.slice(0, -tail.length);
    to = to.slice(0, -tail.length);
  }
  return from.length >= 2 && to && from !== to && from.length <= 40 && to.length <= 40 ? { from, to } : null;
}

/** 마이크(와 컴퓨터) 소리를 16kHz·16비트 조각으로 바꿔 넘긴다 */
class MicRecorder {
  paused = false;
  sent = 0; // 넘긴 소리 수. 회의 시각은 이것으로 센다(맥이 잠들거나 멈춰도 받아쓴 글과 어긋나지 않게)
  lastChunk = Date.now();
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;

  constructor(private readonly onChunk: (pcm: Uint8Array) => void, private readonly onLevel: (v: number) => void, private readonly system: MediaStream | null = null) {}

  private async mic(): Promise<MediaStream> {
    const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const deviceId = localStorage.getItem(MIC_KEY);
    if (deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } });
      } catch {
        // 고른 마이크가 빠졌으면 맥 기본 마이크로
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio });
  }

  /** 마이크가 빠지거나 맥이 깨어난 뒤 소리가 안 오면 다시 잡는다 */
  async again(): Promise<void> {
    this.release();
    await this.start();
  }

  private release(): void {
    if (this.node) this.node.onaudioprocess = null;
    this.node?.disconnect();
    this.node = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  async start(): Promise<void> {
    this.stream = await this.mic();
    this.lastChunk = Date.now();
    for (const t of this.stream.getTracks()) t.addEventListener('ended', () => (this.lastChunk = 0)); // 빠짐 → 다음 확인 때 바로 다시 잡는다
    this.ctx = new AudioContext({ sampleRate: RATE });
    const src = this.ctx.createGain(); // 두 소리를 하나로 모은다
    this.ctx.createMediaStreamSource(this.stream).connect(src);
    if (this.system?.getAudioTracks().some((t) => t.readyState === 'live')) this.ctx.createMediaStreamSource(this.system).connect(src);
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
      this.lastChunk = Date.now();
      this.onLevel(len ? Math.sqrt(sum / len) : 0);
      if (this.paused || !len) return;
      this.sent += len;
      this.onChunk(new Uint8Array(out.buffer));
    };
    src.connect(this.node);
    this.node.connect(this.ctx.destination);
  }

  async stop(): Promise<void> {
    this.release();
    for (const t of this.system?.getTracks() ?? []) t.stop();
  }
}

export class MeetingsView {
  private list: MeetingSummary[] = [];
  private current: Meeting | null = null;
  private rec: MicRecorder | null = null;
  private recId: string | null = null;
  private busy = false;
  private tick: number | null = null;
  private runBase = 0; // 이번 녹음 전까지 받아쓴 시각(초)
  private pausedAt = 0;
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
  private carry: MeetingBefore = { prev: null, items: [] };
  private visible = false; // 회의 탭을 보고 있는지
  private band: { kind: 'text' | 'quiet' | 'mic' | 'paused' | 'gap'; text: string } | null = null; // 녹음에 생긴 문제
  private readonly bandBox = el('p', 'meet-band');
  private lastLoud = 0;
  private warned = new Set<string>(); // 이번 녹음에서 이미 맥 알림으로 알린 것
  private fixing = false; // 마이크를 다시 잡는 중
  private importing: { id: string; percent: number } | null = null;
  private optsOpen: boolean | null = null; // 회의 설정을 폈는지(null 이면 시작 전에만 편다)
  private moreOpen = false;
  private swap: { from: string; to: string; learn: boolean } | null = null;
  private readonly swapBox = el('div', 'meet-swap');
  private readonly suggestBox = el('div', 'meet-suggest');
  private readonly ignored = new Set<string>(); // 이번에 제안을 넘긴 말
  private audioUntil: string | null = null; // 말한 사람을 다시 나눌 수 있는 때까지
  private others: MeetingSummary[] = []; // 이어지는 회의로 고를 수 있는 앞 회의
  private mics: MediaDeviceInfo[] = [];
  private readonly ask = el('input', 'meet-ask');
  private readonly micLevel = el('span', 'meet-level-bar');
  private testing: MicRecorder | null = null;
  private readonly floatTimer = el('span', 'meet-timer');
  private toolReady = false;
  private toolPercent: number | null = null; // 말한 사람 나누기 도구를 받는 중이면 몇 %
  private readonly splitting = new Set<string>();
  private found: Map<string, string> | null = null; // 찾는 중이면 회의 id → 찾은 글
  private foundLine = new Map<string, number>();
  private searchTimer: number | null = null;
  private readonly search = el('input', 'meet-search');
  private readonly carryBox = el('section', 'meet-carry');
  /** 업무 방 열기 · 해야할 일 보기 */
  onOpenRoom: (workId: string) => void = () => {};
  onOpenTodos: () => void = () => {};
  /** 회의 탭으로 가기 */
  onShow: () => void = () => {};

  private readonly listBox = el('div', 'meet-items');
  private readonly main = el('section', 'meet-main');
  private readonly notesBox = el('aside', 'meet-notes');
  private readonly notes = el('textarea', 'meet-notes-input');
  private readonly notesState = el('span', 'meet-muted');
  private readonly lines = el('div', 'meet-lines');
  private rows: HTMLElement[] = []; // 받아쓴 문장 줄(segments 와 같은 순서). lines 안에는 그 사이에 본 자료 그림도 있다
  private readonly shotUrls = new Map<string, string>();
  private readonly shotInput = el('input');
  private readonly partial = el('div', 'meet-partial');
  private readonly statusText = el('span', 'meet-status');
  private readonly timer = el('span', 'meet-timer');
  private readonly level = el('span', 'meet-level-bar');
  private readonly message = el('p', 'meet-message');

  constructor(private readonly root: HTMLElement, private readonly tabDot: HTMLElement, private readonly float: HTMLElement) {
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
    const words = el('button', 'btn btn-plain btn-small meet-words', '이름·용어 목록');
    words.type = 'button';
    words.title = '자주 쓰는 이름과 전문 용어를 적어 두면, 잘못 받아쓴 말을 찾아 줘요';
    words.addEventListener('click', () => void this.editWords());
    side.append(add, this.search, this.listBox, words);
    this.ask.placeholder = '다시 만들 때 부탁할 말 (예: 더 짧게, 결정 위주로)';
    this.ask.maxLength = 300;
    this.ask.setAttribute('aria-label', '회의록을 다시 만들 때 부탁할 말');
    this.bandBox.setAttribute('role', 'alert');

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

    this.shotInput.type = 'file';
    this.shotInput.accept = 'image/*';
    this.shotInput.multiple = true;
    this.shotInput.hidden = true;
    this.shotInput.addEventListener('change', () => {
      void this.addShots(Array.from(this.shotInput.files ?? []));
      this.shotInput.value = '';
    });
    // 캡처한 그림은 회의 탭 어디서나 ⌘V 로 넣는다
    document.addEventListener('paste', (e) => {
      if (this.root.hidden || !this.current) return;
      const files = imagesIn(e.clipboardData);
      if (!files.length) return;
      // 엑셀·워드에서 복사하면 글과 그림이 함께 온다. 글 칸에 붙일 때는 글로 넣는다
      if (e.target instanceof Element && e.target.closest('input, textarea') && e.clipboardData?.getData('text/plain')) return;
      e.preventDefault();
      void this.addShots(files);
    });
    root.addEventListener('dragover', (e) => {
      if (this.current && Array.from(e.dataTransfer?.items ?? []).some((it) => it.kind === 'file')) e.preventDefault();
    });
    root.addEventListener('drop', (e) => {
      if (!this.current || !e.dataTransfer?.files.length) return;
      e.preventDefault();
      const files = imagesIn(e.dataTransfer);
      const sound = Array.from(e.dataTransfer.files).find((f) => /^(audio|video)\//.test(f.type) || /\.(m4a|mp3|wav|aac|aiff?|caf|flac)$/i.test(f.name));
      if (files.length) void this.addShots(files);
      else if (sound) void this.importFile(sound);
      else this.say('그림이나 녹음 파일만 넣을 수 있어요.');
    });

    root.append(side, this.main, this.notesBox, this.shotInput);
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
  async openMeeting(id: string, line?: number): Promise<void> {
    await this.open(id, line);
  }

  /** 다른 탭을 보는 동안에는 위쪽에 작은 녹음 막대를 보인다 */
  setTabVisible(on: boolean): void {
    this.visible = on;
    if (!on) void this.stopTest();
    this.renderFloat();
  }

  private renderFloat(): void {
    this.float.hidden = !this.recId || this.visible;
    this.float.replaceChildren();
    if (this.float.hidden) return;
    const button = (text: string, title: string, fn: () => void, cls = 'btn btn-small') => {
      const b = el('button', cls, text);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    const paused = !!this.rec?.paused;
    this.float.append(
      el('span', `meet-rec-dot${paused ? ' meet-rec-paused' : ''}`),
      this.floatTimer,
      ...(this.band ? [el('span', 'meet-float-band', this.band.text)] : []),
      button('★ 중요', '방금 한 말을 중요하다고 표시해요 (⌃⌥⌘M)', () => this.markNow()),
      button('캡처 넣기', '복사해 둔 캡처를 지금 시각에 넣어요 (⌃⌥⌘V)', () => void this.addClipboard()),
      button(paused ? '다시 듣기' : '잠시 멈춤', '⌃⌥⌘P', () => this.togglePause()),
      button('회의로', '회의 탭으로 가요', () => this.onShow()),
    );
  }

  private setBand(band: typeof this.band): void {
    this.band = band;
    this.bandBox.textContent = band?.text ?? '';
    this.bandBox.hidden = !band;
    this.renderFloat();
  }

  /** 할 일·업무·미션의 지금 상태와 지난 회의에서 남은 일 */
  private async refreshContext(): Promise<void> {
    const id = this.current?.id;
    const [missions, works, todos, carry, all, kept, hints] = await Promise.all([
      rano.missionList().catch(() => []),
      rano.worksList().catch(() => []),
      rano.todosList().catch(() => []),
      id ? rano.meetingCarry(id).catch(() => ({ prev: null, items: [] })) : Promise.resolve({ prev: null, items: [] }),
      rano.meetingsList().catch(() => []),
      id ? rano.meetingAudioKept(id).catch(() => null) : Promise.resolve(null),
      id && this.recId !== id ? rano.meetingSuggest(id).catch(() => []) : Promise.resolve([]),
    ]);
    this.context = { missions: missions.map((m) => ({ id: m.missionId, name: m.name })), works: works.filter((w) => !w.archived), todos };
    if (this.current?.id !== id) return;
    this.carry = carry;
    this.others = all.filter((x) => x.id !== id && x.createdAt < (this.current?.createdAt ?? '')).slice(0, 60);
    this.renderCarry();
    this.renderSuggest(hints);
    const old = this.main.querySelector('.meet-speakers');
    if (this.current && this.audioUntil !== kept) {
      this.audioUntil = kept;
      old?.replaceWith(this.speakerRow(this.current, this.recId === id));
    }
    const pick = this.main.querySelector('.meet-prev');
    if (this.current && pick) pick.replaceWith(this.prevPick(this.current));
    if (this.view === 'links') this.renderMinutes();
  }

  private renderCarry(): void {
    this.carryBox.replaceChildren();
    const { prev, items } = this.carry;
    this.carryBox.hidden = !prev && !items.length;
    if (this.carryBox.hidden) return;
    const link = (text: string, title: string, fn: () => void) => {
      const b = el('button', 'todo-link', text);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    if (prev) {
      const head = el('div', 'meet-carry-head');
      head.append(el('span', 'meet-muted', `지난 회의 「${prev.title}」 ${formatWhen(prev.at)}`), link('열기', '지난 회의를 열어요', () => void this.open(prev.id)));
      this.carryBox.appendChild(head);
      if (prev.decisions.length) {
        const box = el('details');
        box.appendChild(el('summary', undefined, `지난번에 정한 것 ${prev.decisions.length}건`));
        const ul = el('ul', 'meet-carry-list');
        for (const d of prev.decisions) ul.appendChild(el('li', undefined, d));
        box.appendChild(ul);
        this.carryBox.appendChild(box);
      }
    }
    if (!items.length) return;
    const LABEL: Record<TodoStatus, string> = { waiting: '대기', active: '진행 중', review: '확인 요청', hold: '기다리는 중', done: '완료' };
    this.carryBox.appendChild(el('h3', 'meet-subhead', `지난 회의에서 남은 일 ${items.length}건`));
    const ul = el('ul', 'meet-carry-list');
    for (const c of items) {
      const li = el('li');
      li.appendChild(link(c.title, '이 일이 나온 회의를 열어요', () => void this.open(c.meetingId)));
      li.appendChild(el('span', 'meet-muted', ` ${c.todoId ? LABEL[c.status] : '아직 업무로 안 옮김'}${c.due ? ` · ${dayLabel(c.due)}까지` : ''} · ${formatWhen(c.at)} `));
      if (c.todoId) li.appendChild(link('끝내기', '이 일을 완료로 표시해요', () => void rano.todosUpdate(c.todoId, { status: 'done' }).then(() => this.refreshContext()).catch(() => this.say('완료로 바꾸지 못했어요.'))));
      ul.appendChild(li);
    }
    this.carryBox.appendChild(ul);
  }

  private async refreshList(): Promise<void> {
    const q = this.search.value.trim();
    const [list, hits] = await Promise.all([rano.meetingsList().catch(() => []), q ? rano.meetingsSearch(q).catch(() => []) : Promise.resolve(null)]);
    if (q !== this.search.value.trim()) return; // 그 사이 찾는 말이 바뀌었다
    this.found = hits ? new Map(hits.map((h) => [h.id, h.snippet])) : null;
    this.foundLine = new Map((hits ?? []).flatMap((h) => (h.line === undefined ? [] : [[h.id, h.line] as const])));
    this.list = this.found ? list.filter((m) => this.found!.has(m.id)) : list;
    this.listBox.replaceChildren();
    if (!this.list.length) this.listBox.appendChild(el('p', 'meet-muted', this.found ? '찾는 말이 든 회의가 없어요.' : '아직 회의가 없어요. [+ 새 회의]로 시작해요.'));
    for (const m of this.list) {
      const b = el('button', 'meet-item');
      b.type = 'button';
      if (m.id === this.current?.id) b.classList.add('meet-item-on');
      b.appendChild(el('span', 'meet-item-title', m.title));
      const state = m.id === this.recId ? '녹음 중' : m.state === 'recording' ? '받아쓰는 중' : m.state === 'ended' ? m.minutes ? '회의록 있음' : `받아쓴 문장 ${m.lines}개` : '시작 전';
      b.appendChild(el('span', 'meet-muted', `${formatWhen(m.createdAt)} · ${state}`));
      const snippet = this.found?.get(m.id);
      if (snippet) b.appendChild(el('span', 'meet-muted meet-snippet', snippet));
      const line = this.found ? this.foundLine.get(m.id) : undefined;
      b.addEventListener('click', () => void this.open(m.id, line));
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
    this.reset();
    this.say('');
    this.search.value = '';
    this.editing = false;
    this.minutesMsg.textContent = '';
    this.renderMain();
    void this.refreshContext();
    await this.refreshList();
  }

  /** 다른 회의로 옮길 때 그 회의에만 딸린 것을 비운다 */
  private reset(): void {
    this.carry = { prev: null, items: [] };
    this.audioUntil = null;
    this.optsOpen = null;
    this.moreOpen = false;
    this.swap = null;
    this.ask.value = '';
    this.suggestBox.replaceChildren();
    void this.stopTest();
  }

  private async open(id: string, line?: number): Promise<void> {
    if (this.recId && this.recId !== id) return this.say('녹음 중에는 다른 회의로 옮길 수 없어요. 지금 회의를 먼저 끝내 주세요.');
    await this.flushNotes();
    if (!(await this.flushMinutes())) return this.say('고친 회의록을 저장하지 못했어요. 잠시 뒤에 다시 해 주세요.');
    if (this.current?.id !== id) {
      this.view = 'minutes';
      this.reset();
      this.say('');
    }
    this.current = await rano.meetingGet(id);
    if (!this.current) this.say('지운 회의예요. 받아쓴 글과 회의록이 남아 있지 않아요.');
    this.editing = false;
    this.minutesMsg.textContent = '';
    this.renderMain();
    if (line !== undefined) this.flash(this.rows[line]);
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
      empty.appendChild(el('p', 'meet-muted', '받아쓰기는 이 맥 안에서 해요. 소리는 밖으로 나가지 않아요. 회의록 초안을 만들 때만 받아쓴 글과 본 자료 그림이 Claude 로 보내져요.'));
      this.message.hidden = !this.message.textContent;
      empty.appendChild(this.message);
      this.main.appendChild(empty);
      return;
    }
    const recording = this.recId === m.id;
    const importing = this.importing?.id === m.id;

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
    if (m.fromFile) {
      const at = el('input', 'meet-attendees meet-date');
      at.type = 'datetime-local';
      const d = new Date(m.startedAt ?? m.createdAt);
      at.value = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      at.title = `녹음 파일 「${m.fromFile}」의 날짜예요. 회의한 때와 다르면 고쳐 주세요`;
      at.setAttribute('aria-label', '회의한 때');
      at.addEventListener('change', () => {
        const t = new Date(at.value);
        if (!Number.isNaN(t.getTime())) void rano.meetingUpdate(m.id, { startedAt: t.toISOString() }).then((x) => {
          if (x && this.current?.id === x.id) this.current.startedAt = x.startedAt;
        });
      });
      head.appendChild(at);
    }

    const consent = el('label', 'meet-consent');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = m.consent;
    box.disabled = recording || importing;
    box.addEventListener('change', async () => {
      this.current = (await rano.meetingUpdate(m.id, { consent: box.checked })) ?? this.current;
      this.renderMain();
    });
    consent.append(box, document.createTextNode(m.system ? ' 참석자와 온라인 상대에게 녹음한다고 알렸어요' : ' 참석자에게 녹음한다고 알렸어요'));

    const bar = el('div', 'meet-bar');
    const pic = el('button', 'btn', '그림 넣기');
    pic.type = 'button';
    pic.title = '그림 파일을 골라 넣어요. 캡처한 그림은 ⌘V 로 바로 넣을 수 있어요';
    pic.addEventListener('click', () => this.shotInput.click());
    if (recording) {
      const pause = el('button', 'btn', this.rec?.paused ? '다시 듣기' : '잠시 멈춤');
      pause.type = 'button';
      pause.addEventListener('click', () => this.togglePause());
      const end = el('button', 'btn btn-reject', '회의 끝내기');
      end.type = 'button';
      end.addEventListener('click', () => void this.stop());
      const mark = el('button', 'btn', '★ 중요');
      mark.type = 'button';
      mark.title = '방금 한 말을 중요하다고 표시해요';
      mark.addEventListener('click', () => this.markNow());
      const lv = el('span', 'meet-level');
      lv.appendChild(this.level);
      bar.append(el('span', `meet-rec-dot${this.rec?.paused ? ' meet-rec-paused' : ''}`), this.timer, lv, mark, pic, pause, end, this.statusText);
    } else if (importing) {
      const quit = el('button', 'btn', '그만두기');
      quit.type = 'button';
      quit.addEventListener('click', () => void rano.meetingStop(m.id));
      this.statusText.textContent = this.importText();
      bar.append(el('span', 'meet-rec-dot'), this.statusText, quit);
    } else {
      const start = el('button', 'btn btn-confirm', m.segments.length ? '이어서 녹음' : '녹음 시작');
      start.type = 'button';
      start.disabled = this.busy || !m.consent || this.splitting.has(m.id) || !!this.importing;
      start.addEventListener('click', () => void this.start());
      const button = (text: string, title: string, fn: () => void, cls = 'btn') => {
        const b = el('button', cls, text);
        b.type = 'button';
        b.title = title;
        b.addEventListener('click', fn);
        return b;
      };
      const file = button('녹음 파일 넣기', '휴대폰 등으로 녹음한 파일을 골라 받아써요. 회의 화면에 끌어다 놓아도 돼요', () => void this.importFile());
      file.disabled = start.disabled;
      bar.append(start, file, pic);
      const more = button('⋯', '낱말 바꾸기, 복사, 회의 지우기', () => {
        this.moreOpen = !this.moreOpen;
        this.renderMain();
      });
      more.setAttribute('aria-label', '더 보기');
      more.setAttribute('aria-expanded', String(this.moreOpen));
      bar.append(more);
      if (this.moreOpen) {
        if (m.segments.length) bar.append(button('낱말 바꾸기', '이 회의에서 같은 말을 모두 바꿔요', () => this.openSwap('', '')));
        if (m.segments.length || m.notes) bar.append(button('받아쓴 글과 메모 복사', '받아쓴 글과 메모를 그대로 복사해요', () => void this.copyAll()));
        bar.append(button('회의 지우기', '받아쓴 글, 메모, 회의록, 그림을 함께 지워요', () => void this.removeMeeting(m), 'btn btn-reject'));
      }
      bar.append(el('span', 'meet-muted', m.consent ? '받아쓰기는 이 맥 안에서 해요. 소리는 밖으로 나가지 않아요.' : '위 칸을 표시하면 녹음을 시작할 수 있어요.'));
    }

    this.message.hidden = !this.message.textContent;

    this.lines.replaceChildren();
    this.rows = [];
    for (const s of m.segments) this.addLine(s);
    this.renderShots();
    this.renderBreaks();
    this.renderSwap();
    this.setBand(this.recId ? this.band : null);
    this.partial.textContent = '';
    const scroll = el('div', 'meet-transcript');
    if (!m.segments.length && !m.shots?.length) scroll.appendChild(el('p', 'meet-muted', recording ? '회의하면서 본 자료를 캡처해 ⌘V 로 넣으면 여기에 시각과 함께 남아요.' : '받아쓴 글이 여기에 보여요. 회의하면서 본 자료는 캡처해 ⌘V 로 넣어요.'));
    scroll.append(this.lines, this.partial);

    this.main.append(head, this.options(m, recording || importing), consent, this.speakerRow(m, recording || importing), bar, this.bandBox, this.message, this.suggestBox, this.swapBox, scroll);
    this.refreshStars();
    if (document.activeElement !== this.notes) this.notes.value = m.notes;
    this.notesState.textContent = '';
  }

  private addLine(s: MeetingSegment): void {
    const row = el('div', 'meet-line');
    const star = el('button', 'meet-star', '☆');
    star.type = 'button';
    star.addEventListener('click', () => this.toggleStar(this.rows.indexOf(row)));
    row.append(star, el('span', 'meet-at', clock(s.start)));
    if (s.speaker) {
      const who = el('span', `meet-who meet-who-${(s.speaker - 1) % 6}`, this.speakerName(s.speaker));
      who.dataset.speaker = String(s.speaker);
      row.appendChild(who);
    }
    const text = el('span', 'meet-text', s.text);
    text.addEventListener('dblclick', () => this.editLine(row));
    const fix = el('button', 'meet-fix', '고치기');
    fix.type = 'button';
    fix.title = '받아쓴 글과 말한 사람을 고쳐요';
    fix.addEventListener('click', () => this.editLine(row));
    row.append(text, fix);
    this.rows.push(row);
    // 말하는 중에 넣은 그림은 그 말이 확정된 뒤 그 줄 아래에 온다
    const after = Array.from(this.lines.querySelectorAll<HTMLElement>('.meet-shot')).find((x) => Number(x.dataset.at) >= s.start);
    this.lines.insertBefore(row, after ?? null);
  }

  /** 받아쓴 한 줄 고치기: 글과 말한 사람 */
  private editLine(row: HTMLElement): void {
    const m = this.current;
    const i = this.rows.indexOf(row);
    const s = m?.segments[i];
    if (!m || !s || row.classList.contains('meet-line-edit')) return;
    if (this.recId === m.id || this.importing?.id === m.id) return this.say('받아쓰는 동안에는 고칠 수 없어요. 끝낸 뒤에 고쳐 주세요.');
    if (this.splitting.has(m.id) || this.making.has(m.id)) return this.say('지금 하는 일이 끝난 뒤에 고쳐 주세요.');
    const form = el('div', 'meet-line meet-line-edit');
    const input = el('textarea', 'meet-line-input');
    input.value = s.text;
    input.rows = Math.min(6, Math.ceil(s.text.length / 45) + 1);
    input.maxLength = 4000;
    input.setAttribute('aria-label', '받아쓴 글 고치기');
    const who = el('select', 'meet-link-select');
    who.setAttribute('aria-label', '말한 사람');
    const add = (value: string, text: string) => {
      const o = el('option', undefined, text);
      o.value = value;
      who.appendChild(o);
    };
    add('', '말한 사람 없음');
    const numbers = [...new Set(m.segments.map((x) => x.speaker).filter((n): n is number => !!n))].sort((a, b) => a - b);
    for (const n of numbers) add(String(n), this.speakerName(n));
    const named = new Set(numbers.map((n) => this.speakerName(n)));
    for (const n of new Set(m.attendees.split(/[,、\n]/).map((x) => x.trim()).filter((x) => x && !named.has(x)))) add(`+${n}`, n);
    add('+', '새 사람');
    who.value = s.speaker ? String(s.speaker) : '';
    const close = () => form.replaceWith(row);
    const save = async () => {
      const text = input.value.replace(/\s+/g, ' ').trim();
      const speaker = who.value === (s.speaker ? String(s.speaker) : '') ? undefined : who.value === '' ? null : who.value.startsWith('+') ? who.value.slice(1) : Number(who.value);
      if ((!text || text === s.text) && speaker === undefined) return close();
      const x = await rano.meetingEditLine(m.id, i, s.text, { ...(text ? { text } : {}), ...(speaker !== undefined ? { speaker } : {}) }).catch(() => null);
      if (!x) return this.say('고친 글을 저장하지 못했어요. 잠시 뒤에 다시 해 주세요.');
      if (this.current?.id !== x.id) return;
      const words = text && text !== s.text ? changedWords(s.text, text) : [];
      const top = this.lines.parentElement?.scrollTop ?? 0;
      this.current = x;
      const word = words.find((w) => this.countOf(w.from));
      this.swap = word ? { ...word, learn: true } : null;
      this.renderMain();
      if (this.lines.parentElement) this.lines.parentElement.scrollTop = top;
      void this.refreshContext();
    };
    const button = (text: string, cls: string, fn: () => void) => {
      const b = el('button', cls, text);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    };
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void save();
      } else if (e.key === 'Escape') close();
    });
    form.append(el('span', 'meet-at', clock(s.start)), input, who, button('저장', 'btn btn-small btn-confirm', () => void save()), button('취소', 'btn btn-small', close));
    row.replaceWith(form);
    input.focus();
  }

  /** 이 회의의 받아쓴 글과 회의록에 그 말이 몇 번 나오는지 */
  private countOf(word: string): number {
    const m = this.current;
    if (!m || !word) return 0;
    return [...m.segments.map((s) => s.text), m.minutes?.text ?? ''].reduce((a, t) => a + t.split(word).length - 1, 0);
  }

  private openSwap(from: string, to: string): void {
    this.swap = { from, to, learn: true };
    this.renderSwap();
    this.swapBox.querySelector('input')?.focus();
  }

  /** 같은 말 모두 바꾸기 */
  private renderSwap(): void {
    this.swapBox.replaceChildren();
    this.swapBox.hidden = !this.swap;
    const s = this.swap;
    if (!s) return;
    const go = el('button', 'btn btn-small btn-confirm');
    go.type = 'button';
    const count = () => {
      const n = this.countOf(s.from.trim());
      go.textContent = `${n}곳 모두 바꾸기`;
      go.disabled = !n || !s.to.trim() || s.from.trim() === s.to.trim();
    };
    const field = (key: 'from' | 'to', label: string) => {
      const x = el('input', 'meet-swap-input');
      x.value = s[key];
      x.maxLength = 100;
      x.placeholder = label;
      x.setAttribute('aria-label', label);
      x.addEventListener('input', () => {
        s[key] = x.value;
        count();
      });
      return x;
    };
    const learn = el('label', 'meet-consent');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = s.learn;
    box.addEventListener('change', () => (s.learn = box.checked));
    learn.append(box, document.createTextNode(' 용어 목록에도 넣기'));
    go.addEventListener('click', () => void this.replaceAll(s.from, s.to, s.learn));
    const no = el('button', 'btn btn-small', '닫기');
    no.type = 'button';
    no.addEventListener('click', () => {
      this.swap = null;
      this.renderSwap();
    });
    count();
    this.swapBox.append(el('span', 'meet-muted', '받아쓴 글과 회의록에서'), field('from', '바꿀 말'), el('span', undefined, '→'), field('to', '바른 말'), go, learn, no);
  }

  private async replaceAll(from: string, to: string, learn: boolean): Promise<void> {
    const id = this.current?.id;
    if (!id) return;
    if (!(await this.flushMinutes())) return this.say('고친 회의록을 저장하지 못했어요. 잠시 뒤에 다시 해 주세요.');
    const r = await rano.meetingReplace(id, from, to, learn).catch(() => null);
    if (!r?.meeting) return this.say('바꾸지 못했어요. 잠시 뒤에 다시 해 주세요.');
    if (this.current?.id !== id) return;
    this.current = r.meeting;
    this.swap = null;
    this.say(r.count ? `「${from.trim()}」 ${r.count}곳을 「${to.trim()}」로 바꿨어요.` : '바꿀 말을 찾지 못했어요.');
    this.renderMain();
    void this.refreshContext();
  }

  /** 용어와 소리가 비슷한 말을 바꿀지 묻는다. 누른 것만 바꾼다 */
  private renderSuggest(list: { from: string; to: string; count: number }[]): void {
    this.suggestBox.replaceChildren();
    const rows = list.filter((x) => !this.ignored.has(`${x.from}>${x.to}`)).slice(0, 5);
    this.suggestBox.hidden = !rows.length;
    if (!rows.length) return;
    this.suggestBox.appendChild(el('span', 'meet-muted', '잘못 들은 말 같아요. 바꿀까요?'));
    for (const x of rows) {
      const chip = el('span', 'meet-chip');
      const yes = el('button', 'meet-chip-go', `${x.from} → ${x.to} (${x.count}곳)`);
      yes.type = 'button';
      yes.addEventListener('click', () => void this.replaceAll(x.from, x.to, true));
      const no = el('button', 'meet-chip-no', '×');
      no.type = 'button';
      no.setAttribute('aria-label', `${x.from} 그대로 두기`);
      no.addEventListener('click', () => {
        this.ignored.add(`${x.from}>${x.to}`);
        this.renderSuggest(list);
      });
      chip.append(yes, no);
      this.suggestBox.appendChild(chip);
    }
  }

  private async editWords(): Promise<void> {
    const words = await rano.meetingWords().catch(() => []);
    const area = el('textarea', 'meet-notes-input meet-words-input');
    area.value = words.map((w) => (w.hears.length ? `${w.word} = ${w.hears.join(', ')}` : w.word)).join('\n');
    area.placeholder = '한빛설비\n인버터 압축기 = 인터터 압수의\n박서준';
    area.setAttribute('aria-label', '이름·용어 목록');
    const ok = await openModal({
      title: '이름·용어 목록',
      okText: '저장',
      build: (body) => {
        body.append(
          el('p', undefined, '자주 쓰는 이름과 전문 용어를 한 줄에 하나씩 적어 주세요. 잘못 듣는 꼴을 알면 = 뒤에 적어요.'),
          area,
          el('p', 'meet-muted', '비슷하게 잘못 들은 말을 받아쓴 글에서 찾아 바꿀지 물어봐요. 회의록 초안을 만들 때는 이 목록도 Claude 로 보내 이름을 바로잡아요.'),
        );
      },
    });
    if (!ok) return;
    const next = area.value.split('\n').map((line) => {
      const [word, hears = ''] = line.split('=');
      return { word: word.trim(), hears: hears.split(',').map((x) => x.trim()).filter(Boolean) };
    }).filter((w) => w.word);
    const saved = await rano.meetingSaveWords(next).catch(() => null);
    this.say(saved ? `이름·용어 ${saved.length}개를 저장했어요.` : '저장하지 못했어요. 잠시 뒤에 다시 해 주세요.');
    void this.refreshContext();
  }

  private async removeMeeting(m: Meeting): Promise<void> {
    const moved = (m.items ?? []).filter((x) => x.done).length;
    const ok = await openModal({
      title: `「${m.title}」 회의를 지울까요?`,
      okText: '지우기',
      danger: true,
      build: (body) => {
        body.appendChild(el('p', undefined, `받아쓴 글 ${m.segments.length}줄, 메모, 회의록${m.shots?.length ? `, 그림 ${m.shots.length}장` : ''}이 모두 지워져요. 되돌릴 수 없어요.`));
        if (moved) body.appendChild(el('p', undefined, `이미 업무로 옮긴 ${moved}건은 그대로 남아요.`));
      },
    });
    if (!ok) return;
    for (const t of [this.noteTimer, this.minutesTimer]) if (t) window.clearTimeout(t);
    this.noteTimer = this.minutesTimer = null;
    const r = await rano.meetingRemove(m.id).catch(() => ({ ok: false, message: '회의를 지우지 못했어요. 잠시 뒤에 다시 해 주세요.' }));
    if (!r.ok) return this.say(r.message ?? '회의를 지우지 못했어요.');
    if (this.current?.id === m.id) {
      this.current = null;
      this.reset();
      this.say('회의를 지웠어요.');
      this.renderMain();
    }
    await this.refreshList();
  }

  /** 받아쓰기가 끊긴 곳을 그 자리에 보인다 */
  private renderBreaks(): void {
    const m = this.current;
    for (const x of Array.from(this.lines.querySelectorAll('.meet-break'))) x.remove();
    if (!m) return;
    const hour = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    const WHY = { app: '앱이 꺼져', sleep: '맥이 잠들어', transcriber: '받아쓰기 프로그램이 멈춰' };
    const list = m.breaks?.length ? m.breaks : m.interrupted ? [{ at: Infinity, from: m.endedAt ?? m.createdAt, why: 'app' as const }] : [];
    for (const b of list as MeetingBreak[]) {
      const next = m.segments.findIndex((s) => s.start >= b.at - 0.05);
      const when = b.to && hour(b.to) !== hour(b.from) ? `${hour(b.from)}~${hour(b.to)}` : hour(b.from);
      this.lines.insertBefore(el('div', 'meet-break', `${when} · ${WHY[b.why]} 이 사이의 말은 받아쓰지 못했어요`), next < 0 ? null : (this.rows[next] ?? null));
    }
  }

  // ---- 회의 설정 ----
  private options(m: Meeting, locked: boolean): HTMLElement {
    const box = el('details', 'meet-opts');
    box.open = this.optsOpen ?? (m.state === 'ready' && !locked);
    if (box.open && !this.mics.length) queueMicrotask(() => void this.loadMics());
    const on = [m.system ? '컴퓨터 소리' : '', m.split ? '말한 사람 나누기' : '', m.readable ? '라노가 읽어도 됨' : ''].filter(Boolean);
    const head = el('summary', undefined, `회의 설정${on.length ? ` · ${on.join(' · ')}` : ''}`);
    head.addEventListener('click', () => {
      this.optsOpen = !box.open; // 누르기 전 상태의 반대
      if (!box.open) void this.loadMics();
    });
    box.appendChild(head);
    const row = (...kids: (Node | string)[]) => {
      const r = el('div', 'meet-opt');
      r.append(...kids);
      box.appendChild(r);
      return r;
    };
    const check = (text: string, value: boolean, disabled: boolean, patch: (v: boolean) => MeetingPatch) => {
      const l = el('label', 'meet-consent');
      const x = el('input');
      x.type = 'checkbox';
      x.checked = value;
      x.disabled = disabled;
      x.addEventListener('change', async () => {
        const next = await rano.meetingUpdate(m.id, patch(x.checked)).catch(() => null);
        if (next && this.current?.id === next.id) this.current = next;
        this.optsOpen = true;
        this.renderMain();
      });
      l.append(x, document.createTextNode(` ${text}`));
      return l;
    };
    const hint = (t: string) => el('span', 'meet-muted', t);

    const mic = el('select', 'meet-link-select meet-mic');
    mic.setAttribute('aria-label', '마이크');
    this.fillMics(mic);
    mic.disabled = locked;
    mic.addEventListener('change', () => {
      localStorage.setItem(MIC_KEY, mic.value);
      if (this.testing) void this.stopTest().then(() => this.testMic());
    });
    const test = el('button', 'btn btn-small', this.testing ? '그만 듣기' : '소리 확인');
    test.type = 'button';
    test.title = '말해 보면서 막대가 움직이는지 봐요. 받아쓰거나 저장하지 않아요';
    test.disabled = locked;
    test.addEventListener('click', () => void (this.testing ? this.stopTest() : this.testMic()));
    const lv = el('span', 'meet-level');
    lv.appendChild(this.micLevel);
    row('마이크', mic, test, lv);

    row(check('컴퓨터 소리도 받기 (온라인 회의)', !!m.system, locked, (system) => ({ system })), hint('화상 회의 상대의 말도 받아써요. 이어폰을 쓰면 같은 말이 두 번 들리지 않아요. 처음에는 맥이 허락을 물어요.'));

    if (this.toolPercent !== null) row(hint(`말한 사람 나누기를 준비하고 있어요… ${this.toolPercent}%`)).classList.add('meet-tool');
    else if (!this.toolReady) {
      const get = el('button', 'btn btn-small', '말한 사람 나누기 준비하기');
      get.type = 'button';
      get.disabled = locked;
      get.addEventListener('click', () => void this.prepareTool());
      row(get, hint('처음 한 번 공개 도구 약 65MB를 내려받아요. 목소리는 이 맥 안에서만 구분해요.'));
    } else row(check('말한 사람 나누기', !!m.split, locked, (split) => ({ split })), ...(m.split ? [this.countPick(m)] : []), hint('다시 나눌 수 있게 소리를 회의록을 만들 때까지 이 맥에 두고, 늦어도 하루 뒤에는 지워요.'));

    row(check('라노가 읽어도 됨', !!m.readable, false, (readable) => ({ readable })), hint('켜면 라노에게 이 회의를 물어볼 수 있어요. 물을 때 회의록과 받아쓴 글이 Claude 로 보내져요.'));
    row('이어지는 회의', this.prevPick(m), hint('지난번에 정한 것과 남은 일을 옆에 보여 주고 회의록에도 써요.'));
    return box;
  }

  private countPick(m: Meeting): HTMLSelectElement {
    const count = el('select', 'meet-link-select');
    count.setAttribute('aria-label', '말한 사람 수');
    for (const n of [0, 2, 3, 4, 5, 6, 7, 8]) {
      const o = el('option', undefined, n ? `${n}명` : '몇 명인지 자동');
      o.value = String(n);
      count.appendChild(o);
    }
    count.value = String(m.speakerCount ?? 0);
    count.addEventListener('change', () => void rano.meetingUpdate(m.id, { speakerCount: Number(count.value) }).then((x) => {
      if (!x || this.current?.id !== x.id) return;
      this.current.speakerCount = x.speakerCount;
      for (const s of Array.from(this.main.querySelectorAll<HTMLSelectElement>('select[aria-label="말한 사람 수"]'))) s.value = count.value;
    }));
    return count;
  }

  private prevPick(m: Meeting): HTMLElement {
    const s = el('select', 'meet-link-select meet-prev');
    s.setAttribute('aria-label', '이어지는 앞 회의');
    const add = (value: string, text: string) => {
      const o = el('option', undefined, text);
      o.value = value;
      s.appendChild(o);
    };
    add('', !m.prevId && this.carry.prev ? `자동: ${this.carry.prev.title}` : '자동 (제목이 같은 회의)');
    add('none', '잇지 않음');
    for (const x of this.others) add(x.id, `${x.title} · ${formatWhen(x.createdAt)}`);
    s.value = m.prevId ?? '';
    if (s.selectedIndex < 0) s.value = '';
    s.addEventListener('change', () => void rano.meetingUpdate(m.id, { prevId: s.value }).then((x) => {
      if (x && this.current?.id === x.id) this.current.prevId = x.prevId;
      void this.refreshContext();
    }));
    return s;
  }

  private fillMics(mic: HTMLSelectElement): void {
    mic.replaceChildren();
    const picked = localStorage.getItem(MIC_KEY) ?? '';
    const add = (value: string, text: string) => {
      const o = el('option', undefined, text);
      o.value = value;
      mic.appendChild(o);
    };
    const main = this.mics.find((x) => x.deviceId === 'default')?.label.replace(/^Default - /, '');
    add('', main ? `맥 기본 (${main})` : '맥 기본 마이크');
    for (const x of this.mics) if (x.deviceId && x.deviceId !== 'default' && x.label) add(x.deviceId, x.label);
    mic.value = picked;
    if (mic.selectedIndex < 0) mic.value = '';
  }

  private async loadMics(): Promise<void> {
    this.mics = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((x) => x.kind === 'audioinput');
    const mic = this.main.querySelector<HTMLSelectElement>('.meet-mic');
    if (mic) this.fillMics(mic);
  }

  /** 녹음 전에 마이크 소리만 확인한다. 받아쓰지도 저장하지도 않는다 */
  private async testMic(): Promise<void> {
    if (this.testing || this.recId) return;
    if (!(await rano.meetingMic().catch(() => false))) return this.say('마이크를 쓸 수 없어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 마이크」에서 라노 OS 를 켜 주세요.');
    const t = new MicRecorder(() => undefined, (v) => (this.micLevel.style.width = `${Math.min(100, Math.round(v * 400))}%`));
    this.testing = t;
    try {
      await t.start();
    } catch {
      this.testing = null;
      return this.say('마이크를 쓸 수 없어요. 연결을 확인해 주세요.');
    }
    await this.loadMics();
    this.optsOpen = true;
    this.renderMain();
    window.setTimeout(() => {
      if (this.testing === t) void this.stopTest();
    }, 15_000);
  }

  private async stopTest(): Promise<void> {
    const t = this.testing;
    if (!t) return;
    this.testing = null;
    await t.stop();
    this.micLevel.style.width = '0';
    const b = Array.from(this.main.querySelectorAll('button')).find((x) => x.textContent === '그만 듣기');
    if (b) b.textContent = '소리 확인';
  }

  // ---- 녹음 파일 받아쓰기 ----
  private importText(): string {
    return `녹음 파일을 받아쓰고 있어요… ${this.importing?.percent ?? 0}% 다른 화면을 봐도 돼요.`;
  }

  private async importFile(file?: File): Promise<void> {
    const m = this.current;
    if (!m) return;
    if (this.recId || this.importing) return this.say('지금 받아쓰는 것이 끝난 뒤에 넣어 주세요.');
    if (!m.consent) return this.say('녹음을 참석자에게 알렸다는 칸을 먼저 표시해 주세요.');
    await this.flushNotes();
    this.say('');
    const r = await rano.meetingImport(m.id, file).catch(() => ({ ok: false, message: '녹음 파일을 받아쓰지 못했어요.', meeting: null }));
    this.importing = null;
    if (this.current?.id === m.id) {
      if (r.meeting) this.current = r.meeting;
      this.say(r.message ?? '');
      this.renderMain();
      void this.refreshContext();
    }
    await this.refreshList();
  }

  // ---- 본 자료 그림 ----
  /** 복사해 둔 캡처를 지금 시각에 넣는다(다른 탭·다른 앱을 보는 동안) */
  private async addClipboard(): Promise<void> {
    if (!this.recId) return;
    const data = await rano.meetingClipboard().catch(() => null);
    if (!data) return this.tell('복사해 둔 캡처가 없어요. ⌃⇧⌘4 로 먼저 캡처해 주세요.');
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    await this.addShots([new File([bytes], 'capture.png', { type: 'image/png' })]);
  }

  /** 녹음 막대 옆에 잠깐 보이는 한 줄 */
  private tell(text: string): void {
    this.statusText.textContent = text;
    if (this.float.hidden) return;
    this.float.querySelector('.meet-float-say')?.remove();
    const s = el('span', 'meet-float-say', text);
    this.floatTimer.after(s);
    window.setTimeout(() => s.remove(), 4000);
  }

  private markNow(): void {
    if (!this.recId || this.current?.id !== this.recId) return;
    this.setMarks([...(this.current.marks ?? []), this.seconds()]);
    this.tell(`${clock(this.seconds())} 를 중요하다고 표시했어요.`);
  }

  private async addShots(files: File[]): Promise<void> {
    const id = this.current?.id;
    if (!id) return;
    const recording = this.recId === id;
    const at = recording ? this.seconds() : 0; // 줄이는 동안 시간이 가기 전에 본 시각을 잡아 둔다
    let problem = '';
    let added = 0;
    for (const f of files) {
      const pic = await shrink(f).catch(() => null);
      const r = pic ? await rano.meetingShotAdd(id, { ...pic, at }).catch(() => ({ ok: false, message: '그림을 저장하지 못했어요.', shots: undefined })) : { ok: false, message: '이 그림은 읽지 못했어요. 화면을 캡처해서 넣어 주세요.', shots: undefined };
      if (!r.ok) problem = r.message ?? '그림을 넣지 못했어요.';
      else {
        added++;
        this.applyShots(id, r.shots ?? []);
      }
    }
    if (this.current?.id !== id) return;
    this.say(problem);
    if (!added) return;
    if (recording) {
      this.tell(`${clock(at)} 에 본 자료로 넣었어요.`);
      this.scrollDown();
    } else this.lines.querySelector('.meet-shot:last-of-type')?.scrollIntoView({ block: 'nearest' });
  }

  private applyShots(id: string, shots: MeetingShot[]): void {
    if (this.current?.id !== id) return;
    this.current.shots = shots;
    this.renderShots();
    if (!this.editing) this.renderMinutes(); // 고치는 중이면 적던 글을 건드리지 않는다
  }

  private async setShot(shot: MeetingShot, change: 'use' | 'skip' | 'remove'): Promise<void> {
    const id = this.current?.id;
    if (!id) return;
    if (change === 'remove' && !window.confirm(`본 자료 ${shot.n} 그림을 지울까요? 되돌릴 수 없어요.`)) return;
    const shots = await rano.meetingShotSet(id, shot.id, change).catch(() => null);
    if (!shots) {
      this.renderShots();
      return this.say('바꾸지 못했어요. 잠시 뒤에 다시 해 주세요.');
    }
    if (change === 'remove') this.shotUrls.delete(shot.id);
    this.applyShots(id, shots);
  }

  /** 받아쓴 글 사이, 본 시각 자리에 그림을 끼운다 */
  private renderShots(): void {
    const m = this.current;
    for (const x of Array.from(this.lines.querySelectorAll('.meet-shot'))) x.remove();
    if (!m) return;
    for (const shot of m.shots ?? []) {
      const next = m.segments.findIndex((s) => s.start > shot.at);
      this.lines.insertBefore(this.shotRow(m.id, shot), next < 0 ? null : this.rows[next] ?? null);
    }
  }

  private shotRow(id: string, shot: MeetingShot): HTMLElement {
    const name = `본 자료 ${shot.n}`;
    const row = el('div', `meet-shot${shot.skip ? ' meet-shot-skip' : ''}`);
    row.dataset.at = String(shot.at);
    row.dataset.n = String(shot.n);
    const open = el('button', 'meet-shot-pic');
    open.type = 'button';
    open.title = '크게 보기';
    open.setAttribute('aria-label', `${name} 크게 보기`);
    const img = el('img');
    img.alt = name;
    open.appendChild(img);
    const known = this.shotUrls.get(shot.id);
    if (known) img.src = known;
    else void rano.meetingShotData(id, shot.id).catch(() => null).then((url) => {
      if (!url) return open.replaceChildren(el('span', 'meet-muted', '그림 없음'));
      this.shotUrls.set(shot.id, url);
      img.src = url;
    });
    open.addEventListener('click', () => {
      if (img.src) openImage(img.src, name);
    });
    const info = el('div', 'meet-shot-info');
    info.appendChild(el('b', undefined, name));
    const use = el('label', 'meet-consent');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !shot.skip;
    box.addEventListener('change', () => void this.setShot(shot, box.checked ? 'use' : 'skip'));
    use.append(box, document.createTextNode(' 회의록에 쓰기'));
    const del = el('button', 'btn btn-plain btn-small', '지우기');
    del.type = 'button';
    del.setAttribute('aria-label', `${name} 지우기`);
    del.addEventListener('click', () => void this.setShot(shot, 'remove'));
    info.append(use, del);
    row.append(el('span', 'meet-at', shot.late ? '따로' : clock(shot.at)), open, info);
    if (shot.late) row.title = '녹음 중이 아닐 때 넣어서 본 시각은 몰라요';
    return row;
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
    this.rows.forEach((row, i) => {
      const star = row.querySelector('.meet-star');
      if (!star) return;
      row.classList.toggle('meet-line-star', on.has(i));
      star.textContent = on.has(i) ? '★' : '☆';
      star.setAttribute('aria-label', on.has(i) ? '중요 표시 풀기' : '중요하다고 표시');
    });
  }

  // ---- 말한 사람 나누기 ----
  /** 나눈 뒤에 이름 적기와 다시 나누기(켜고 끄는 것은 회의 설정에 있다) */
  private speakerRow(m: Meeting, recording: boolean): HTMLElement {
    const row = el('div', 'meet-speakers');
    if (this.splitting.has(m.id)) {
      row.appendChild(el('span', 'meet-muted', '말한 사람을 나누고 있어요. 이 맥 안에서만 해요.'));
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
    if (this.audioUntil && !recording && this.toolReady) {
      const again = el('button', 'btn btn-small', numbers.length ? '다시 나누기' : '말한 사람 나누기');
      again.type = 'button';
      again.title = '말한 사람 수를 고르고 다시 나눠요';
      again.addEventListener('click', async () => {
        if (numbers.length && !window.confirm('말한 사람을 처음부터 다시 나눌까요? 직접 바꾼 사람 표시와 이름은 다시 적어야 해요. 고친 글은 그대로 남아요.')) return;
        const r = await rano.meetingResplit(m.id).catch(() => ({ ok: false, message: '다시 나누지 못했어요.' }));
        if (!r.ok) this.say(r.message ?? '다시 나누지 못했어요.');
      });
      row.append(this.countPick(m), again, el('span', 'meet-muted', `소리는 회의록을 만들면 지워요(늦어도 ${formatWhen(this.audioUntil)}).`));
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
    this.flash(m ? this.rows[markedLine(m.segments, sec + 0.99)] : undefined);
  }

  private flash(row: HTMLElement | null | undefined): void {
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.remove('meet-line-flash');
    void row.offsetWidth; // 다시 눌러도 반짝이게
    row.classList.add('meet-line-flash');
  }

  /** 회의록 글의 [12:40]·[자료 1] 을 누를 수 있게 바꾼다 */
  private linkTimes(view: HTMLElement): void {
    const walk = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walk.nextNode()) texts.push(walk.currentNode as Text);
    for (const t of texts) {
      const parts = t.data.split(/((?:(?:\d+:)?\d{1,2}:\d{2}|자료\s*\d+)(?=[^\[\]]*\]))/);
      if (parts.length < 2) continue;
      t.replaceWith(...parts.map((p, i) => {
        if (i % 2 === 0) return document.createTextNode(p);
        const n = /^자료\s*(\d+)$/.exec(p)?.[1];
        if (n && !this.current?.shots?.some((x) => x.n === Number(n))) return document.createTextNode(p); // 지운 그림
        const b = el('button', 'meet-time', p);
        b.type = 'button';
        if (n) {
          b.title = '회의 중에 본 그림으로';
          b.addEventListener('click', () => this.flash(this.lines.querySelector<HTMLElement>(`.meet-shot[data-n="${n}"]`)));
          return b;
        }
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
    await this.stopTest();
    let system: MediaStream | null = null;
    const drop = () => system?.getTracks().forEach((t) => t.stop());
    try {
      if (m.system) {
        // 컴퓨터 소리는 단추를 누른 바로 그때만 부탁할 수 있어 가장 먼저 받는다. 화면 그림은 쓰지 않는다
        system = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).catch(() => null);
        if (!system?.getAudioTracks().length) {
          drop();
          return this.say('컴퓨터 소리를 받지 못했어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 화면 및 시스템 오디오 녹음」에서 라노 OS 를 켜 주세요. 마이크로만 녹음하려면 「컴퓨터 소리도 받기」를 꺼 주세요.');
        }
      }
      const r = await rano.meetingStart(m.id);
      if (!r.ok) {
        drop();
        return this.say(r.message ?? '녹음을 시작하지 못했어요.');
      }
      this.recId = m.id;
      this.rec = new MicRecorder(
        (pcm) => rano.meetingAudio(m.id, pcm),
        (v) => {
          this.level.style.width = `${Math.min(100, Math.round(v * 400))}%`;
          if (v > QUIET_LEVEL) this.lastLoud = Date.now();
        },
        system,
      );
      try {
        await this.rec.start();
      } catch {
        drop();
        this.rec = null;
        this.recId = null;
        await rano.meetingStop(m.id).catch(() => undefined);
        this.current = await rano.meetingGet(m.id);
        this.renderMain();
        return this.say('마이크를 쓸 수 없어요. 맥 「시스템 설정 › 개인정보 보호 및 보안 › 마이크」에서 라노 OS 를 켜 주세요.');
      }
      this.lastLoud = Date.now();
      this.warned.clear();
      this.band = null;
      this.optsOpen = null;
      this.runBase = m.segments.reduce((a, s) => Math.max(a, s.end), 0);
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
    return this.runBase + (this.rec?.sent ?? 0) / RATE;
  }

  private updateTimer(): void {
    this.timer.textContent = clock(this.seconds());
    this.floatTimer.textContent = this.timer.textContent;
    void this.watch();
  }

  /** 녹음이 잘 되는지 지켜본다: 마이크가 빠짐 · 오래 조용함 · 오래 멈춰 둠 */
  private async watch(): Promise<void> {
    const rec = this.rec;
    const id = this.recId;
    if (!rec || !id || this.busy) return;
    const now = Date.now();
    const warn = (kind: 'quiet' | 'paused' | 'mic', text: string) => {
      if (this.band?.kind !== kind) this.setBand({ kind, text });
      if (this.warned.has(kind)) return;
      this.warned.add(kind);
      void rano.meetingWarn(id, kind).catch(() => undefined);
    };
    if (now - rec.lastChunk > 5000) {
      if (this.fixing) return;
      this.fixing = true;
      try {
        await rec.again();
        if (this.band?.kind === 'mic') this.setBand({ kind: 'gap', text: '마이크를 다시 잡았어요. 끊긴 동안의 말은 받아쓰지 못했어요.' });
        this.warned.delete('mic');
      } catch {
        rec.lastChunk = Date.now(); // 5초 뒤에 다시 해 본다
        warn('mic', '마이크가 끊겼어요. 지금 하는 말이 글로 남지 않아요. 마이크 연결을 확인해 주세요.');
      } finally {
        this.fixing = false;
        if (this.rec !== rec) void rec.stop(); // 그 사이 회의를 끝냈다
      }
      return;
    }
    if (rec.paused) {
      if (this.pausedAt && now - this.pausedAt > 10 * 60_000) warn('paused', '잠시 멈춘 지 10분이 넘었어요. 계속하려면 [다시 듣기]를 눌러 주세요.');
      return;
    }
    if (now - this.lastLoud > 60_000) warn('quiet', '1분 넘게 소리가 들리지 않아요. 마이크를 확인해 주세요.');
    else if (this.band?.kind === 'quiet') {
      this.setBand(null);
      this.warned.delete('quiet');
    }
  }

  private togglePause(): void {
    if (!this.rec) return;
    this.rec.paused = !this.rec.paused;
    if (this.rec.paused) this.pausedAt = Date.now();
    else {
      this.pausedAt = 0;
      this.lastLoud = Date.now();
      this.warned.delete('paused');
      if (this.band?.kind === 'paused') this.setBand(null);
    }
    this.statusText.textContent = this.rec.paused ? '잠시 멈췄어요. 이 동안의 말은 받아쓰지 않아요.' : '듣고 있어요.';
    this.renderMain();
    this.renderFloat();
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
      this.setBand(null);
      this.optsOpen = null;
      if (r.meeting && this.current?.id === id) this.current = r.meeting;
      if (!r.ok) this.say(r.message ?? '회의를 끝내지 못했어요.');
    } finally {
      this.busy = false;
      this.renderMain();
      void this.refreshContext();
      await this.refreshList();
    }
  }

  private onEvent(e: MeetingEvent): void {
    if (e.kind === 'speakerTool') {
      if (this.toolPercent === null) return;
      this.toolPercent = e.percent;
      const text = this.main.querySelector('.meet-tool .meet-muted');
      if (text) text.textContent = `말한 사람 나누기를 준비하고 있어요… ${e.percent}%`;
      return;
    }
    if (e.kind === 'speakers') {
      if (e.state === 'working') this.splitting.add(e.meetingId);
      else this.splitting.delete(e.meetingId);
      void this.afterSplit(e.meetingId, e.message ?? '');
      return;
    }
    if (e.kind === 'import') {
      const first = this.importing?.id !== e.meetingId;
      this.importing = { id: e.meetingId, percent: e.percent };
      if (this.current?.id === e.meetingId) {
        if (first) this.renderMain();
        else this.statusText.textContent = this.importText();
      }
      if (first) void this.refreshList();
      return;
    }
    if (e.kind === 'hotkey') {
      if (this.recId !== e.meetingId) return;
      if (e.key === 'mark') this.markNow();
      else if (e.key === 'pause') this.togglePause();
      else void this.addClipboard();
      return;
    }
    if (!this.current || e.meetingId !== this.current.id) return;
    if (e.kind === 'trouble') {
      if (e.state === 'retrying') this.setBand({ kind: 'text', text: '받아쓰기가 잠깐 멈춰 다시 시작하고 있어요. 그동안의 소리는 모아 두었다가 이어서 받아써요.' });
      else if (this.band?.kind === 'text') {
        this.setBand(null);
        this.tell('받아쓰기를 다시 시작했어요.');
        void this.syncBreaks();
      }
    } else if (e.kind === 'gap') {
      this.setBand({ kind: 'gap', text: `맥이 잠들어 ${e.minutes ? `약 ${e.minutes}분` : '1분 안쪽'} 동안 받아쓰지 못했어요. 지금은 다시 듣고 있어요.` });
      void this.syncBreaks();
    } else if (e.kind === 'status') {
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
      if (this.recId === e.meetingId) this.setBand({ kind: 'text', text: `받아쓰기가 멈춰 있어요. 지금 하는 말이 글로 남지 않을 수 있어요. 계속 다시 시작해 보고 있어요. (${e.message})` });
      else this.say(e.message);
    }
  }

  private async syncBreaks(): Promise<void> {
    const m = this.current && (await rano.meetingGet(this.current.id).catch(() => null));
    if (!m || this.current?.id !== m.id) return;
    this.current.breaks = m.breaks;
    this.renderBreaks();
  }

  private async afterSplit(id: string, message: string): Promise<void> {
    if (this.current?.id !== id || this.recId === id) return;
    await this.flushNotes();
    const m = await rano.meetingGet(id).catch(() => null);
    if (!m || this.current?.id !== id) return;
    this.current = m;
    if (message) this.say(message);
    this.renderMain();
    void this.refreshContext();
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
    const show = !!m && this.recId !== m.id && this.importing?.id !== m.id && (m.segments.length > 0 || !!m.shots?.length || m.state === 'ended' || !!m.minutes);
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
    const shape = el('select', 'meet-link-select');
    shape.setAttribute('aria-label', '회의록 모양');
    shape.title = '회의 종류에 맞는 칸을 더해요';
    for (const [value, name] of TEMPLATES) {
      const o = el('option', undefined, name);
      o.value = value;
      shape.appendChild(o);
    }
    shape.value = m.template ?? 'basic';
    shape.disabled = making;
    shape.addEventListener('change', () => void rano.meetingUpdate(m.id, { template: shape.value as MeetingTemplate }).then((x) => {
      if (x && this.current?.id === x.id) this.current.template = x.template;
    }));
    bar.append(make, shape);
    const send = el('div', 'meet-bar');
    if (m.minutes && !making) {
      bar.append(button(this.editing ? '고치기 끝' : '고치기', 'btn', () => void this.toggleEdit()));
      if (m.minutes.prev && !this.editing) {
        const undo = button('되돌리기', 'btn', () => void this.undoMinutes());
        undo.title = '바로 앞 회의록으로 바꿔요. 한 번 더 누르면 지금 것으로 돌아와요';
        bar.append(undo);
      }
      const share = button('공유용 복사', 'btn btn-small', () => void this.copyShare());
      share.title = '시각과 자료 번호 같은 표시를 뺀 글을 복사해요';
      send.append(el('span', 'meet-muted', '보내기'), share, button('PDF 저장', 'btn btn-small', () => void this.exportMinutes('pdf')), button('워드 저장', 'btn btn-small', () => void this.exportMinutes('docx')), button('그대로 복사', 'btn btn-small', () => void this.copyMinutes()));
    }
    bar.appendChild(this.minutesState);
    this.minutesState.textContent = '';
    this.minutesMsg.hidden = !this.minutesMsg.textContent;
    this.minutesBox.append(bar, ...(m.minutes && !making ? [this.ask, send] : []), this.minutesMsg);
    if (m.minutes && this.editing && !making) {
      this.minutesInput.value = m.minutes.text;
      this.minutesBox.appendChild(this.minutesInput);
    } else {
      const view = el('div', 'meet-minutes-text');
      if (making) view.appendChild(el('p', 'meet-muted', '받아쓴 글과 메모, 본 자료를 읽고 정리하고 있어요. 다른 화면을 봐도 돼요.'));
      else if (m.minutes) {
        renderRich(view, m.minutes.text);
        this.linkTimes(view);
      }
      else view.appendChild(el('p', 'meet-muted', '요약·결정·할 일로 정리한 초안이 여기에 보여요.'));
      this.minutesBox.appendChild(view);
    }
    const used = (m.shots ?? []).filter((x) => !x.skip);
    const foot = !m.minutes || making
      ? `누르면 받아쓴 글·메모·참석자·제목${used.length ? `·본 자료 그림 ${used.length}장` : ''}과 이름·용어 목록${this.carry.prev ? ', 지난 회의에서 정한 것과 남은 일' : ''}, 갈 곳을 고르는 데 쓸 미션·업무·할 일 이름이 Claude 로 보내져요. 소리는 보내지 않아요.${this.audioUntil ? ' 만들고 나면 말한 사람을 나누려고 둔 소리를 지워요.' : ''}${used.length ? ' 그림이 많을수록 사용 한도를 더 써요.' : ''}`
      : m.segments.length > m.minutes.lines
        ? '이 회의록을 만든 뒤에 더 녹음한 글이 있어요. 넣으려면 [다시 만들기]를 눌러 주세요.'
        : used.some((x) => !m.minutes!.shots?.includes(x.n))
          ? `이 회의록에 쓰지 않은 본 자료 그림이 있어요. 넣으려면 [다시 만들기]를 눌러 주세요. 본 자료 그림 ${used.length}장이 Claude 로 보내져요.`
        : 'AI 가 쓴 초안이에요. 이름·숫자·날짜는 받아쓴 글과 맞는지 확인해 주세요.';
    this.minutesBox.appendChild(el('p', 'meet-muted meet-minutes-foot', foot));
  }

  private async makeMinutes(): Promise<void> {
    const m = this.current;
    if (!m || this.making.has(m.id)) return;
    await this.flushNotes();
    await this.flushMinutes();
    if (this.current?.id !== m.id || this.making.has(m.id)) return;
    // 바로 앞 것은 [되돌리기]로 남으니, 그보다 앞의 직접 고친 글이 사라질 때만 묻는다
    if (this.current.minutes?.prev?.editedAt && !window.confirm('전에 직접 고친 회의록이 [되돌리기]에 남아 있어요. 다시 만들면 그 글은 사라지고 지금 회의록이 [되돌리기]에 남아요. 계속할까요?')) return;
    this.making.add(m.id);
    this.editing = false;
    this.minutesMsg.textContent = '';
    this.renderMinutes();
    let message = '';
    try {
      const r = await rano.meetingMakeMinutes(m.id, this.current.minutes ? this.ask.value : '');
      if (!r.ok) message = r.message ?? '회의록을 만들지 못했어요.';
      else if (r.meeting && this.current?.id === m.id) {
        Object.assign(this.current, { minutes: r.meeting.minutes, items: r.meeting.items });
        this.ask.value = '';
        void this.refreshContext();
      }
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

  private async undoMinutes(): Promise<void> {
    const id = this.current?.id;
    if (!id) return;
    const x = await rano.meetingUndoMinutes(id).catch(() => null);
    if (!x || this.current?.id !== id) return;
    Object.assign(this.current, { minutes: x.minutes, items: x.items });
    this.renderMinutes();
  }

  private async copyShare(): Promise<void> {
    await this.flushMinutes();
    const m = this.current;
    if (!m) return;
    try {
      await navigator.clipboard.writeText(await rano.meetingShare(m.id));
      this.minutesState.textContent = /^#+\s*확인 필요\s*\n+(?!\s*-\s*없음)/m.test(m.minutes?.text ?? '') ? '복사했어요. 「확인 필요」 칸도 들어 있으니 보내기 전에 봐 주세요' : '복사했어요';
    } catch {
      this.minutesState.textContent = '복사하지 못했어요';
    }
  }

  private async exportMinutes(kind: 'pdf' | 'docx'): Promise<void> {
    await this.flushMinutes();
    const id = this.current?.id;
    if (!id) return;
    const r = await rano.meetingExport(id, kind).catch(() => ({ ok: false, message: '파일로 저장하지 못했어요.' }));
    if (this.current?.id === id) this.minutesState.textContent = r.ok ? '저장했어요' : (r.message ?? '');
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
