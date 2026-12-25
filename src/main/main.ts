// 앱 본체: 창을 띄우고, 화면 ↔ 라노 세션 ↔ 미션 리포 리더 사이를 잇는다.
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Notification, powerMonitor, powerSaveBlocker, shell, systemPreferences } from 'electron';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mb, scanTmp } from './admin/tmpCleanup.js';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultRootDir, loadConfig, modelKindOf, MODEL_VERSIONS } from './config.js';
import { defaultsDir, ensureDataHome } from './dataHome.js';
import { randomUUID } from 'node:crypto';
import { leadMsgIds, nameFromTask, roomNoteText, WorkStore, WorkTurn } from './engine/works.js';
import { taskTitle, todayLine } from './mission/taskText.js';
import { IPC, type ChatMessage, type NewAttachment, type MissionConfig, type MissionLeaderApi, type MissionTrackerApi, type RanoUiEvent } from '../shared/types.js';
import { MemoryService } from './memory/memoryService.js';
import { createMemoryMcpServer } from './memory/memoryTools.js';
import { ConversationStore } from './engine/conversationStore.js';
import { idleEngineSession, minutesMaker, RanoSession } from './engine/ranoSession.js';
import { MissionTracker } from './mission/tracker.js';
import { MissionLeaderPool } from './mission/leaderPool.js';
import { MissionLeader } from './mission/leaderSession.js';
import { MissionDispatcher } from './mission/dispatcher.js';
import { aloneTaskText } from './mission/taskText.js';
import { createMissionMcpServer } from './mission/missionTools.js';
import { describePendingCards, readTaskFile } from './mission/ranoPeek.js';
import { ApprovalQueue } from './approvals/approvalQueue.js';
import { OutputsStore } from './approvals/outputs.js';
import { checkPreviewFile, taskDraftsDir, type PreviewCheck } from './approvals/previewSafety.js';
import { findTaskDir, listTaskFiles, taskFilePath } from './approvals/taskFiles.js';
import { isBlockedPath } from './engine/permissions.js';
import { TodoStore } from './todo/todoStore.js';
import { createTodoMcpServer } from './todo/todoTools.js';
import { createOrgAdmin } from './admin/orgAdmin.js';
import { createOrgMcpServer } from './admin/ranoOrgTools.js';
import { WidgetStore } from './pieces/widgetStore.js';
import { widgetTools } from './pieces/widgetTools.js';
import { AutomationEngine } from './pieces/automationEngine.js';
import { automationTools } from './pieces/automationTools.js';
import { RuleService } from './pieces/ruleService.js';
import { RoleFixService, setRoleFixService } from './pieces/roleFixService.js';
import { roleFixTools } from './pieces/roleFixTools.js';
import { SkillSaveService, setSkillSaveService } from './pieces/skillSaveService.js';
import { ruleTools } from './pieces/ruleTools.js';
import { redactCommand } from './mission/leaderPermissions.js';
import { today, zoneText } from './admin/paths.js';
import { checkTrustAtStart, trustNoticeText } from './admin/trustLog.js';
import { createSetup } from './setup.js';
import { imageAIFrom } from './gemini/geminiRules.js';
import { setImageMaker } from './gemini/imageMaker.js';
import { ExtBridge, extPathsFrom, extensionPrepared, pickImageMaker, prepareExtension } from './gemini/extensionBridge.js';
import { createAuth } from './engine/auth.js';
import { checkForUpdate, repoSlug } from './engine/update.js';
import { findLocalBuild, readBundleInfo, runningBundle, SWAP_SCRIPT } from './engine/localBuild.js';
import { spawn } from 'node:child_process';
import { initUsage, refreshPlanLimits, usageSummary } from './engine/usage.js';
import { searchAll } from './engine/search.js';
import { TelegramBridge } from './mobile/telegram.js';
import { candidates as connectorCandidates, importConnector, initConnectors, listConnectors, loginConnector, removeConnector, setConnectorSecret, setMissionConnectors } from './connectors/connectors.js';
import { registryList, autoSkills, setAutoSkills, initSkills, installSkill, installTools, listSkills, previewSkill, readSkill, removeSkill, roleSkills, setRoleSkills, toolsStatus } from './skills/skills.js';
import { attachmentDataUrl, attachmentFile, isImage, saveAttachments } from './engine/attachments.js';
import { buildStatusNote } from './engine/ranoStatus.js';
import { describeTerminalSessions, listTerminalSessions, type TerminalSession } from './mission/terminalSessions.js';
import { MeetingStore } from './meeting/meetingStore.js';
import { fetchWeather } from './office/weather.js';
import { AUDIO_EXT, MEETING_CH, registerMeetingIpc, type MeetingControl } from './meeting/meetingIpc.js';
import { meetingTools } from './meeting/meetingTools.js';
import { WordStore } from './meeting/words.js';
import { DueAlerts } from './meeting/due.js';
import { SpeakerTool } from './meeting/speakers.js';
import { autoCommit } from './memory/autoCommit.js';
import { helperPath, LiveTranscriber } from './meeting/transcriber.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// 맥에서 Finder로 실행하면 PATH 가 짧아 node·git 을 못 찾는다. 흔한 위치를 앞에 붙인다.
process.env.PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', process.env.PATH ?? ''].join(':');

let win: BrowserWindow | null = null;
let dispatcherForQuit: MissionDispatcher | null = null;
const leadersForQuit: MissionLeaderApi[] = [];

let mobile: TelegramBridge | null = null; // 휴대폰(텔레그램) 연결
let widgets: WidgetStore | null = null; // 맞춤 조각 ① 화면 조각
let autoTap: ((e: RanoUiEvent) => void) | null = null; // 맞춤 조각 ② 때맞춰 하는 일: 화면으로 가는 일에서 계기를 읽는다
let autosForQuit: AutomationEngine | null = null;
let meetingsForQuit: MeetingControl | null = null; // 회의 탭: 앱을 끌 때 받아쓰기 프로그램을 끈다

// 녹음 중에는 묻지 않고 앱이 꺼지지 않게 한다. 소리를 남기지 않아 놓친 말은 되살릴 수 없다
let quitAsking = false;
/** 녹음 중이면 끝내고 저장한 뒤 true, 사용자가 취소하면 false */
async function finishMeetingFirst(why: string): Promise<boolean> {
  const now = meetingsForQuit?.live();
  if (!now) return true;
  if (quitAsking) return false;
  quitAsking = true;
  try {
    const opts = { type: 'warning' as const, buttons: ['녹음을 끝내고 끄기', '계속 녹음하기'], defaultId: 1, cancelId: 1, message: '지금 회의를 받아쓰고 있어요', detail: `「${now.title}」\n\n${why} 지금까지 받아쓴 글은 저장하고, 그 뒤의 말은 받아쓰지 않아요.` };
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (r.response !== 0) return false;
    await meetingsForQuit?.finish();
    return true;
  } finally {
    quitAsking = false;
  }
}
// 이 처리기가 가장 먼저 등록돼야 한다: 막았으면(defaultPrevented) 아래의 다른 정리는 하지 않는다
app.on('before-quit', (e) => {
  if (!meetingsForQuit?.live()) return;
  e.preventDefault();
  void finishMeetingFirst('앱을 끄면 녹음도 끝나요.').then((ok) => ok && app.quit());
});
/** 이 자료가 바뀌면 화면 조각도 다시 채운다 */
const WIDGET_FEEDS = new Set(['works', 'todos', 'approvals', 'outputs', 'mission']);

function emit(e: RanoUiEvent) {
  win?.webContents.send(IPC.event, e);
  if (WIDGET_FEEDS.has(e.kind)) widgets?.refresh();
  try {
    autoTap?.(e);
  } catch {
    // 때맞춰 하는 일의 실패가 앱을 막지 않게 한다
  }
  try {
    mobile?.onEvent(e);
  } catch {
    // 휴대폰 쪽 실패가 앱을 막지 않게 한다
  }
}

/** 맥 알림. 누르면 창을 띄우고 그 탭으로 간다 */
function macNotify(title: string, body: string, tab: 'approvals' | 'meetings' | 'chat'): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    emit({ kind: 'navigate', tab });
  });
  n.show();
}

/** 글과 그림만 있는 화면을 PDF 로 찍는다(스크립트는 돌지 않는다) */
async function htmlToPdf(html: string, dir: string): Promise<Buffer> {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `print-${randomUUID()}.html`);
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
  try {
    writeFileSync(file, html, { encoding: 'utf-8', mode: 0o600 });
    await w.loadFile(file);
    return await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.7, bottom: 0.7, left: 0.7, right: 0.7 } });
  } finally {
    w.destroy();
    rmSync(file, { force: true });
  }
}

