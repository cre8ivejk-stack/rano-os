// 화면에서 쓰는 window.rano 타입. renderer 는 src/shared 를 불러올 수 없어 src/shared/types.ts 에서 복제했다.
// types.ts 의 대화·미션·이벤트·RanoApi 가 바뀌면 여기도 같이 고친다.

type ChatRole = 'user' | 'rano' | 'leader';

interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  at: string; // ISO 시각
  attachments?: ChatAttachment[];
  via?: 'mobile'; // 휴대폰(텔레그램)에서 보낸 말
  replyTo?: string[]; // 라노 답: 이 답이 답한 내 말 id (묶어 답하면 여럿)
  todoIds?: string[]; // 라노 답: 이 답이 다룬 할 일 id
  form?: 'ack' | 'report';
  mission?: string;
  report?: { title: string; ok: boolean; taskId?: string };
  choices?: string[];
  toMission?: string;
}

interface Work {
  id: string;
  name: string;
  missionId?: string;
  color: number;
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
  taskIds: string[];
  msgIds: string[];
}

type MemberState = 'idle' | 'working' | 'reviewing' | 'done';

interface MemberStatus {
  role: string;
  state: MemberState;
  task?: string;
  taskId?: string;
  updatedAt: string;
}

interface MissionTask {
  id: string;
  title: string;
  from: 'rano' | 'user';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt?: string;
  report?: string;
  stoppedByRejection?: boolean;
  stoppedByUser?: boolean;
  stats?: TaskStats;
}
interface TaskStats {
  costUsd?: number;
  tokens?: number;
  cards?: number;
}

interface ActivityItem {
  at: string;
  who: string;
  text: string;
}

interface MissionStatus {
  missionId: string;
  name: string;
  leaderState: 'idle' | 'working';
  currentTask: MissionTask | null;
  running?: MissionTask[]; // 같은 미션에서 동시에 진행 중인 과제들
  members: MemberStatus[];
  pendingApprovals: number;
  recent: ActivityItem[];
  queued?: { title: string; from: 'rano' | 'user'; queuedAt: string; resumed?: boolean }[];
}

/** 라노가 쓰는 중인 답 화면의 회색 줄 하나 */
interface LiveStep {
  text: string;
  tone: 'said' | 'doing' | 'done';
}

type RanoUiEvent =
  | { kind: 'status'; status: 'idle' | 'thinking'; turn?: number; label?: string; users?: string[]; mobile?: boolean }
  | { kind: 'message'; message: ChatMessage; turn?: number; mobile?: boolean; queued?: boolean; waitFor?: string }
  | { kind: 'activity'; text: string; at: string; missionId?: string }
  | { kind: 'error'; text: string; at: string; missionId?: string; turn?: number; mobile?: boolean }
  | { kind: 'live'; turn: number; text: string; steps: LiveStep[]; label?: string }
  | { kind: 'report'; missionId: string; missionName: string; ok: boolean; firstLine: string; at: string }
  | { kind: 'mission'; status: MissionStatus }
  | { kind: 'leaderMessage'; missionId: string; message: ChatMessage }
  | { kind: 'approvals'; items: ApprovalRequest[] }
  | { kind: 'outputs'; items: TaskOutput[] }
  | { kind: 'viewDoc'; token: string; name: string; text: string; truncated?: boolean }
  | { kind: 'navigate'; tab: 'chat' | 'board' | 'approvals' | 'outputs' | 'meetings' }
  | { kind: 'todos'; items: TodoItem[] }
  | { kind: 'works'; items: Work[] }
  | { kind: 'orgProposal'; proposal: MissionProposal; at: string }
  | { kind: 'orgOpenProposal'; proposal: MissionProposal }
  | { kind: 'skillSuggest'; need: string; items: SkillSuggestion[]; at: string }
  | { kind: 'widgets'; items: WidgetView[] }
  | { kind: 'widgetProposal'; proposal: WidgetProposal; at: string }
  | { kind: 'automations'; items: AutomationView[] }
  | { kind: 'automationProposal'; proposal: AutomationProposal; at: string }
  | { kind: 'rules'; items: MissionRulesView[] }
  | { kind: 'ruleProposal'; proposal: RuleProposal; at: string }
  | { kind: 'roleFixProposal'; proposal: RoleFixProposal; at: string }
  | { kind: 'skillSaveProposal'; proposal: SkillSaveProposal; at: string };

