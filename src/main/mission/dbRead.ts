// 믿는 미션의 운영 DB 읽기 조회 (2026-11-12 사용자 결정)
// 미션에 지정한 외부 연결 도구(예: 원격 앱에서 명령 한 번 실행)로, 지정한 앱에서, 정해진 꼴의 psql 읽기 조회만 승인 없이 바로 한다.
// 정해진 꼴: [PGPASSWORD="$POSTGRES_PASSWORD"] PGOPTIONS='-c default_transaction_read_only=on' psql [허용 옵션] -c "SELECT …" [-c "…"] [2>&1] [| head -N]
//   또는 psql [허용 옵션] -c "SET default_transaction_read_only=on;" -c "SELECT …" …
// 읽기 전용 거래(트랜잭션)로 묶이고, 문장은 SELECT·WITH·EXPLAIN·SHOW·TABLE·VALUES 로 시작해야 하며, 쓰기 단어·위험 함수·셸 확장이 있으면 승인함으로 간다.
import type { MissionConfig } from '../../shared/types.js';

/** 셸 단어 하나. quoted: 따옴표 안에서 온 글자가 있는지 */
interface Word {
  text: string;
  quoted: boolean;
}

/** 아주 좁은 셸 쪼개기. 따옴표 밖의 ; & | > < ` $( 와 줄바꿈은 따로 표시. 해석할 수 없으면 null */
function splitShell(cmd: string): (Word | { op: string })[] | null {
  const out: (Word | { op: string })[] = [];
  let i = 0;
  let cur: Word | null = null;
  const push = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  while (i < cmd.length) {
    const ch = cmd[i];
    if (ch === ' ' || ch === '\t') {
      push();
      i++;
      continue;
    }
    if (ch === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end < 0) return null;
      cur = cur ?? { text: '', quoted: false };
      cur.text += cmd.slice(i + 1, end);
      cur.quoted = true;
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let s = '';
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        if (cmd[j] === '\\') {
          // 큰따옴표 안에서는 \" 만 받는다(따옴표 붙은 열 이름)
          if (cmd[j + 1] !== '"') return null;
          s += '"';
          j++;
          continue;
        }
        if (cmd[j] === '$' || cmd[j] === '`') return null;
        s += cmd[j];
      }
      if (j >= cmd.length) return null;
      cur = cur ?? { text: '', quoted: false };
      cur.text += s;
      cur.quoted = true;
      i = j + 1;
      continue;
    }
    if (ch === '2' && cmd.startsWith('2>&1', i) && !cur) {
      out.push({ op: '2>&1' });
      i += 4;
      continue;
    }
    if (';&|<>`\n\r\\$(){}*?[]!#~'.includes(ch)) {
      push();
      out.push({ op: ch });
      i++;
      continue;
    }
    cur = cur ?? { text: '', quoted: false };
    cur.text += ch;
    i++;
  }
  push();
  return out;
}

const READ_START = /^\s*(select|with|explain|show|table|values)\b/i;
/** 쓰기·거래 바꾸기·설정 바꾸기 낱말 */
const WRITE_WORD =
  /\b(insert|update|delete|merge|upsert|drop|alter|truncate|create|grant|revoke|copy|vacuum|analyze|reindex|cluster|lock|set|reset|begin|commit|rollback|abort|savepoint|prepare|execute|deallocate|do|call|listen|notify|unlisten|refresh|security|comment|discard|load|import|checkpoint|into)\b/i;
