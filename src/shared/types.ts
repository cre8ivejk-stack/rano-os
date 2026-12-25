// 라노 OS 공통 약속(계약). 앱 본체·엔진·기억·화면이 함께 쓰는 타입과 IPC 채널 이름.
// 이 파일은 리더만 고친다. 바꿀 일이 있으면 리더에게 요청한다.

// ---------- 설정 (config/rano.json 을 읽어 경로를 풀어 둔 형태) ----------
export type Zone = 'work' | 'personal';

/** Claude 계정 연결 상태 */
export interface AuthStatus {
  method: 'max' | 'apiKey'; // 지금 일할 때 쓰는 방식
  loggedIn: boolean; // 이 맥의 Claude 계정 로그인
  account?: { kind: 'subscription' | 'console'; email?: string; orgName?: string; plan?: string; expiresAt?: string };
  apiKeySaved: boolean;
  apiKeyHint?: string; // 끝 4자리
  error?: string;
}
export type AuthResult = { ok: boolean; message: string };

/** 새 버전 확인 결과 */
/** 이 맥에서 포장한 새 판(미션 작업 폴더의 out 폴더) */
export interface LocalBuildInfo {
  path: string; // ~ 로 줄인 위치
  version: string;
  builtAt: number;
  current: string; // 지금 앱 버전
}

export interface UpdateInfo {
  current: string;
  latest?: string;
  newer: boolean;
  url?: string; // 배포본 페이지
  notes?: string; // 바뀐 내용 (배포본 설명)
  publishedAt?: string;
  error?: string;
}

/** 현황판 사용량 보기 */
export interface UsageSummary {
  weekStart: string;
  rows: { who: string; name: string; weekRuns: number; weekTokens: number; weekCost: number; todayRuns: number; todayTokens: number; todayCost: number }[];
  days: { date: string; tokens: number }[]; // 최근 7일
  limits: { type: string; status?: string; utilization?: number; pct?: boolean; expired?: boolean; resetsAt?: string; at?: string }[]; // 구독 사용 한도 (엔진이 알려 준 최신값). pct: utilization 이 0~100 % 값. expired: 다시 채워지는 시각이 지나 값이 지난 구간 것
}

/** 미션 기록 보기: 미션 홈의 문서 하나 */
export interface MissionDoc {
  file: string; // 미션 홈 기준 (charter.md, memory/결정로그.md …)
  label: string; // 화면 이름
  content: string;
  updatedAt?: string;
}

/** 지난 일 찾기 결과 하나 */
export interface SearchHit {
  kind: 'rano' | 'leader' | 'output' | 'approval' | 'meeting';
  meetingId?: string;
  line?: number; // 회의: 찾은 말이 있는 줄
  missionId?: string;
  missionName?: string;
  who: string;
  title: string;
  snippet: string; // 찾은 낱말 주변
  text: string; // 전체 (펼쳐 보기)
  at?: string;
}