// ---------- 맞춤 조각 ② 때맞춰 하는 일 (0.9.24) ----------
// 계기 하나에 정해진 행동 하나. 코드가 아닌 설정 글이고, 행동은 앱이 정한 세 가지뿐이다.
/** 계기: 리더 보고 도착 / 승인 카드 올라옴 / 업무 끝남(사용자가 정리) / 매일 정해진 시각 */
type AutoTrigger = 'report' | 'approval' | 'workDone' | 'daily';
/** 행동: 라노에게 정해진 말(앱 알림으로 감, 하루 20번까지) / 휴대폰 알림 / 할 일 만들기 */
type AutoAction = 'tellRano' | 'phone' | 'todo';
/** 때맞춰 하는 일 하나의 설정 (데이터 폴더 automations/<id>.json) */
interface AutomationSpec {
  id: string; // 영문 소문자·숫자·- (앱이 만든다)
  title: string; // 이름 (40자)
  trigger: AutoTrigger;
  missionId?: string; // 한 미션의 일에만 (daily 에는 못 씀)
  time?: string; // daily 일 때 'HH:MM' (이 맥의 시각). 하루 여러 번이면 쉼표로 4개까지 'HH:MM,HH:MM'
  action: AutoAction;
  text: string; // 라노에게 보낼 말 / 알림 글 / 할 일 제목 (200자)
  on: boolean;
  createdAt: string;
}
/** 화면에 보일 때맞춰 하는 일 하나 */
interface AutomationView {
  id: string;
  title: string;
  on: boolean;
  when: string; // 계기를 쉬운 말로 (예: "미션 '이름'의 리더 보고가 도착하면", "매일 09:00 에")
  does: string; // 행동을 쉬운 말로 (예: "라노에게 “…”라고 말해요 (하루 20번까지)")
  todayCount: number; // 오늘 실행한 횟수
  lastRunAt?: string;
  lastNote?: string; // 마지막 결과 한 줄 (예: "오늘 한도 20번을 다 써서 건너뛰었어요")
}
/** 라노가 만든 구성안 (대화 카드). 넣기 전에는 아무것도 저장하지 않는다 */
interface AutomationProposal {
  token: string;
  spec: AutomationSpec;
  view: AutomationView;
  why: string;
}

// ---------- 맞춤 조각 ③ 승인 규칙 (0.9.24) ----------
// 미션마다 더 조이는 규칙(꼭 묻기·막기)과, 믿는 미션이 묻지 않는 꼴을 다시 묻게 끄는 스위치. 새로 푸는 규칙은 없다.
/** 맞춤 규칙이 보는 대상: 명령 실행 / 파일 쓰기·고치기 / 파일 읽기·찾기 / 외부 연결 도구 */
type UserRuleTool = 'bash' | 'write' | 'read' | 'connector';
interface UserRule {
  name: string; // 규칙 이름 (40자, 카드에 "맞춤 규칙: 이름"으로 보임)
  tool: UserRuleTool;
  pattern: string; // bash: 명령 글에 든 낱말(* 는 아무 글자) / write·read: 경로 꼴(* ** 사용) / connector: 도구 이름 꼴 (120자)
}
/** rano.json 미션의 approvalRules */
interface MissionApprovalRules {
  ask: UserRule[]; // 꼭 묻기: 묻지 않고 지나갈 일도 승인 카드로
  deny: UserRule[]; // 막기
  off: string[]; // 다시 묻게 끈 "묻지 않는 꼴" 열쇠 (믿는 미션에서만 뜻이 있음)
}
/** 화면에 보일 미션 하나의 승인 규칙 */
interface MissionRulesView {
  missionId: string;
  missionName: string;
  trusted: boolean; // 믿는 미션인지 (스위치는 믿는 미션에만 보인다)
  ask: UserRule[];
  deny: UserRule[];
  shapes: { key: string; label: string; hint: string; on: boolean }[]; // 묻지 않는 꼴 (on=지금처럼 묻지 않음, off=다시 물음)
  pending?: string; // 도는 과제가 있어 끝난 뒤 반영될 때의 안내
}
/** 요령 고침안 (대화 카드): 역할 글 본문·팀 표를 고치자는 안 (0.9.33) */
interface RoleFixProposal {
  token: string;
  missionId: string;
  missionName: string;
  target: string;
  targetLabel: string;
  sharedWith: string[];
  before: string;
  after: string;
  why: string;
  evidence: string;
  from: 'rano' | 'leader';
}
/** 스킬 저장 제안 (대화 카드): 잘 끝난 일의 방법을 스킬로 남기자는 안 */
interface SkillSaveProposal {
  token: string;
  missionId: string;
  missionName: string;
  name: string;
  description: string;
  skillMd: string;
  why: string;
  evidence: string;
}
/** 라노가 만든 승인 규칙 구성안 (대화 카드). 조이는 쪽만 제안할 수 있다 */
interface RuleProposal {
  token: string;
  missionId: string;
  missionName: string;
  kind: 'ask' | 'deny' | 'shapeOff';
  rule?: UserRule; // ask·deny
  shapeKey?: string; // shapeOff
  shapeLabel?: string;
  summary: string; // 쉬운 말 한 줄 (예: "명령에 ‘npm publish’ 가 들면 꼭 물어요")
  why: string;
}

// ---------- 맞춤 조각 ① 화면 조각 (0.9.24) ----------
// 사용자가 라노에게 말해 만드는 작은 보기 칸. 코드가 아닌 설정 글이고, 앱이 정한 자료·부품만 쓴다(읽기만).
/** 화면 조각이 읽을 수 있는 자료 */
type WidgetSource = 'works' | 'todos' | 'approvals' | 'outputs' | 'missions' | 'usage';
/** 화면 조각 하나의 설정 (데이터 폴더 widgets/<id>.json) */
interface WidgetSpec {
  id: string; // 영문 소문자·숫자·- (앱이 만든다)
  title: string; // 칸 제목 (40자)
  part: 'count' | 'list' | 'text'; // 숫자 하나 / 목록 / 고정 글
  source?: WidgetSource; // count·list 일 때 읽는 자료
  missionId?: string; // 한 미션 것만 볼 때
  status?: string[]; // 자료마다 정해진 상태 이름만 (앱이 검사)
  days?: number; // 최근 며칠 것만 (1~90)
  limit?: number; // 목록 줄 수 (1~10, 기본 5)
  text?: string; // part 가 text 일 때 본문 (400자)
  button?: { label: string; say: string; alone?: boolean; missionId?: string }; // 누르면 라노에게 보내는 정해진 말 (label 20자, say 200자)
  on: boolean; // 화면에 보일지
  createdAt: string;
}
/** 화면에 그릴 조각 하나 (앱이 자료를 읽어 채운 모습) */
interface WidgetView {
  id: string;
  title: string;
  part: 'count' | 'list' | 'text';
  on: boolean;
  reads: string; // 무엇을 읽는지 쉬운 말 한 줄 (예: "미션 ‘이름’의 확인할 보고, 최근 7일")
  count?: number;
  rows?: { text: string; sub?: string }[];
  more?: number; // 목록에 다 못 보인 줄 수
  text?: string;
  button?: { label: string; say: string; alone?: boolean; missionId?: string };
  note?: string; // 자료를 못 읽었을 때 쉬운 안내
}
/** 라노가 만든 화면 조각 구성안 (대화 카드). 넣기 전에는 아무것도 저장하지 않는다 */
interface WidgetProposal {
  token: string;
  spec: WidgetSpec;
  view: WidgetView; // 지금 자료로 채운 미리 보기
  why: string; // 라노가 적은 이유 한 줄
}

