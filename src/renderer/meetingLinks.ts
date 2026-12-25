// 회의 탭 「업무로 잇기」: 회의록의 할 일·결정이 갈 곳을 한눈에 보고 고친 뒤 [반영]을 한 번 누른다.
// 누르기 전에는 아무것도 옮기지 않는다. 글은 모두 textContent·value 로만 넣는다.
import { el } from './dom.js';

const TO_LABEL: Record<MeetingItemTo, string> = {
  later: '나중에 할 일',
  start: '바로 맡기기',
  work: '진행 중 업무에 전하기',
  hold: '기다리는 일',
  memory: '미션 결정로그에 남기기',
  skip: '옮기지 않음',
};
const TODO_LABEL: Record<TodoStatus, string> = { waiting: '대기', active: '진행 중', review: '확인 요청', hold: '기다리는 중', done: '완료' };

export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`;
}

/** 2026-12-26 → 12/26(토) */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${m}/${d}(${'일월화수목금토'[new Date(y, m - 1, d).getDay()]})`;
}

export interface LinkContext {
  missions: { id: string; name: string }[];
  works: Work[];
  todos: TodoItem[];
}
export interface LinkActions {
  set: (itemId: string, patch: MeetingItemPatch) => void;
  apply: (itemIds: string[]) => void;
  jump: (sec: number) => void;
  openRoom: (workId: string) => void;
  openTodos: () => void;
}

/** 아직 고르지 않은 것이 있으면 그 까닭 */
function missing(x: MeetingItem, c: LinkContext): string {
  if (x.to === 'work' && !c.works.some((w) => w.id === x.workId)) return '업무를 골라 주세요';
  if ((x.to === 'start' || x.to === 'memory') && !c.missions.some((m) => m.id === x.missionId)) return '미션을 골라 주세요';
  return '';
}

function button(text: string, cls: string, fn: () => void): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}

function select(label: string, value: string, options: [string, string][], fn: (v: string) => void): HTMLSelectElement {
  const s = el('select', 'meet-link-select');
  s.setAttribute('aria-label', label);
  for (const [v, text] of options) {
    const o = el('option', undefined, text);
    o.value = v;
    s.appendChild(o);
  }
  s.value = options.some(([v]) => v === value) ? value : '';
  s.addEventListener('change', () => fn(s.value));
  return s;
}

function doneRow(x: MeetingItem, c: LinkContext, a: LinkActions): HTMLElement {
  const row = el('div', 'meet-link meet-link-done');
  row.appendChild(el('span', 'meet-link-check', '✓'));
  const body = el('div', 'meet-link-body');
  body.appendChild(el('div', undefined, x.title ?? x.text));
  const sub = el('div', 'meet-muted', x.done!.text);
  const todo = x.done!.todoId ? c.todos.find((t) => t.id === x.done!.todoId) : undefined;
  if (x.done!.todoId) sub.append(' · ', todo ? `지금 ${TODO_LABEL[todo.status]}` : '지금은 목록에 없어요');
  const workId = x.done!.workId ?? todo?.workId;
  if (workId && c.works.some((w) => w.id === workId)) sub.append(' · ', button('업무 방', 'todo-link', () => a.openRoom(workId)));
  else if (todo) sub.append(' · ', button('해야할 일 보기', 'todo-link', () => a.openTodos()));
  body.appendChild(sub);
  row.appendChild(body);
  return row;
}