/** 휴대폰(텔레그램) 연결 상태 */
export interface MobileStatus {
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
export interface SkillInfo {
  name: string;
  description: string;
  builtin: boolean; // 라노 OS 기본 스킬
  files: number;
  hasScripts: boolean;
  usedBy: string[]; // 이 스킬을 쓰는 역할
  made?: boolean; // 리더의 스킬 저장 제안 카드로 직접 만든 스킬
}
export interface SkillPreview {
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
export interface ToolsStatus {
  installed: boolean;
  installing: boolean;
  packages: { name: string; version?: string }[];
  python?: string;
  browser?: boolean; // 웹 화면 확인 도구(playwright·chromium)
  log?: string; // 설치 중 마지막 줄
}

/** 추천 스킬 하나 */
export interface SkillSuggestion {
  name: string;
  url: string;
  license: string;
  why: string;
  installed: boolean;
  matched: string[]; // 하려는 일에서 맞은 낱말
}

/** 처음 켰을 때 안내 */
export interface SetupStatus {
  needed: boolean; // 안내를 띄워야 하는지 (처음 쓰는 사람)
  dataDir: string; // 데이터 폴더 (~ 로 줄임)
  profile: { name: string; callName: string; org: string; job: string; devLevel: string };
  zones: Record<Zone, { label: string; root: string; exists: boolean }>;
}
export interface SetupInput {
  profile: { name: string; callName: string; org: string; job: string; devLevel: 'none' | 'some' | 'dev' | string };
  zones: Record<Zone, string>; // 절대 경로 또는 ~ 경로
}
export interface SetupFolderCheck {
  ok: boolean;
  path: string;
  display: string;
  exists: boolean;
  problem?: string;
}

/** 화면이 켤 때 받는 설정 요약 */
export interface AppSettings {
  roleLabels: Record<string, string>; // 역할 이름 → 쉬운 이름 (rano.json roleLabels)
  zones: Record<Zone, { label: string; root: string }>; // root 는 ~ 로 줄인 경로
  version: string; // 앱 버전
  models: ModelSettings; // 라노·리더 모델 (설정 화면에서 고름)
}

/** 설정 화면의 모델 칸. kind 'other' = 목록에 없는 이름(설정 파일에 직접 적음), id 는 실제 이름 */
export interface ModelSettings {
  rano: { kind: 'opus' | 'sonnet' | 'fable' | 'other'; id: string };
  repoLeader: { kind: 'opus' | 'sonnet' | 'fable' | 'other'; id: string };
  image: 'gemini' | 'off'; // 이미지 만들기를 맡을 AI (0.9.29, rano.json imageAI)
  versions?: { kind: 'opus' | 'sonnet' | 'fable'; id: string; label: string }[]; // 고를 수 있는 버전 목록 (config.ts MODEL_VERSIONS)
}

/** 구역: 회사(~/work)와 개인(~/personal). 미션은 자기 구역 루트 아래 폴더만 쓰고, denyRead 는 그 구역 미션이 읽지도 쓰지도 못한다. */
export interface ZoneConfig {
  label: string; // '회사' | '개인'
  root: string; // 구역 루트 절대 경로 (~/work, ~/personal)
  denyRead: string[]; // 이 구역 미션이 열 수 없는 절대 경로 (다른 구역 폴더)
}

/** 외부 연결(MCP 서버): Confluence 등. 미션마다 쓸 연결을 고른다 */
export interface ConnectorConfig {
  name: string; // 도구 이름 앞부분이 된다 (mcp__<name>__…)
  label: string; // 화면 이름
  transport: 'stdio' | 'http' | 'sse'; // stdio: 이 맥에서 실행, http·sse: 주소로 접속
  command: string; // stdio 만
  args: string[];
  url?: string; // http·sse 만
  env: Record<string, string>; // 비밀로 보이는 값은 여기 없이 암호화 저장소에 둔다
  secretEnv: string[]; // 암호화해 둔 환경변수 이름 (http·sse 는 요청 머리글 이름)
  from?: string; // 어디서 가져왔는지 (예: Claude Code 사용자 설정)
}
export interface ConnectorInfo {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  url?: string;
  label: string;
  command: string;
  args: string[];
  envNames: string[];
  secretEnv: string[];
  usedBy: string[]; // 쓰는 미션 id
  missingSecrets: string[]; // 아직 값을 넣지 않은 비밀 이름 (이 맥 사용자가 넣어야 함)
  from?: string;
  state?: 'ok' | 'needsAuth' | 'failed'; // 리더가 마지막으로 과제를 시작할 때 본 연결 상태
  stateAt?: string;
}
export interface ConnectorCandidate {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  url?: string;
  command: string;
  args: string[];
  envNames: string[];
  imported: boolean;
}

/** 라노 생각 깊이(엔진 effort). rano.json 의 ranoEffort 로 바꿀 수 있고, 없거나 잘못된 값이면 'low' */
export type RanoEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface RanoConfig {
  rootDir: string; // 절대 경로 (~ 풀림)
  zones?: Record<Zone, ZoneConfig>; // 없으면 기본값(회사 ~/work, 개인 ~/personal)
  authMethod: 'max' | 'apiKey';
  models: { rano: string; repoLeader: string; member: string };
  ranoEffort?: RanoEffort; // 라노 세션에만 쓰는 생각 깊이 (없으면 'low'). 리더·팀원에는 쓰지 않는다
  blocked: string[]; // 절대 경로 또는 ** 패턴 (~ 풀림)
  memoryDir: string; // 절대 경로
  memoryFiles: string[]; // 예: ['me.md', 'priorities.md', 'missions.md']
  autoCommit: boolean;
  runsDir: string; // 절대 경로
  missions: MissionConfig[];
  connectors?: Record<string, ConnectorConfig>; // 외부 연결
  raw: unknown; // rano.json 원본
}

// ---------- 미션 (2단계) ----------
export interface MissionConfig {
  id: string; // 'homepage'
  name: string; // '홈페이지'
  zone: 'work' | 'personal';
  home: string; // 미션 홈 절대 경로 (~/rano/missions/work/homepage)
  targets: string[]; // 작업 대상 폴더 절대 경로
  readonlyRefs: string[]; // 참고용(읽기 전용) 절대 경로
  rulesFiles: string[]; // 리포 리더가 그대로 읽는 규칙 파일 절대 경로
  rolesDir: string; // 역할 파일 폴더 절대 경로 (~/work/.claude/agents)
  roleDirs: string[]; // 역할을 찾을 폴더들(앞에서부터). rolesDir 가 첫째, 이어서 인재풀(~/rano/pool/<구역>)·회사 공용 역할 폴더
  roles: string[]; // 이 미션에서 부를 수 있는 역할 이름
  reviewerRoles: string[]; // 이 역할이 일하는 동안은 '검수 중'
  stagePolicy: 'readOnly' | 'approval'; // 2단계 readOnly: 읽기만. 3단계 approval: 쓰기는 승인 규칙대로
  connectors?: string[]; // 이 미션이 쓰는 외부 연결 이름
  directWriteDirs: string[]; // 3단계: 승인 없이 바로 쓸 수 있는 폴더(절대 경로). 비어 있으면 모든 쓰기가 승인함 (2026-11-04 사용자 결정: 비움)
  trustRepo?: boolean; // 믿는 미션: 작업 리포 안 고치기·시험·아는 명령·폴더 안 스크립트 파일 실행은 승인 없이(모르는 프로그램·명령 글 속 코드·설치는 승인함, 스크립트 파일 안 동작은 앱이 못 봄). 커밋·push·삭제·DB·배포·리포 밖·인터넷 전송은 그대로 승인함 (stagePolicy approval 일 때만)
  dbRead?: { tool: string; apps: string[]; appField?: string; commandField?: string }; // 믿는 미션에서 운영 DB 읽기 조회를 바로 하는 외부 연결 도구·앱 (2026-11-12 사용자 결정). 정해진 꼴의 psql 읽기만
  screenShots?: boolean; // 믿는 미션에서 화면 찍기(screencapture → 작업·시안·임시 폴더)를 묻지 않는다. 화면을 다루는 미션만 켠다 (2026-12-21 사용자 결정)
  webResearch?: boolean; // 조사 미션: 리더·팀원이 웹 검색(WebSearch)과 웹 페이지 읽기(WebFetch)를 승인 카드 없이 쓴다. 읽기만 하는 미션에도 켤 수 있다 (2026-12-21 사용자 결정)
  watchPaths?: string[]; // 꼭 알릴 파일: 작업 폴더 기준 파일·폴더. 이것이 바뀐 채 커밋·push·배포 카드를 올리면 카드에 따로 알린다(알리기만) (0.9.34)
  watchLabel?: string; // 그 파일들을 카드에서 부르는 이름 (예: "승인 규칙을 정하는 파일")
  approvalRules?: MissionApprovalRules; // 맞춤 조각 ③: 더 조이는 규칙과, 다시 묻게 끈 꼴 (2026-12-08 사용자 결정). 차단 목록·기존 판단을 풀 수 없다
  // rano.json 에 archived: true 인 미션은 loadConfig 가 config.missions 에서 뺀다(현황판·리더 없음). 조직 화면은 원본에서 읽는다.
}

export type MemberState = 'idle' | 'working' | 'reviewing' | 'done'; // 대기·작업 중·검수 중·완료

export interface MemberStatus {
  role: string; // 'work-writer'
  taskId?: string; // 어느 과제에 불렸는지 (같은 미션 동시 작업)
  state: MemberState;
  task?: string; // 지금 맡은 일 한 줄
  updatedAt: string;
}

export interface MissionTask {
  id: string;
  title: string; // 지시 내용 한 줄 요약(앞 60자 정도)
  from: 'rano' | 'user'; // 라노 배정 / 사용자 직접 지시
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt?: string;
  report?: string; // 리포 리더의 최종 보고
  stoppedByRejection?: boolean; // 승인함 반려로 팀원 없이 멈춘 과제 (현황판에 '반려로 멈춤'으로 보임)
  stoppedByUser?: boolean; // 사용자가 [멈추기]로 멈춘 과제
  stats?: TaskStats; // 끝난 과제의 사용량·승인 카드 수
}

/** 과제 하나에 든 것(결과물함 카드에 보임) */
export interface TaskStats {
  costUsd?: number; // 사용량을 금액으로 바꾼 값(구독이면 실제 청구액이 아니라 참고값)
  tokens?: number; // 주고받은 글 양(토큰)
  cards?: number; // 사용자에게 물은 승인 카드 수
}

export interface ActivityItem {
  at: string;
  who: string; // '라노' | '홈페이지 리더' | 역할 이름 | '앱'
  text: string; // 쉬운 한국어 한 줄
}

export interface MissionStatus {
  missionId: string;
  name: string;
  leaderState: 'idle' | 'working';
  currentTask: MissionTask | null; // 진행 중이거나 가장 최근 과제
  running?: MissionTask[]; // 지금 동시에 진행 중인 과제들 (시작 순서). 하나면 currentTask 와 같다
  members: MemberStatus[]; // 이번 과제에 불린 팀원만 (과제가 바뀌면 초기화)
  pendingApprovals: number; // 3단계 전까지 0
  recent: ActivityItem[]; // 최신순 최대 5건
  queued?: QueuedTaskView[]; // 리더가 앞 과제를 마치길 기다리는 과제 (받은 순서)
}

export interface QueuedTaskView {
  title: string; // 한 줄 요약
  from: 'rano' | 'user';
  queuedAt: string;
  resumed?: boolean; // 앱을 다시 켜면서 이어 받은 과제
}

// ---------- 대화 ----------
export type ChatRole = 'user' | 'rano' | 'leader'; // leader = 미션 리포 리더

export interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  at: string; // ISO 시각
  attachments?: ChatAttachment[]; // 사용자가 붙인 그림
  via?: 'mobile'; // 휴대폰(텔레그램)에서 보낸 말
  todoIds?: string[]; // 라노 답: 이 답이 다룬 할 일 id (화면이 할 일 목록에서 강조한다). 없으면 연결 없음
  form?: 'ack' | 'report'; // 라노 답의 모양: ack = 리더에게 맡겼다는 접수 말(한 줄로 보임), report = 리더 보고를 전하는 답(카드로 보임). 없으면 보통 말풍선
  mission?: string; // form 이 있을 때: 관련 미션 이름
  report?: { title: string; ok: boolean; taskId?: string }; // form 'report': 어느 과제의 보고인지
  choices?: string[]; // 라노 답: 사용자가 고를 수 있는 짧은 답 단추(첫 번째가 권장)
  toMission?: string; // 내 말: 대화 화면에서 라노가 아니라 이 미션 리더에게 직접 보낸 말(미션 id)
  replyTo?: string[]; // 라노 답: 이 답이 답한 사용자 말 id (묶어 답하면 여럿). 예전 기록에는 없음
}
/** 업무(대화 방): 한 가지 일에 딸린 과제와 말의 묶음 (0.9.15) */
export interface Work {
  id: string; // w_ + 8자리
  name: string; // 짧은 이름(예: 메뉴 문서 정리)
  missionId?: string; // 주로 맡긴 미션
  color: number; // 색 번호 0~5
  createdAt: string;
  updatedAt: string; // 마지막으로 과제·말이 달린 시각
  archived?: boolean; // 사용자가 정리한 업무(지난 업무로 접힘)
  taskIds: string[]; // 이 업무로 맡긴 과제
  msgIds: string[]; // 이 업무 방에 보일 라노 대화의 말 id
}
/** 대화 첨부 그림 */
export interface ChatAttachment {
  id: string; // 12자리
  name: string; // 원래 파일 이름 (없으면 '캡처')
  mime: string; // image/png 등
  marked?: boolean; // 사용자가 펜·네모·화살표·번호로 표시한 그림
  ext?: string; // 그림이 아닌 파일일 때: 확장자(pdf, xlsx …)
  size?: number; // 그림이 아닌 파일일 때: 크기(바이트)
}
/** 화면에서 보낼 새 그림 (base64) */
export interface NewAttachment {
  name: string;
  mime: string;
  data: string;
  marked?: boolean;
}

/** 라노가 쓰는 중인 답 화면의 회색 줄 하나. said = 도구 전에 한 말(줄여 보임), doing = 지금 하는 일, done = 끝난 일 */
export interface LiveStep {
  text: string;
  tone: 'said' | 'doing' | 'done';
}

// ---------- 맞춤 조각 ① 화면 조각 (0.9.24) ----------
// 사용자가 라노에게 말해 만드는 작은 보기 칸. 코드가 아닌 설정 글이고, 앱이 정한 자료·부품만 쓴다(읽기만).
/** 화면 조각이 읽을 수 있는 자료 */
export type WidgetSource = 'works' | 'todos' | 'approvals' | 'outputs' | 'missions' | 'usage';
/** 화면 조각 하나의 설정 (데이터 폴더 widgets/<id>.json) */
export interface WidgetSpec {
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
export interface WidgetView {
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
export interface WidgetProposal {
  token: string;
  spec: WidgetSpec;
  view: WidgetView; // 지금 자료로 채운 미리 보기
  why: string; // 라노가 적은 이유 한 줄
}

// ---------- 맞춤 조각 ② 때맞춰 하는 일 (0.9.24) ----------
// 계기 하나에 정해진 행동 하나. 코드가 아닌 설정 글이고, 행동은 앱이 정한 세 가지뿐이다.
/** 계기: 리더 보고 도착 / 승인 카드 올라옴 / 업무 끝남(사용자가 정리) / 매일 정해진 시각 */
export type AutoTrigger = 'report' | 'approval' | 'workDone' | 'daily';
/** 행동: 라노에게 정해진 말(앱 알림으로 감, 하루 20번까지) / 휴대폰 알림 / 할 일 만들기 */
export type AutoAction = 'tellRano' | 'phone' | 'todo';
/** 때맞춰 하는 일 하나의 설정 (데이터 폴더 automations/<id>.json) */
export interface AutomationSpec {
  id: string; // 영문 소문자·숫자·- (앱이 만든다)
  title: string; // 이름 (40자)
  trigger: AutoTrigger;
  missionId?: string; // 한 미션의 일에만 (daily 에는 못 씀)
  time?: string; // daily 일 때 'HH:MM' (이 맥의 시각). 하루 여러 번이면 쉼표로 4개까지 'HH:MM,HH:MM'
  days?: string; // daily 일 때 정한 요일에만: 'mon' · 'mon,thu' (sun~sat). 없으면 매일 (0.9.33)
  action: AutoAction;
  text: string; // 라노에게 보낼 말 / 알림 글 / 할 일 제목 (200자)
  on: boolean;
  createdAt: string;
}
/** 화면에 보일 때맞춰 하는 일 하나 */
export interface AutomationView {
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
export interface AutomationProposal {
  token: string;
  spec: AutomationSpec;
  view: AutomationView;
  why: string;
}

// ---------- 맞춤 조각 ③ 승인 규칙 (0.9.24) ----------
// 미션마다 더 조이는 규칙(꼭 묻기·막기)과, 믿는 미션이 묻지 않는 꼴을 다시 묻게 끄는 스위치. 새로 푸는 규칙은 없다.
/** 맞춤 규칙이 보는 대상: 명령 실행 / 파일 쓰기·고치기 / 파일 읽기·찾기 / 외부 연결 도구 */
export type UserRuleTool = 'bash' | 'write' | 'read' | 'connector';
export interface UserRule {
  name: string; // 규칙 이름 (40자, 카드에 "맞춤 규칙: 이름"으로 보임)
  tool: UserRuleTool;
  pattern: string; // bash: 명령 글에 든 낱말(* 는 아무 글자) / write·read: 경로 꼴(* ** 사용) / connector: 도구 이름 꼴 (120자)
}
/** rano.json 미션의 approvalRules */
export interface MissionApprovalRules {
  ask: UserRule[]; // 꼭 묻기: 묻지 않고 지나갈 일도 승인 카드로
  deny: UserRule[]; // 막기
  off: string[]; // 다시 묻게 끈 "묻지 않는 꼴" 열쇠 (믿는 미션에서만 뜻이 있음)
}
/** 화면에 보일 미션 하나의 승인 규칙 */
export interface MissionRulesView {
  missionId: string;
  missionName: string;
  trusted: boolean; // 믿는 미션인지 (스위치는 믿는 미션에만 보인다)
  ask: UserRule[];
  deny: UserRule[];
  shapes: { key: string; label: string; hint: string; on: boolean }[]; // 묻지 않는 꼴 (on=지금처럼 묻지 않음, off=다시 물음)
  pending?: string; // 도는 과제가 있어 끝난 뒤 반영될 때의 안내
}
/** 라노가 만든 승인 규칙 구성안 (대화 카드). 조이는 쪽만 제안할 수 있다 */
/** 요령 고침안 (대화 카드): 역할 글 본문·팀 표를 고치자는 안. [반영]을 누르기 전에는 아무것도 고치지 않는다 (0.9.33) */
export interface RoleFixProposal {
  token: string;
  missionId: string;
  missionName: string;
  target: string; // 'team' 또는 역할 이름
  targetLabel: string; // '팀 표' · '역할 글: 이름'
  sharedWith: string[]; // 같은 역할 글을 쓰는 다른 미션 이름(함께 바뀐다)
  before: string; // 지금 글 전체
  after: string; // 고친 뒤 글 전체
  why: string;
  evidence: string; // 근거: 어느 과제의 어떤 말·걸림
  from: 'rano' | 'leader';
}
/** 스킬 저장 제안 (대화 카드): 잘 끝난 일의 방법을 스킬로 남기자는 안. [저장]을 누르기 전에는 아무것도 넣지 않는다 */
export interface SkillSaveProposal {
  token: string;
  missionId: string;
  missionName: string;
  name: string; // 스킬 이름
  description: string; // 한 줄 설명
  skillMd: string; // 저장될 SKILL.md 전체
  why: string;
  evidence: string; // 근거: 어느 과제들에서 잘 끝났는지
}
export interface RuleProposal {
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

// 화면으로 보내는 이벤트
export type RanoUiEvent =
  // 라노가 생각 중인지. turn = 차례 번호, label = 앞 차례 표시(예: '보고 정리 중'), users = 이 차례가 답하는 내 말 id, mobile = 휴대폰 말이 든 차례
  | { kind: 'status'; status: 'idle' | 'thinking'; turn?: number; label?: string; users?: string[]; mobile?: boolean }
  // 대화에 새 말이 추가됨 (사용자·라노 모두). 사용자 말: queued = 앞 일을 마치길 기다림, waitFor = 그 앞 일 표시. 라노 답: turn·mobile
  | { kind: 'message'; message: ChatMessage; turn?: number; mobile?: boolean; queued?: boolean; waitFor?: string }
  | { kind: 'activity'; text: string; at: string; missionId?: string } // 한 줄 보고. missionId 가 있으면 그 리포 리더 대화 패널에 표시
  | { kind: 'error'; text: string; at: string; missionId?: string; turn?: number; mobile?: boolean } // 쉬운 한국어 오류 문구. missionId 가 있으면 리포 리더 대화 패널에 표시. mobile = 휴대폰으로도 보냄
  // 라노가 쓰는 중인 답(화면 전용, events.jsonl 에 남기지 않음). 그 차례의 지금 모습 전체. text·steps 가 모두 비면 지움
  | { kind: 'live'; turn: number; text: string; steps: LiveStep[]; label?: string }
  // 리더 보고 도착 카드 (라노 요약을 기다리지 않고 바로). firstLine 은 보고 첫 본문 줄(꾸밈 없음, 120자)
  | { kind: 'report'; missionId: string; missionName: string; ok: boolean; firstLine: string; at: string }
  // ---- 2단계 ----
  | { kind: 'mission'; status: MissionStatus } // 현황판 카드 갱신 (상태가 바뀔 때마다 전체를 보냄)
  | { kind: 'leaderMessage'; missionId: string; message: ChatMessage } // 리포 리더 대화창에 새 말 (role: user=사용자 직접 지시, rano=라노의 배정, leader=리포 리더)
  // ---- 3단계 ----
  | { kind: 'approvals'; items: ApprovalRequest[] } // 승인함 전체 목록 (바뀔 때마다)
  | { kind: 'outputs'; items: TaskOutput[] } // 결과물함 전체 목록 (바뀔 때마다)
  | { kind: 'viewDoc'; token: string; name: string; text: string; truncated?: boolean } // 글 문서(.md 등)를 앱 안 보기 창으로 띄운다 (0.9.19)
  | { kind: 'navigate'; tab: 'chat' | 'board' | 'approvals' | 'outputs' | 'meetings' } // 맥 알림을 눌렀을 때 해당 탭으로
  // ---- 할 일 목록 ----
  | { kind: 'todos'; items: TodoItem[] } // 할 일 전체 목록 (바뀔 때마다)
  | { kind: 'works'; items: Work[] } // 업무(대화 방) 전체 목록 (바뀔 때마다)
  // ---- 조직: 라노의 미션 구성안 ----
  | { kind: 'orgProposal'; proposal: MissionProposal; at: string } // 라노가 구성안을 만들었다 → 대화에 카드로 보인다
  | { kind: 'orgOpenProposal'; proposal: MissionProposal }
  | { kind: 'skillSuggest'; need: string; items: SkillSuggestion[]; at: string } // 라노의 스킬 추천 카드
  // ---- 맞춤 조각 ----
  | { kind: 'widgets'; items: WidgetView[] } // 화면 조각 전체(꺼 둔 것 포함). 자료가 바뀔 때마다
  | { kind: 'widgetProposal'; proposal: WidgetProposal; at: string } // 라노의 화면 조각 구성안 카드
  | { kind: 'automations'; items: AutomationView[] }
  | { kind: 'automationProposal'; proposal: AutomationProposal; at: string }
  | { kind: 'rules'; items: MissionRulesView[] }
  | { kind: 'ruleProposal'; proposal: RuleProposal; at: string }
  | { kind: 'roleFixProposal'; proposal: RoleFixProposal; at: string } // 요령 고침안 카드 (0.9.33)
  | { kind: 'skillSaveProposal'; proposal: SkillSaveProposal; at: string }; // 스킬 저장 제안 카드

// ---------- IPC 채널 이름 (preload 는 샌드박스라 이 파일을 불러올 수 없으니 같은 문자열을 그대로 적는다) ----------
export const IPC = {
  loadHistory: 'rano:load-history', // invoke → ChatMessage[]
  worksList: 'works:list', // invoke() → Work[]
  workRename: 'works:rename', // invoke(id, name) → { ok }
  workArchive: 'works:archive', // invoke(id, on) → { ok }
  send: 'rano:send', // invoke(text: string) → { ok, message? } (내 말을 저장·화면에 띄우면 바로 resolve. 라노 답은 이벤트로 온다)
  unanswered: 'rano:unanswered', // invoke → string[] (앱이 꺼져 답하지 못한 내 말 id. 다시 실행하지 않음)
  resend: 'rano:resend', // invoke(messageId) → { ok, message? } (답하지 못한 내 말을 그대로 다시 줄에 세움)
  event: 'rano:event', // main → renderer, payload: RanoUiEvent
  // ---- 2단계 ----
  missionList: 'mission:list', // invoke → MissionStatus[]
  missionHistory: 'mission:history', // invoke(missionId) → ChatMessage[] (리포 리더 대화)
  missionStop: 'mission:stop', // invoke(missionId, taskId?) → { ok, message? } 진행 중 과제 멈추기
  missionSend: 'mission:send', // invoke(missionId, text) → void (접수되면 바로 resolve, 일은 뒤에서 진행)
  // ---- 3단계 ----
  approvalsList: 'approvals:list', // invoke → ApprovalRequest[]
  approvalDecide: 'approvals:decide', // invoke(id, ApprovalDecision) → void
  approvalOpenPreview: 'approvals:open-preview', // invoke(id, itemId, optionKey) → { ok, message?, reveal? } (그 과제 시안 폴더 안의 허용 형식 보통 파일만 연다. reveal: [폴더에서 보기] 가능)
  approvalRevealPreview: 'approvals:reveal-preview', // invoke(id, itemId, optionKey) → { ok, message? } (시안을 Finder 에서 보기만, 실행하지 않음)
  outputsList: 'outputs:list', // invoke → TaskOutput[]
  openFile: 'outputs:open', // invoke(absPath) → { ok: boolean; message?: string } (작업 대상 폴더 안 파일만)
  revealFile: 'outputs:reveal', // invoke(absPath) → { ok: boolean; message?: string } (Finder 에서 보기)
  peekFile: 'outputs:peek', // invoke(absPath) → { ok, message? } (앱 안에서 바로 보기. 작업 대상 폴더 안 파일만)
  taskFiles: 'task:files', // invoke(taskId) → TaskFile[] (그 과제 결과 폴더의 문서·표·그림·글)
  docAct: 'doc:act', // invoke(token, 'save'|'open'|'reveal') → { ok, message? } (보기 창에 띄운 문서를 저장·다른 앱으로 열기·Finder)
  taskFileAct: 'task:file-act', // invoke(taskId, rel, act) → { ok, message? } (바로 보기·열기·저장·Finder)
  // ---- 조직(미션 관리·인재풀) ----
  orgMissions: 'org:missions', // invoke → MissionSummary[] (보관한 미션 포함)
  orgPickFolder: 'org:pick-folder', // invoke(purpose: 'target'|'ref', zone) → string | null (맥 폴더 선택 창, 구역 루트에서 시작)
  orgInspect: 'org:inspect', // invoke(absPath, purpose: 'target'|'ref', zone, editingId?: string) → FolderInspection (읽기만)
  orgCreateMission: 'org:create-mission', // invoke(MissionDraft) → AdminResult
  orgUpdateMission: 'org:update-mission', // invoke(id, MissionDraft) → AdminResult
  orgArchiveMission: 'org:archive-mission', // invoke(id, archived: boolean) → AdminResult
  orgRoles: 'org:roles', // invoke → RoleInfo[] (본문 없이)
  orgRole: 'org:role', // invoke(name) → RoleInfo | null (본문 포함)
  orgSaveRole: 'org:save-role', // invoke(RoleDraft, originalName?: string) → AdminResult (인재풀 역할만)
  orgRestart: 'org:restart', // invoke → void (앱 다시 시작: 설정 다시 읽기)
  appSettings: 'app:settings', // invoke → AppSettings (역할 쉬운 이름, 구역 이름·폴더)
  setupStatus: 'setup:status', // invoke → SetupStatus
  usageSummary: 'usage:summary', // invoke → UsageSummary
  mobileStatus: 'mobile:status',
  mobileConnect: 'mobile:connect', // invoke(token) 봇 토큰은 키체인 암호화로만 저장
  mobileDisconnect: 'mobile:disconnect',
  mobileOptions: 'mobile:options',
  mobileNewCode: 'mobile:new-code',
  search: 'search:all', // invoke(query) → SearchHit[]
  missionDocs: 'org:mission-docs', // invoke(missionId) → MissionDoc[] (미션 홈 문서 읽기만)
  attachmentData: 'rano:attachment-data', // invoke(ChatAttachment) → data URL | null
  attachmentOpen: 'rano:attachment-open', // invoke(ChatAttachment) → { ok, message? } 붙인 파일 열기(글 파일은 앱 안 보기 창)
  updateCheck: 'update:check', // invoke → UpdateInfo (GitHub Releases 최신 버전)
  openReleasePage: 'update:open-page', // github.com 주소만 연다
  updateLocal: 'update:local', // invoke → LocalBuildInfo | null (이 맥에서 포장한 새 판)
  updateInstallLocal: 'update:install-local', // invoke → { ok, message? } (확인 창 뒤 앱을 끄고 새 판으로 바꿔 다시 켠다)
  settingsSaveProfile: 'settings:save-profile', // invoke(profile) → me.md
  settingsSaveZones: 'settings:save-zones', // invoke(zones) 미션이 있는 구역은 거절
  settingsSaveModels: 'settings:save-models', // invoke({ rano, repoLeader }: 'opus'|'sonnet'|'fable'|'keep', image: 'gemini'|'off'|'keep') → rano.json models·imageAI, 켜진 앱에도 바로
  geminiExtStatus: 'gemini:ext-status', // invoke → GeminiExtStatus 평소 크롬의 라노 확장 연결 상태 (D안)
  geminiExtSetup: 'gemini:ext-setup', // invoke → { ok, message, folder? } 확장 파일·중계 프로그램·크롬 안내 파일 준비, 폴더 경로 복사·Finder 열기
  openDataFolder: 'settings:open-data-folder', // Finder 로 데이터 폴더 열기
  authStatus: 'auth:status',
  authStartLogin: 'auth:start-login', // invoke(kind) → { ok, url? } 로그인 페이지를 브라우저로 연다
  authSubmitCode: 'auth:submit-code', // invoke(code) 브라우저에 나온 코드
  authCancelLogin: 'auth:cancel-login',
  authLogout: 'auth:logout',
  authSaveApiKey: 'auth:save-api-key', // 키는 키체인으로 암호화해서 저장, 화면으로는 돌려주지 않음
  authUseMethod: 'auth:use-method',
  authRemoveApiKey: 'auth:remove-api-key',
  authOpenLoginPage: 'auth:open-login-page', // claude.com 로그인 주소만 연다
  setupPickFolder: 'setup:pick-folder', // invoke(zone, current) → string | null (폴더 만들기 가능)
  setupCheckFolder: 'setup:check-folder', // invoke(zone, path) → SetupFolderCheck
  setupSave: 'setup:save', // invoke(SetupInput) → { ok, message, needsRestart }
  // ---- 할 일 목록 ----
  todosList: 'todos:list', // invoke → TodoItem[]
  todosAdd: 'todos:add', // invoke(missionId|null, title) → TodoItem[]
  todosUpdate: 'todos:update', // invoke(id, { title?, status? }) → TodoItem[] (사용자는 완료 포함 모든 상태로 바꿀 수 있음)
  todosMove: 'todos:move', // invoke(id, -1|1) → TodoItem[]
  todosRemove: 'todos:remove', // invoke(id) → TodoItem[]
} as const;

// 화면(window.rano)에 노출되는 API
export interface RanoApi {
  loadHistory(): Promise<ChatMessage[]>;
  send(text: string, attachments?: NewAttachment[], workId?: string): Promise<{ ok: boolean; message?: string }>; // workId: 그 업무 방에서 한 말
  worksList(): Promise<Work[]>;
  workRename(id: string, name: string): Promise<{ ok: boolean }>;
  workArchive(id: string, on: boolean): Promise<{ ok: boolean }>;
  unanswered(): Promise<string[]>; // 앱이 꺼져 답하지 못한 내 말 id
  resend(messageId: string): Promise<{ ok: boolean; message?: string }>; // 그 말을 다시 줄에 세움
  attachmentData(a: ChatAttachment): Promise<string | null>; // 미리보기 data URL
  attachmentOpen(a: ChatAttachment): Promise<{ ok: boolean; message?: string }>; // 붙인 파일 열기
  onEvent(cb: (e: RanoUiEvent) => void): () => void; // 해제 함수 반환
  // ---- 2단계 ----
  missionList(): Promise<MissionStatus[]>;
  missionHistory(missionId: string): Promise<ChatMessage[]>;
  missionSend(missionId: string, text: string, attachments?: NewAttachment[], fromChat?: boolean, workId?: string): Promise<{ ok: boolean; message?: string }>; // fromChat: 라노 대화 화면에서 보냄(그 대화에도 내 말로 남긴다)
  missionStop(missionId: string, taskId?: string): Promise<{ ok: boolean; message?: string }>;
  // ---- 3단계 ----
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
  // ---- 조직 ----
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
  updateLocal(): Promise<LocalBuildInfo | null>;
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
  // ---- 할 일 목록 ----
  todosList(): Promise<TodoItem[]>;
  todosAdd(missionId: string | null, title: string): Promise<TodoItem[]>;
  todosUpdate(id: string, patch: { title?: string; status?: TodoStatus; steps?: string[]; doneSteps?: number[]; undoneSteps?: number[]; due?: string }): Promise<TodoItem[]>;
  todosMove(id: string, dir: -1 | 1): Promise<TodoItem[]>;
  todosRemove(id: string): Promise<TodoItem[]>;
  // ---- 회의 탭 (0.9.36) ----
  meetingsList(): Promise<MeetingSummary[]>;
  meetingGet(id: string): Promise<Meeting | null>;
  meetingCreate(input: { title?: string; attendees?: string }): Promise<Meeting>;
  meetingUpdate(id: string, patch: MeetingPatch): Promise<Meeting | null>;
  meetingStart(id: string): Promise<{ ok: boolean; message?: string }>;
  meetingAudio(id: string, pcm: Uint8Array): void; // 16kHz·한 채널·16비트 소리 조각
  meetingStop(id: string): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }>;
  meetingMakeMinutes(id: string, ask?: string): Promise<{ ok: boolean; message?: string; meeting?: Meeting | null }>; // 받아쓴 글·메모를 Claude 로 보내 초안을 만든다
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

// ---------- 회의 (0.9.36): 맥 안에서 받아쓴 대면 회의 기록. 데이터 폴더 meetings/<id>.json ----------
export type MeetingState = 'ready' | 'recording' | 'ended';
export interface MeetingSegment {
  start: number; // 녹음 시작부터 몇 초
  end: number;
  text: string;
  speaker?: number; // 말한 사람 번호(1부터). 나누지 않았으면 없음
  edited?: boolean; // 사용자가 글을 고친 줄
}
/** 회의에서 나온 일 하나가 갈 곳: 나중에 할 일 · 바로 맡기기 · 진행 중 업무 · 기다리는 일 · 미션 결정로그 · 옮기지 않음 */
export type MeetingItemTo = 'later' | 'start' | 'work' | 'hold' | 'memory' | 'skip';
export interface MeetingItem {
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
export interface MeetingCarry {
  todoId: string;
  title: string;
  status: TodoStatus;
  meetingId: string;
  meetingTitle: string;
  at: string;
  due?: string;
}
/** 앞 회의: 정한 것과 남은 일 */
export interface MeetingBefore {
  prev: { id: string; title: string; at: string; decisions: string[] } | null;
  items: MeetingCarry[]; // todoId 가 빈 글이면 아직 업무로 옮기지 않은 일
}
/** 자주 쓰는 이름·용어. hears 는 받아쓰기가 잘못 듣는 꼴 */
export interface MeetingWord {
  word: string;
  hears: string[];
}
export type MeetingTemplate = 'basic' | 'regular' | 'vendor' | 'idea';
export interface MeetingPatch {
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
export interface MeetingItemPatch {
  to?: MeetingItemTo;
  missionId?: string | null;
  workId?: string;
  title?: string;
  owner?: string;
  dueDate?: string;
}
/** 받아쓰기가 비어 있는 곳 */
export interface MeetingBreak {
  at: number; // 회의 시각(초)
  from: string;
  to?: string;
  why: 'app' | 'sleep' | 'transcriber';
}
export interface MeetingShot {
  id: string;
  n: number; // 「본 자료 n」. 지워도 다른 그림의 번호는 그대로다
  at: number; // 본 시각(초)
  mime: string;
  late?: boolean; // 녹음 중이 아닐 때 넣어 본 시각을 모름
  skip?: boolean; // 회의록에 쓰지 않음(Claude 로 보내지 않는다)
}
export interface MeetingMinutes {
  text: string; // 회의록 글(## 요약 · 결정 · 할 일 · 확인 필요)
  createdAt: string;
  editedAt?: string; // 사용자가 고친 때
  lines: number; // 초안을 만들 때 있던 받아쓴 문장 수(뒤에 더 녹음했는지 알려 주는 데 쓴다)
  shots?: number[]; // 초안을 만들 때 함께 읽은 본 자료 번호
  prev?: { text: string; createdAt: string; editedAt?: string; lines: number; shots?: number[] }; // 바로 앞 회의록(되돌리기)
}
export interface Meeting {
  id: string;
  title: string;
  attendees: string; // 참석자(쉼표로 적은 글 그대로)
  consent: boolean; // 참석자에게 녹음을 알렸다고 표시했는지
  notes: string; // 내 메모
  state: MeetingState;
  segments: MeetingSegment[];
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  interrupted?: boolean; // 녹음 중에 앱이 꺼져 끝난 회의
  minutes?: MeetingMinutes;
  items?: MeetingItem[]; // 회의록의 할 일·결정과 갈 곳
  marks?: number[]; // 중요 표시한 시각(초)
  split?: boolean; // 말한 사람 나누기(녹음하는 동안만 소리를 임시로 두고 끝나면 지움)
  speakerCount?: number; // 말한 사람 수(없으면 자동)
  speakerNames?: Record<string, string>; // 사람 번호 → 이름
  shots?: MeetingShot[]; // 회의 중에 본 자료 그림(본 시각 순). 그림 파일은 meetings/<id>-shots/
  shotSeq?: number; // 마지막으로 쓴 본 자료 번호
  breaks?: MeetingBreak[]; // 받아쓰기가 끊긴 곳
  system?: boolean; // 컴퓨터에서 나는 소리도 받기(온라인 회의)
  readable?: boolean; // 라노가 읽어도 됨
  template?: MeetingTemplate; // 회의록 모양(없으면 기본)
  prevId?: string; // 사용자가 고른 앞 회의. 'none' 이면 잇지 않음, 없으면 제목으로 찾음
  fromFile?: string; // 녹음 파일로 만든 회의면 파일 이름
}
export interface MeetingSummary {
  id: string;
  title: string;
  state: MeetingState;
  createdAt: string;
  endedAt?: string;
  lines: number; // 받아쓴 문장 수
  minutes: boolean; // 회의록이 있는지
}
export type MeetingEvent =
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

// ---------- 할 일 목록 (사용자와 라노가 함께 보는 굵직한 일) ----------
// 상태: waiting 대기(나중에 할 일) · active 진행 중(리더에게 넘김) · review 확인 요청(리더 보고 도착, 사용자가 볼 차례) · hold 기다리는 중(앱 밖의 답·일을 기다림) · done 완료
// 규칙: 완료(done)는 사용자만 표시한다. 라노는 waiting/active/review 까지만 바꾼다.
export type TodoStatus = 'waiting' | 'active' | 'review' | 'hold' | 'done';
export interface TodoItem {
  id: string;
  missionId: string | null; // null = 미션 밖의 일
  title: string;
  status: TodoStatus;
  queued?: boolean; // active 인데 리더가 앞 과제를 하느라 아직 시작 못 함
  note?: string; // 짧은 메모 (예: "리더 보고 도착 11/04 23:10", "중단됨")
  taskId?: string; // 이 할 일로 돌린 마지막 과제(결과물함 카드와 잇는다)
  workId?: string; // 이 할 일이 진행되는 업무 방(왼쪽 업무 목록). 업무 하나가 곧 할 일 하나 (0.9.16)
  meetingId?: string; // 이 할 일이 나온 회의(회의 탭)
  due?: string; // 기한(YYYY-MM-DD)
  steps?: TodoStep[]; // 마일스톤(단계). 순서대로, 많아야 6개
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
}
/** 과제 결과 폴더의 파일 하나 (0.9.18) */
export interface TaskFile {
  rel: string; // 결과 폴더 기준 경로
  name: string;
  size: number;
  at: string;
  kind: 'sheet' | 'doc' | 'web' | 'image' | 'text' | 'other';
}
export type TaskFileAct = 'peek' | 'open' | 'save' | 'reveal' | 'folder';
/** 할 일의 단계(마일스톤) 하나 */
export interface TodoStep {
  title: string;
  done: boolean;
}
export const TODO_MCP_NAME = 'rano-todo';
export interface TodoStoreApi {
  list(): TodoItem[];
  get(id: string): TodoItem | undefined;
  add(missionId: string | null, title: string, by: 'user' | 'rano'): TodoItem;
  update(id: string, patch: { title?: string; status?: TodoStatus; queued?: boolean; note?: string; taskId?: string; workId?: string; meetingId?: string; steps?: string[]; doneSteps?: number[]; undoneSteps?: number[]; due?: string }, by: 'user' | 'rano' | 'app'): TodoItem;
  move(id: string, dir: -1 | 1): void;
  remove(id: string, by: 'user' | 'rano'): void;
  describe(): string; // 라노 프롬프트용 글
}

// ---------- 모듈 사이 약속 ----------
export type Emit = (e: RanoUiEvent) => void;

// 기억 담당이 구현: src/main/memory/memoryService.ts
//   export class MemoryService implements MemoryServiceApi { constructor(config: RanoConfig, emit: Emit) }
export interface MemoryFile {
  name: string; // 'me.md'
  content: string;
}
export interface MemoryServiceApi {
  readAll(): Promise<MemoryFile[]>; // config.memoryFiles 순서대로. 없는 파일은 빈 문자열
  read(name: string): Promise<string>;
  // 파일 전체를 바꿔 쓰고, autoCommit 이면 memory 폴더 로컬 git 에 자동 커밋
  write(name: string, content: string, reason: string): Promise<{ committed: boolean; note?: string }>;
}
// 기억 담당이 구현: src/main/memory/memoryTools.ts
//   export function createMemoryMcpServer(memory: MemoryServiceApi): McpSdkServerConfigWithInstance
//   서버 이름은 MEMORY_MCP_NAME, 도구는 read_memory / update_memory
export const MEMORY_MCP_NAME = 'rano-memory';

// 엔진 담당이 구현: src/main/engine/conversationStore.ts
//   export class ConversationStore { constructor(config: RanoConfig, file?: string) } — 기본은 runs/rano/conversation.json.
//   2단계: file 을 주면 그 절대 경로에 저장 (리포 리더 대화: runs/missions/<id>/conversation.json)
export interface ConversationStoreApi {
  load(): Promise<{ sessionId: string | null; messages: ChatMessage[] }>;
  append(message: ChatMessage): Promise<void>;
  setSessionId(sessionId: string): Promise<void>;
}
// 엔진 담당이 구현: src/main/engine/ranoSession.ts (줄·차례 흐름은 ranoCore.ts, 줄 규칙은 ranoLanes.ts)
//   export class RanoSession { constructor(deps: { config; memory: MemoryServiceApi; store: ConversationStoreApi; emit: Emit; memoryMcp: unknown }) }
export interface RanoSessionApi {
  // 사용자 말을 바로 저장·emit 하고 줄(사용자 칸)에 세운 뒤 resolve 한다(라노 답을 기다리지 않음).
  // 앞 차례가 돌고 있으면 그 차례가 끝난 뒤, 그 사이 쌓인 내 말과 묶어 한 차례로 답한다.
  send(text: string, attachments?: ChatAttachment[], via?: 'mobile', workId?: string): Promise<void>;
  // 2단계: 앱이 라노에게 알림(리포 리더 보고 = 'report', 사용자의 직접 지시 사실 = 'direct'). 사용자 말풍선은 만들지 않는다.
  // 줄의 알림 칸(사용자 말 뒤)에 선다. 사용자 말 차례가 먼저 오면 그 프롬프트 앞에 붙고, 너무 오래 기다리면 따로 한 차례.
  // 처리되면(붙었거나 따로 답했거나) resolve.
  notify(text: string, kind?: 'report' | 'direct', workId?: string): Promise<void>;
  unanswered(): Promise<string[]>; // 앱이 꺼져 답하지 못한 내 말 id (줄에 서 있거나 지금 답하는 말은 뺌)
  resend(messageId: string): Promise<{ ok: boolean; message?: string }>; // 답하지 못한 내 말을 그대로 다시 줄에 세움
}
//   2단계: RanoSession deps 에 missionMcp(라노의 미션 도구 서버)가 추가된다. mcpServers 에 함께 넣고 권한 허용.
// 엔진 담당이 구현: src/main/engine/permissions.ts
//   export function createPermissionGate(config: RanoConfig, log: (line: PermissionLogEntry) => void): CanUseTool
export interface PermissionLogEntry {
  at: string;
  agent: string; // 'rano'
  tool: string;
  decision: 'allow' | 'deny';
  reason: string;
  command?: string; // 승인 카드가 뜬 Bash 명령: 비밀을 가린 명령 글(500자까지)
  target?: string; // 그 명령이 프로그램 끄기·지우기·인터넷 전송이면 대상(끌 이름·패턴, 지울 경로, 보낼 호스트)
}

// ================= 2단계 모듈 약속 =================
// 서버 이름. 라노 도구는 mcp__rano-mission__assign_to_mission, mcp__rano-mission__get_mission_status
export const MISSION_MCP_NAME = 'rano-mission';

// 조율·현황 담당이 구현: src/main/mission/tracker.ts
//   export class MissionTracker implements MissionTrackerApi { constructor(config: RanoConfig, mission: MissionConfig, emit: Emit) }
//   상태는 runs/missions/<id>/state.json 에 저장, 바뀔 때마다 emit({kind:'mission'}) 와 runs/events.jsonl 기록
export interface MissionTrackerApi {
  status(): MissionStatus;
  // taskId: 같은 미션에서 과제 여러 개가 동시에 돌 때 어느 과제의 일인지 (없으면 가장 최근 과제)
  taskStart(task: { title: string; from: 'rano' | 'user' }): MissionTask; // 이 과제 팀원 목록 새로, 리더 working
  taskEnd(result: { ok: boolean; report: string }, taskId?: string): void; // 다른 과제가 없으면 리더 idle, 이 과제의 working 팀원은 done 처리
  memberStart(role: string, task: string, taskId?: string): void; // reviewerRoles 면 reviewing, 아니면 working
  memberEnd(role: string, ok: boolean, taskId?: string): void; // done
  activity(who: string, text: string, taskId?: string): void; // 최근 활동에 추가
  setPendingApprovals(n: number): void; // 3단계: 승인 대기 건수 (승인함이 바뀔 때 main 이 부름)
  setQueue(items: QueuedTaskView[]): void; // 기다리는 과제 목록 (디스패처가 바뀔 때마다 부름)
}

// 리포 리더 담당이 구현: src/main/mission/leaderSession.ts
//   export class MissionLeader implements MissionLeaderApi
//   constructor(deps: { config: RanoConfig; mission: MissionConfig; tracker: MissionTrackerApi; store: ConversationStoreApi; emit: Emit })
//   run 은 큐로 하나씩 처리. 시작 시 tracker.taskStart, 팀원 호출 시 memberStart/End, 끝나면 tracker.taskEnd.
//   대화 기록(store)과 emit({kind:'leaderMessage'}) 로 지시(role rano/user)와 리더 답(role leader)을 남긴다.
export interface MissionLeaderApi {
  run(task: { text: string; from: 'rano' | 'user'; onStart?: () => void; onTask?: (taskId: string) => void; planFirst?: boolean; preSync?: boolean; attachments?: ChatAttachment[] }): Promise<{ ok: boolean; report: string; taskId?: string }>; // onTask: 과제 번호가 정해졌을 때(업무에 다는 데 씀) // preSync: 사용자가 직접 받아오기를 시킴(받아오기는 승인 없이) // planFirst: 기획(안 선택) 먼저, 고른 뒤 구현 // onStart: 앞 과제가 끝나고 이 과제를 실제로 시작할 때
  busy(): boolean;
  working?(): number; // 같은 미션 동시 작업: 지금 일하는 리더 수
  note?(text: string, taskId?: string): number; // 진행 중 과제에 사용자의 말을 덧붙여 전함(리더가 다음 단계에서 읽음). 전한 과제 수 (0.9.12)
  stop?(taskId?: string): boolean; // 사용자가 진행 중 과제를 멈춤. taskId 가 없으면 진행 중인 과제 모두. 멈춘 것이 있으면 true
  close?(): void; // 3단계: 앱을 끌 때 진행 중인 일과 승인 대기를 정리
}

// 조율·현황 담당이 구현: src/main/mission/dispatcher.ts
//   export class MissionDispatcher implements MissionDispatcherApi
//   constructor(deps: { config: RanoConfig; leaders: Map<string, MissionLeaderApi>; trackers: Map<string, MissionTrackerApi>;
//                      notifyRano: (text: string, kind?: 'report' | 'direct') => Promise<void>; onReport?: (card) => void })
//   assign/userSend 는 기다리지 않고 바로 접수 문구를 돌려준다. 리더 일이 끝나면 onReport 로 보고 첫 줄 카드를 바로 띄우고,
//   미션 기억(진행업무.md)에 한 줄 남기고 미션 홈 자동 저장(autoCommit, 기억 담당 모듈 재사용) 후 notifyRano 로 보고를 전달한다.
//   userSend 는 시작할 때 notifyRano(…, 'direct') 로 "사용자가 ○○ 리더에게 직접 지시함: …" 을 알린다 (결정 11).
export interface MissionDispatcherApi {
  assign(missionId: string, text: string, todoId?: string, planFirst?: boolean, preSync?: boolean, workId?: string): Promise<string>; // 라노가 배정. 접수 문구 반환. todoId 를 주면 그 할 일과 연결
  userSend(missionId: string, text: string, attachments?: ChatAttachment[], workId?: string): Promise<void>; // 사용자가 미션 카드에서 직접 지시
  note?(missionId: string, text: string, taskId?: string): { ok: boolean; message: string }; // 진행 중 과제에 사용자의 말을 덧붙여 전함 (0.9.12)
  statuses(): MissionStatus[];
  resumePending?(): void; // 앱을 켤 때 한 번: 지난번에 기다리던 과제를 이어서 맡기고, 하다 멈춘 과제를 정리한다
}
// 조율·현황 담당이 구현: src/main/mission/missionTools.ts
//   export function createMissionMcpServer(dispatcher: MissionDispatcherApi, config: RanoConfig): McpSdkServerConfigWithInstance

// ================= 3단계 모듈 약속 =================
export type ApprovalKind =
  | 'teamPlan' // 팀 구성안
  | 'decision' // 결정 필요 사항 묶음 (선택지·권장안)
  | 'write' // 작업 대상 폴더 안 파일 쓰기
  | 'outsideWrite' // 작업 대상 폴더 밖 쓰기
  | 'commit' // git commit·push
  | 'delete' // 파일·폴더 삭제
  | 'db' // DB 쓰기
  | 'deploy' // 배포·운영 설정 변경
  | 'external' // 타인 Confluence 공간 게시·수정, 메일·제출
  | 'numbers' // 수치 레지스트리 상태 변경
  | 'reverseDecision' // 기존 결정 번복
  | 'estimate' // 추정값 사용
  | 'command' // 그 밖에 판단이 필요한 실행 명령
  | 'bundle' // 여러 파일 쓰기를 한 번에 (파일마다 골라서 승인)
  | 'other';

/** 묶음 승인의 파일 하나 */
export interface BundleFile {
  rel: string; // 작업 폴더 기준 경로 (화면 표시·고르기용)
  abs: string; // 반영할 절대 경로
  draft: string; // 시안 폴더의 새 내용 파일 절대 경로
  change?: FileChange;
}

/** 파일 쓰기 승인: 바뀌기 전·후 내용 (비밀로 보이는 줄은 가림) */
export interface FileChange {
  before: string; // 지금 내용 (새 파일이면 '')
  after: string; // 바뀐 뒤 내용
  isNew: boolean;
  truncated?: boolean; // 너무 커서 앞부분만
}

export interface ApprovalRequest {
  id: string;
  missionId: string;
  taskId?: string;
  who: string; // '홈페이지 리더' 또는 역할 이름(work-writer)
  kind: ApprovalKind;
  title: string; // 한 줄 제목. 예: "홈페이지 리포에 변경 내용 기록(커밋)"
  what: string; // 무엇을 하려는지 (기능·화면 기준 쉬운 말)
  why: string; // 왜 하려는지
  recommendation: string; // 리포 리더의 권장안 (없으면 '')
  detail?: string; // 자세히: 파일 위치, 바뀌는 내용 미리보기, 명령 원문 등 (화면에서 접어서 보여줌, 비밀 값 금지)
  filePath?: string; // 쓰기·삭제 대상 절대 경로
  change?: FileChange; // 파일 쓰기면 바뀌기 전·후 (승인함에서 색으로 비교)
  bundle?: BundleFile[]; // 묶음 승인: 파일 여러 개
  picked?: string[]; // 묶음 승인에서 사용자가 반영하기로 고른 파일(rel)
  status: 'pending' | 'approved' | 'rejected' | 'revise' | 'expired';
  decisionNote?: string; // 반려·수정 요청 때 사용자가 남긴 말
  rememberFile?: boolean; // 승인하면서 "이번 과제 동안 다시 묻지 않기"를 골랐는지
  rememberKey?: string; // 다시 묻지 않을 범위(file:경로 · ext:도구). 있으면 승인함에 체크 칸이 나온다. 명령(Bash) 요청에는 없다
  rememberLabel?: string; // 체크 칸 문구
  tool?: string; // 요청을 만든 도구(Bash·Write·Edit·mcp__…). 'Bash' 면 체크 칸을 띄우지 않고 기억도 만들지 않는다
  createdAt: string;
  decidedAt?: string;
  // ---- 결정 필요(kind: decision) 카드: 항목마다 안을 고른다 ----
  decisionItems?: DecisionItem[];
  planGate?: boolean; // 기획 단계 결정: 승인되기 전에는 작업 폴더를 고칠 수 없다(앱이 막음)
  choices?: Record<string, string>; // 사용자가 고른 안 (항목 id → 안 key). 승인 때만
}

export interface DecisionOption {
  key: string; // 'A', 'B', 'C' …
  label: string; // 한 줄 설명
  detail?: string; // 장단점 등
  preview?: string; // 시안 파일 절대 경로 (이 과제의 시안 폴더 안, 앱이 확인함) — 승인함의 [시안 열기]
}
export interface DecisionItem {
  id: string; // '1', '2' …
  question: string; // 무엇을 정할지
  options: DecisionOption[];
  recommended: string; // 권장안 key
}

export interface ApprovalDecision {
  decision: 'approve' | 'reject' | 'revise';
  note?: string; // 반려·수정 요청 사유
  rememberFile?: boolean; // rememberKey 가 있는 요청을 승인할 때만 의미(이번 과제 동안 다시 묻지 않기)
  choices?: Record<string, string>; // decision 카드 승인 때 고른 안 (항목 id → 안 key). 없으면 권장안대로
  picked?: string[]; // 묶음 승인 때 고른 파일(rel). 없으면 모두
}

// 승인함·결과물 담당이 구현: src/main/approvals/approvalQueue.ts
//   export class ApprovalQueue implements ApprovalQueueApi
//   constructor(deps: { config: RanoConfig; emit: Emit; onChange?: () => void; notify?: (title: string, body: string) => void })
//   runs/approvals.json 에 저장. 앱 시작 때 남아 있던 pending 은 'expired'(앱이 꺼져 요청한 에이전트가 사라짐).
//   바뀔 때마다 emit({kind:'approvals'}) + onChange() + runs/events.jsonl 기록. 새 pending 이 생기면 notify(맥 알림).
export interface ApprovalQueueApi {
  // 결정될 때까지 기다린다(이 동안 요청한 에이전트는 멈춘다). signal 이 abort 되면 'expired' 로 바꾸고 reject 로 끝낸다.
  request(
    req: Omit<ApprovalRequest, 'id' | 'status' | 'createdAt' | 'decidedAt' | 'decisionNote' | 'rememberFile'>,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision & { id: string }>;
  decide(id: string, d: ApprovalDecision): void; // pending 이 아니면 무시
  list(): ApprovalRequest[]; // 대기 먼저, 그다음 최신순 (최근 100건)
  pendingCount(missionId?: string): number;
  isFileGranted(taskId: string, filePath: string): boolean; // rememberFile 로 승인된 파일인지 (같은 과제 안에서만)
  isGranted(taskId: string, key: string): boolean; // rememberKey 범위가 이번 과제 동안 승인됐는지
}

export interface TaskOutput {
  taskId: string;
  missionId: string;
  title: string;
  from: 'rano' | 'user';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt?: string;
  leaderReport?: string; // 리포 리더 최종 보고
  reviewReports: { role: string; text: string; at: string }[]; // 검수 역할(reviewerRoles)이 돌려준 결과
  changedFiles: { path: string; change: 'added' | 'modified' | 'deleted'; rel?: string; folder?: string }[]; // 과제 동안 작업 대상 폴더에서 바뀐 파일(절대 경로). rel = 작업 폴더 기준 경로, folder = 작업 폴더 이름
  stats?: TaskStats; // 사용량·승인 카드 수(0.9.4 부터 기록)
  stoppedByUser?: boolean;
}

// 승인함·결과물 담당이 구현: src/main/approvals/outputs.ts
//   export class OutputsStore implements OutputsApi
//   constructor(deps: { config: RanoConfig; emit: Emit })
//   runs/missions/<id>/outputs.json 에 저장. 바뀔 때마다 emit({kind:'outputs'}).
//   taskStarted: 작업 대상 폴더마다 git 상태(+ 이미 바뀌어 있던 파일의 내용 해시)를 찍어 둔다(읽기 명령만).
//   taskEnded: 다시 찍어 비교해 changedFiles 를 만들고, 미션 홈 outputs.md 표에 한 줄 추가한다.
export interface OutputsApi {
  taskStarted(mission: MissionConfig, task: MissionTask): Promise<void>;
  reviewReport(missionId: string, taskId: string, role: string, text: string): void;
  taskEnded(mission: MissionConfig, task: MissionTask, report: string): Promise<void>;
  list(missionId?: string): TaskOutput[]; // 최신 과제 먼저
}

// 권한 담당(리포 리더 쪽)이 구현:
//   MissionLeader deps 에 approvals: ApprovalQueueApi, outputs: OutputsApi 추가.
//   리더 전용 도구 서버 이름 LEADER_MCP_NAME, 도구 request_approval { kind, title, what, why, recommendation, detail? }
//   (kind 는 teamPlan | numbers | reverseDecision | estimate | external | other). 결과 문구로 승인·반려·수정 요청과 사유를 돌려준다.
//   팀 구성안(teamPlan)이 그 과제에서 승인되기 전에는 팀원 호출(Agent)을 거절한다.
export const LEADER_MCP_NAME = 'rano-leader';

// ================= 조직(미션 관리·인재풀) 약속 =================
// 본체 담당 구현: src/main/admin/ (createOrgAdmin). 화면 담당 구현: src/renderer/org*.ts
// 원칙: ~/work 아래는 읽기만 한다(폴더 점검은 이름·목록만 보고 파일 내용은 열지 않는다). 앱이 쓰는 곳은 ~/rano 안뿐이다
//   (config/rano.json, missions/<구역>/<id>/, pool/<구역>/, memory/missions.md).

/** 작업 폴더·참고 폴더 후보를 점검한 결과. 화면은 problems 가 있으면 고를 수 없게 하고, warnings 는 보여 주기만 한다. */
export interface FolderInspection {
  path: string; // 절대 경로(심볼릭 링크 푼 것)
  display: string; // 홈을 ~ 로 줄인 경로
  ok: boolean; // problems 가 없으면 true
  problems: string[]; // 고를 수 없는 이유(쉬운 한국어). 예: "~/work 안의 폴더만 고를 수 있어요"
  warnings: string[]; // 예: "홈페이지 미션과 같은 폴더예요"
  isGitRepo: boolean;
  branch?: string;
  ruleFiles: string[]; // 리포 규칙 파일 절대 경로 (CLAUDE.md, AGENTS.md 등 맨 위 폴더에 있는 것)
  secretCandidates: string[]; // 비밀로 보이는 파일·폴더 절대 경로 (이름만 보고 판단, 깊이 3까지) — 차단 후보
  deploysOnPush: boolean; // push 하면 배포될 수 있다는 흔적이 있는지
  deployHints: string[]; // 흔적 이름. 예: ['Jenkinsfile', 'Diyfile.yaml']
}

/** 인재풀의 역할 하나 */
export interface RoleInfo {
  name: string; // 파일 이름(확장자 빼고) = 부를 때 쓰는 이름
  description: string;
  tools: string[] | null; // 역할 파일의 tools (없으면 null = 기본 도구)
  canWrite: boolean; // Write/Edit 를 쓸 수 있는지
  canRun: boolean; // Bash 를 쓸 수 있는지
  zone: Zone; // 이 역할을 쓸 수 있는 구역
  source: 'work' | 'pool' | 'mission'; // work = ~/work/.claude/agents(읽기만), pool = ~/rano/pool/<구역>, mission = 미션 홈 roles/
  dir: string; // 역할 파일이 있는 폴더 절대 경로
  editable: boolean; // 앱이 고칠 수 있는지 (pool 만 true)
  usedBy: string[]; // 이 역할을 쓰는 미션 id
  body?: string; // 지침 본문 (orgRole 에서만 채움)
  model: RoleModel; // 이 역할이 쓰는 모델. 'default' = 라노 설정(models.member). 회사 역할 폴더의 역할은 늘 'default'
}

/** 역할 모델: 기본(라노 설정) · Opus · Sonnet · Fable */
export type RoleModel = 'default' | 'opus' | 'sonnet' | 'fable';
/** 팀원에게 넣을 수 있는 모델(팀 구성안에서 사용자가 고름). Fable 은 사용자만 고르고 리더는 추천하지 않는다 */
export type MemberModel = 'opus' | 'sonnet' | 'fable';
export const MEMBER_MODEL_LABEL: Record<MemberModel, string> = { opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable' };

/** 역할 만들기·고치기 입력 (pool 에만 저장) */
export interface RoleDraft {
  zone?: Zone; // 저장할 인재풀 구역 (없으면 회사)
  name: string; // 영문 소문자·숫자·- 만 (예: 'report-writer')
  description: string;
  canWrite: boolean;
  canRun: boolean;
  body: string;
  model?: RoleModel; // 없으면 'default'
}

/** 미션 만들기·고치기 입력 */
/** 쓰기 방식: 읽기만 · 파일 하나까지 승인함 · 믿는 미션(리포 안 고치기·시험은 묻지 않음) */
export type WriteMode = 'readOnly' | 'approval' | 'trusted';

export interface MissionDraft {
  name: string;
  goal: string; // 헌장 '목표'에 들어감
  zone: Zone; // 고치기에서는 바꿀 수 없음
  target: string; // 작업 폴더 절대 경로 (orgInspect ok 인 것)
  readonlyRefs: string[];
  blocked: string[]; // 추가로 막을 파일·폴더 절대 경로 (secretCandidates 에서 고른 것 등)
  writeMode: WriteMode; // approval = 승인함을 거쳐 쓰기, trusted = 리포 안 고치기는 묻지 않기
  writeConfirmed: boolean; // approval·trusted 이면 사용자가 확인 창에서 확인했는지 (false 면 본체가 거절)
  roles: string[];
  reviewerRoles: string[]; // roles 의 일부. 작업 담당(검수 아닌 역할) 1개 이상 + 검수 1개 이상이어야 함
}

export interface MissionSummary {
  id: string;
  name: string;
  zone: 'work' | 'personal';
  goal?: string;
  target: string; // 첫 작업 폴더 절대 경로
  readonlyRefs: string[];
  blocked: string[]; // 이 미션 작업 폴더 안에 걸린 차단 항목
  writeMode: WriteMode;
  roles: string[];
  reviewerRoles: string[];
  archived: boolean;
  home: string;
  active: boolean; // 지금 실행 중인 앱에 반영돼 있는지 (false 면 다시 시작해야 반영)
  applyWhenIdle?: boolean; // 고친 설정이 진행 중 과제가 끝나면 반영됨(앱을 다시 켜지 않아도 됨, 0.9.19)
}

export interface AdminResult {
  ok: boolean;
  message: string; // 쉬운 한국어 결과 문구
  id?: string; // 만든 미션 id 또는 역할 이름
  needsRestart?: boolean; // true 면 화면이 "앱 다시 시작" 버튼을 보여 준다
}

/** 라노가 대화를 듣고 만든 미션 구성안. 아무것도 만들거나 쓰지 않는다. 사용자가 조직 탭에서 확인·고친 뒤 직접 만든다.
 *  쓰기 권한·비밀 파일 차단은 구성안에 넣지 않는다(사용자가 미션 추가 화면에서 직접 정한다). */
export interface MissionProposal {
  id: string;
  createdAt: string;
  name: string;
  goal: string;
  zone: Zone;
  target?: string; // 작업 폴더 제안 (절대 경로, 구역 루트 아래). 모르면 비움
  targetNote?: string; // 폴더 점검에서 나온 문제·경고 요약 (있으면)
  readonlyRefs: string[];
  roles: string[]; // 기존 역할 이름 + newRoles 의 이름
  reviewerRoles: string[];
  newRoles: RoleDraft[]; // 인재풀에 새로 만들 역할 초안 (미션을 만들 때 함께 만든다)
  reason: string; // 왜 이렇게 짰는지 한두 줄
}
export const ORG_MCP_NAME = 'rano-org';

/** 현황판 사무실 창밖에 보일 날씨 */
export type Weather = 'clear' | 'cloud' | 'rain' | 'snow';