type Zone = 'work' | 'personal';
type Weather = 'clear' | 'cloud' | 'rain' | 'snow'; // 현황판 사무실 창밖에 보일 날씨

/** 처음 켰을 때 안내 */
/** Claude 계정 연결 상태 */
interface AuthStatus {
  method: 'max' | 'apiKey'; // 지금 일할 때 쓰는 방식
  loggedIn: boolean; // 이 맥의 Claude 계정 로그인
  account?: { kind: 'subscription' | 'console'; email?: string; orgName?: string; plan?: string; expiresAt?: string };
  apiKeySaved: boolean;
  apiKeyHint?: string; // 끝 4자리
  error?: string;
}
type AuthResult = { ok: boolean; message: string };

/** 새 버전 확인 결과 */
interface UpdateInfo {
  current: string;
  latest?: string;
  newer: boolean;
  url?: string; // 배포본 페이지
  notes?: string; // 바뀐 내용 (배포본 설명)
  publishedAt?: string;
  error?: string;
}

/** 대화 첨부 그림 */
interface ChatAttachment {
  id: string; // 12자리
  name: string; // 원래 파일 이름 (없으면 '캡처')
  mime: string; // image/png 등
  marked?: boolean; // 사용자가 펜·네모·화살표·번호로 표시한 그림
  ext?: string; // 그림이 아닌 파일일 때: 확장자(pdf, xlsx …)
  size?: number; // 그림이 아닌 파일일 때: 크기(바이트)
}
/** 화면에서 보낼 새 그림 (base64) */
interface NewAttachment {
  name: string;
  mime: string;
  data: string;
  marked?: boolean;
}

/** 현황판 사용량 보기 */
interface UsageSummary {
  weekStart: string;
  rows: { who: string; name: string; weekRuns: number; weekTokens: number; weekCost: number; todayRuns: number; todayTokens: number; todayCost: number }[];
  days: { date: string; tokens: number }[]; // 최근 7일
  limits: { type: string; status?: string; utilization?: number; pct?: boolean; expired?: boolean; resetsAt?: string; at?: string }[]; // 구독 사용 한도 (엔진이 알려 준 최신값). pct: utilization 이 0~100 % 값. expired: 다시 채워지는 시각이 지나 값이 지난 구간 것
}

/** 미션 기록 보기: 미션 홈의 문서 하나 */
interface MissionDoc {
  file: string; // 미션 홈 기준 (charter.md, memory/결정로그.md …)
  label: string; // 화면 이름
  content: string;
  updatedAt?: string;
}

/** 지난 일 찾기 결과 하나 */
interface SearchHit {
  kind: 'rano' | 'leader' | 'output' | 'approval' | 'meeting';
  meetingId?: string;
  line?: number;
  missionId?: string;
  missionName?: string;
  who: string;
  title: string;
  snippet: string; // 찾은 낱말 주변
  text: string; // 전체 (펼쳐 보기)
  at?: string;
}

/** 휴대폰(텔레그램) 연결 상태 */
interface MobileStatus {
  connected: boolean; // 봇 토큰이 있음
  paired: boolean; // 휴대폰 대화방과 짝지음
  running: boolean;
  botName?: string;
  pairedName?: string;
  pairCode?: string; // 짝짓기 전에만
  allRano: boolean; // 라노의 답을 모두 휴대폰으로도
  approvals: boolean; // 승인 요청 알림
  keepAwake: boolean; // 잠자기 막기 설정
  keepingAwake: boolean; // 지금 실제로 막고 있는지
  error?: string;
}

/** 스킬 보관함 */
interface ConnectorInfo {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  url?: string;
  missingSecrets: string[];
  label: string;
  command: string;
  args: string[];
  envNames: string[];
  secretEnv: string[];
  usedBy: string[];
  from?: string;
  state?: 'ok' | 'needsAuth' | 'failed'; // 리더가 마지막으로 과제를 시작할 때 본 연결 상태
  stateAt?: string;
}
interface ConnectorCandidate {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  url?: string;
  command: string;
  args: string[];
  envNames: string[];
  imported: boolean;
}
interface SkillInfo {
  name: string;
  description: string;
  builtin: boolean; // 라노 OS 기본 스킬
  files: number;
  hasScripts: boolean;
  usedBy: string[]; // 이 스킬을 쓰는 역할
  made?: boolean; // 스킬 저장 제안 카드로 직접 만든 스킬
}
interface SkillPreview {
  token: string;
  name: string;
  description: string;
  source: string;
  files: { path: string; size: number; script: boolean }[];
  skillMd: string;
  license?: string;
  exists: boolean; // 같은 이름이 이미 있음(바꿔 넣게 됨)
  builtin: boolean; // 기본 스킬과 같은 이름(넣을 수 없음)
}
interface ToolsStatus {
  installed: boolean;
  installing: boolean;
  packages: { name: string; version?: string }[];
  python?: string;
  browser?: boolean; // 웹 화면 확인 도구(playwright·chromium)
  log?: string; // 설치 중 마지막 줄
}

