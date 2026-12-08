// 맞춤 조각 ③ 승인 규칙: 미션마다 더 조심할 일을 정한다(꼭 묻기·막기·다시 묻기).
// 여기서는 두 가지를 그린다: 대화 속 구성안 카드, 조직 탭 "맞춤"의 "승인 규칙" 목록.
// 여기서 하는 일은 모두 더 조심하게 하는 쪽뿐이다. 글은 모두 textContent / 텍스트 노드로만 넣는다.
import { el } from './dom.js';
import { button, checkbox, type Notice } from './orgCommon.js';

type Result = { ok: boolean; message: string };
type RuleKind = 'ask' | 'deny';
const FAILED: Result = { ok: false, message: '지금은 하지 못했어요. 잠시 뒤에 다시 해 주세요.' };

const KIND_LABEL: Record<RuleProposal['kind'], string> = { ask: '꼭 묻기', deny: '막기', shapeOff: '다시 묻기' };
const TOOLS: UserRuleTool[] = ['bash', 'write', 'read', 'connector'];
const TOOL_LABEL: Record<UserRuleTool, string> = {
  bash: '명령 실행',
  write: '파일 쓰기·고치기',
  read: '파일 읽기·찾기',
  connector: '외부 연결 도구',
};
// 꼴 입력칸에 보여 줄 예시와 풀이 (대상에 따라 바뀐다)
const TOOL_EXAMPLE: Record<UserRuleTool, { placeholder: string; hint: string }> = {
  bash: {
    placeholder: '예: npm publish',
    hint: '명령 글에 이 낱말이 들어 있으면 걸려요. * 는 ‘아무 글자’라는 뜻이에요. 예: npm publish, git push *',
  },
  write: {
    placeholder: '예: **/migrations/** 또는 *.sql',
    hint: '쓰거나 고치려는 파일의 위치가 이 꼴이면 걸려요. 예: *.sql 은 이름이 .sql 로 끝나는 파일, **/migrations/** 는 migrations 폴더 안의 모든 파일이에요.',
  },
  read: {
    placeholder: '예: **/secrets/** 또는 *.pem',
    hint: '읽거나 찾으려는 파일의 위치가 이 꼴이면 걸려요. 예: *.pem 은 이름이 .pem 으로 끝나는 파일, **/secrets/** 는 secrets 폴더 안의 모든 파일이에요.',
  },
  connector: {
    placeholder: '예: *delete*',
    hint: '외부 연결 도구의 이름이 이 꼴이면 걸려요. 예: *delete* 는 이름에 delete 가 들어간 도구예요.',
  },
};

function toolLabel(tool: string | undefined): string {
  return TOOL_LABEL[tool as UserRuleTool] ?? '그 밖의 일';
}

/** 대화 속 "승인 규칙 구성안" 카드. [넣기]를 누르기 전에는 아무것도 저장하지 않는다 */
export function ruleProposalCard(p: RuleProposal, onInstall: (token: string) => Promise<{ ok: boolean; message: string }>): HTMLElement {
  const kind = KIND_LABEL[p.kind] ?? '승인 규칙';
  const card = el('article', 'proposal-card ru-proposal');
  card.setAttribute('aria-label', `라노의 승인 규칙 구성안: ${p.missionName} ${kind}`);
  const head = el('div', 'proposal-head');
  head.appendChild(el('span', 'proposal-tag', '승인 규칙 구성안'));
  head.appendChild(el('span', 'proposal-name', `${p.missionName} · ${kind}`));
  card.appendChild(head);
  if (p.summary) card.appendChild(el('p', 'ru-summary', p.summary));
  if (p.why) card.appendChild(el('p', 'proposal-goal', p.why));

  const rows = el('dl', 'appr-rows proposal-rows');
  const add = (k: string, val: HTMLElement | string) => {
    rows.appendChild(el('dt', undefined, k));
    const dd = el('dd');
    if (typeof val === 'string') dd.textContent = val;
    else dd.appendChild(val);
    rows.appendChild(dd);
  };
  add('미션', p.missionName);
  if (p.kind === 'shapeOff') {
    add('대상', p.shapeLabel || p.shapeKey || '묻지 않고 하던 일');
  } else {
    add('대상', toolLabel(p.rule?.tool));
    if (p.rule?.pattern) add('꼴', el('code', 'ru-chip', p.rule.pattern));
  }
  card.appendChild(rows);

  const go = button('넣기', 'btn btn-confirm');
  const msg = el('p', 'org-problem');
  msg.hidden = true;
  go.addEventListener('click', async () => {
    if (go.disabled) return;
    go.disabled = true;
    go.textContent = '넣는 중…';
    msg.hidden = true;
    const r = await onInstall(p.token).catch(() => FAILED);
    if (r.ok) {
      go.textContent = '넣었어요';
      // 언제부터 반영되는지 앱이 알려 준 말을 그대로 보여 준다
      if (r.message) {
        msg.className = 'proposal-note';
        msg.textContent = r.message;
        msg.hidden = false;
      }
      return;
    }
    go.textContent = '넣기';
    go.disabled = false;
    msg.className = 'org-problem';
    msg.textContent = r.message || FAILED.message;
    msg.hidden = false;
  });
  card.append(go, msg);
  card.appendChild(el('p', 'proposal-note', '이 규칙은 더 조심하게만 해요. 풀거나 지우는 것은 조직 탭 ‘맞춤’에서 직접 해요.'));
  return card;
}