/** 읽기 거래에서도 부작용이 있거나 서버 파일·다른 접속을 건드리는 함수 */
const RISKY_FN =
  /\b(pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|set_config|pg_sleep\w*|pg_advisory\w*|pg_try_advisory\w*|lo_\w+|dblink\w*|pg_read_file|pg_read_binary_file|pg_ls_\w+|pg_stat_file|pg_file_\w+|pg_logical_\w+|pg_create_\w+|pg_drop_\w+|pg_replication_\w+|pg_switch_wal|pg_promote|pg_backup_\w+|nextval|setval|currval|txid_\w+|pg_notify|query_to_xml\w*|table_to_xml\w*|database_to_xml\w*|cursor_to_xml\w*|xmlparse|pg_import_system_collations|pg_wal_\w+|pg_current_wal\w*)\s*\(/i;

/** SQL 한 문장이 읽기만 하는지. 문자열 안 글자는 빼고 본다 */
export function isReadOnlySql(sql: string): boolean {
  if (sql.length > 20000) return false;
  if (/--|\/\*|\\/.test(sql)) return false; // 주석·psql 명령(\! 등) 금지
  const noStr = sql.replace(/'(?:[^']|'')*'/g, "''");
  if (/'/.test(noStr.replace(/''/g, ''))) return false; // 닫히지 않은 문자열
  if (/\$/.test(noStr)) return false; // 달러 따옴표·자리 표시
  const body = noStr.replace(/;\s*$/, '');
  if (body.includes(';')) return false; // 한 -c 에 한 문장
  if (!READ_START.test(body)) return false;
  if (/^\s*explain\b/i.test(body) && /\banaly[sz]e\b/i.test(body)) return false;
  // 열 이름 "update" 처럼 큰따옴표로 감싼 이름은 빼고 본다
  const bare = body.replace(/"(?:[^"]|"")*"/g, '""');
  if (WRITE_WORD.test(bare)) return false;
  if (RISKY_FN.test(bare)) return false;
  return true;
}

const ENV_VAR = /^\$\{?(POSTGRES|PG)[A-Z_]*(:-[A-Za-z0-9_]+)?\}?$/;
const SECRET_VAR = /PASS|SECRET|TOKEN|KEY/;
const RO_SET = /^\s*set\s+(session\s+)?default_transaction_read_only\s*(=|to)\s*(on|true)\s*;?\s*$/i;
const READ_ONLY_PGOPTIONS = /^PGOPTIONS=-c default_transaction_read_only=on$/;
/** 맨 앞에 붙일 수 있는 비밀번호 넘기기: 서버 안의 변수 이름만(값을 적으면 안 됨). 값은 psql 에만 넘어가고 화면에 나오지 않는다 (0.9.12) */
// 서버에 따라 비밀번호가 변수 대신 파일(POSTGRES_PASSWORD_FILE)에만 있어, 그 파일을 읽어 넘기는 꼴도 글자 그대로 받는다 (0.9.16)
const PW_FILE = String.raw`\$\(cat "?\$\{?POSTGRES_PASSWORD_FILE\}?"?\)`;
const PASSWORD_PREFIX = new RegExp(String.raw`^PGPASSWORD="(?:\$\{?POSTGRES_PASSWORD\}?|${PW_FILE}|\$\{POSTGRES_PASSWORD:-${PW_FILE}\})"[ \t]+`);

/**
 * 정해진 꼴의 psql 읽기 조회인지.
 * 셸 확장($)은 -U·-d 값의 POSTGRES*·PG* 변수 하나만 받는다(비밀번호·토큰 변수는 안 됨).
 */