/** 추천 스킬 하나 */
interface SkillSuggestion {
  name: string;
  url: string;
  license: string;
  why: string;
  installed: boolean;
  matched: string[]; // 하려는 일에서 맞은 낱말
}

interface SetupStatus {
  needed: boolean; // 안내를 띄워야 하는지 (처음 쓰는 사람)
  dataDir: string; // 데이터 폴더 (~ 로 줄임)
  profile: { name: string; callName: string; org: string; job: string; devLevel: string };
  zones: Record<Zone, { label: string; root: string; exists: boolean }>;
}
interface SetupInput {
  profile: { name: string; callName: string; org: string; job: string; devLevel: 'none' | 'some' | 'dev' | string };
  zones: Record<Zone, string>; // 절대 경로 또는 ~ 경로
}
interface SetupFolderCheck {
  ok: boolean;
  path: string;
  display: string;
  exists: boolean;
  problem?: string;
}

interface AppSettings {
  roleLabels: Record<string, string>;
  zones: Record<Zone, { label: string; root: string }>;
  version: string;
  models: ModelSettings;
}

interface ModelSettings {
  rano: { kind: 'opus' | 'sonnet' | 'fable' | 'other'; id: string };
  repoLeader: { kind: 'opus' | 'sonnet' | 'fable' | 'other'; id: string };
  image?: 'gemini' | 'off';
  versions?: { kind: 'opus' | 'sonnet' | 'fable'; id: string; label: string }[]; // 고를 수 있는 버전 목록
}

interface MissionProposal {
  id: string;
  createdAt: string;
  name: string;
  goal: string;
  zone: Zone;
  target?: string;
  targetNote?: string;
  readonlyRefs: string[];
  roles: string[];
  reviewerRoles: string[];
  newRoles: RoleDraft[];
  reason: string;
}

type ApprovalKind =
  | 'teamPlan'
  | 'decision'
  | 'write'
  | 'outsideWrite'
  | 'commit'
  | 'delete'
  | 'db'
  | 'deploy'
  | 'external'
  | 'numbers'
  | 'reverseDecision'
  | 'estimate'
  | 'command'
  | 'bundle'
  | 'other';

interface BundleFile {
  rel: string;
  abs: string;
  draft: string;
  change?: FileChange;
}

/** 파일 쓰기 승인: 바뀌기 전·후 내용 (비밀로 보이는 줄은 가림) */
interface FileChange {
  before: string; // 지금 내용 (새 파일이면 '')
  after: string; // 바뀐 뒤 내용
  isNew: boolean;
  truncated?: boolean; // 너무 커서 앞부분만
}

interface ApprovalRequest {
  id: string;
  missionId: string;
  taskId?: string;
  who: string;
  kind: ApprovalKind;
  title: string;
  what: string;
  why: string;
  recommendation: string;
  detail?: string;
  filePath?: string;
  change?: FileChange;
  bundle?: BundleFile[];
  picked?: string[];
  status: 'pending' | 'approved' | 'rejected' | 'revise' | 'expired';
  decisionNote?: string;
  rememberFile?: boolean;
  rememberKey?: string;
  rememberLabel?: string;
  tool?: string; // 요청을 만든 도구. 'Bash' 면 "다시 묻지 않기" 체크 칸을 띄우지 않는다
  createdAt: string;
  decidedAt?: string;
  decisionItems?: DecisionItem[];
  planGate?: boolean;
  choices?: Record<string, string>;
}

interface ApprovalDecision {
  decision: 'approve' | 'reject' | 'revise';
  note?: string;
  rememberFile?: boolean;
  choices?: Record<string, string>;
  picked?: string[];
}

interface DecisionOption {
  key: string;
  label: string;
  detail?: string;
  preview?: string;
}
interface DecisionItem {
  id: string;
  question: string;
  options: DecisionOption[];
  recommended: string;
}

interface TaskOutput {
  taskId: string;
  missionId: string;
  title: string;
  from: 'rano' | 'user';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt?: string;
  leaderReport?: string;
  reviewReports: { role: string; text: string; at: string }[];
  changedFiles: { path: string; change: 'added' | 'modified' | 'deleted'; rel?: string; folder?: string }[];
  stats?: TaskStats;
  stoppedByUser?: boolean;
}

