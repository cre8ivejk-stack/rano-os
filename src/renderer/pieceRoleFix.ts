// 요령 고침안 카드 (0.9.33): 역할 글 본문·팀 표를 고치자는 안을 대화 속 카드로 보여 준다.
// [반영]을 누르기 전에는 아무것도 바뀌지 않는다. 글은 모두 textContent / 텍스트 노드로만 넣는다.
import { changeView } from './diff.js';
import { el, foldable } from './dom.js';
import { button } from './orgCommon.js';

type Result = { ok: boolean; message: string };
const FAILED: Result = { ok: false, message: '지금은 하지 못했어요. 잠시 뒤에 다시 해 주세요.' };

export function roleFixProposalCard(p: RoleFixProposal, onApply: (token: string) => Promise<Result>, onDismiss: (token: string) => Promise<Result>): HTMLElement {
  const card = el('article', 'proposal-card rf-proposal');
  card.setAttribute('aria-label', `요령 고침안: ${p.missionName} ${p.targetLabel}`);
  const head = el('div', 'proposal-head');
  head.appendChild(el('span', 'proposal-tag', '요령 고침안'));
  head.appendChild(el('span', 'proposal-name', `${p.missionName} · ${p.targetLabel}`));
  card.appendChild(head);
  if (p.why) card.appendChild(el('p', 'ru-summary', p.why));

  const rows = el('dl', 'appr-rows proposal-rows');
  const add = (k: string, v: string) => {
    rows.appendChild(el('dt', undefined, k));
    rows.appendChild(el('dd', undefined, v));
  };
  add('낸 곳', p.from === 'leader' ? `${p.missionName} 리더 (같은 걸림이 되풀이됨)` : '라노 (일하는 방식을 바로잡는 말)');
  if (p.evidence) add('근거', p.evidence);
  if (p.sharedWith.length) add('함께 바뀌는 미션', p.sharedWith.join(', '));
  card.appendChild(rows);

  // 바뀌는 곳: 승인함의 파일 고치기 카드와 같은 색 비교
  const fold = foldable(`rolefix:${p.token}`, '바뀌는 곳 보기');
  fold.root.open = true;
  fold.body.appendChild(changeView({ before: p.before, after: p.after, isNew: false }));
  card.appendChild(fold.root);

  const go = button('반영', 'btn btn-confirm');
  const no = button('버리기', 'btn');
  const msg = el('p', 'org-problem');
  msg.hidden = true;
  const done = (label: string, r: Result) => {
    go.disabled = true;
    no.disabled = true;
    go.textContent = label;
    no.hidden = true;
    if (r.message) {
      msg.className = 'proposal-note';
      msg.textContent = r.message;
      msg.hidden = false;
    }
  };
  const fail = (r: Result) => {
    go.disabled = false;
    no.disabled = false;
    go.textContent = '반영';
    msg.className = 'org-problem';
    msg.textContent = r.message || FAILED.message;
    msg.hidden = false;
  };
  go.addEventListener('click', async () => {
    if (go.disabled) return;
    go.disabled = true;
    no.disabled = true;
    go.textContent = '반영하는 중…';
    msg.hidden = true;
    const r = await onApply(p.token).catch(() => FAILED);
    if (r.ok) done('반영했어요', r);
    else fail(r);
  });
  no.addEventListener('click', async () => {
    if (no.disabled) return;
    go.disabled = true;
    no.disabled = true;
    msg.hidden = true;
    const r = await onDismiss(p.token).catch(() => FAILED);
    if (r.ok) done('버렸어요', r);
    else fail(r);
  });
  const actions = el('div', 'rf-actions');
  actions.append(go, no);
  card.append(actions, msg);
  card.appendChild(el('p', 'proposal-note', '반영하면 이 글만 바뀌고 다음 과제부터 적용돼요. 승인 규칙과 권한은 바뀌지 않아요. 고친 글은 조직 탭에서 다시 손볼 수 있어요.'));
  return card;
}