function itemRow(x: MeetingItem, c: LinkContext, a: LinkActions, busy: boolean): HTMLElement {
  if (x.done) return doneRow(x, c, a);
  const on = x.to !== 'skip';
  const row = el('div', `meet-link${on ? '' : ' meet-link-off'}`);
  const check = el('input');
  check.type = 'checkbox';
  check.checked = on;
  check.disabled = busy;
  check.setAttribute('aria-label', `${x.text} 옮기기`);
  check.addEventListener('change', () => a.set(x.id, { to: check.checked ? (x.kind === 'todo' ? 'later' : 'memory') : 'skip' }));
  row.appendChild(check);

  const body = el('div', 'meet-link-body');
  const title = el('input', 'meet-link-title');
  title.value = x.title ?? x.text;
  title.maxLength = 120;
  title.disabled = busy;
  title.setAttribute('aria-label', '옮길 때 쓸 이름');
  title.addEventListener('change', () => a.set(x.id, { title: title.value }));
  body.appendChild(title);
  const sub = el('div', 'meet-muted');
  if (x.kind === 'todo') {
    const owner = el('input', 'meet-link-owner');
    owner.value = x.fix?.owner ?? x.owner ?? '';
    owner.placeholder = '담당 없음';
    owner.maxLength = 60;
    owner.disabled = busy;
    owner.setAttribute('aria-label', '담당');
    owner.addEventListener('change', () => a.set(x.id, { owner: owner.value }));
    const due = el('input', 'meet-link-owner meet-link-due');
    due.type = 'date';
    due.value = x.fix?.dueDate ?? x.dueDate ?? '';
    due.disabled = busy;
    due.setAttribute('aria-label', '기한');
    due.addEventListener('change', () => a.set(x.id, { dueDate: due.value }));
    sub.classList.add('meet-link-facts');
    sub.append('담당 ', owner, ' 기한 ', due);
    if (x.due) sub.append(` 회의에서는 “${x.due}”`);
  }
  if (x.at !== undefined) {
    if (sub.textContent) sub.append(' · ');
    sub.append(button(clock(x.at), 'meet-time', () => a.jump(x.at!)));
  }
  if (x.dup) sub.append(`${sub.textContent ? ' · ' : ''}해야할 일에 비슷한 일이 있어요: ${x.dup}`);
  body.appendChild(sub);
  if (on) {
    const pick = el('div', 'meet-link-pick');
    const kinds: MeetingItemTo[] = x.kind === 'todo' ? ['later', 'start', 'work', 'hold'] : ['memory', 'work'];
    pick.appendChild(select('갈 곳', x.to, kinds.map((k): [string, string] => [k, TO_LABEL[k]]), (v) => a.set(x.id, { to: v as MeetingItemTo })));
    if (x.to === 'work') pick.appendChild(select('업무', x.workId ?? '', [['', '업무 고르기'], ...c.works.map((w): [string, string] => [w.id, w.name])], (v) => a.set(x.id, { workId: v })));
    else pick.appendChild(select('미션', x.missionId ?? '', [['', x.to === 'later' || x.to === 'hold' ? '미션 밖' : '미션 고르기'], ...c.missions.map((m): [string, string] => [m.id, m.name])], (v) => a.set(x.id, { missionId: v || null })));
    for (const s of Array.from(pick.querySelectorAll('select'))) s.disabled = busy;
    const need = missing(x, c);
    if (need) pick.appendChild(el('span', 'meet-link-need', need));
    body.appendChild(pick);
  }
  row.appendChild(body);
  return row;
}

export function renderLinks(box: HTMLElement, m: Meeting, c: LinkContext, a: LinkActions, busy: boolean): void {
  const items = m.items ?? [];
  const list = el('div', 'meet-minutes-text meet-links');
  if (!items.length) {
    list.appendChild(el('p', 'meet-muted', m.minutes ? '회의록에 할 일이나 결정이 없어요.' : '회의록 초안을 만들면 할 일과 결정이 여기에 모여요.'));
  }
  for (const [kind, name] of [['todo', '할 일'], ['decision', '결정']] as const) {
    const rows = items.filter((x) => x.kind === kind);
    if (!rows.length) continue;
    list.appendChild(el('h4', 'meet-link-head', name));
    for (const x of rows) list.appendChild(itemRow(x, c, a, busy));
  }
  box.appendChild(list);
  const open = items.filter((x) => !x.done && x.to !== 'skip');
  const ready = open.filter((x) => !missing(x, c));
  if (items.some((x) => !x.done)) {
    const bar = el('div', 'meet-bar');
    const go = button(busy ? '반영하는 중…' : `고른 ${ready.length}건 반영`, 'btn btn-confirm', () => a.apply(ready.map((x) => x.id)));
    go.disabled = busy || !ready.length;
    bar.append(go, el('span', 'meet-muted', open.length > ready.length ? `${open.length - ready.length}건은 갈 곳을 마저 골라 주세요.` : '누르기 전에는 아무것도 옮기지 않아요.'));
    box.appendChild(bar);
    if (ready.some((x) => x.to === 'start' || x.to === 'work')) box.appendChild(el('p', 'meet-muted', '「바로 맡기기」와 「진행 중 업무에 전하기」는 내 말로 라노에게 보내져 바로 일이 시작돼요.'));
  }
}