interface RanoApi {
  loadHistory(): Promise<ChatMessage[]>;
  send(text: string, attachments?: NewAttachment[], workId?: string): Promise<{ ok: boolean; message?: string }>;
  worksList(): Promise<Work[]>;
  workRename(id: string, name: string): Promise<{ ok: boolean }>;
  workArchive(id: string, on: boolean): Promise<{ ok: boolean }>;
  unanswered(): Promise<string[]>; // 앱이 꺼져 답하지 못한 내 말 id
  resend(messageId: string): Promise<{ ok: boolean; message?: string }>;
  attachmentData(a: ChatAttachment): Promise<string | null>;
  attachmentOpen(a: ChatAttachment): Promise<{ ok: boolean; message?: string }>;
  onEvent(cb: (e: RanoUiEvent) => void): () => void;
  missionList(): Promise<MissionStatus[]>;
  missionHistory(missionId: string): Promise<ChatMessage[]>;
  missionSend(missionId: string, text: string, attachments?: NewAttachment[], fromChat?: boolean, workId?: string): Promise<{ ok: boolean; message?: string }>;
  missionStop(missionId: string, taskId?: string): Promise<{ ok: boolean; message?: string }>;
  approvalsList(): Promise<ApprovalRequest[]>;
  approvalDecide(id: string, decision: ApprovalDecision): Promise<void>;
  approvalOpenPreview(id: string, itemId: string, optionKey: string): Promise<{ ok: boolean; message?: string; reveal?: boolean }>;
  approvalRevealPreview(id: string, itemId: string, optionKey: string): Promise<{ ok: boolean; message?: string }>;
  outputsList(): Promise<TaskOutput[]>;
  openFile(absPath: string): Promise<{ ok: boolean; message?: string }>;
  revealFile(absPath: string): Promise<{ ok: boolean; message?: string }>;
  peekFile(absPath: string): Promise<{ ok: boolean; message?: string }>;
  taskFiles(taskId: string): Promise<TaskFile[]>;
  taskFileAct(taskId: string, rel: string, act: TaskFileAct): Promise<{ ok: boolean; message?: string }>;
  docAct(token: string, act: 'save' | 'open' | 'reveal'): Promise<{ ok: boolean; message?: string }>;
  orgMissions(): Promise<MissionSummary[]>;
  orgPickFolder(purpose: 'target' | 'ref', zone: Zone): Promise<string | null>;
  orgInspect(absPath: string, purpose: 'target' | 'ref', zone: Zone, editingId?: string): Promise<FolderInspection>;
  orgCreateMission(draft: MissionDraft): Promise<AdminResult>;
  orgUpdateMission(id: string, draft: MissionDraft): Promise<AdminResult>;
  orgArchiveMission(id: string, archived: boolean): Promise<AdminResult>;
  orgRoles(): Promise<RoleInfo[]>;
  orgRole(name: string): Promise<RoleInfo | null>;
  orgSaveRole(draft: RoleDraft, originalName?: string): Promise<AdminResult>;
  orgRestart(): Promise<void>;
  appSettings(): Promise<AppSettings>;
  authStatus(): Promise<AuthStatus>;
  authStartLogin(kind: 'claudeai' | 'console'): Promise<{ ok: boolean; url?: string; message?: string }>;
  authSubmitCode(code: string): Promise<AuthResult>;
  authCancelLogin(): Promise<void>;
  authLogout(): Promise<AuthResult>;
  authSaveApiKey(key: string): Promise<AuthResult>;
  authUseMethod(method: 'max' | 'apiKey'): Promise<AuthResult>;
  authRemoveApiKey(): Promise<AuthResult>;
  authOpenLoginPage(url: string): Promise<void>;
  settingsSaveProfile(profile: SetupInput['profile']): Promise<AuthResult>;
  settingsSaveZones(zones: Record<Zone, string>): Promise<{ ok: boolean; message: string; needsRestart: boolean }>;
  settingsSaveModels(models: { rano: string; repoLeader: string; image?: string }): Promise<{ ok: boolean; message: string }>;
  geminiExtStatus(): Promise<{ connected: boolean; version: string | null; prepared: boolean; folder: string }>;
  geminiExtSetup(): Promise<{ ok: boolean; message: string; folder?: string }>;
  openDataFolder(): Promise<void>;
  updateCheck(): Promise<UpdateInfo>;
  openReleasePage(url: string): Promise<void>;
  updateLocal(): Promise<{ path: string; version: string; builtAt: number; current: string } | null>;
  updateInstallLocal(): Promise<{ ok: boolean; message?: string }>;
  guideRead(): Promise<{ ok: boolean; text: string; url?: string }>;
  mobileStatus(): Promise<MobileStatus>;
  mobileConnect(token: string): Promise<{ ok: boolean; message: string }>;
  mobileDisconnect(): Promise<{ ok: boolean; message: string }>;
  mobileOptions(o: { allRano?: boolean; approvals?: boolean; keepAwake?: boolean }): Promise<void>;
  mobileNewCode(): Promise<void>;
  skillsList(): Promise<SkillInfo[]>;
  skillRead(name: string): Promise<{ name: string; description: string; body: string; files: string[] } | null>;
  roleSkills(): Promise<Record<string, string[]>>;
  setRoleSkills(role: string, names: string[]): Promise<{ ok: boolean; message: string }>;
  skillPreview(source: string): Promise<{ ok: true; preview: SkillPreview } | { ok: false; message: string }>;
  skillInstall(token: string): Promise<{ ok: boolean; message: string; name?: string }>;
  skillRemove(name: string): Promise<{ ok: boolean; message: string }>;
  connectorsList(): Promise<ConnectorInfo[]>;
  connectorCandidates(): Promise<ConnectorCandidate[]>;
  connectorImport(name: string): Promise<{ ok: boolean; message: string }>;
  connectorRemove(name: string): Promise<{ ok: boolean; message: string }>;
  connectorLogin(name: string): Promise<{ ok: boolean; message: string }>;
  connectorSetSecret(name: string, key: string, value: string): Promise<{ ok: boolean; message: string }>;
  setMissionConnectors(missionId: string, names: string[]): Promise<{ ok: boolean; message: string }>;
  toolsStatus(): Promise<ToolsStatus>;
  tmpScan(): Promise<{ total: string; totalFiles: number; old: string; oldFiles: number; days: number }>; // 임시 폴더 크기와 오래된 파일 (0.9.22)
  tmpClean(): Promise<{ ok: boolean; message: string }>; // 오래된 임시 파일을 휴지통으로
  skillRegistry(): Promise<SkillSuggestion[]>;
  skillsAuto(): Promise<boolean>;
  setSkillsAuto(on: boolean): Promise<{ ok: boolean; message: string }>;
  // 맞춤 조각 ① 화면 조각
  widgetsList(): Promise<WidgetView[]>;
  widgetInstall(token: string): Promise<{ ok: boolean; message: string }>; // 구성안 카드의 [넣기]
  widgetSetOn(id: string, on: boolean): Promise<{ ok: boolean; message: string }>;
  widgetRemove(id: string): Promise<{ ok: boolean; message: string }>;
  widgetPress(id: string): Promise<{ ok: boolean; message: string }>; // 조각의 버튼: 저장된 정해진 말을 라노에게 보낸다
  // 맞춤 조각 ② 때맞춰 하는 일
  automationsList(): Promise<AutomationView[]>;
  automationInstall(token: string): Promise<{ ok: boolean; message: string }>;
  automationSetOn(id: string, on: boolean): Promise<{ ok: boolean; message: string }>;
  automationRemove(id: string): Promise<{ ok: boolean; message: string }>;
  automationPresets(): Promise<{ key: string; title: string; when: string; about: string; added: boolean }[]>;
  automationInstallPreset(key: string): Promise<{ ok: boolean; message: string }>;
  // 맞춤 조각 ③ 승인 규칙
  rulesList(): Promise<MissionRulesView[]>;
  ruleAdd(missionId: string, kind: 'ask' | 'deny', rule: UserRule): Promise<{ ok: boolean; message: string }>;
  ruleRemove(missionId: string, kind: 'ask' | 'deny', name: string): Promise<{ ok: boolean; message: string }>;
  ruleShape(missionId: string, key: string, on: boolean): Promise<{ ok: boolean; message: string }>; // 묻지 않는 꼴 켜고 끄기
  ruleInstall(token: string): Promise<{ ok: boolean; message: string }>; // 구성안 카드의 [넣기]
  roleFixApply(token: string): Promise<{ ok: boolean; message: string }>; // 요령 고침안 카드의 [반영]
  roleFixDismiss(token: string): Promise<{ ok: boolean; message: string }>; // 요령 고침안 카드의 [버리기]
  skillSaveApply(token: string): Promise<{ ok: boolean; message: string }>; // 스킬 저장 제안 카드의 [저장]
  skillSaveDismiss(token: string): Promise<{ ok: boolean; message: string }>; // 스킬 저장 제안 카드의 [버리기]
  toolsInstall(kind?: 'docs' | 'browser'): Promise<{ ok: boolean; message: string }>;
  usageSummary(): Promise<UsageSummary>;
  search(query: string): Promise<SearchHit[]>;
  missionDocs(missionId: string): Promise<MissionDoc[]>;
  setupStatus(): Promise<SetupStatus>;
  setupPickFolder(zone: Zone, current: string): Promise<string | null>;
  setupCheckFolder(zone: Zone, p: string): Promise<SetupFolderCheck>;
  setupSave(input: SetupInput): Promise<{ ok: boolean; message: string; needsRestart: boolean }>;
  todosList(): Promise<TodoItem[]>;
  todosAdd(missionId: string | null, title: string): Promise<TodoItem[]>;
  todosUpdate(id: string, patch: { title?: string; status?: TodoStatus; steps?: string[]; doneSteps?: number[]; undoneSteps?: number[]; due?: string }): Promise<TodoItem[]>;
  todosMove(id: string, dir: -1 | 1): Promise<TodoItem[]>;
  todosRemove(id: string): Promise<TodoItem[]>;
  // 회의 탭 (0.9.36)
  meetingsList(): Promise<MeetingSummary[]>;
  meetingGet(id: string): Promise<Meeting | null>;
  meetingCreate(input: { title?: string; attendees?: string }): Promise<Meeting>;
  meetingUpdate(id: string, patch: MeetingPatch): Promise<Meeting | null>;
  meetingStart(id: string): Promise<{ ok: boolean; message?: string }>;
  meetingAudio(id: string, pcm: Uint8Array): void;
  meetingStop(id: string): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }>;
  meetingMakeMinutes(id: string, ask?: string): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }>;
  meetingsSearch(q: string): Promise<{ id: string; snippet: string; line?: number }[]>;
  officeWeather(lat: number, lon: number): Promise<Weather | null>; // 사무실 창밖 날씨. 못 알아내면 null
  meetingShotAdd(id: string, shot: { mime: string; data: string; at: number }): Promise<{ ok: boolean; message?: string; shots?: MeetingShot[] }>; // 회의 중 본 자료 그림(data 는 base64)
  meetingShotData(id: string, shotId: string): Promise<string | null>; // data URL
  meetingShotSet(id: string, shotId: string, change: 'use' | 'skip' | 'remove'): Promise<MeetingShot[] | null>;
  meetingSetItem(id: string, itemId: string, patch: MeetingItemPatch): Promise<Meeting | null>;
  meetingApply(id: string, itemIds: string[]): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }>;
  meetingCarry(id: string): Promise<MeetingBefore>;
  meetingRemove(id: string): Promise<{ ok: boolean; message?: string }>; // 받아쓴 글·메모·회의록·그림을 함께 지운다
  meetingEditLine(id: string, index: number, before: string, patch: { text?: string; speaker?: number | string | null }): Promise<Meeting | null>; // speaker 가 글이면 그 이름의 사람(없으면 새로)
  meetingReplace(id: string, from: string, to: string, learn: boolean): Promise<{ count: number; meeting: Meeting | null }>; // 이 회의에서 모두 바꾸기
  meetingWords(): Promise<MeetingWord[]>;
  meetingSaveWords(words: MeetingWord[]): Promise<MeetingWord[]>;
  meetingSuggest(id: string): Promise<{ from: string; to: string; count: number }[]>; // 용어와 소리가 비슷한 말
  meetingUndoMinutes(id: string): Promise<Meeting | null>;
  meetingShare(id: string): Promise<string>; // 남에게 보낼 글(시각·자료 표시를 뺌)
  meetingExport(id: string, kind: 'pdf' | 'docx'): Promise<{ ok: boolean; message?: string }>;
  meetingImport(id: string, file?: File): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }>; // 녹음 파일 받아쓰기. file 이 없으면 고르는 창
  meetingResplit(id: string): Promise<{ ok: boolean; message?: string }>;
  meetingAudioKept(id: string): Promise<string | null>; // 말한 사람을 다시 나눌 수 있는 때까지(ISO). 소리가 없으면 null
  meetingMic(): Promise<boolean>; // 마이크 허락
  meetingWarn(id: string, kind: 'quiet' | 'paused' | 'mic'): Promise<void>; // 맥 알림(글은 본체가 정한다)
  meetingClipboard(): Promise<string | null>; // 복사해 둔 그림(png base64)
  meetingSpeakerTool(): Promise<{ ready: boolean }>;
  meetingSpeakerPrepare(): Promise<{ ok: boolean; message?: string }>;
  onMeetingEvent(cb: (e: MeetingEvent) => void): () => void;
}