// ---------- 조직 탭 "맞춤" > 승인 규칙 ----------
// 지금 화면에 떠 있는 목록을 다시 그리는 함수(없으면 null)
let liveRules: ((items: MissionRulesView[]) => void) | null = null;

/** 승인 규칙이 바뀌었을 때: 조직 탭 "맞춤"이 떠 있으면 그 목록만 다시 그린다(펼친 칸과 쓰던 글은 그대로 둔다) */
export function updateRules(items: MissionRulesView[]): void {
  if (Array.isArray(items)) liveRules?.(items);
}

/** 규칙 한 줄: 이름 + 대상 + 꼴 + 지우기(한 번 더 묻는다) */
function ruleRow(missionId: string, kind: RuleKind, rule: UserRule, notice: Notice, refresh: () => void): HTMLElement {
  const li = el('li', 'ru-rule');
  li.appendChild(el('span', 'ru-rule-name', rule.name));
  li.appendChild(el('span', 'kind', toolLabel(rule.tool)));
  const chip = el('code', 'ru-chip', rule.pattern);
  chip.title = TOOL_EXAMPLE[rule.tool]?.hint ?? rule.pattern;
  li.appendChild(chip);

  const acts = el('span', 'ru-rule-acts');
  const del = button('지우기', 'btn btn-small btn-plain');
  del.setAttribute('aria-label', `규칙 ‘${rule.name}’ 지우기`);
  const yes = button('정말 지우기', 'btn btn-small btn-reject');
  const no = button('취소', 'btn btn-small btn-plain');
  yes.hidden = no.hidden = true;
  const asking = (on: boolean) => {
    del.hidden = on;
    yes.hidden = no.hidden = !on;
  };
  del.addEventListener('click', () => asking(true));
  no.addEventListener('click', () => asking(false));
  yes.addEventListener('click', async () => {
    yes.disabled = no.disabled = true;
    const r = await window.rano.ruleRemove(missionId, kind, rule.name).catch(() => FAILED);
    notice.show(r.message || (r.ok ? '규칙을 지웠어요.' : FAILED.message), r.ok);
    if (!r.ok) {
      yes.disabled = no.disabled = false;
      asking(false);
    }
    refresh();
  });
  acts.append(del, yes, no);
  li.appendChild(acts);
  return li;
}

function option(value: string, text: string): HTMLOptionElement {
  const o = el('option', undefined, text);
  o.value = value;
  return o;
}

