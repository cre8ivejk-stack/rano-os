// 맞춤 조각 ① 화면 조각(맞춤 칸): 사용자가 라노에게 말해 만드는 작은 보기 칸.
// 여기서는 세 가지를 그린다: 오른쪽 "해야할 일" 위의 칸, 대화 속 구성안 카드, 조직 탭 "맞춤" 관리 목록.
// 칸은 보기만 한다. 글은 모두 textContent / 텍스트 노드로만 넣는다.
import { autosSection } from './pieceAutos.js';
import { rulesSection } from './pieceRules.js';
import { el, renderRich } from './dom.js';
import { button, checkbox, type Notice } from './orgCommon.js';

type Result = { ok: boolean; message: string };
const FAILED: Result = { ok: false, message: '지금은 하지 못했어요. 잠시 뒤에 다시 해 주세요.' };

/** 맞춤 칸 하나(작은 카드). preview 면 버튼이 눌리지 않는다 */
export function widgetCard(v: WidgetView, opts?: { onPress?: (id: string) => void | Promise<Result | void>; preview?: boolean }): HTMLElement {
  const card = el('article', `wg-card wg-${v.part}${opts?.preview ? ' wg-preview' : ''}`);
  card.setAttribute('aria-label', `맞춤 칸: ${v.title}`);
  const title = el('h4', 'wg-title', v.title);
  title.title = v.reads ? `읽는 자료: ${v.reads}` : v.title;
  card.appendChild(title);

  if (v.part === 'count') {
    card.appendChild(el('p', 'wg-count', typeof v.count === 'number' ? v.count.toLocaleString('ko-KR') : '–'));
  } else if (v.part === 'list') {
    const rows = Array.isArray(v.rows) ? v.rows : [];
    if (rows.length) {
      const ul = el('ul', 'wg-rows');
      for (const r of rows) {
        const li = el('li', 'wg-row');
        const text = el('span', 'wg-row-text', r.text);
        text.title = r.text;
        li.appendChild(text);
        if (r.sub) li.appendChild(el('span', 'wg-row-sub', r.sub));
        ul.appendChild(li);
      }
      card.appendChild(ul);
    } else if (!v.note) {
      card.appendChild(el('p', 'wg-note', '지금은 보여 줄 것이 없어요.'));
    }
    if (typeof v.more === 'number' && v.more > 0) card.appendChild(el('p', 'wg-more', `외 ${v.more}건`));
  } else if (v.text) {
    const body = el('div', 'wg-text');
    renderRich(body, v.text);
    card.appendChild(body);
  }

  if (v.note) card.appendChild(el('p', 'wg-note', v.note));

  if (v.button?.label) {
    const b = button(v.button.label, 'btn btn-small wg-btn');
    const msg = el('p', 'wg-msg');
    msg.hidden = true;
    if (opts?.preview) {
      // 미리 보기에서는 모양만 보여 준다
      b.disabled = true;
      b.title = '미리 보기라 눌리지 않아요';
    } else {
      b.title = v.button.alone ? `리더에게 바로 맡겨요(승인 카드 없이 혼자 끝내요): “${v.button.say}”` : `라노에게 이 말을 보내요: “${v.button.say}”`;
      b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        msg.hidden = true;
        let r: Result | void;
        try {
          r = await opts?.onPress?.(v.id);
        } catch {
          r = FAILED;
        }
        if (r && !r.ok) {
          msg.textContent = r.message || FAILED.message;
          msg.hidden = false;
        }
        // 잇달아 두 번 보내지 않게 잠깐 쉰다
        window.setTimeout(() => (b.disabled = false), 2000);
      });
    }
    card.append(b, msg);
  }
  return card;
}

/** 대화 속 "맞춤 칸 구성안" 카드. [넣기]를 누르기 전에는 아무것도 저장하지 않는다 */
export function widgetProposalCard(p: WidgetProposal, onInstall: (token: string) => Promise<Result>): HTMLElement {
  const card = el('article', 'proposal-card wg-proposal');
  card.setAttribute('aria-label', `라노의 맞춤 칸 구성안: ${p.view.title}`);
  const head = el('div', 'proposal-head');
  head.appendChild(el('span', 'proposal-tag', '맞춤 칸 구성안'));
  head.appendChild(el('span', 'proposal-name', p.view.title));
  card.appendChild(head);
  if (p.why) card.appendChild(el('p', 'proposal-goal', p.why));

  const rows = el('dl', 'appr-rows proposal-rows');
  const add = (k: string, val: string) => {
    rows.appendChild(el('dt', undefined, k));
    rows.appendChild(el('dd', undefined, val));
  };
  add('읽는 자료', p.view.reads || '없음');
  const btn = p.view.button ?? p.spec.button;
  add('하는 일', btn?.label ? `버튼을 누르면 라노에게 이 말을 보내요: “${btn.say}”` : '보기만 해요. 아무것도 실행하지 않아요');
  card.appendChild(rows);

  const pre = el('div', 'wg-preview-box');
  pre.appendChild(el('p', 'wg-preview-label', '미리 보기 (지금 자료로 채운 모습)'));
  pre.appendChild(widgetCard(p.view, { preview: true }));
  card.appendChild(pre);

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
      return;
    }
    go.textContent = '넣기';
    go.disabled = false;
    msg.textContent = r.message || FAILED.message;
    msg.hidden = false;
  });
  card.append(go, msg);
  card.appendChild(el('p', 'proposal-note', '넣은 뒤에는 조직 탭 ‘맞춤’에서 끄거나 지울 수 있어요.'));
  return card;
}

