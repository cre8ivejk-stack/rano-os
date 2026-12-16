// 맞춤 조각 ② 때맞춰 하는 일: 계기 하나에 정해진 행동 하나.
// 여기서는 두 가지를 그린다: 대화 속 구성안 카드, 조직 탭 "맞춤" 아래의 관리 목록.
// 글은 모두 textContent / 텍스트 노드로만 넣는다. 모양은 맞춤 칸(widgets.ts)과 같은 클래스를 쓴다.
import { el } from './dom.js';
import { button, checkbox, type Notice } from './orgCommon.js';

type Result = { ok: boolean; message: string };
const FAILED: Result = { ok: false, message: '지금은 하지 못했어요. 잠시 뒤에 다시 해 주세요.' };

/** 대화 속 "때맞춰 하는 일 구성안" 카드. [넣기]를 누르기 전에는 아무것도 저장하지 않는다 */
export function automationProposalCard(p: AutomationProposal, onInstall: (token: string) => Promise<Result>): HTMLElement {
  const title = p.view.title || p.spec.title;
  const card = el('article', 'proposal-card wg-proposal');
  card.setAttribute('aria-label', `라노의 때맞춰 하는 일 구성안: ${title}`);
  const head = el('div', 'proposal-head');
  head.appendChild(el('span', 'proposal-tag', '때맞춰 하는 일 구성안'));
  head.appendChild(el('span', 'proposal-name', title));
  card.appendChild(head);
  if (p.why) card.appendChild(el('p', 'proposal-goal', p.why));

  const rows = el('dl', 'appr-rows proposal-rows');
  const add = (k: string, val: string) => {
    rows.appendChild(el('dt', undefined, k));
    rows.appendChild(el('dd', undefined, val));
  };
  add('언제', p.view.when);
  add('하는 일', p.view.does);
  card.appendChild(rows);

  // 미리 알아 둘 점
  if (p.spec.action === 'tellRano') card.appendChild(el('p', 'proposal-note', '라노가 저절로 일하는 만큼 사용량이 들어요. 하루 20번까지만 해요.'));
  if (p.spec.trigger === 'daily') card.appendChild(el('p', 'proposal-note', '맥이 잠든 동안에는 울리지 않고, 깨어나면 지나간 시각 가운데 가장 늦은 것을 한 번 해요.'));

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

// ---------- 조직 탭 "맞춤" 아래 "때맞춰 하는 일" ----------
// 지금 화면에 떠 있는 관리 목록을 다시 그리는 함수(없으면 null)
let liveAutos: ((items: AutomationView[]) => void) | null = null;

/** 때맞춰 하는 일 목록이 바뀌었을 때: 조직 탭 "맞춤"이 떠 있으면 그 목록만 다시 그린다 */
export function updateAutos(items: AutomationView[]): void {
  if (Array.isArray(items)) liveAutos?.(items);
}

/** 오늘 몇 번 했는지와 마지막 결과 한 줄 */
function statusLine(v: AutomationView): string {
  const count = typeof v.todayCount === 'number' && v.todayCount > 0 ? v.todayCount : 0;
  if (!v.lastRunAt && count === 0) return '아직 한 적이 없어요';
  const line = `오늘 ${count.toLocaleString('ko-KR')}번 했어요`;
  return v.lastNote ? `${line} · ${v.lastNote}` : line;
}

function autoRow(v: AutomationView, notice: Notice, refresh: () => void): HTMLElement {
  const card = el('article', `org-role wg-piece${v.on ? '' : ' wg-piece-off'}`);
  const top = el('div', 'org-card-top');
  top.appendChild(el('h4', 'wg-piece-name', v.title));
  if (!v.on) top.appendChild(el('span', 'kind', '꺼 둠'));
  card.appendChild(top);
  card.appendChild(el('p', 'org-role-meta', `언제: ${v.when}`));
  card.appendChild(el('p', 'org-role-meta', `하는 일: ${v.does}`));
  card.appendChild(el('p', 'wg-note', statusLine(v)));

  const acts = el('div', 'org-row');
  const { label, input } = checkbox('켜 두기', v.on);
  input.addEventListener('change', async () => {
    input.disabled = true;
    const r = await window.rano.automationSetOn(v.id, input.checked).catch(() => FAILED);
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
    const r = await window.rano.automationRemove(v.id).catch(() => FAILED);
    notice.show(r.message, r.ok);
    refresh();
  });
  acts.append(del, yes, no);
  card.appendChild(acts);
  return card;
}

/** 조직 탭 "맞춤" 아래에 붙는 작은 칸: 넣어 둔 때맞춰 하는 일을 끄거나 지운다 */
export function autosSection(notice: Notice): HTMLElement {
  const sec = el('div', 'au-section');
  sec.appendChild(el('h4', 'wg-sub-title', '때맞춰 하는 일'));
  sec.appendChild(el('p', 'pane-sub', '라노에게 ‘보고가 오면 휴대폰으로 알려 줘’, ‘매일 아침 9시에 할 일 정리해 줘’처럼 말하면 구성안 카드가 올라와요.'));
  // 준비된 자동 일: 단추 하나로 넣는다 (아침 브리핑, 하루 세 번 살피기)
  const ready = el('div', 'org-roles wg-pieces');
  sec.appendChild(ready);
  const drawReady = () => {
    void window.rano
      .automationPresets()
      .then((items) => {
        ready.replaceChildren();
        for (const p of Array.isArray(items) ? items : []) {
          if (p.added) continue; // 이미 넣은 것은 아래 목록에 보인다
          const card = el('article', 'org-role wg-piece');
          const top = el('div', 'org-card-top');
          top.appendChild(el('h4', 'wg-piece-name', p.title));
          top.appendChild(el('span', 'kind', '준비된 것'));
          card.appendChild(top);
          card.appendChild(el('p', 'org-role-meta', `언제: ${p.when}`));
          card.appendChild(el('p', 'org-role-meta', p.about));
          card.appendChild(el('p', 'wg-note', '라노가 저절로 일하는 만큼 사용량이 들어요. 넣은 뒤 끄거나 지울 수 있어요.'));
          const go = button('넣기', 'btn btn-small btn-confirm');
          go.addEventListener('click', async () => {
            if (go.disabled) return;
            go.disabled = true;
            const r = await window.rano.automationInstallPreset(p.key).catch(() => FAILED);
            notice.show(r.message, r.ok);
            refresh();
          });
          const acts = el('div', 'org-row');
          acts.appendChild(go);
          card.appendChild(acts);
          ready.appendChild(card);
        }
      })
      .catch(() => ready.replaceChildren());
  };

  const list = el('div', 'org-roles wg-pieces');
  list.appendChild(el('p', 'board-note', '때맞춰 하는 일을 불러오는 중이에요…'));
  sec.appendChild(list);

  const draw = (items: AutomationView[]) => {
    list.replaceChildren();
    if (!items.length) {
      list.appendChild(el('p', 'board-note', '아직 넣은 것이 없어요.'));
      return;
    }
    for (const v of items) list.appendChild(autoRow(v, notice, refresh));
  };
  const refresh = () => {
    drawReady();
    void window.rano
      .automationsList()
      .then((items) => draw(Array.isArray(items) ? items : []))
      .catch(() => list.replaceChildren(el('p', 'org-problem', '때맞춰 하는 일 목록을 불러오지 못했어요. 앱을 다시 열어 주세요.')));
  };
  // 화면에서 사라진 목록은 더 그리지 않는다
  const mine = (items: AutomationView[]) => {
    if (sec.isConnected) {
      draw(items);
      drawReady();
    }
    else if (liveAutos === mine) liveAutos = null;
  };
  liveAutos = mine;
  refresh();
  return sec;
}