/** 규칙 추가 줄. 한 번 만들면 목록이 다시 그려져도 그대로 남아, 쓰던 글이 지워지지 않는다 */
function addForm(missionId: string, missionName: string, notice: Notice, refresh: () => void): HTMLElement {
  const box = el('div', 'ru-add');
  const row = el('div', 'org-row ru-add-row');

  const kindSel = el('select', 'org-input org-select ru-select');
  kindSel.setAttribute('aria-label', `${missionName} 규칙 종류`);
  kindSel.append(option('ask', '꼭 묻기'), option('deny', '막기'));

  const toolSel = el('select', 'org-input org-select ru-select');
  toolSel.setAttribute('aria-label', `${missionName} 규칙 대상`);
  for (const t of TOOLS) toolSel.appendChild(option(t, TOOL_LABEL[t]));

  const nameIn = el('input', 'org-input ru-name');
  nameIn.type = 'text';
  nameIn.maxLength = 40;
  nameIn.placeholder = '이름 (예: 배포 명령)';
  nameIn.setAttribute('aria-label', `${missionName} 규칙 이름`);

  const patIn = el('input', 'org-input ru-pattern');
  patIn.type = 'text';
  patIn.maxLength = 120;
  patIn.spellcheck = false;
  patIn.setAttribute('aria-label', `${missionName} 규칙 꼴`);

  const go = button('추가', 'btn btn-small');
  const hint = el('p', 'org-hint');
  const msg = el('p', 'org-problem');
  msg.hidden = true;

  const tool = (): UserRuleTool => (TOOLS.includes(toolSel.value as UserRuleTool) ? (toolSel.value as UserRuleTool) : 'bash');
  const showExample = () => {
    const ex = TOOL_EXAMPLE[tool()];
    patIn.placeholder = `꼴 (${ex.placeholder})`;
    hint.textContent = ex.hint;
  };
  toolSel.addEventListener('change', showExample);
  showExample();

  const submit = async () => {
    if (go.disabled) return;
    const name = nameIn.value.trim();
    const pattern = patIn.value.trim();
    msg.hidden = true;
    if (!name || !pattern) {
      msg.textContent = '이름과 꼴을 모두 적어 주세요.';
      msg.hidden = false;
      (name ? patIn : nameIn).focus();
      return;
    }
    const kind: RuleKind = kindSel.value === 'deny' ? 'deny' : 'ask';
    go.disabled = true;
    const r = await window.rano.ruleAdd(missionId, kind, { name, tool: tool(), pattern }).catch(() => FAILED);
    go.disabled = false;
    if (r.ok) {
      nameIn.value = '';
      patIn.value = '';
      notice.show(r.message || '규칙을 넣었어요.', true);
      refresh();
      return;
    }
    msg.textContent = r.message || FAILED.message;
    msg.hidden = false;
  };
  go.addEventListener('click', () => void submit());
  for (const input of [nameIn, patIn]) {
    input.addEventListener('keydown', (e) => {
      // 한글을 조합하는 중의 Enter 는 넘긴다
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void submit();
      }
    });
  }

  row.append(kindSel, toolSel, nameIn, patIn, go);
  box.append(el('p', 'ru-label', '규칙 추가'), row, hint, msg);
  return box;
}

/** 미션 하나의 접히는 칸. update 는 목록·숫자·스위치만 다시 그리고, 펼침 상태와 추가 줄은 건드리지 않는다 */
function missionBlock(first: MissionRulesView, notice: Notice, refresh: () => void): { node: HTMLDetailsElement; update: (v: MissionRulesView) => void } {
  const node = el('details', 'ru-mission');
  const sum = el('summary', 'ru-mission-sum');
  const body = el('div', 'ru-mission-body');
  const lists = el('div', 'ru-lists'); // 안내·꼭 묻기·막기
  const form = addForm(first.missionId, first.missionName, notice, refresh);
  const shapes = el('div', 'ru-shapes'); // 묻지 않고 하는 일
  body.append(lists, form, shapes);
  node.append(sum, body);
  // 처음 그릴 때만: 규칙이나 끈 스위치가 있으면 펼쳐 둔다
  node.open = first.ask.length + first.deny.length + first.shapes.filter((s) => !s.on).length > 0;

  const ruleList = (title: string, note: string, kind: RuleKind, rules: UserRule[], v: MissionRulesView) => {
    lists.appendChild(el('p', 'ru-label', `${title} · ${note}`));
    if (!rules.length) {
      lists.appendChild(el('p', 'ru-empty', '없어요'));
      return;
    }
    const ul = el('ul', 'ru-rules');
    for (const r of rules) ul.appendChild(ruleRow(v.missionId, kind, r, notice, refresh));
    lists.appendChild(ul);
  };

  const update = (v: MissionRulesView) => {
    const ask = Array.isArray(v.ask) ? v.ask : [];
    const deny = Array.isArray(v.deny) ? v.deny : [];
    const shp = Array.isArray(v.shapes) ? v.shapes : [];
    const offCount = v.trusted ? shp.filter((s) => !s.on).length : 0;

    // 접힌 줄: 미션 이름 · 믿는 미션 · 숫자
    sum.replaceChildren(el('span', 'ru-mission-name', v.missionName));
    if (v.trusted) sum.appendChild(el('span', 'kind', '믿는 미션'));
    const counts: string[] = [];
    if (ask.length) counts.push(`꼭 묻기 ${ask.length}`);
    if (deny.length) counts.push(`막기 ${deny.length}`);
    if (offCount) counts.push(`다시 묻기 ${offCount}`);
    sum.appendChild(el('span', 'ru-counts', counts.length ? counts.join(' · ') : '정한 규칙 없음'));

    lists.replaceChildren();
    if (v.pending) lists.appendChild(el('p', 'org-hint ru-pending', v.pending));
    ruleList('꼭 묻기', '묻지 않고 지나갈 일도 승인 카드를 올려요', 'ask', ask, v);
    ruleList('막기', '아예 못 하게 해요', 'deny', deny, v);

    shapes.replaceChildren();
    if (!v.trusted) {
      shapes.appendChild(el('p', 'org-hint', '이 미션은 파일 하나까지 물어보는 미션이에요.'));
      return;
    }
    shapes.appendChild(el('p', 'ru-label', '묻지 않고 하는 일'));
    shapes.appendChild(el('p', 'org-hint', '체크를 풀면 그 일을 다시 물어봐요.'));
    if (!shp.length) {
      shapes.appendChild(el('p', 'ru-empty', '없어요'));
      return;
    }
    const ul = el('ul', 'ru-shape-list');
    for (const s of shp) {
      const li = el('li', 'ru-shape');
      const { label, input } = checkbox(s.label, s.on);
      input.addEventListener('change', async () => {
        const want = input.checked;
        input.disabled = true;
        const r = await window.rano.ruleShape(v.missionId, s.key, want).catch(() => FAILED);
        notice.show(r.message || (r.ok ? '바꿨어요.' : FAILED.message), r.ok);
        if (!r.ok) input.checked = !want;
        input.disabled = false;
        refresh();
      });
      li.appendChild(label);
      if (s.hint) li.appendChild(el('p', 'org-hint ru-shape-hint', s.hint));
      ul.appendChild(li);
    }
    shapes.appendChild(ul);
  };
  update(first);
  return { node, update };
}