// ---- 회의 (0.9.36) ----
type MeetingState = 'ready' | 'recording' | 'ended';
interface MeetingSegment {
  start: number;
  end: number;
  text: string;
  speaker?: number;
  edited?: boolean; // 사용자가 글을 고친 줄
}
/** 회의에서 나온 일 하나가 갈 곳: 나중에 할 일 · 바로 맡기기 · 진행 중 업무 · 기다리는 일 · 미션 결정로그 · 옮기지 않음 */
type MeetingItemTo = 'later' | 'start' | 'work' | 'hold' | 'memory' | 'skip';
interface MeetingItem {
  id: string;
  kind: 'todo' | 'decision';
  text: string; // 회의록에 적힌 글
  title?: string; // 옮길 때 쓸 이름(사용자가 고쳤을 때)
  at?: number; // 근거가 된 말의 시각(초)
  owner?: string;
  due?: string; // 회의에서 말한 그대로(예: 금요일)
  dueDate?: string; // due 를 회의 날짜 기준으로 바꾼 날(YYYY-MM-DD). 앱의 제안
  fix?: { owner?: string; dueDate?: string }; // 사용자가 고친 담당·기한(빈 글이면 없음)
  to: MeetingItemTo;
  missionId: string | null;
  workId?: string;
  dup?: string; // 해야할 일에 이미 있는 비슷한 일의 제목
  done?: { at: string; text: string; todoId?: string; workId?: string }; // 옮긴 뒤
}
/** 지난 회의에서 남은 일 */
interface MeetingCarry {
  todoId: string;
  title: string;
  status: TodoStatus;
  meetingId: string;
  meetingTitle: string;
  at: string;
  due?: string;
}
/** 앞 회의: 정한 것과 남은 일 */
interface MeetingBefore {
  prev: { id: string; title: string; at: string; decisions: string[] } | null;
  items: MeetingCarry[]; // todoId 가 빈 글이면 아직 업무로 옮기지 않은 일
}
/** 자주 쓰는 이름·용어. hears 는 받아쓰기가 잘못 듣는 꼴 */
interface MeetingWord {
  word: string;
  hears: string[];
}
type MeetingTemplate = 'basic' | 'regular' | 'vendor' | 'idea';
interface MeetingPatch {
  title?: string;
  attendees?: string;
  consent?: boolean;
  notes?: string;
  minutes?: string;
  marks?: number[];
  split?: boolean;
  speakerCount?: number;
  speakerNames?: Record<string, string>;
  system?: boolean;
  readable?: boolean;
  template?: MeetingTemplate;
  prevId?: string; // 빈 글 = 자동, 'none' = 잇지 않음
  startedAt?: string; // 녹음 파일로 만든 회의의 날짜
}
interface MeetingItemPatch {
  to?: MeetingItemTo;
  missionId?: string | null;
  workId?: string;
  title?: string;
  owner?: string;
  dueDate?: string;
}
/** 받아쓰기가 비어 있는 곳 */
interface MeetingBreak {
  at: number; // 회의 시각(초)
  from: string;
  to?: string;
  why: 'app' | 'sleep' | 'transcriber';
}
interface MeetingShot {
  id: string;
  n: number; // 「본 자료 n」. 지워도 다른 그림의 번호는 그대로다
  at: number; // 본 시각(초)
  mime: string;
  late?: boolean; // 녹음 중이 아닐 때 넣어 본 시각을 모름
  skip?: boolean; // 회의록에 쓰지 않음(Claude 로 보내지 않는다)
}
interface MeetingMinutes {
  text: string;
  createdAt: string;
  editedAt?: string;
  lines: number;
  shots?: number[]; // 초안을 만들 때 함께 읽은 본 자료 번호
  prev?: { text: string; createdAt: string; editedAt?: string; lines: number; shots?: number[] }; // 바로 앞 회의록(되돌리기)
}
interface Meeting {
  id: string;
  title: string;
  attendees: string;
  consent: boolean;
  notes: string;
  state: MeetingState;
  segments: MeetingSegment[];
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  interrupted?: boolean;
  minutes?: MeetingMinutes;
  items?: MeetingItem[]; // 회의록의 할 일·결정과 갈 곳
  marks?: number[]; // 중요 표시한 시각(초)
  split?: boolean; // 말한 사람 나누기(녹음하는 동안만 소리를 임시로 두고 끝나면 지움)
  speakerCount?: number; // 말한 사람 수(없으면 자동)
  speakerNames?: Record<string, string>; // 사람 번호 → 이름
  shots?: MeetingShot[]; // 회의 중에 본 자료 그림(본 시각 순)
  breaks?: MeetingBreak[];
  system?: boolean;
  readable?: boolean;
  template?: MeetingTemplate;
  prevId?: string;
  fromFile?: string;
}
interface MeetingSummary {
  id: string;
  title: string;
  state: MeetingState;
  createdAt: string;
  endedAt?: string;
  lines: number;
  minutes: boolean;
}
type MeetingEvent =
  | { meetingId: string; kind: 'status'; state: 'downloading' | 'ready' }
  | { meetingId: string; kind: 'partial'; text: string }
  | { meetingId: string; kind: 'final'; segment: MeetingSegment }
  | { meetingId: string; kind: 'error'; message: string }
  | { meetingId: string; kind: 'speakers'; state: 'working' | 'done' | 'failed'; message?: string }
  | { meetingId: ''; kind: 'speakerTool'; percent: number }
  | { meetingId: string; kind: 'trouble'; state: 'retrying' | 'back' } // 받아쓰기가 멈춰 다시 시작하는 중 · 다시 됨
  | { meetingId: string; kind: 'gap'; minutes: number } // 맥이 잠들어 끊긴 시간
  | { meetingId: string; kind: 'import'; percent: number }
  | { meetingId: string; kind: 'hotkey'; key: 'mark' | 'pause' | 'shot' }
  | { meetingId: string; kind: 'ended' };