export function isReadOnlyPsql(command: string): boolean {
  if (typeof command !== 'string' || command.length > 30000) return false;
  command = command.replace(PASSWORD_PREFIX, '');
  // -U "$POSTGRES_USER" 같은 변수 자리는 따로 확인하고 자리표로 바꾼다
  const vars: string[] = [];
  const masked = command.replace(/(-[Ud])\s+"(\$\{?[A-Z_]+(?::-[A-Za-z0-9_]+)?\}?)"/g, (_m, opt: string, v: string) => {
    vars.push(v);
    return `${opt} __VAR${vars.length - 1}__`;
  });
  if (vars.some((v) => !ENV_VAR.test(v) || SECRET_VAR.test(v))) return false;
  const toks = splitShell(masked);
  if (!toks || !toks.length) return false;
  let i = 0;
  const word = (t: (typeof toks)[number] | undefined): t is Word => !!t && 'text' in t;
  // 1) 읽기 전용 설정이 맨 앞
  // (또는 PGOPTIONS 없이 첫 -c 가 SET default_transaction_read_only=on)
  const first = toks[i];
  const pgopt = word(first) && READ_ONLY_PGOPTIONS.test(first.text);
  if (pgopt) i++;
  let roSet = false;
  const psql = toks[i++];
  if (!word(psql) || psql.quoted || psql.text !== 'psql') return false;
  let sqlCount = 0;
  // 2) psql 옵션
  while (i < toks.length) {
    const t = toks[i];
    if (!word(t)) break;
    if (t.quoted) return false;
    const opt = t.text;
    if (/^-[XAtqn]+$/.test(opt) || opt === '--no-psqlrc') {
      i++;
      continue;
    }
    if (opt === '-U' || opt === '-d') {
      const v = toks[i + 1];
      if (!word(v) || !(/^__VAR\d+__$/.test(v.text) || /^[A-Za-z0-9_]+$/.test(v.text))) return false;
      i += 2;
      continue;
    }
    if (opt === '-h') {
      const v = toks[i + 1];
      if (!word(v) || !/^(127\.0\.0\.1|localhost)$/.test(v.text)) return false;
      i += 2;
      continue;
    }
    if (opt === '-F') {
      const v = toks[i + 1];
      if (!word(v) || !/^.{1,5}$/.test(v.text) || /[\n\\]/.test(v.text)) return false;
      i += 2;
      continue;
    }
    if (opt === '-v' || opt === '-P') {
      const v = toks[i + 1];
      if (!word(v) || !/^(ON_ERROR_STOP=[01]|pager=off|footer=off|format=\w+|border=\d|null=\w*)$/.test(v.text)) return false;
      i += 2;
      continue;
    }
    if (opt === '-c') {
      const v = toks[i + 1];
      if (!word(v) || !v.quoted) return false;
      if (!pgopt && !roSet && sqlCount === 0 && RO_SET.test(v.text)) {
        roSet = true;
        i += 2;
        continue;
      }
      if (!isReadOnlySql(v.text)) return false;
      sqlCount++;
      i += 2;
      continue;
    }
    return false;
  }
  if (!sqlCount || !(pgopt || roSet)) return false;
  // 3) 꼬리: 2>&1, | head -N
  if (i < toks.length && 'op' in toks[i] && (toks[i] as { op: string }).op === '2>&1') i++;
  if (i < toks.length) {
    const rest = toks.slice(i);
    const [p, h, ...args] = rest;
    if (!('op' in p) || p.op !== '|' || !word(h) || h.quoted || h.text !== 'head') return false;
    const a = args.map((x) => (word(x) && !x.quoted ? x.text : null));
    const ok = a.length === 0 || (a.length === 1 && /^-\d{1,6}$/.test(a[0] ?? '')) || (a.length === 2 && a[0] === '-n' && /^\d{1,6}$/.test(a[1] ?? ''));
    if (!ok) return false;
  }
  return true;
}

/** 믿는 미션에서 이 외부 연결 호출을 운영 DB 읽기 조회로 바로 허용하는지 */
export function trustedDbRead(mission: MissionConfig, toolName: string, input: Record<string, unknown>): boolean {
  const r = mission.dbRead;
  if (!mission.trustRepo || !r || toolName !== r.tool) return false;
  const app = input[r.appField ?? 'app_name'];
  const cmd = input[r.commandField ?? 'command'];
  if (typeof app !== 'string' || !r.apps.includes(app)) return false;
  // 미션이 아는 입력 말고 다른 값(시간 제한 말고)이 있으면 묻는다
  const known = new Set([r.appField ?? 'app_name', r.commandField ?? 'command', 'timeout_seconds']);
  if (Object.keys(input).some((k) => !known.has(k))) return false;
  return typeof cmd === 'string' && isReadOnlyPsql(cmd);
}