// ---------- 조직 탭 "맞춤" ----------
// 지금 화면에 떠 있는 관리 목록을 다시 그리는 함수(없으면 null)
let livePieces: ((items: WidgetView[]) => void) | null = null;

/** 맞춤 칸 목록이 바뀌었을 때: 조직 탭 "맞춤"이 떠 있으면 그 목록만 다시 그린다 */
export function updatePieces(items: WidgetView[]): void {
  if (Array.isArray(items)) livePieces?.(items);
}

function pieceRow(v: WidgetView, notice: Notice, refresh: () => void): HTMLElement {
  const PART: Record<WidgetView['part'], string> = { count: '숫자', list: '목록', text: '글' };
  const card = el('article', `org-role wg-piece${v.on ? '' : ' wg-piece-off'}`);
  const top = el('div', 'org-card-top');
  top.appendChild(el('h4', 'wg-piece-name', v.title));
  top.appendChild(el('span', 'kind', PART[v.part] ?? '칸'));
  if (!v.on) top.appendChild(el('span', 'kind', '꺼 둠'));
  card.appendChild(top);
  card.appendChild(el('p', 'org-role-meta', `읽는 자료: ${v.reads || '없음'}`));
  card.appendChild(el('p', 'org-role-meta', v.button?.label ? `버튼 「${v.button.label}」: 누르면 라노에게 “${v.button.say}”라고 보내요` : '보기만 해요. 아무것도 실행하지 않아요'));

  const acts = el('div', 'org-row');
  const { label, input } = checkbox('오른쪽 「해야할 일」 위에 보이기', v.on);
  input.addEventListener('change', async () => {
    input.disabled = true;
    const r = await window.rano.widgetSetOn(v.id, input.checked).catch(() => FAILED);
    notice.show(r.message, r.ok);
    refresh();
  });
  acts.appendChild(label);

  // 지우기는 한 번 더 묻는다
  const del = button('지우기', 'btn btn-small btn-plain');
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
    const r = await window.rano.widgetRemove(v.id).catch(() => FAILED);
    notice.show(r.message, r.ok);
    refresh();
  });
  acts.append(del, yes, no);
  card.appendChild(acts);
  return card;
}

/** 조직 탭 목록의 "맞춤" 칸: 넣어 둔 맞춤 칸을 끄거나 지운다 */
export function piecesSection(notice: Notice): HTMLElement {
  const sec = el('section', 'org-section');
  const head = el('div', 'org-section-head');
  head.appendChild(el('h3', 'org-section-title', '맞춤'));
  sec.appendChild(head);
  sec.appendChild(el('p', 'pane-sub', '라노에게 말하면 구성안 카드가 올라오고, 카드에서 [넣기]를 눌러야 들어가요. 화면 칸, 때맞춰 하는 일, 승인 규칙을 여기서 끄거나 지울 수 있어요.'));

  // 작은 제목: 다음 단계에서 "때맞춰 하는 일", "승인 규칙" 목록이 이 아래에 이어진다
  sec.appendChild(el('h4', 'wg-sub-title', '화면 칸'));
  const list = el('div', 'org-roles wg-pieces');
  list.appendChild(el('p', 'board-note', '맞춤 칸을 불러오는 중이에요…'));
  sec.appendChild(list);

  const draw = (items: WidgetView[]) => {
    list.replaceChildren();
    if (!items.length) {
      list.appendChild(el('p', 'board-note', '아직 넣은 맞춤 칸이 없어요.'));
      return;
    }
    for (const v of items) list.appendChild(pieceRow(v, notice, refresh));
  };
  const refresh = () => {
    void window.rano
      .widgetsList()
      .then((items) => draw(Array.isArray(items) ? items : []))
      .catch(() => list.replaceChildren(el('p', 'org-problem', '맞춤 칸 목록을 불러오지 못했어요. 앱을 다시 열어 주세요.')));
  };
  // 화면에서 사라진 목록은 더 그리지 않는다
  const mine = (items: WidgetView[]) => {
    if (sec.isConnected) draw(items);
    else if (livePieces === mine) livePieces = null;
  };
  livePieces = mine;
  refresh();
  // 맞춤 조각 ②③: 때맞춰 하는 일, 승인 규칙
  sec.appendChild(autosSection(notice));
  sec.appendChild(rulesSection(notice));
  return sec;
}