interface TaskFile {
  rel: string;
  name: string;
  size: number;
  at: string;
  kind: 'sheet' | 'doc' | 'web' | 'image' | 'text' | 'other';
}
type TaskFileAct = 'peek' | 'open' | 'save' | 'reveal' | 'folder';
type TodoStatus = 'waiting' | 'active' | 'review' | 'hold' | 'done';

interface TodoItem {
  id: string;
  missionId: string | null;
  title: string;
  status: TodoStatus;
  queued?: boolean;
  note?: string;
  taskId?: string; // 이 할 일로 돌린 마지막 과제(결과물함 카드와 잇는다)
  workId?: string; // 이 할 일이 진행되는 업무 방
  meetingId?: string; // 이 할 일이 나온 회의
  due?: string; // 기한(YYYY-MM-DD)
  steps?: { title: string; done: boolean }[]; // 마일스톤(단계)
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
}

// ---- 조직(미션 관리·인재풀) ----
interface FolderInspection {
  path: string;
  display: string;
  ok: boolean;
  problems: string[];
  warnings: string[];
  isGitRepo: boolean;
  branch?: string;
  ruleFiles: string[];
  secretCandidates: string[];
  deploysOnPush: boolean;
  deployHints: string[];
}

interface RoleInfo {
  name: string;
  description: string;
  tools: string[] | null;
  canWrite: boolean;
  canRun: boolean;
  zone: Zone;
  source: 'work' | 'pool' | 'mission';
  dir: string;
  editable: boolean;
  usedBy: string[];
  body?: string;
  model: RoleModel;
}

type RoleModel = 'default' | 'opus' | 'sonnet' | 'fable';

interface RoleDraft {
  zone?: Zone;
  name: string;
  description: string;
  canWrite: boolean;
  canRun: boolean;
  body: string;
  model?: RoleModel;
}

interface MissionDraft {
  name: string;
  goal: string;
  zone: Zone;
  target: string;
  readonlyRefs: string[];
  blocked: string[];
  writeMode: 'readOnly' | 'approval' | 'trusted';
  writeConfirmed: boolean;
  roles: string[];
  reviewerRoles: string[];
}

interface MissionSummary {
  id: string;
  name: string;
  zone: 'work' | 'personal';
  goal?: string;
  target: string;
  readonlyRefs: string[];
  blocked: string[];
  writeMode: 'readOnly' | 'approval' | 'trusted';
  roles: string[];
  reviewerRoles: string[];
  archived: boolean;
  home: string;
  active: boolean;
  applyWhenIdle?: boolean;
}

interface AdminResult {
  ok: boolean;
  message: string;
  id?: string;
  needsRestart?: boolean;
}

interface Window {
  rano: RanoApi;
}