/** 리더·팀원 안내에 넣을 읽기 조회 꼴 설명. dbRead 가 없으면 빈 글 */
export function dbReadGuide(mission: MissionConfig): string {
  const r = mission.dbRead;
  if (!mission.trustRepo || !r) return '';
  return `운영 DB 읽기 조회는 ${r.tool} 도구로, 앱 ${r.apps.join('·')} 에서 아래 꼴로 하면 묻지 않고 바로 된다: PGPASSWORD="\${POSTGRES_PASSWORD:-$(cat "$POSTGRES_PASSWORD_FILE")}" PGOPTIONS='-c default_transaction_read_only=on' psql -X -At -F '|' -U "$POSTGRES_USER" -d "\${POSTGRES_DB:-postgres}" -c "SELECT …" (문장마다 -c 하나, 끝에 2>&1 · | head -N 가능. 맨 앞 PGPASSWORD 는 이 글자 그대로만 되고(변수가 비어 있으면 서버의 비밀번호 파일을 읽어 넘긴다) 빼도 된다. 비밀번호를 묻는 오류가 나면 붙인다). 주석·psql 명령(\\…)·$ 확장·쓰기 낱말(insert·update·set 등)이 섞이면 승인함으로 간다. 다른 꼴(node 스크립트 등)이나 바꾸는 쿼리는 승인함으로 간다.`;
}

// ------------------------------------------------------------------
// 운영 앱 안 읽기 전용 조회 (0.9.22, 2026-12-01 사용자 결정)
// 리더가 운영 앱 안에서 스크립트(node·python)로 읽기 전용 거래를 열어 조회하는 꼴. psql 꼴과 달리 코드라서 글자만으로 읽기임을 확신할 수 없다.
// 그래서 바로 허용하지 않고, 사용자가 카드를 한 번 승인하면 그 과제 동안 같은 앱의 같은 꼴만 다시 묻지 않는다.
// ------------------------------------------------------------------