/** 조직 탭 "맞춤" 안의 "승인 규칙" 칸: 미션마다 꼭 묻기·막기 규칙과 다시 묻기 스위치를 고친다 */
export function rulesSection(notice: Notice): HTMLElement {
  const sec = el('div', 'ru-sec');
  sec.appendChild(el('h4', 'wg-sub-title', '승인 규칙'));
  sec.appendChild(
    el(
      'p',
      'pane-sub ru-intro',
      '미션마다 더 조심할 일을 정해요. 꼭 묻기는 승인 카드를 올리고, 막기는 아예 못 하게 해요. 라노에게 ‘○○ 미션은 배포 명령을 꼭 물어봐’처럼 말해도 구성안 카드가 올라와요.',
    ),
  );
  const list = el('div', 'ru-missions');
  list.appendChild(el('p', 'board-note', '승인 규칙을 불러오는 중이에요…'));
  sec.appendChild(list);

  // 미션마다 만든 칸을 기억해 두고, 바뀐 내용만 채워 넣는다(펼침 상태·쓰던 글 유지)
  const blocks = new Map<string, ReturnType<typeof missionBlock>>();

  const draw = (items: MissionRulesView[]) => {
    const seen = new Set<string>();
    const nodes: HTMLElement[] = [];
    for (const v of items) {
      if (!v || typeof v.missionId !== 'string' || seen.has(v.missionId)) continue;
      seen.add(v.missionId);
      let b = blocks.get(v.missionId);
      if (b) b.update(v);
      else {
        b = missionBlock(v, notice, refresh);
        blocks.set(v.missionId, b);
      }
      nodes.push(b.node);
    }
    for (const id of [...blocks.keys()]) if (!seen.has(id)) blocks.delete(id);
    if (!nodes.length) {
      list.replaceChildren(el('p', 'board-note', '미션을 만들면 여기에 나와요.'));
      return;
    }
    // 이미 제자리에 있는 칸은 옮기지 않는다(옮기면 글 쓰던 칸이 초점을 잃는다)
    const same = list.children.length === nodes.length && nodes.every((n, i) => list.children[i] === n);
    if (!same) {
      const active = document.activeElement as HTMLElement | null;
      list.replaceChildren(...nodes);
      if (active && list.contains(active)) active.focus();
    }
  };
  const refresh = () => {
    void window.rano
      .rulesList()
      .then((items) => {
        if (sec.isConnected || !blocks.size) draw(Array.isArray(items) ? items : []);
      })
      .catch(() => {
        blocks.clear();
        list.replaceChildren(el('p', 'org-problem', '승인 규칙을 불러오지 못했어요. 앱을 다시 열어 주세요.'));
      });
  };
  // 화면에서 사라진 목록은 더 그리지 않는다
  const mine = (items: MissionRulesView[]) => {
    if (sec.isConnected) draw(items);
    else if (liveRules === mine) liveRules = null;
  };
  liveRules = mine;
  refresh();
  return sec;
}
