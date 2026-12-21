// 스킬 저장 제안 카드: 잘 끝난 일의 방법을 스킬로 남기자는 안을 대화 속 카드로 보여 준다.
// [저장]을 누르기 전에는 아무것도 넣지 않는다. 글은 모두 textContent 로만 넣는다.
import { el, foldable, renderRich } from './dom.js';
import { button } from './orgCommon.js';

type Result = { ok: boolean; message: string };
const FAILED: Result = { ok: false, message: '지금은 하지 못했어요. 잠시 뒤에 다시 해 주세요.' };

export function skillSaveProposalCard(p: SkillSaveProposal, onSave: (token: string) => Promise<Result>, onDismiss: (token: string) => Promise<Result>): HTMLElement {
  const card = el('article', 'proposal-card rf-proposal');
  card.setAttribute('aria-label', `스킬 저장 제안: ${p.missionName} ${p.name}`);
  const head = el('div', 'proposal-head');
  head.appendChild(el('span', 'proposal-tag', '스킬 저장 제안'));
  head.appendChild(el('span', 'proposal-name', `${p.missionName} · ${p.name}`));
  card.appendChild(head);
  if (p.why) card.appendChild(el('p', 'ru-summary', p.why));

  const rows = el('dl', 'appr-rows proposal-rows');
  const add = (k: string, v: string) => {
    rows.appendChild(el('dt', undefined, k));
    rows.appendChild(el('dd', undefined, v));
  };
  add('낸 곳', `${p.missionName} 리더 (잘 끝난 일이 되풀이됨)`);
  if (p.evidence) add('근거', p.evidence);
  add('한 줄 설명', p.description);
  add('쓰게 되는 곳', '스킬 목록 (모든 리더·팀원이 맞는 일에 골라 씀)');
  card.appendChild(rows);

  const fold = foldable(`skillsave:${p.token}`, '스킬 내용 미리 보기');
  fold.root.open = true;
  fold.body.appendChild(el('p', 'org-hint', `스킬 이름: ${p.name}`));
  const md = el('div', 'docs-content skill-md');
  renderRich(md, p.skillMd.replace(/^---\n[\s\S]*?\n---\n?/, ''));
  fold.body.appendChild(md);
  card.appendChild(fold.root);

  const go = button('저장', 'btn btn-confirm');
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
    go.textContent = '저장';
    msg.className = 'org-problem';
    msg.textContent = r.message || FAILED.message;
    msg.hidden = false;
  };
  go.addEventListener('click', async () => {
    if (go.disabled) return;
    go.disabled = true;
    no.disabled = true;
    go.textContent = '저장하는 중…';
    msg.hidden = true;
    const r = await onSave(p.token).catch(() => FAILED);
    if (r.ok) done('저장했어요', r);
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
  card.appendChild(el('p', 'proposal-note', '저장하면 스킬 목록에 들어가고 다음 과제부터 골라 쓸 수 있어요. 승인 규칙과 권한은 바뀌지 않아요. 고칠 점이 있으면 버리고 라노에게 말로 고쳐 달라고 하면 돼요. 저장한 스킬은 조직 탭 › 스킬에서 지울 수 있어요.'));
  return card;
}