const RO_DECLARE = /set\s+transaction\s+read\s+only|default_transaction_read_only\s*(=|to)\s*(on|true)/i;
/** 바꾸는 SQL·거래 풀기·위험 함수 */
const QUERY_WRITE_SQL =
  /\b(insert\s+into|update\s+[\w".]+\s+set|delete\s+from|merge\s+into|drop\s+(table|index|schema|database|view|column|function|trigger|sequence|type|materialized)|alter\s+(table|index|schema|database|view|role|user|system|sequence|type)|truncate|create\s+(table|index|schema|database|view|function|trigger|sequence|type|extension|role|user|temp|temporary|unique|or\s+replace|materialized)|grant\s|revoke\s|vacuum|reindex|refresh\s+materialized|read\s+write|copy\s+[\w".]+\s*(\(|from|to)|select\s[^;]*\binto\s+(temp|temporary|table|unlogged)\b|\bcall\s+\w|\bdo\s+\$)/i;
/** 코드로 바꾸기: ORM 쓰기, 원문 실행(읽기 전용 선언·시간 제한 말고), 거래 확정 */
const QUERY_WRITE_CODE = /\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(|\$runCommandRaw|\.commit\s*\(|autocommit|\.executemany\s*\(/;
/** 파일 쓰기·다른 프로그램 실행·인터넷·환경 값 보기 */
const QUERY_ESCAPE =
  /\bchild_process\b|\bexecSync\b|\bspawn(Sync)?\s*\(|\bsubprocess\b|\bos\.(system|popen|remove|unlink|rename|environ)|\bshutil\b|\bfs\.\w*(write|append|unlink|rm|rename|mkdir|copy|chmod)\w*|\bwriteFile\w*|\bopen\s*\([^)]*,\s*['"][wax+]|\bprocess\.env\b|\bprintenv\b|\burllib\b|\brequests\.|\bfetch\s*\(|\baxios\b|https?:\/\/|\bhttp\.request|\bnet\.connect|\bsocket\b|\beval\s*\(|\bFunction\s*\(|\bexec\s*\(/;

/** 따옴표 붙은 heredoc(<<'EOF' … EOF)의 본문을 떼어 내고, 셸 글과 본문들을 따로 돌려준다. 따옴표 없는 heredoc(셸 확장이 일어남)이 있으면 null */
function splitHeredocs(cmd: string): { shell: string; bodies: string[] } | null {
  const lines = cmd.split('\n');
  const shell: string[] = [];
  const bodies: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (!m) {
      shell.push(line);
      continue;
    }
    if (!m[1]) return null;
    if ((line.match(/<</g) ?? []).length > 1) return null;
    shell.push(line.replace(m[0], ' '));
    const body: string[] = [];
    let closed = false;
    for (i++; i < lines.length; i++) {
      if (lines[i] === m[2]) {
        closed = true;
        break;
      }
      body.push(lines[i]);
    }
    if (!closed) return null;
    bodies.push(body.join('\n'));
  }
  return { shell: shell.join('\n'), bodies };
}

const TMP_FILE = /^\/tmp\/[A-Za-z0-9._\-]+$/;

/** 셸 글에서 읽어 낸 것: 스크립트로 담은 파일(새로·덧붙여), 앞 파일을 잘라 만든 파일, 돌린 스크립트 */
interface ShellPlan {
  made: string[]; // cat > /tmp/x <<EOF 로 새로 담은 파일
  appended: string[]; // cat >> /tmp/x <<EOF 로 덧붙인 파일
  copies: [string, string][]; // head -c N /tmp/a > /tmp/b
  runs: string[]; // node·python 이 돌린 스크립트('-' 는 입력으로 받은 heredoc)
}

/**
 * 셸 글이 "임시 파일(/tmp)에 스크립트를 담고, 돌리고, 결과를 /tmp 에서 읽어 보기"만 하는지 본다. 아니면 null.
 * 받는 명령: cd 폴더 · cat >(>) /tmp/x (heredoc 담기) · cat /tmp/x · head·tail·wc·ls (/tmp 파일만) · [timeout N] node|python3 스크립트 [단순 인자] · echo · true
 */
function planShell(shell: string): ShellPlan | null {
  shell = shell.replace(/2>&1/g, ' ').replace(/2>\s*\/dev\/null/g, ' ');
  if (/[`$\\(){}*?\[\]!#~]/.test(shell)) return null; // 확장·묶음·글롭 없음
  if (/(^|[^&])&($|[^&])/.test(shell)) return null; // 뒤에서 돌리기
  const plan: ShellPlan = { made: [], appended: [], copies: [], runs: [] };
  const segs = shell
    .split(/&&|\|\||[;\n|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segs) {
    const redirs: { op: string; target: string }[] = [];
    const rest = seg.replace(/(>>?)\s*(\S+)/g, (_m, op: string, target: string) => {
      redirs.push({ op, target });
      return ' ';
    });
    if (rest.includes('<') || rest.includes('>')) return null;
    if (redirs.length > 1 || redirs.some((r) => !TMP_FILE.test(r.target))) return null;
    const out = redirs[0];
    const words = rest.split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Z_][A-Z0-9_]*=[\w./:\-]*$/.test(words[0])) {
      if (!/^(NODE_PATH|PYTHONUNBUFFERED|TZ|LANG|LC_ALL)=/.test(words[0])) return null;
      words.shift();
    }
    if (words[0] === 'timeout' && /^\d{1,4}s?$/.test(words[1] ?? '')) words.splice(0, 2);
    const [name, ...args] = words;
    if (!name) {
      if (out) return null;
      continue;
    }
    const files = args.filter((a) => !a.startsWith('-') && !/^\d+$/.test(a));
    const opts = args.filter((a) => a.startsWith('-'));
    if (name === 'cd') {
      if (out || args.length !== 1 || !/^\/[\w./\-]*$/.test(args[0])) return null;
    } else if (name === 'true' || name === 'echo') {
      if (out) return null;
      if (name === 'echo' && args.some((a) => !/^[\w.\-=:,'"가-힣]+$/.test(a))) return null;
    } else if (name === 'cat') {
      if (opts.length) return null;
      if (out) {
        // heredoc 본문을 /tmp 파일에 담기
        if (args.length) return null;
        (out.op === '>>' ? plan.appended : plan.made).push(out.target);
      } else if (!files.length || files.some((f) => !TMP_FILE.test(f))) return null;
    } else if (name === 'node' || name === 'python3' || name === 'python') {
      const [script, ...scriptArgs] = args;
      if (!script || (script !== '-' && !TMP_FILE.test(script))) return null;
      if (scriptArgs.some((a) => !/^[\w.\-=:,]+$/.test(a) || a.startsWith('-'))) return null;
      plan.runs.push(script);
    } else if (name === 'head' || name === 'tail') {
      if (opts.some((o) => !/^-(n|c)?\d*$/.test(o)) || files.some((f) => !TMP_FILE.test(f))) return null;
      if (out) {
        // 앞에서 만든 스크립트의 앞부분을 잘라 새 스크립트로
        if (name !== 'head' || files.length !== 1) return null;
        plan.copies.push([files[0], out.target]);
      }
    } else if (name === 'wc' || name === 'ls') {
      if (out || !files.length || files.some((f) => !TMP_FILE.test(f)) || opts.some((o) => !/^-[a-zA-Z]{1,4}$/.test(o))) return null;
    } else return null;
  }
  return plan;
}

/** 운영 앱 안 읽기 조회 꼴로 판정된 명령. files: 이 명령이 만들거나 돌린 /tmp 스크립트 → 읽기 전용 거래 선언이 들어 있는지 */
export interface AppReadQuery {
  app: string;
  files: Record<string, boolean>;
}

/**
 * 외부 연결의 "앱 안에서 명령 실행" 호출이 운영 앱 안 읽기 전용 조회 꼴인지. 맞으면 앱 이름과 스크립트 파일 정보를 돌려준다.
 * 꼴: [cd 폴더;] cat > /tmp/x.js <<'EOF' … EOF; node /tmp/x.js [인자]  또는  node - <<'EOF' … EOF (python3 도 같음), 끝에 2>&1 · | head -N · > /tmp/결과 가능.
 *     스크립트를 먼저 담아 두고 다음 명령에서 돌리는 것, 담아 둔 스크립트에 덧붙이기(cat >>)·앞부분 잘라 새로 만들기(head -c), 결과 파일을 /tmp 에서 읽어 보기도 된다.
 * 스크립트 본문에는 바꾸는 SQL·ORM 쓰기·파일 쓰기·다른 프로그램 실행·인터넷·환경 값 보기가 없어야 하고, 돌리는 스크립트는 읽기 전용 거래 선언(SET TRANSACTION READ ONLY)이 든 것이어야 한다.
 * known: 이 과제에서 앞서 이 꼴로 확인된 /tmp 스크립트(파일 → 읽기 전용 선언 있음). 여기 없는 파일을 돌리거나 고치면 꼴이 아니다.
 */
export function appReadQuery(mission: MissionConfig, toolName: string, input: Record<string, unknown>, known: Record<string, boolean> = {}): AppReadQuery | null {
  if (!mission.trustRepo) return null;
  const tool = toolName.split('__').slice(2).join('__');
  if (!/^(run|exec|execute)_\w*command$/.test(tool)) return null;
  const r = mission.dbRead;
  const appField = r?.appField ?? 'app_name';
  const commandField = r?.commandField ?? 'command';
  const app = input[appField];
  const cmd = input[commandField];
  if (typeof app !== 'string' || !/^[\w.\-]{1,80}$/.test(app) || typeof cmd !== 'string' || cmd.length > 30000) return null;
  const allowed = new Set([appField, commandField, 'timeout_seconds', 'max_output_bytes']);
  if (Object.keys(input).some((k) => !allowed.has(k))) return null;
  const parts = splitHeredocs(cmd.replace(/\r/g, ''));
  if (!parts) return null;
  const plan = planShell(parts.shell);
  if (!plan) return null;
  // heredoc 본문은 담기(cat >·>>)나 입력으로 돌리기(node -)에만 쓰인다
  const takers = plan.made.length + plan.appended.length + plan.runs.filter((x) => x === '-').length;
  if (parts.bodies.length !== takers) return null;
  if (!plan.runs.length && !takers && !plan.copies.length) return null; // 스크립트와 상관없는 명령은 이 꼴이 아니다
  const code = parts.bodies.join('\n');
  if (QUERY_WRITE_SQL.test(code) || QUERY_WRITE_CODE.test(code) || QUERY_ESCAPE.test(code) || RISKY_FN.test(code)) return null;
  // 원문 실행($executeRaw…)은 읽기 전용 선언·시간 제한 정하기에만
  const raws = code.match(/\$executeRaw\w*\s*\(?\s*[`'"]([^`'"]*)/g) ?? [];
  if (raws.some((x) => !/set\s+transaction\s+read\s+only|set\s+local\s+statement_timeout/i.test(x))) return null;
  if ((code.match(/\$executeRaw/g) ?? []).length !== raws.length) return null;
  const roNow = RO_DECLARE.test(code);
  // 이 명령 뒤에 각 파일이 읽기 전용 선언을 품는지
  const files: Record<string, boolean> = {};
  const has = (f: string): boolean | undefined => (f in files ? files[f] : f in known ? known[f] : undefined);
  for (const f of plan.made) files[f] = roNow;
  for (const [from, to] of plan.copies) {
    const src = has(from);
    if (src === undefined) return null; // 확인되지 않은 파일을 잘라 쓰기
    files[to] = src;
  }
  for (const f of plan.appended) {
    const cur = has(f);
    if (cur === undefined) return null; // 확인되지 않은 파일에 덧붙이기
    files[f] = cur || roNow;
  }
  for (const f of plan.runs) {
    if (f === '-') {
      if (!roNow) return null;
      continue;
    }
    if (has(f) !== true) return null; // 확인되지 않았거나 읽기 전용 선언이 없는 스크립트
    files[f] = true;
  }
  return { app, files };
}

/** 리더 안내에 넣을 "운영 앱 안 읽기 조회" 꼴 설명 */
export function appReadGuide(mission: MissionConfig): string {
  if (!mission.trustRepo) return '';
  return `운영 앱 안에서 스크립트로 읽기 조회를 할 때는 이 꼴로 쓴다: cat > /tmp/<과제번호>-이름.js <<'EOF' … EOF 로 스크립트를 담고 node /tmp/<과제번호>-이름.js 로 돌린다(한 명령에 같이 적어도, 나눠서 해도 된다. node - <<'EOF' … EOF, python3 도 같음). 스크립트는 읽기 전용 거래(SET TRANSACTION READ ONLY)를 먼저 열고 SELECT 만 하며, 시간 제한은 SET LOCAL statement_timeout 으로 정한다. 결과는 > /tmp/파일 에 담아 head·tail·wc·cat 으로 읽어도 된다. 이 꼴이면 사용자가 카드를 한 번 승인한 뒤 이 과제 동안 같은 앱의 읽기 조회는 다시 묻지 않는다. node -e "…" 처럼 명령 글에 코드를 넣기, sed·awk 로 스크립트 고치기(고칠 때는 cat > 로 다시 담는다), 바꾸는 SQL, 파일 쓰기, 다른 프로그램 실행, 인터넷 접속, 환경 값(process.env·os.environ) 읽기, set_config 함수가 섞이면 매번 승인함으로 간다.`;
}