async function boot() {
  // 데이터 폴더가 비어 있으면(처음 쓰는 사람) 앱의 기본 틀로 채운다
  const home = ensureDataHome(defaultRootDir(), defaultsDir(app.getAppPath()));
  if (home.created) console.log(`[rano] 새 데이터 폴더를 만들었어요: ${defaultRootDir()} (${home.copied}개 파일)`);
  const config = loadConfig();
  initUsage(config.runsDir);
  initSkills(config, defaultsDir(app.getAppPath()));
  initConnectors(config);
  const memory = new MemoryService(config, emit);
  const store = new ConversationStore(config);

  // 3단계: 승인함과 결과물함
  const trackers = new Map<string, MissionTrackerApi>();
  const approvals = new ApprovalQueue({
    config,
    emit,
    onChange: () => {
      for (const [id, t] of trackers) t.setPendingApprovals(approvals.pendingCount(id));
      try {
        mobile?.onApprovalsChanged();
      } catch {
        // 무시
      }
    },
    notify: (title: string, body: string) => macNotify(title, body, 'approvals'),
  });
  const outputs = new OutputsStore({ config, emit });
  const todos = new TodoStore(config, emit);

  // 결과물함에서 열 수 있는 파일: 미션 작업 대상 폴더 안, 차단 목록 밖, 실제로 있는 파일만
  const canOpen = (p: unknown): string | null => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
    const abs = path.resolve(p);
    const inTarget = config.missions.some((m) => m.targets.some((t) => abs === t || abs.startsWith(t + path.sep)));
    if (!inTarget || isBlockedPath(config, abs) || !existsSync(abs)) return null;
    return abs;
  };

  // 미션: 미션마다 현황 기록기 하나, 리포 리더 하나
  const leaders = new Map<string, MissionLeaderApi>();
  const leaderStores = new Map<string, ConversationStore>();
  const pools: { mission: (typeof config.missions)[number]; pool: MissionLeaderPool }[] = [];
  /** 두 미션의 작업 폴더가 같거나 한쪽이 다른 쪽 안인지 */
  const foldersOverlap = (a: string[], b: string[]) =>
    a.some((x) => b.some((y) => {
      const p = path.resolve(x);
      const q = path.resolve(y);
      return p === q || p.startsWith(q + path.sep) || q.startsWith(p + path.sep);
    }));
  for (const mission of config.missions) {
    const tracker = new MissionTracker(config, mission, emit);
    const leaderStore = new ConversationStore(config, path.join(config.runsDir, 'missions', mission.id, 'conversation.json'));
    trackers.set(mission.id, tracker);
    leaderStores.set(mission.id, leaderStore);
    // 같은 미션 동시 작업: 과제가 겹치면 리더를 한 명 더 붙인다(같은 작업 폴더, 개수 제한 없음)
    // 다른 미션이 같은(또는 겹치는) 작업 폴더를 쓰면 그 미션의 진행 중 과제도 "다른 과제"로 본다(폴더 전체 git 명령 경고)
    const sameFolder = () => pools.filter((p) => p.mission.id !== mission.id && foldersOverlap(p.mission.targets, mission.targets)).flatMap((p) => p.pool.tasks());
    const leader = new MissionLeaderPool((slot, others) => new MissionLeader({ config, mission, tracker, store: leaderStore, emit, approvals, outputs, slot, others: () => [...others(), ...sameFolder()], followUp: (taskId, minutes, what) => dispatcher.scheduleFollowUp(mission.id, taskId, minutes, what) }));
    pools.push({ mission, pool: leader });
    leaders.set(mission.id, leader);
    leadersForQuit.push(leader);
  }

  // 조직(미션 관리·인재풀): 화면과 라노의 조직 도구가 함께 쓴다
  // 조직 탭에서 고친 미션 설정(쓰기 방식·목표·참고 폴더·팀)을 앱을 켜 둔 채 반영한다 (0.9.19).
  // 그 미션에 도는 과제가 없을 때만 바꾼다: 리더·현황판이 같은 미션 설정 객체를 보고 있어 그 객체의 값을 새로 읽은 값으로 갈아 끼운다.
  // 과제가 도는 중이면 적어 두었다가 끝난 뒤에 반영한다(진행 중 과제는 시작할 때의 규칙 그대로 끝까지 간다).
  const pendingApply = new Set<string>();
  const applyMissionEdit = (id: string): 'applied' | 'waiting' | 'no' => {
    const mission = config.missions.find((m) => m.id === id);
    const pool = pools.find((p) => p.mission.id === id)?.pool;
    if (!mission || !pool) return 'no'; // 이번 실행에 없는 미션(새로 만든 것)은 다시 시작해야 방이 생긴다
    if (pool.tasks().length > 0) {
      pendingApply.add(id);
      return 'waiting';
    }
    let fresh;
    try {
      fresh = loadConfig(config.rootDir);
    } catch {
      return 'no';
    }
    const next = fresh.missions.find((m) => m.id === id);
    if (!next) return 'no';
    Object.assign(mission, next);
    config.blocked = fresh.blocked;
    config.raw = fresh.raw;
    pendingApply.delete(id);
    try {
      trackers.get(id)?.activity('앱', '조직 탭에서 고친 설정을 반영했어요. 다음 과제부터 새 설정으로 일해요');
    } catch {
      // 현황판에 못 적어도 반영은 됐다
    }
    return 'applied';
  };
  let ruleService: RuleService | null = null; // 맞춤 조각 ③ 승인 규칙 (아래에서 만든다)
  const org = createOrgAdmin({ config, memory, activeMissionIds: config.missions.map((m) => m.id), hotApply: applyMissionEdit });
  // 맞춤 조각 ③ 승인 규칙: 미션마다 더 조이는 규칙(꼭 묻기·막기)과, 믿는 미션이 묻지 않는 꼴을 다시 묻게 끄기. 푸는 길은 없다
  const rules = new RuleService({
    org,
    missions: () => config.missions.map((m) => ({ id: m.id, name: m.name, trusted: m.stagePolicy === 'approval' && m.trustRepo === true })),
    emit,
  });
  ruleService = rules;
  // 요령 고침안 (0.9.33): 역할 글 본문·팀 표를 고치자는 안을 대화 카드로. 사용자가 [반영]을 눌러야 고친다
  const roleFixes = new RoleFixService({ config: () => config, emit });
  setRoleFixService(roleFixes);
  // 스킬 저장 제안: 잘 끝난 일의 방법을 스킬로 남기자는 안을 대화 카드로. 사용자가 [저장]을 눌러야 스킬 보관함에 넣는다
  const skillSaves = new SkillSaveService({ config: () => config, emit });
  setSkillSaveService(skillSaves);
  const applyTimer = setInterval(() => {
    for (const id of [...pendingApply]) {
      try {
        if (applyMissionEdit(id) === 'applied') {
          org.applied(id);
          ruleService?.applied(id);
        }
      } catch {
        // 다음 번에 다시 본다
      }
    }
  }, 4000);
  applyTimer.unref?.();

  // 업무(대화 방): 과제·말을 일 단위로 묶는다. 바뀔 때마다 화면에 알린다
  const works = new WorkStore(config.runsDir, (items) => emit({ kind: 'works', items }));
  // 전에 만든 할 일을 업무 방과 잇는다: 그 할 일로 돌린 과제가 달린 업무가 있으면 그 업무의 할 일로 (0.9.16)
  for (const t of todos.list()) {
    if (t.workId && !works.get(t.workId)) {
      try {
        todos.update(t.id, { workId: '' }, 'app');
      } catch {
        // 다음에 다시 맞춘다
      }
      continue;
    }
    const w = !t.workId && t.taskId ? works.byTask(t.taskId) : undefined;
    if (!w || todos.list().some((x) => x.workId === w.id)) continue;
    try {
      todos.update(t.id, { workId: w.id }, 'app');
    } catch {
      // 잇지 못해도 앱은 그대로 쓴다
    }
  }
  const workTurn = new WorkTurn();
  // 라노 세션과 디스패처는 서로를 참조하므로 notifyRano 는 나중에 묶는다
  let session: RanoSession | null = null;
  const dispatcher = new MissionDispatcher({
    config,
    leaders,
    trackers,
    notifyRano: async (text: string, kind?: 'report' | 'direct', workId?: string) => {
      await session?.notify(text, kind, workId);
    },
    works,
    // 리더 보고가 오면 라노 요약을 기다리지 않고 첫 줄 카드를 바로 띄운다 (휴대폰은 비밀처럼 보이는 글을 가려 보냄)
    onReport: (card) => emit({ kind: 'report', ...card, at: new Date().toISOString() }),
    todos,
  });
  // 터미널(앱 밖 Claude Code) 세션 요약: 미션 작업 폴더에서 연 최근 3일 세션. 파일을 읽는 일이라 1분 동안은 읽어 둔 것을 쓴다
  const TERMINAL_DAYS = 3;
  const terminalCache = new Map<string, { at: number; list: TerminalSession[] }>();
  const terminalOf = (m: MissionConfig): TerminalSession[] => {
    const hit = terminalCache.get(m.id);
    if (hit && Date.now() - hit.at < 60_000) return hit.list;
    let list: TerminalSession[] = [];
    try {
      list = listTerminalSessions(m.targets, Date.now() - TERMINAL_DAYS * 86_400_000, 6);
    } catch {
      list = [];
    }
    terminalCache.set(m.id, { at: Date.now(), list });
    return list;
  };
  const terminalText = (missionId?: string): string =>
    config.missions
      .filter((m) => !missionId || m.id === missionId)
      .map((m) => `### ${m.name}\n${describeTerminalSessions(terminalOf(m), true)}`)
      .join('\n\n') || '(등록된 미션 없음)';
  // 맞춤 조각 ① 화면 조각: 앱이 가진 자료를 보기만 하는 작은 칸. 설정 글은 데이터 폴더 widgets/ 에 둔다
  const widgetStore = new WidgetStore({
    rootDir: config.rootDir,
    sources: async () => ({
      works: works.list(),
      todos: todos.list(),
      approvals: approvals.list(),
      outputs: outputs.list(),
      missions: dispatcher.statuses(),
      usage: usageSummary(Object.fromEntries(config.missions.map((m) => [m.id, m.name]))),
    }),
    missionIds: () => config.missions.map((m) => m.id),
    missionName: (id) => config.missions.find((m) => m.id === id)?.name ?? id,
    emit,
    mask: redactCommand,
  });
  widgets = widgetStore;

  // 맞춤 조각 ② 때맞춰 하는 일: 계기 하나에 정해진 행동 하나(라노에게 정해진 말·휴대폰 알림·할 일 만들기)
  const missionNameOf = (id: string) => config.missions.find((m) => m.id === id)?.name ?? id;
  const autos = new AutomationEngine({
    rootDir: config.rootDir,
    runsDir: config.runsDir,
    missionIds: () => config.missions.map((m) => m.id),
    missionName: missionNameOf,
    emit,
    actions: {
      // 사용자 말이 아닌 앱 알림으로 간다(대화에 내 말로 남지 않는다)
      tellRano: (text) => void session?.notify(text, 'direct').catch(() => undefined),
      phone: async (text) => (mobile ? mobile.notifyText(text) : false),
      todo: (missionId, title) => void todos.add(missionId, title, 'rano'),
    },
  });
  autosForQuit = autos;
  {
    // 계기 읽기: 처음 본 목록은 기준으로만 삼고(앱을 켤 때 밀린 카드·정리한 업무로 울리지 않게), 그 뒤 새로 생긴 것만 알린다
    let seenPending: Set<string> | null = new Set(approvals.list().filter((a) => a.status === 'pending').map((a) => a.id));
    let seenArchived: Set<string> | null = new Set(works.list().filter((w) => w.archived).map((w) => w.id));
    autoTap = (e) => {
      if (e.kind === 'report') {
        autos.onEvent({ kind: 'report', missionId: e.missionId, missionName: e.missionName, ok: e.ok, firstLine: e.firstLine });
      } else if (e.kind === 'approvals') {
        const now = e.items.filter((a) => a.status === 'pending');
        for (const a of now) {
          if (seenPending && !seenPending.has(a.id)) autos.onEvent({ kind: 'approval', missionId: a.missionId, missionName: missionNameOf(a.missionId), title: a.title });
        }
        seenPending = new Set(now.map((a) => a.id));
      } else if (e.kind === 'works') {
        const done = e.items.filter((w) => w.archived);
        if (seenArchived) {
          for (const w of done) {
            if (!seenArchived.has(w.id)) autos.onEvent({ kind: 'workDone', title: w.name, ...(w.missionId ? { missionId: w.missionId, missionName: missionNameOf(w.missionId) } : {}) });
          }
        }
        seenArchived = new Set(done.map((w) => w.id));
      }
    };
  }

  const meetingStore = new MeetingStore(path.join(config.rootDir, 'meetings'));
  session = new RanoSession({
    config,
    memory,
    store,
    emit,
    memoryMcp: createMemoryMcpServer(memory),
    missionMcp: createMissionMcpServer(dispatcher, config, async () => {
      // 라노가 마지막으로 답한 뒤 사용자가 보낸 말들(여러 말을 모아 한 번에 답하므로)
      const msgs = (await store.load()).messages;
      const out: string[] = [];
      for (let i = msgs.length - 1; i >= 0 && msgs[i].role === 'user'; i--) out.unshift(msgs[i].text);
      return out.join('\n');
    }, terminalText, { store: works, turn: workTurn, lead: async (turnIds) => leadMsgIds((await store.load()).messages, turnIds, (id) => !!works.ofMsg(id)) }, {
      cards: (missionId) => describePendingCards(approvals.list(), { missionId, workOf: (t) => (t ? works.byTask(t)?.name : undefined), missionName: (id) => config.missions.find((m) => m.id === id)?.name ?? id }),
      file: (taskId, name) => readTaskFile(config.runsDir, taskId, name),
    }),
    works,
    workTurn,
    roomNote: (workId) => {
      const w = works.get(workId);
      if (!w) return '';
      const running = dispatcher.statuses().flatMap((s) => (s.running?.length ? s.running : s.currentTask?.status === 'running' ? [s.currentTask] : [])).filter((t) => w.taskIds.includes(t.id));
      return roomNoteText(w, running.map((t) => ({ id: t.id, title: t.title })), config.missions.find((m) => m.id === w.missionId)?.name);
    },
    todoMcp: createTodoMcpServer(todos, config),
    todoText: () => todos.describe(),
    todoItems: () => todos.list().map((x) => ({ id: x.id, title: x.title, status: x.status })),
    dateNote: () => todayLine(),
    statusNote: () =>
      [
        works.describe(
          (w) => dispatcher.statuses().flatMap((s) => (s.running?.length ? s.running : s.currentTask?.status === 'running' ? [s.currentTask] : [])).filter((t) => w.taskIds.includes(t.id)).map((t) => t.id.slice(0, 8)),
          (id) => config.missions.find((m) => m.id === id)?.name ?? id,
        ),
      buildStatusNote({
        missions: dispatcher.statuses(),
        pending: approvals.list().filter((a) => a.status === 'pending').map((a) => ({ missionId: a.missionId, title: a.title })),
        terminal: config.missions.map((m) => ({ missionName: m.name, text: terminalOf(m).length ? describeTerminalSessions(terminalOf(m).slice(0, 4)) : '' })),
      }),
      ]
        .filter(Boolean)
        .join('\n\n'),
    orgMcp: createOrgMcpServer(org, emit, config, [...widgetTools(widgetStore), ...automationTools(autos), ...ruleTools(rules), ...roleFixTools(roleFixes), ...meetingTools(meetingStore)]),
  });
  const rano = session;
  autos.start(); // 매일 정해진 시각의 일: 30초마다 때가 됐는지 본다(맥이 깨어나면 그날 것을 한 번)
  dispatcherForQuit = dispatcher;

  ipcMain.handle(IPC.loadHistory, async () => (await store.load()).messages);

  // 회의 탭 (0.9.36): 마이크 소리를 맥 안에서 받아쓴다. 소리는 이 맥 밖으로 보내지 않는다(회의록 초안을 만들 때만 글을 Claude 로 보낸다)
  try {
    meetingStore.closeInterrupted();
  } catch (e) {
    console.error('[meeting] 끊긴 회의 정리 실패:', e);
  }
  const transcribeBin = helperPath(app.getAppPath());
  let awakeId: number | null = null;
  const HOTKEYS = { mark: 'Control+Alt+Command+M', pause: 'Control+Alt+Command+P', shot: 'Control+Alt+Command+V' } as const;
  meetingsForQuit = registerMeetingIpc({
    ipc: ipcMain,
    store: meetingStore,
    helper: { command: transcribeBin, args: ['--locale', 'ko-KR'] },
    helperReady: () => LiveTranscriber.available(transcribeBin),
    askMic: async () => {
      if (process.platform !== 'darwin') return true;
      if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true;
      return systemPreferences.askForMediaAccess('microphone').catch(() => false);
    },
    makeMinutes: minutesMaker(config),
    send: (e) => win?.webContents.send(MEETING_CH.event, e),
    links: {
      targets: () => ({
        missions: config.missions.map((m) => ({ id: m.id, name: m.name })),
        works: works.list().filter((w) => !w.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((w) => ({ id: w.id, name: w.name, missionId: w.missionId })),
        todos: todos.list().filter((t) => t.status !== 'done').map((t) => ({ id: t.id, title: t.title })),
      }),
      todos: () => todos.list(),
      forget: (meetingId) => {
        for (const t of todos.list()) if (t.meetingId === meetingId) todos.update(t.id, { meetingId: '' }, 'app');
      },
      apply: {
        todos,
        mission: (id) => config.missions.find((m) => m.id === id),
        work: (id) => {
          const w = works.get(id);
          return w && !w.archived ? w : undefined;
        },
        tell: async (text, workId) => void (await rano.send(text, [], undefined, workId)),
        committed: (home, message) => {
          if (config.autoCommit) void autoCommit(home, message);
        },
      },
    },
    speakers: { tool: new SpeakerTool(path.join(config.rootDir, 'tools', 'speakers')), audioDir: path.join(config.runsDir, 'meeting-audio') },
    words: new WordStore(path.join(config.rootDir, 'meetings', 'words.json')),
    tmpDir: path.join(config.runsDir, 'meeting-tmp'),
    notify: (title, body) => macNotify(title, body, 'meetings'),
    awake: (on) => {
      if (on && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension'); // 화면은 꺼져도 된다
      else if (!on && awakeId !== null) {
        powerSaveBlocker.stop(awakeId);
        awakeId = null;
      }
    },
    hotkeys: (on, press) => {
      for (const [key, combo] of Object.entries(HOTKEYS) as [keyof typeof HOTKEYS, string][]) {
        globalShortcut.unregister(combo);
        if (on && !globalShortcut.register(combo, () => press(key))) console.error('[meeting] 단축키를 쓸 수 없음:', combo);
      }
    },
    pickAudio: async () => {
      const r = await dialog.showOpenDialog(win!, { title: '녹음 파일 고르기', buttonLabel: '받아쓰기', properties: ['openFile'], filters: [{ name: '녹음 파일', extensions: AUDIO_EXT }] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickSave: async (name, kind) => {
      const r = await dialog.showSaveDialog(win!, { title: '회의록 저장', defaultPath: path.join(app.getPath('downloads'), name), buttonLabel: '저장', filters: [kind === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: '워드', extensions: ['docx'] }] });
      return r.canceled ? null : (r.filePath ?? null);
    },
    pdf: (html) => htmlToPdf(html, path.join(config.runsDir, 'meeting-tmp')),
    clipboardPng: async () => {
      const item = (await clipboard.read().catch(() => [])).find((x) => x.types.includes('image/png'));
      const png = await item?.getType('image/png').catch(() => null);
      return png ? Buffer.from(await png.arrayBuffer()).toString('base64') : null;
    },
  });
  // 맥이 잠들었다 깨면(뚜껑을 닫은 경우 등) 끊긴 시간을 회의에 남기고 알린다
  let sleptAt: Date | null = null;
  powerMonitor.on('suspend', () => (sleptAt = new Date()));
  powerMonitor.on('resume', () => {
    if (sleptAt) meetingsForQuit?.slept(sleptAt, new Date());
    sleptAt = null;
  });
  // 할 일 기한: 하루 전·그날·지난 뒤 한 번씩 맥 알림(아침 9시부터)
  new DueAlerts(path.join(config.runsDir, 'due-alerts.json'), () => todos.list(), (title, body) => macNotify(title, body, 'chat')).start();

  // 보내기: 내 말을 저장·화면에 띄우면 바로 돌아간다(라노 답은 이벤트로 온다). 라노가 바빠도 보낼 수 있다
  ipcMain.handle(IPC.worksList, async () => works.list());
  ipcMain.handle(IPC.workRename, async (_e, id: unknown, name: unknown) => ({ ok: typeof id === 'string' && typeof name === 'string' && works.rename(id, name) }));
  ipcMain.handle(IPC.workArchive, async (_e, id: unknown, on: unknown) => {
    const ok = typeof id === 'string' && works.archive(id, on === true);
    // 업무를 끝난 것으로 정리하면 그 업무의 할 일도 완료로(화면에서 온 요청이라 사용자가 한 일)
    if (ok && on === true) {
      for (const t of todos.list()) {
        if (t.workId !== id || t.status === 'done') continue;
        try {
          todos.update(t.id, { status: 'done' }, 'user');
        } catch {
          // 할 일을 못 바꿔도 업무 정리는 그대로
        }
      }
    }
    return { ok };
  });
  ipcMain.handle(IPC.send, async (_e, text: unknown, attachments: unknown, workId: unknown) => {
    const t = typeof text === 'string' ? text.trim() : '';
    const list = Array.isArray(attachments) ? (attachments as NewAttachment[]) : [];
    if (!t && !list.length) return { ok: false, message: '보낼 내용이 없어요' };
    const saved = saveAttachments(config.runsDir, list);
    if (!saved.ok) return { ok: false, message: saved.message };
    await rano.send(t || (saved.saved.some((x) => !isImage(x)) ? '(파일만 보냈어요)' : '(그림만 보냈어요)'), saved.saved, undefined, typeof workId === 'string' ? workId : undefined);
    return { ok: true };
  });
  // 앱이 꺼져 답하지 못한 내 말(자동으로 다시 실행하지 않음) · 그 말 다시 보내기
  ipcMain.handle(IPC.unanswered, async () => rano.unanswered().catch(() => []));
  ipcMain.handle(IPC.resend, async (_e, id: unknown) => (typeof id === 'string' && id ? rano.resend(id) : { ok: false, message: '다시 보낼 말을 찾지 못했어요' }));
  ipcMain.handle(IPC.attachmentData, (_e, a: any) => attachmentDataUrl(config.runsDir, { id: String(a?.id ?? ''), mime: String(a?.mime ?? '') }));
  // 붙인 파일 열기: 글 파일은 앱 안 보기 창, 그 밖은 기본 앱(받을 수 있는 종류만 저장돼 있다)
  ipcMain.handle(IPC.attachmentOpen, async (_e, a: any) => {
    const f = attachmentFile(config.runsDir, { id: String(a?.id ?? ''), mime: String(a?.mime ?? ''), ext: String(a?.ext ?? '') });
    if (!f) return { ok: false, message: '파일을 찾지 못했어요' };
    const shown = viewDoc(f, typeof a?.name === 'string' ? a.name.slice(0, 80) : undefined);
    if (shown) return shown;
    const err = await shell.openPath(f);
    return err ? { ok: false, message: '이 파일을 열 앱을 찾지 못했어요' } : { ok: true };
  });
  ipcMain.handle(IPC.missionList, async () => dispatcher.statuses());
  ipcMain.handle(IPC.missionHistory, async (_e, missionId: unknown) => {
    const s = typeof missionId === 'string' ? leaderStores.get(missionId) : undefined;
    return s ? (await s.load()).messages : [];
  });
  ipcMain.handle(IPC.approvalsList, async () => approvals.list());
  ipcMain.handle(IPC.approvalDecide, async (_e, id: unknown, d: any) => {
    if (typeof id !== 'string' || !d || !['approve', 'reject', 'revise'].includes(d.decision)) return;
    approvals.decide(id, {
      decision: d.decision,
      note: typeof d.note === 'string' ? d.note.slice(0, 2000) : undefined,
      rememberFile: d.rememberFile === true,
      // 결정 카드에서 고른 안 (항목 id → 안 key). 승인함이 항목에 있는 안인지 다시 확인한다
      ...(Array.isArray(d.picked) ? { picked: d.picked.filter((x: unknown): x is string => typeof x === 'string').slice(0, 50) } : {}),
      ...(d.choices && typeof d.choices === 'object'
        ? { choices: Object.fromEntries(Object.entries(d.choices).filter(([k, v]) => typeof k === 'string' && typeof v === 'string').slice(0, 20)) as Record<string, string> }
        : {}),
    });
  });
  // 결정 카드의 시안 열기: 그 요청에 붙은 시안 파일만. 누를 때마다 승인 기록의 미션·과제로 그 과제의 시안 폴더를 다시 계산하고,
  // 실제 경로·파일 종류·형식·실행 권한을 확인한 뒤(previewSafety.ts) 확인을 마친 실제 경로만 연다
  const previewCheck = (id: unknown, itemId: unknown, key: unknown): PreviewCheck => {
    const item = approvals.list().find((a) => a.id === id);
    const opt = item?.decisionItems?.find((it) => it.id === itemId)?.options.find((o) => o.key === key);
    if (!item || !opt?.preview) return { ok: false, message: '시안 파일을 찾지 못했어요' };
    return checkPreviewFile(opt.preview, taskDraftsDir(config.runsDir, item.missionId, item.taskId));
  };
  ipcMain.handle(IPC.approvalOpenPreview, async (_e, id: unknown, itemId: unknown, key: unknown) => {
    const c = previewCheck(id, itemId, key);
    if (!c.ok) return { ok: false, message: c.message, ...(c.reveal ? { reveal: true } : {}) };
    const doc = viewDoc(c.path);
    if (doc) return doc;
    const err = await shell.openPath(c.path);
    return err ? { ok: false, message: '시안을 여는 프로그램을 찾지 못했어요', reveal: true } : { ok: true };
  });
  // 막힌 시안을 Finder 에서 위치만 보여 준다(실행하지 않음)
  ipcMain.handle(IPC.approvalRevealPreview, async (_e, id: unknown, itemId: unknown, key: unknown) => {
    const c = previewCheck(id, itemId, key);
    const where = c.ok ? c.path : c.reveal;
    if (!where) return { ok: false, message: c.ok ? '시안 파일을 찾지 못했어요' : c.message };
    shell.showItemInFolder(where);
    return { ok: true };
  });
  ipcMain.handle(IPC.outputsList, async () => outputs.list());
  ipcMain.handle(IPC.openFile, async (_e, p: unknown) => {
    const abs = canOpen(p);
    if (!abs) return { ok: false, message: '이 파일은 열 수 없어요 (작업 폴더 밖이거나 지워진 파일이에요)' };
    const doc = viewDoc(abs);
    if (doc) return doc;
    const err = await shell.openPath(abs);
    return err ? { ok: false, message: '파일을 여는 프로그램을 찾지 못했어요' } : { ok: true };
  });
  // 글 문서(.md·.txt)는 다른 프로그램으로 넘기지 않고 앱 안 보기 창에 띄운다 (0.9.19). 보기 창의 [저장]·[다른 앱으로 열기]는 여기서 내준 표로만 한다
  const DOC_EXTS = new Set(['.md', '.markdown', '.txt']);
  const DOC_MAX = 1_500_000;
  const shownDocs = new Map<string, string>();
  const viewDoc = (abs: string, shownName?: string): { ok: boolean; message?: string } | null => {
    if (!DOC_EXTS.has(path.extname(abs).toLowerCase()) || !win || win.isDestroyed()) return null;
    let text = '';
    let truncated = false;
    try {
      const buf = readFileSync(abs);
      if (buf.subarray(0, 4096).includes(0)) return null; // 글이 아닌 파일
      truncated = buf.length > DOC_MAX;
      text = buf.subarray(0, DOC_MAX).toString('utf-8');
    } catch {
      return { ok: false, message: '파일을 읽지 못했어요' };
    }
    const token = randomUUID();
    shownDocs.set(token, abs);
    for (const k of [...shownDocs.keys()].slice(0, Math.max(0, shownDocs.size - 30))) shownDocs.delete(k);
    emit({ kind: 'viewDoc', token, name: shownName || path.basename(abs), text, ...(truncated ? { truncated: true } : {}) });
    return { ok: true };
  };
  ipcMain.handle(IPC.docAct, async (_e, token: unknown, act: unknown) => {
    const abs = typeof token === 'string' ? shownDocs.get(token) : undefined;
    if (!abs || !existsSync(abs)) return { ok: false, message: '파일을 찾지 못했어요 (지워졌거나 이름이 바뀌었어요)' };
    if (act === 'reveal') {
      shell.showItemInFolder(abs);
      return { ok: true };
    }
    if (act === 'open') {
      const err = await shell.openPath(abs);
      return err ? { ok: false, message: '파일을 여는 프로그램을 찾지 못했어요' } : { ok: true };
    }
    if (act === 'save') {
      const picked = await dialog.showSaveDialog(win!, { title: '다른 곳에 저장', defaultPath: path.join(app.getPath('downloads'), path.basename(abs)), buttonLabel: '저장' });
      if (picked.canceled || !picked.filePath) return { ok: false };
      try {
        await copyFile(abs, picked.filePath);
      } catch {
        return { ok: false, message: '그 자리에 저장하지 못했어요' };
      }
      return { ok: true, message: `${path.basename(picked.filePath)} 로 저장했어요` };
    }
    return { ok: false, message: '알 수 없는 요청이에요' };
  });
  // 앱 안에서 바로 보기(맥의 훑어보기 창). 엑셀·워드·PDF·그림·글을 다른 프로그램을 띄우지 않고 본다
  const peek = (abs: string): { ok: boolean; message?: string } => {
    const doc = viewDoc(abs);
    if (doc) return doc;
    if (!win || win.isDestroyed()) return { ok: false, message: '창을 찾지 못했어요' };
    if (process.platform !== 'darwin') return { ok: false, message: '바로 보기는 맥에서만 돼요. [열기]를 눌러 주세요' };
    win.previewFile(abs, path.basename(abs));
    return { ok: true };
  };
  ipcMain.handle(IPC.peekFile, async (_e, p: unknown) => {
    const abs = canOpen(p);
    if (!abs) return { ok: false, message: '이 파일은 보여 드릴 수 없어요 (작업 폴더 밖이거나 지워진 파일이에요)' };
    return peek(abs);
  });
  // 과제 결과 파일: 그 과제의 결과 폴더 안 문서·표·그림·글만 다룬다
  ipcMain.handle(IPC.taskFiles, async (_e, taskId: unknown) => listTaskFiles(findTaskDir(config.runsDir, taskId)));
  ipcMain.handle(IPC.taskFileAct, async (_e, taskId: unknown, rel: unknown, act: unknown) => {
    const dir = findTaskDir(config.runsDir, taskId);
    if (!dir) return { ok: false, message: '이 과제의 결과 폴더를 찾지 못했어요' };
    if (act === 'folder') {
      const err = await shell.openPath(dir);
      return err ? { ok: false, message: '폴더를 열지 못했어요' } : { ok: true };
    }
    const file = taskFilePath(dir, rel);
    if (!file) return { ok: false, message: '파일을 찾지 못했어요 (지워졌거나 이름이 바뀌었어요)' };
    if (act === 'reveal') {
      shell.showItemInFolder(file);
      return { ok: true };
    }
    if (act === 'save') {
      // 다른 곳에 저장: 사용자가 고른 자리에 사본을 만든다(기본은 다운로드 폴더). 원본은 그대로 둔다
      const picked = await dialog.showSaveDialog(win!, { title: '다른 곳에 저장', defaultPath: path.join(app.getPath('downloads'), path.basename(file)), buttonLabel: '저장' });
      if (picked.canceled || !picked.filePath) return { ok: false };
      try {
        await copyFile(file, picked.filePath);
      } catch {
        return { ok: false, message: '그 자리에 저장하지 못했어요' };
      }
      return { ok: true, message: `${path.basename(picked.filePath)} 로 저장했어요` };
    }
    // 바로 보기·열기는 맥의 다른 프로그램에 넘기므로 형식·실행 권한·바로가기를 다시 확인한다
    const check = checkPreviewFile(file, dir);
    if (!check.ok) return { ok: false, message: check.message.replace(/시안/g, '파일') };
    if (act === 'peek') return peek(check.path);
    if (act === 'open') {
      const doc = viewDoc(check.path);
      if (doc) return doc;
      const err = await shell.openPath(check.path);
      return err ? { ok: false, message: '파일을 여는 프로그램을 찾지 못했어요' } : { ok: true };
    }
    return { ok: false, message: '알 수 없는 요청이에요' };
  });
  ipcMain.handle(IPC.revealFile, async (_e, p: unknown) => {
    const abs = canOpen(p);
    if (!abs) return { ok: false, message: '이 파일은 보여 드릴 수 없어요 (작업 폴더 밖이거나 지워진 파일이에요)' };
    shell.showItemInFolder(abs);
    return { ok: true };
  });
  // 할 일 목록: 화면에서 온 요청은 사용자가 한 일이다(완료 표시 가능). 실패하면 쉬운 문구로 알린다.
  const todoAct = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      emit({ kind: 'error', text: e instanceof Error ? e.message : '할 일을 바꾸지 못했어요', at: new Date().toISOString() });
    }
    return todos.list();
  };
  const STATUS_OK = ['waiting', 'active', 'review', 'hold', 'done'];
  ipcMain.handle(IPC.todosList, async () => todos.list());
  ipcMain.handle(IPC.todosAdd, async (_e, missionId: unknown, title: unknown) =>
    todoAct(() => {
      if (typeof title !== 'string') return;
      todos.add(typeof missionId === 'string' && missionId ? missionId : null, title.slice(0, 500), 'user');
    }),
  );
  ipcMain.handle(IPC.todosUpdate, async (_e, id: unknown, patch: any) =>
    todoAct(() => {
      if (typeof id !== 'string' || !patch || typeof patch !== 'object') return;
      todos.update(
        id,
        {
          ...(typeof patch.title === 'string' ? { title: patch.title.slice(0, 500) } : {}),
          ...(STATUS_OK.includes(patch.status) ? { status: patch.status } : {}),
          ...(typeof patch.due === 'string' ? { due: patch.due } : {}),
          ...(Array.isArray(patch.steps) ? { steps: patch.steps.filter((x: unknown) => typeof x === 'string').slice(0, 12) } : {}),
          ...(Array.isArray(patch.doneSteps) ? { doneSteps: patch.doneSteps.filter((x: unknown) => Number.isInteger(x)) } : {}),
          ...(Array.isArray(patch.undoneSteps) ? { undoneSteps: patch.undoneSteps.filter((x: unknown) => Number.isInteger(x)) } : {}),
        },
        'user',
      );
      // 할 일을 끝내면 그 업무 방도 지난 업무로 접는다(업무 하나가 곧 할 일 하나)
      const after = todos.get(id);
      if (patch.status === 'done' && after?.status === 'done' && after.workId) works.archive(after.workId, true);
    }),
  );
  ipcMain.handle(IPC.todosMove, async (_e, id: unknown, dir: unknown) =>
    todoAct(() => {
      if (typeof id === 'string' && (dir === -1 || dir === 1)) todos.move(id, dir);
    }),
  );
  ipcMain.handle(IPC.todosRemove, async (_e, id: unknown) =>
    todoAct(() => {
      if (typeof id === 'string') todos.remove(id, 'user');
    }),
  );
  // ---- 조직(미션 관리·인재풀) ----
  const orgSafe = async <T>(fn: () => T | Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      console.error('[org] 처리 실패:', e);
      return fallback;
    }
  };
  const fail = (message: string) => ({ ok: false, message });
  ipcMain.handle(IPC.orgMissions, () => orgSafe(() => org.missions(), []));
  ipcMain.handle(IPC.orgPickFolder, async (_e, purpose: unknown, zone: unknown) => {
    const z = zone === 'personal' ? 'personal' : 'work';
    const opts = {
      title: `${purpose === 'ref' ? '참고 폴더 고르기 (읽기 전용)' : '작업 폴더 고르기'} · ${zoneText(config)[z].label} 구역`,
      defaultPath: config.zones?.[z]?.root ?? path.join(homedir(), z),
      properties: ['openDirectory' as const],
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  ipcMain.handle(IPC.orgInspect, (_e, p: unknown, purpose: unknown, zone: unknown, editingId: unknown) =>
    orgSafe(
      () =>
        typeof p === 'string'
          ? org.inspect(p, purpose === 'ref' ? 'ref' : 'target', zone === 'personal' ? 'personal' : 'work', typeof editingId === 'string' ? editingId : undefined)
          : Promise.reject(new Error('경로가 없어요')),
      { path: String(p ?? ''), display: String(p ?? ''), ok: false, problems: ['폴더를 확인하지 못했어요'], warnings: [], isGitRepo: false, ruleFiles: [], secretCandidates: [], deploysOnPush: false, deployHints: [] },
    ),
  );
  ipcMain.handle(IPC.orgCreateMission, (_e, d: any) => orgSafe(() => org.createMission(d), fail('미션을 만들지 못했어요')));
  ipcMain.handle(IPC.orgUpdateMission, (_e, id: unknown, d: any) =>
    orgSafe(() => (typeof id === 'string' ? org.updateMission(id, d) : fail('미션을 찾지 못했어요')), fail('미션을 고치지 못했어요')),
  );
  ipcMain.handle(IPC.orgArchiveMission, (_e, id: unknown, archived: unknown) =>
    orgSafe(() => (typeof id === 'string' ? org.archiveMission(id, archived === true) : fail('미션을 찾지 못했어요')), fail('보관 상태를 바꾸지 못했어요')),
  );
  ipcMain.handle(IPC.orgRoles, () => orgSafe(() => org.roles(), []));
  ipcMain.handle(IPC.orgRole, (_e, name: unknown) => orgSafe(() => (typeof name === 'string' ? org.role(name) : null), null));
  ipcMain.handle(IPC.orgSaveRole, (_e, d: any, originalName: unknown) =>
    orgSafe(() => org.saveRole(d, typeof originalName === 'string' ? originalName : undefined), fail('역할을 저장하지 못했어요')),
  );
  const auth = createAuth(config);
  ipcMain.handle(IPC.authStatus, () => auth.status());
  ipcMain.handle(IPC.authStartLogin, (_e, kind: unknown) => auth.startLogin(kind === 'console' ? 'console' : 'claudeai'));
  ipcMain.handle(IPC.authSubmitCode, (_e, code: unknown) => auth.submitCode(String(code ?? '')));
  ipcMain.handle(IPC.authCancelLogin, () => auth.cancelLogin());
  ipcMain.handle(IPC.authLogout, () => auth.logout());
  ipcMain.handle(IPC.authSaveApiKey, (_e, key: unknown) => auth.saveApiKey(String(key ?? '')));
  ipcMain.handle(IPC.authUseMethod, (_e, m: unknown) => auth.useMethod(m === 'apiKey' ? 'apiKey' : 'max'));
  ipcMain.handle(IPC.authRemoveApiKey, () => auth.removeApiKey());
  ipcMain.handle(IPC.authOpenLoginPage, async (_e, url: unknown) => {
    // 로그인 주소만 연다 (claude.com · claude.ai · anthropic.com)
    try {
      const u = new URL(String(url ?? ''));
      if (u.protocol === 'https:' && /(^|\.)(claude\.com|claude\.ai|anthropic\.com)$/.test(u.hostname)) await shell.openExternal(u.toString());
    } catch {
      // 잘못된 주소는 무시
    }
  });
  app.on('before-quit', (e) => {
    if (!e.defaultPrevented) auth.cancelLogin();
  });
  const setup = createSetup(config, memory);
  ipcMain.handle(IPC.setupStatus, () => setup.status());
  ipcMain.handle(IPC.missionDocs, (_e, id: unknown) => (typeof id === 'string' ? org.missionDocs(id) : []));
  ipcMain.handle(IPC.search, (_e, q: unknown) => searchAll(config, typeof q === 'string' ? q : ''));
  // 휴대폰(텔레그램): 맥이 텔레그램에 먼저 접속하는 방식(들어오는 포트 없음)
  mobile = new TelegramBridge({
    config,
    approvals,
    activity: (text) => emit({ kind: 'activity', text, at: new Date().toISOString() }),
    sendToRano: async (text, list) => {
      const saved = saveAttachments(config.runsDir, list);
      if (!saved.ok) return { ok: false, message: saved.message };
      void rano.send(text, saved.saved, 'mobile');
      return { ok: true };
    },
  });
  mobile.start();
  app.on('before-quit', (e) => {
    if (!e.defaultPrevented) mobile?.stop();
  });
  ipcMain.handle(IPC.mobileStatus, () => mobile!.status());
  ipcMain.handle(IPC.mobileConnect, (_e, t: unknown) => mobile!.connect(String(t ?? '')));
  ipcMain.handle(IPC.mobileDisconnect, () => mobile!.disconnect());
  ipcMain.handle(IPC.mobileOptions, (_e, o: any) => mobile!.setOptions({ ...(typeof o?.allRano === 'boolean' ? { allRano: o.allRano } : {}), ...(typeof o?.approvals === 'boolean' ? { approvals: o.approvals } : {}), ...(typeof o?.keepAwake === 'boolean' ? { keepAwake: o.keepAwake } : {}) }));
  ipcMain.handle(IPC.mobileNewCode, () => mobile!.newPairCode());
  // 스킬 보관함과 문서 도구
  ipcMain.handle('skills:list', () => listSkills());
  ipcMain.handle('skills:read', (_e, n: unknown) => readSkill(String(n ?? '')));
  ipcMain.handle('skills:role-map', () => roleSkills());
  ipcMain.handle('skills:set-role', (_e, role: unknown, names: unknown) => setRoleSkills(String(role ?? ''), Array.isArray(names) ? names.filter((x): x is string => typeof x === 'string') : []));
  ipcMain.handle('skills:preview', (_e, src: unknown) => previewSkill(String(src ?? '')));
  ipcMain.handle('skills:install', (_e, t: unknown) => installSkill(String(t ?? '')));
  ipcMain.handle('skills:remove', (_e, n: unknown) => removeSkill(String(n ?? '')));
  // 외부 연결(MCP)
  ipcMain.handle('connectors:list', () => listConnectors());
  ipcMain.handle('connectors:candidates', () => connectorCandidates());
  ipcMain.handle('connectors:import', (_e, n: unknown) => importConnector(String(n ?? '')));
  ipcMain.handle('connectors:set-secret', (_e, n: unknown, k: unknown, v: unknown) => setConnectorSecret(String(n ?? ''), String(k ?? ''), String(v ?? '')));
  ipcMain.handle('connectors:login', (_e, n: unknown) => loginConnector(String(n ?? '')));
  ipcMain.handle('connectors:remove', (_e, n: unknown) => removeConnector(String(n ?? '')));
  ipcMain.handle('connectors:set-mission', (_e, id: unknown, names: unknown) => setMissionConnectors(String(id ?? ''), Array.isArray(names) ? names.filter((x): x is string => typeof x === 'string') : []));
  ipcMain.handle('tools:status', () => toolsStatus());
  ipcMain.handle('skills:registry', () => registryList());
  ipcMain.handle('skills:auto', () => autoSkills());
  ipcMain.handle('skills:set-auto', (_e, on: unknown) => setAutoSkills(on === true));
  ipcMain.handle('tools:install', (_e, kind: unknown) => installTools(() => undefined, kind === 'browser' ? 'browser' : 'docs'));
  // 맞춤 조각 ① 화면 조각: 넣기·끄기·지우기는 사용자가 화면에서 누를 때만
  ipcMain.handle('widgets:list', () => widgetStore.list());
  ipcMain.handle('widgets:install', (_e, t: unknown) => widgetStore.install(String(t ?? '')));
  ipcMain.handle('widgets:set-on', (_e, id: unknown, on: unknown) => widgetStore.setOn(String(id ?? ''), on === true));
  ipcMain.handle('widgets:remove', (_e, id: unknown) => widgetStore.remove(String(id ?? '')));
  ipcMain.handle('widgets:press', async (_e, id: unknown) => {
    // 혼자 끝내기 단추(0.9.28): 정해 둔 미션 리더에게 바로 맡긴다. 그 과제는 승인 카드 없이 혼자 끝낸다
    const alone = widgetStore.alone(String(id ?? ''));
    if (alone) {
      try {
        await dispatcher.userSend(alone.missionId, aloneTaskText(alone.say));
        return { ok: true, message: '리더에게 바로 맡겼어요. 승인 카드 없이 혼자 끝내요' };
      } catch (e) {
        return { ok: false, message: e instanceof Error && e.message ? e.message : '지금은 맡기지 못했어요' };
      }
    }
    const say = widgetStore.say(String(id ?? ''));
    if (!say) return { ok: false, message: '이 칸에는 보낼 말이 없어요' };
    await rano.send(say, []);
    return { ok: true, message: '라노에게 보냈어요' };
  });
  // 맞춤 조각 ③ 승인 규칙: 지우기·다시 켜기(=푸는 쪽)는 사용자가 조직 탭에서 누를 때만. 라노의 구성안은 조이는 쪽만
  ipcMain.handle('rules:list', () => rules.list());
  ipcMain.handle('rules:add', (_e, id: unknown, kind: unknown, rule: unknown) => rules.add(String(id ?? ''), kind === 'deny' ? 'deny' : 'ask', rule));
  ipcMain.handle('rules:remove', (_e, id: unknown, kind: unknown, name: unknown) => rules.remove(String(id ?? ''), kind === 'deny' ? 'deny' : 'ask', String(name ?? '')));
  ipcMain.handle('rules:shape', (_e, id: unknown, key: unknown, on: unknown) => rules.setShape(String(id ?? ''), String(key ?? ''), on === true));
  ipcMain.handle('rules:install', (_e, t: unknown) => rules.install(String(t ?? '')));
  ipcMain.handle('rolefix:apply', (_e, t: unknown) => roleFixes.apply(String(t ?? '')));
  ipcMain.handle('rolefix:dismiss', (_e, t: unknown) => roleFixes.dismiss(String(t ?? '')));
  ipcMain.handle('skillsave:apply', (_e, t: unknown) => skillSaves.save(String(t ?? '')));
  ipcMain.handle('skillsave:dismiss', (_e, t: unknown) => skillSaves.dismiss(String(t ?? '')));
  // 맞춤 조각 ② 때맞춰 하는 일
  ipcMain.handle('automations:list', () => autos.list());
  ipcMain.handle('automations:install', (_e, t: unknown) => autos.install(String(t ?? '')));
  ipcMain.handle('automations:set-on', (_e, id: unknown, on: unknown) => autos.setOn(String(id ?? ''), on === true));
  ipcMain.handle('automations:presets', () => autos.presets());
  ipcMain.handle('automations:install-preset', (_e, k: unknown) => autos.installPreset(String(k ?? '')));
  ipcMain.handle('automations:remove', (_e, id: unknown) => autos.remove(String(id ?? '')));
  ipcMain.handle(IPC.usageSummary, async () => {
    // 화면을 열 때 사용 한도 % 를 새로 받는다(2분에 한 번까지, 메시지는 보내지 않음)
    await refreshPlanLimits(() => idleEngineSession(config));
    return usageSummary(Object.fromEntries(config.missions.map((m) => [m.id, m.name])));
  });
  ipcMain.handle(IPC.updateCheck, () => {
    if ((config.raw as any)?.updates?.check === false) return { current: app.getVersion(), newer: false, error: '새 버전 확인을 꺼 두었어요 (rano.json updates.check)' };
    return checkForUpdate(app.getAppPath(), app.getVersion());
  });
  // 사용 가이드: 앱에 같이 넣은 GUIDE.md 를 읽어 준다(인터넷 없이 열림)
  ipcMain.handle('guide:read', () => {
    try {
      const text = readFileSync(path.join(app.getAppPath(), 'GUIDE.md'), 'utf-8');
      const slug = repoSlug(app.getAppPath());
      return { ok: true, text, ...(slug ? { url: `https://github.com/${slug}/blob/main/GUIDE.md` } : {}) };
    } catch {
      return { ok: false, text: '' };
    }
  });
  // 이 맥에서 포장한 새 판(미션 작업 폴더의 out 폴더): 찾아서 알리고, 사용자가 누르면 앱을 끄고 바꿔 넣은 뒤 다시 켠다 (localBuild.ts)
  const localBuild = () => {
    if (!app.isPackaged) return null;
    const bundle = runningBundle(app.getPath('exe'));
    const cur = bundle ? readBundleInfo(bundle) : null;
    if (!bundle || !cur) return null;
    const found = findLocalBuild(config.missions.flatMap((m) => m.targets), { bundle, id: cur.id, version: cur.version, builtAt: cur.builtAt });
    return found ? { ...found, bundle } : null;
  };
  const tilde = (p: string) => (p.startsWith(homedir() + path.sep) ? `~${p.slice(homedir().length)}` : p);
  ipcMain.handle(IPC.updateLocal, () => {
    try {
      const b = localBuild();
      return b ? { path: tilde(b.path), version: b.version, builtAt: b.builtAt, current: app.getVersion() } : null;
    } catch {
      return null;
    }
  });
  ipcMain.handle(IPC.updateInstallLocal, async () => {
    const b = localBuild();
    if (!b) return { ok: false, message: '바꿀 새 판을 찾지 못했어요' };
    const r = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['바꾸고 다시 켜기', '취소'],
      defaultId: 1,
      cancelId: 1,
      message: `이 맥에서 포장한 ${b.version} 판으로 바꿀까요?`,
      detail: `새 판: ${tilde(b.path)}\n지금 앱: ${tilde(b.bundle)} (${app.getVersion()})\n\n앱이 꺼졌다가 새 판으로 다시 켜져요. ${meetingsForQuit?.live() ? `지금 녹음 중인 「${meetingsForQuit.live()!.title}」 회의는 여기까지 저장하고 끝내요. ` : ''}진행 중인 과제는 멈추고, 기다리던 승인 카드는 사라져요. 내 데이터는 그대로예요.\n지금 앱은 데이터 폴더의 runs/app-backups 에 한 벌 남겨 둬요(새 판이 켜지지 않으면 그것을 응용 프로그램 폴더로 옮기면 돼요).`,
    });
    if (r.response !== 0) return { ok: false, message: '취소했어요' };
    await meetingsForQuit?.finish();
    try {
      // 예전 앱은 데이터 폴더에 한 벌만 남긴다(새 판이 안 켜질 때 되돌리는 용도). 자리를 못 만들면 남기지 않고 바꾼다
      let keep = '';
      try {
        const dir = path.join(config.runsDir, 'app-backups');
        mkdirSync(dir, { recursive: true });
        keep = path.join(dir, path.basename(b.bundle));
      } catch {
        keep = '';
      }
      spawn('/bin/sh', ['-c', SWAP_SCRIPT, 'rano-swap', String(process.pid), b.path, b.bundle, keep], { detached: true, stdio: 'ignore' }).unref();
    } catch {
      return { ok: false, message: '바꾸기를 시작하지 못했어요' };
    }
    app.quit();
    return { ok: true };
  });
  ipcMain.handle(IPC.openReleasePage, async (_e, url: unknown) => {
    try {
      const u = new URL(String(url ?? ''));
      if (u.protocol === 'https:' && u.hostname === 'github.com') await shell.openExternal(u.toString());
    } catch {
      // 잘못된 주소는 무시
    }
  });
  ipcMain.handle(IPC.settingsSaveProfile, (_e, p: any) => setup.saveProfile(p ?? {}).catch(() => ({ ok: false, message: '저장하지 못했어요' })));
  ipcMain.handle(IPC.settingsSaveZones, (_e, z: any) => setup.saveZones({ work: String(z?.work ?? ''), personal: String(z?.personal ?? '') }).catch(() => ({ ok: false, message: '저장하지 못했어요', needsRestart: false })));
  ipcMain.handle(IPC.settingsSaveModels, (_e, m: any) => setup.saveModels({ rano: m?.rano, repoLeader: m?.repoLeader, image: m?.image }).catch(() => ({ ok: false, message: '저장하지 못했어요' })));
  // Gemini 그림 (0.9.29): 리더 도구 make_image 가 setImageMaker 자리로 부른다
  // D안(2026-12-18): 평소 크롬의 라노 확장으로만 만든다. 연결이 없으면 [크롬 확장 준비] 안내를 돌려준다(예전 라노 전용 크롬은 없앰)
  const extPaths = { appExtDir: path.join(app.getAppPath(), 'chrome-extension'), dataDir: app.getPath('userData'), exe: app.getPath('exe'), home: app.getPath('home') };
  const extBridge = new ExtBridge(extPathsFrom(extPaths).sock);
  extBridge.start().catch(() => undefined);
  if (extensionPrepared(extPaths)) void prepareExtension(extPaths); // 새 판의 중계 프로그램으로 맞추기
  app.on('before-quit', (e) => {
    if (!e.defaultPrevented) void extBridge.stop();
  });
  setImageMaker(pickImageMaker(extBridge));
  ipcMain.handle(IPC.geminiExtStatus, () => ({ ...extBridge.status(), prepared: extensionPrepared(extPaths), folder: extPathsFrom(extPaths).extDir }));
  ipcMain.handle(IPC.geminiExtSetup, async () => {
    const r = await prepareExtension(extPaths);
    if (r.ok && r.folder) {
      clipboard.writeText(r.folder);
      shell.showItemInFolder(r.folder);
    }
    return r;
  });
  ipcMain.handle(IPC.openDataFolder, async () => {
    await shell.openPath(config.rootDir);
  });
  // 오래된 임시 파일 정리(설정 화면): 과제가 도는 미션은 빼고, 14일 넘은 파일만 휴지통으로 옮긴다 (0.9.22)
  const busyMissions = () => dispatcher.statuses().filter((s) => s.running?.length || s.currentTask?.status === 'running').map((s) => s.missionId);
  ipcMain.handle('settings:tmp-scan', () => {
    const r = scanTmp(config.runsDir, 14, busyMissions());
    return { total: mb(r.totalBytes), totalFiles: r.totalFiles, old: mb(r.oldBytes), oldFiles: r.oldFiles.length, days: r.days };
  });
  ipcMain.handle('settings:tmp-clean', async () => {
    const r = scanTmp(config.runsDir, 14, busyMissions());
    let moved = 0;
    let bytes = 0;
    for (const f of r.oldFiles) {
      try {
        const size = statSync(f).size;
        await shell.trashItem(f);
        moved++;
        bytes += size;
      } catch {
        // 못 옮긴 파일은 그대로 둔다
      }
    }
    return { ok: true, message: moved ? `${r.days}일 넘은 임시 파일 ${moved}개(${mb(bytes)})를 휴지통으로 옮겼어요.${moved < r.oldFiles.length ? ` ${r.oldFiles.length - moved}개는 옮기지 못해 그대로 뒀어요.` : ''}` : '옮길 파일이 없어요.' };
  });
  ipcMain.handle(IPC.setupCheckFolder, (_e, zone: unknown, p: unknown) => setup.checkFolder(zone === 'personal' ? 'personal' : 'work', String(p ?? '')));
  ipcMain.handle(IPC.setupPickFolder, async (_e, zone: unknown, current: unknown) => {
    const z = zone === 'personal' ? 'personal' : 'work';
    const cur = typeof current === 'string' && current.trim() ? current.trim().replace(/^~(?=\/|$)/, homedir()) : homedir();
    const opts = {
      title: `${zoneText(config)[z].label} 구역 폴더 고르기`,
      defaultPath: existsSync(cur) ? cur : homedir(),
      properties: ['openDirectory' as const, 'createDirectory' as const],
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  ipcMain.handle(IPC.setupSave, async (_e, input: any) => {
    try {
      return await setup.save(input);
    } catch {
      return { ok: false, message: '설정을 저장하지 못했어요. 잠시 뒤 다시 해 주세요', needsRestart: false };
    }
  });
  ipcMain.handle('office:weather', (_e, lat: unknown, lon: unknown) => fetchWeather(lat, lon));
  ipcMain.handle(IPC.appSettings, () => {
    const raw = (config.raw ?? {}) as { roleLabels?: unknown };
    const roleLabels: Record<string, string> = {};
    if (raw.roleLabels && typeof raw.roleLabels === 'object')
      for (const [k, v] of Object.entries(raw.roleLabels as Record<string, unknown>)) if (typeof v === 'string' && v.trim()) roleLabels[k] = v.trim().slice(0, 30);
    const model = (id: string) => ({ kind: modelKindOf(id), id });
    return { roleLabels, zones: zoneText(config), version: app.getVersion(), models: { rano: model(config.models.rano), repoLeader: model(config.models.repoLeader), image: imageAIFrom(config.raw), versions: MODEL_VERSIONS.map((v) => ({ ...v })) } };
  });
  ipcMain.handle(IPC.orgRestart, async () => {
    if (!(await finishMeetingFirst('앱을 다시 시작하면 녹음도 끝나요.'))) return;
    // 기다리던 과제는 대기열 기록으로 다음 실행 때 이어 간다 (before-quit 에서 정리)
    app.relaunch();
    app.quit();
  });

  ipcMain.handle(IPC.missionStop, async (_e, missionId: unknown, taskId: unknown) =>
    typeof missionId === 'string' ? dispatcher.stop(missionId, typeof taskId === 'string' ? taskId : undefined) : { ok: false, message: '미션을 찾지 못했어요' },
  );

  ipcMain.handle(IPC.missionSend, async (_e, missionId: unknown, text: unknown, attachments: unknown, fromChat: unknown, workId: unknown) => {
    const t = typeof text === 'string' ? text.trim() : '';
    const list = Array.isArray(attachments) ? (attachments as NewAttachment[]) : [];
    if (typeof missionId !== 'string' || (!t && !list.length)) return { ok: false, message: '보낼 내용이 없어요' };
    const saved = saveAttachments(config.runsDir, list);
    if (!saved.ok) return { ok: false, message: saved.message };
    if (!config.missions.some((m) => m.id === missionId)) return { ok: false, message: '그 미션을 찾지 못했어요' };
    // 라노 대화 화면에서 리더에게 바로 보낸 말은 그 대화에도 내 말로 남긴다(라노가 답할 말은 아님)
    // 리더에게 바로 시킨 일도 업무에 단다: 업무 방에서 보냈으면 그 업무, 아니면 지시문으로 이름을 지어 새 업무
    const body = t || (saved.saved.some((x) => !isImage(x)) ? '(파일만 보냈어요)' : '(그림만 보냈어요)');
    // 업무 방 밖에서 보냈는데 그 미션에 내 답을 기다리는 카드가 한 업무에만 있으면, 그 카드에 대한 말로 보고 그 업무에 단다 (0.9.16)
    const waitingWorks = [...new Set(approvals.list().filter((a) => a.status === 'pending' && a.missionId === missionId).map((a) => works.byTask(a.taskId)?.id).filter((x): x is string => !!x))];
    const work = works.get(typeof workId === 'string' ? workId : undefined) ?? (waitingWorks.length === 1 ? works.get(waitingWorks[0]) : undefined) ?? works.create(nameFromTask(taskTitle(body)), missionId);
    if (fromChat === true) {
      const mine: ChatMessage = { id: randomUUID(), role: 'user', text: body, at: new Date().toISOString(), toMission: missionId, ...(saved.saved.length ? { attachments: saved.saved } : {}) };
      try {
        works.linkMsgs(work.id, [mine.id]);
        await store.append(mine);
        emit({ kind: 'message', message: mine });
      } catch {
        // 대화에 남기지 못해도 지시는 전한다
      }
    }
    await dispatcher.userSend(missionId, body, saved.saved, work.id);
    return { ok: true };
  });

  win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: '라노 OS',
    backgroundColor: '#f7f7f5',
    webPreferences: {
      preload: path.join(here, '..', 'preload', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // 온라인 회의: 이 앱 화면이 부탁할 때만 컴퓨터에서 나는 소리를 준다(화면 그림은 이 창의 것이라 쓰지 않고 버린다)
  win.webContents.session.setDisplayMediaRequestHandler((req, done) => {
    if (win && req.frame && req.frame === win.webContents.mainFrame && req.audioRequested) done({ video: req.frame, audio: 'loopback' });
    else done(null);
  });
  win.on('close', (e) => {
    if (!meetingsForQuit?.live()) return;
    e.preventDefault();
    void finishMeetingFirst('창을 닫으면 앱이 꺼지고 녹음도 끝나요.').then((ok) => ok && app.quit());
  });
  win.on('closed', () => (win = null));
  await win.loadFile(path.join(here, '..', 'renderer', 'index.html'));

  // 화면이 뜬 뒤에 지난번 기다리던 과제를 이어 간다 (현황판·할 일에 바로 보이도록)
  dispatcher.resumePending();

  // 설정 파일을 앱 밖에서 고쳐 새로 믿는 미션이 된 것이 있으면 결정로그에 남기고 라노에게 알린다 (trustLog.ts, T3-B)
  try {
    const t = checkTrustAtStart({ raw: config.raw, rootDir: config.rootDir, runsDir: config.runsDir, date: today() });
    if (t.found.length || t.changed.length) {
      const parts = [
        ...(t.found.length ? [`앱 밖에서 믿는 미션이 됨: ${t.found.map((m) => m.name).join(', ')}`] : []),
        ...(t.changed.length ? [`앱 밖에서 믿는 미션의 작업 폴더·DB 읽기 설정이 바뀜: ${t.changed.map((m) => m.name).join(', ')}`] : []),
      ];
      emit({ kind: 'activity', text: `${parts.join(' / ')} (결정로그에 남김)`, at: new Date().toISOString() });
      void rano.notify(trustNoticeText(t.found, t.changed), 'direct').catch(() => undefined);
    }
  } catch (e) {
    console.error('[trust] 믿는 미션 확인 실패:', e);
  }
}

app.whenReady().then(boot);
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (e.defaultPrevented) return; // 녹음 중이라 멈춤
  autosForQuit?.stop();
  meetingsForQuit?.close();
  dispatcherForQuit?.shutdown();
  for (const l of leadersForQuit) l.close?.();
});
