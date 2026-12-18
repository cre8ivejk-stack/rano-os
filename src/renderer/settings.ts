// 설정 창: 나에 대해 · 구역 폴더 · 모델(라노·리더) · Claude 계정 · 데이터 폴더. 머리말의 [설정] 버튼으로 연다.
import { AccountPanel } from './account.js';
import { el } from './dom.js';
import { button, field } from './orgCommon.js';
import { updateCheckLine } from './update.js';

const ZONES: Zone[] = ['work', 'personal'];
const DEV = [
  ['none', '비개발자', '코드 대신 기능·화면 기준으로 쉬운 말로 설명받아요.'],
  ['some', '조금 알아요', '쉬운 말 위주로, 필요하면 코드도 조금 보여 줘요.'],
  ['dev', '개발자', '코드·명령어·파일 경로를 그대로 보여 줘도 돼요.'],
] as const;

/** me.md 의 개발 경험 글을 선택지로 (모르는 글이면 'keep') */
function devKey(text: string): string {
  const t = text.trim();
  if (!t) return 'none';
  if (t.startsWith('비개발자')) return 'none';
  if (t.startsWith('조금')) return 'some';
  if (t.startsWith('개발자')) return 'dev';
  return 'keep';
}

function note(text: string, ok: boolean): HTMLElement {
  return el('p', ok ? 'org-ok' : 'org-problem', text);
}

export class SettingsButton {
  constructor(host: HTMLElement) {
    const btn = el('button', 'acct-btn settings-btn', '설정');
    btn.type = 'button';
    btn.addEventListener('click', () => void this.open());
    host.appendChild(btn);
  }

  async open(): Promise<void> {
    const overlay = el('div', 'org-modal-overlay');
    const box = el('div', 'org-modal settings-modal');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', '설정');
    box.appendChild(el('h3', 'org-modal-title', '설정'));
    const body = el('div', 'org-modal-body settings-body');
    body.appendChild(el('p', 'board-note', '불러오는 중이에요…'));
    const actions = el('div', 'org-modal-actions');
    const close = button('닫기', 'btn');
    actions.appendChild(close);
    box.append(body, actions);
    overlay.appendChild(box);
    let account: AccountPanel | null = null;
    const done = () => {
      account?.dispose();
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done();
    };
    close.addEventListener('click', done);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    close.focus();

    let st: SetupStatus;
    let app: AppSettings;
    try {
      [st, app] = await Promise.all([window.rano.setupStatus(), window.rano.appSettings()]);
    } catch {
      body.replaceChildren(note('설정을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.', false));
      return;
    }
    body.replaceChildren(this.profileSection(st), this.zoneSection(st), this.modelSection(app));
    const acctSec = el('section', 'settings-sec');
    acctSec.appendChild(el('h4', 'settings-title', 'Claude 계정'));
    const acctHost = el('div');
    acctSec.appendChild(acctHost);
    body.appendChild(acctSec);
    account = new AccountPanel(acctHost);
    void account.refresh();
    body.appendChild(this.mobileSection(() => overlay.isConnected));
    body.appendChild(this.dataSection(st, app));
  }

  // ---------- 나에 대해 ----------
  private profileSection(st: SetupStatus): HTMLElement {
    const sec = el('section', 'settings-sec');
    sec.appendChild(el('h4', 'settings-title', '나에 대해'));
    sec.appendChild(el('p', 'org-hint', '라노와 리더가 부르는 이름과 설명 수준을 정해요. 라노 기억(me.md)에 저장돼요.'));
    const p = { ...st.profile };
    const origDev = p.devLevel;
    let dev = devKey(p.devLevel);
    const mk = (key: 'name' | 'callName' | 'org' | 'job', label: string) => {
      const input = el('input', 'org-input');
      input.value = p[key];
      input.maxLength = 80;
      input.addEventListener('input', () => (p[key] = input.value));
      sec.appendChild(field(label, input));
    };
    mk('name', '이름 (꼭 적어야 해요)');
    mk('callName', '라노가 부를 호칭');
    mk('org', '소속');
    mk('job', '하는 일');
    const group = el('fieldset', 'org-radio-group');
    group.appendChild(el('legend', 'org-label', '개발 경험'));
    for (const [value, title, desc] of DEV) {
      const label = el('label', `org-radio${dev === value ? ' on' : ''}`);
      const input = el('input');
      input.type = 'radio';
      input.name = 'settings-dev';
      input.checked = dev === value;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        dev = value;
        group.querySelectorAll('.org-radio').forEach((l) => l.classList.toggle('on', l === label));
      });
      const text = el('span', 'org-radio-text');
      text.append(el('strong', undefined, title), el('span', 'org-hint', desc));
      label.append(input, text);
      group.appendChild(label);
    }
    if (dev === 'keep') group.appendChild(el('p', 'org-hint', `지금 적힌 내용: ${origDev}`));
    sec.appendChild(group);
    const row = el('div', 'org-row');
    const save = button('저장', 'btn btn-confirm btn-small');
    const msg = el('span');
    save.addEventListener('click', async () => {
      save.disabled = true;
      const r = await window.rano.settingsSaveProfile({ ...p, devLevel: dev === 'keep' ? origDev : dev }).catch(() => ({ ok: false, message: '저장하지 못했어요' }));
      msg.replaceChildren(note(r.message, r.ok));
      save.disabled = false;
    });
    row.append(save, msg);
    sec.appendChild(row);
    return sec;
  }

  // ---------- 구역 폴더 ----------
  private zoneSection(st: SetupStatus): HTMLElement {
    const sec = el('section', 'settings-sec');
    sec.appendChild(el('h4', 'settings-title', '구역 폴더'));
    sec.appendChild(el('p', 'org-hint', '미션의 작업 폴더는 그 구역 폴더 안에서 골라요. 미션이 있는 구역의 폴더는 바꿀 수 없어요(미션을 보관한 뒤 바꿔요).'));
    const roots: Record<Zone, string> = { work: st.zones.work.root, personal: st.zones.personal.root };
    const list = el('div', 'settings-zones');
    const draw = (checks: Partial<Record<Zone, SetupFolderCheck>>) => {
      list.replaceChildren();
      for (const z of ZONES) {
        const row = el('div', 'org-row');
        row.appendChild(el('strong', 'settings-zone-name', `${st.zones[z].label}`));
        row.appendChild(el('code', 'mono setup-path', checks[z]?.display ?? roots[z]));
        const pick = button('다른 폴더 고르기', 'btn btn-small');
        pick.addEventListener('click', async () => {
          const p = await window.rano.setupPickFolder(z, roots[z]).catch(() => null);
          if (!p) return;
          roots[z] = p;
          checks[z] = await window.rano.setupCheckFolder(z, p).catch(() => undefined);
          draw(checks);
        });
        row.appendChild(pick);
        list.appendChild(row);
        const c = checks[z];
        if (c && !c.ok) list.appendChild(note(c.problem ?? '고를 수 없는 폴더예요', false));
        else if (c && !c.exists) list.appendChild(el('p', 'org-hint', '아직 없는 폴더예요. 저장할 때 새로 만들어요.'));
      }
    };
    draw({});
    sec.appendChild(list);
    const row = el('div', 'org-row');
    const save = button('저장', 'btn btn-confirm btn-small');
    const msg = el('span');
    save.addEventListener('click', async () => {
      save.disabled = true;
      const r = await window.rano.settingsSaveZones({ ...roots }).catch(() => ({ ok: false, message: '저장하지 못했어요', needsRestart: false }));
      msg.replaceChildren(note(r.message, r.ok));
      if (r.ok && r.needsRestart) {
        const again = button('앱 다시 시작', 'btn btn-small');
        again.addEventListener('click', () => void window.rano.orgRestart());
        msg.appendChild(again);
      }
      save.disabled = false;
    });
    row.append(save, msg);
    sec.appendChild(row);
    return sec;
  }

  // ---------- 모델 ----------
  private modelSection(app: AppSettings): HTMLElement {
    const sec = el('section', 'settings-sec');
    sec.appendChild(el('h4', 'settings-title', '모델'));
    sec.appendChild(el('p', 'org-hint', '라노와 리더가 쓰는 모델을 골라요. 저장하면 라노는 다음 말부터, 리더는 새로 시작하는 과제부터 써요(진행 중인 과제는 원래 모델로 끝까지). 앱을 다시 켤 필요는 없어요.'));
    const models = app.models ?? { rano: { kind: 'other', id: '' }, repoLeader: { kind: 'other', id: '' } };
    const pick: Record<'rano' | 'repoLeader', string> = { rano: 'keep', repoLeader: 'keep' };
    for (const [key, label] of [
      ['rano', '라노'],
      ['repoLeader', '리더'],
    ] as const) {
      const cur = models[key];
      const sel = el('select', 'org-input org-select');
      const opts: [string, string][] = [
        ['opus', 'Opus · 꼼꼼하고 깊게'],
        ['sonnet', 'Sonnet · 빠르고 가볍게 (사용량 적음)'],
        ['fable', 'Fable · 가장 깊게 (가장 느리고 사용량 가장 많음)'],
      ];
      if (cur.kind === 'other') opts.unshift(['keep', `지금 설정 그대로 (${cur.id || '알 수 없음'})`]);
      for (const [value, text] of opts) {
        const o = el('option');
        o.value = value;
        o.textContent = text;
        sel.appendChild(o);
      }
      sel.value = cur.kind === 'other' ? 'keep' : cur.kind;
      pick[key] = sel.value;
      sel.addEventListener('change', () => (pick[key] = sel.value));
      const box = el('div', 'org-field');
      const lab = el('label', 'org-label', label);
      sel.id = `settings-model-${key}`;
      lab.htmlFor = sel.id;
      box.append(lab, sel);
      sec.appendChild(box);
    }
    // 이미지 만들기 (0.9.29): 리더·팀원이 일하다 그림이 필요하면 여기서 고른 AI 를 알아서 부른다
    let imagePick: string = models.image === 'gemini' ? 'gemini' : 'off';
    {
      const sel = el('select', 'org-input org-select');
      for (const [value, text] of [
        ['gemini', 'Gemini · 구독 중인 구글 계정으로 (추가 요금 없음)'],
        ['off', '쓰지 않음'],
      ] as const) {
        const o = el('option');
        o.value = value;
        o.textContent = text;
        sel.appendChild(o);
      }
      sel.value = imagePick;
      sel.addEventListener('change', () => (imagePick = sel.value));
      const box = el('div', 'org-field');
      const lab = el('label', 'org-label', '이미지 만들기');
      sel.id = 'settings-model-image';
      lab.htmlFor = sel.id;
      box.append(lab, sel);
      sec.appendChild(box);
    }
    sec.appendChild(el('p', 'org-hint', '글·코드·문서·조사는 위에서 고른 Claude 가 하고, 일하다 그림이 필요하면 리더·팀원이 알아서 Gemini 로 만들어요. 만든 그림은 그 과제의 시안 폴더에 저장돼 결과물함에서 볼 수 있어요. 승인 카드와 장수 제한 없이 바로 만들어요.'));

    // 평소 크롬의 라노 확장 (D안, 2026-12-18): 연결돼 있으면 이쪽을 먼저 쓴다
    {
      const extRow = el('div', 'org-row');
      const extState = el('span', 'org-hint', '크롬 확장 연결 상태를 확인하는 중…');
      const prepare = button('크롬 확장 준비', 'btn btn-small');
      const recheck = button('다시 확인', 'btn btn-small');
      const showExt = async (extra?: string) => {
        const s = await window.rano.geminiExtStatus().catch(() => null);
        if (!s) {
          extState.textContent = '크롬 확장 상태를 확인하지 못했어요';
          return;
        }
        const head = s.connected ? `● 평소 크롬의 라노 확장과 연결됨 (확장 ${s.version ?? '?'})` : s.prepared ? '○ 준비는 됐고 크롬 확장이 아직 연결되지 않음' : '○ 크롬 확장을 아직 준비하지 않음';
        extState.textContent = `${head}${extra ? ` · ${extra}` : ''}`;
      };
      void showExt();
      prepare.addEventListener('click', async () => {
        prepare.disabled = true;
        const r = await window.rano.geminiExtSetup().catch(() => ({ ok: false, message: '크롬 확장을 준비하지 못했어요', folder: undefined }));
        await showExt(r.ok ? `확장 폴더를 Finder 에 열고 위치를 복사해 두었어요: ${r.folder ?? ''}` : r.message);
        prepare.disabled = false;
      });
      recheck.addEventListener('click', () => void showExt());
      extRow.append(prepare, recheck, extState);
      sec.appendChild(el('p', 'org-label', 'Gemini 크롬 확장 (평소 쓰는 크롬)'));
      sec.appendChild(extRow);
      sec.appendChild(
        el(
          'p',
          'org-hint',
          '평소 쓰는 크롬에 라노 확장을 한 번 깔면, 그 크롬에 이미 로그인된 Gemini 로 그림을 만들어요(따로 로그인할 필요 없음). 그림을 만들 때 크롬에 Gemini 탭이 잠깐 생겼다 닫혀요. 까는 법: ① [크롬 확장 준비]를 누름 ② 크롬 주소창에 chrome://extensions 를 열고 오른쪽 위 "개발자 모드"를 켬 ③ "압축해제된 확장 프로그램을 로드"를 누르고, 뜬 창에서 ⌘⇧G → ⌘V → Enter → [선택] ④ 여기서 [다시 확인]. 연결되기 전에는 아래 라노 전용 크롬으로 만들어요.',
        ),
      );
    }

    // Gemini 계정: 라노 전용 크롬(0.9.30)에서 구글 계정으로 한 번 로그인 — 확장이 연결되지 않았을 때 쓰는 예비
    const gem = el('div', 'org-row');
    const gemState = el('span', 'org-hint', 'Gemini 로그인 상태를 확인하는 중…');
    const login = button('구글 계정으로 로그인', 'btn btn-small');
    const logout = button('로그아웃', 'btn btn-small');
    const showState = (loggedIn: boolean, extra?: string) => {
      gemState.textContent = `${loggedIn ? '● Gemini 에 로그인됨' : '○ Gemini 에 로그인되지 않음'}${extra ? ` · ${extra}` : ''}`;
      logout.hidden = !loggedIn;
    };
    logout.hidden = true;
    window.rano
      .geminiStatus()
      .then((s) => showState(!!s?.loggedIn))
      .catch(() => (gemState.textContent = 'Gemini 로그인 상태를 확인하지 못했어요'));
    login.addEventListener('click', async () => {
      login.disabled = true;
      gemState.textContent = '열린 크롬 창에서 구독 중인 구글 계정으로 로그인한 뒤, 그 크롬을 ⌘Q 로 끝내 주세요.';
      const r = await window.rano.geminiLogin().catch(() => ({ ok: false, loggedIn: false, message: '로그인 창을 열지 못했어요' }));
      showState(r.loggedIn, r.message);
      login.disabled = false;
    });
    logout.addEventListener('click', async () => {
      logout.disabled = true;
      const r = await window.rano.geminiLogout().catch(() => ({ ok: false, message: '로그아웃하지 못했어요' }));
      const s = await window.rano.geminiStatus().catch(() => ({ loggedIn: false }));
      showState(!!s.loggedIn, r.message);
      logout.disabled = false;
    });
    gem.append(login, logout, gemState);
    sec.appendChild(el('p', 'org-label', 'Gemini 계정 (예비: 라노 전용 크롬)'));
    sec.appendChild(gem);
    sec.appendChild(el('p', 'org-hint', '맥에 깔린 구글 크롬을 라노 전용 프로필로 띄워 써요(평소 쓰는 크롬과 따로). 로그인 정보는 그 전용 프로필에만 남고, 리더·팀원은 볼 수 없어요. 그림을 만들 때 크롬 창이 잠깐 떴다 내려가요. 그림은 구독 하루 한도 안에서 만들어져요.'));

    const row = el('div', 'org-row');
    const save = button('저장', 'btn btn-confirm btn-small');
    const msg = el('span');
    save.addEventListener('click', async () => {
      save.disabled = true;
      const r = await window.rano.settingsSaveModels({ ...pick, image: imagePick }).catch(() => ({ ok: false, message: '저장하지 못했어요' }));
      msg.replaceChildren(note(r.message, r.ok));
      save.disabled = false;
    });
    row.append(save, msg);
    sec.appendChild(row);
    sec.appendChild(el('p', 'org-hint', '팀원 모델은 지금처럼 조직 탭의 역할 편집과 팀 구성안 카드에서 골라요.'));
    return sec;
  }

  // ---------- 휴대폰(텔레그램) ----------
  private mobileSection(alive: () => boolean): HTMLElement {
    const sec = el('section', 'settings-sec');
    sec.appendChild(el('h4', 'settings-title', '휴대폰 연결 (텔레그램)'));
    const host = el('div', 'mobile-box');
    sec.appendChild(host);
    let timer = 0;
    const draw = async () => {
      let m: MobileStatus;
      try {
        m = await window.rano.mobileStatus();
      } catch {
        host.replaceChildren(note('연결 상태를 읽지 못했어요.', false));
        return;
      }
      host.replaceChildren();
      const msg = el('span');
      if (!m.connected) {
        host.appendChild(el('p', 'org-hint', '휴대폰 텔레그램으로 라노와 대화하고 승인 요청을 승인·반려할 수 있어요. 맥이 텔레그램에 먼저 접속하는 방식이라 맥에 들어오는 문은 열지 않아요. 대화 내용은 텔레그램 서버를 거쳐요.'));
        const steps = el('ol', 'mobile-steps');
        for (const t of [
          '휴대폰 텔레그램에서 @BotFather 를 찾아 /newbot 을 보내요',
          '봇 이름과 아이디(…bot 으로 끝남)를 정하면 토큰(숫자:영문…)을 알려 줘요',
          '그 토큰을 아래에 붙여 넣고 [연결]을 눌러요',
        ])
          steps.appendChild(el('li', undefined, t));
        host.appendChild(steps);
        const row = el('div', 'org-row');
        const input = el('input', 'org-input');
        input.type = 'password';
        input.placeholder = '봇 토큰 붙여 넣기';
        input.autocomplete = 'off';
        const go = button('연결', 'btn btn-small btn-confirm');
        go.addEventListener('click', async () => {
          go.disabled = true;
          const r = await window.rano.mobileConnect(input.value).catch(() => ({ ok: false, message: '연결하지 못했어요' }));
          input.value = '';
          if (!r.ok) {
            msg.replaceChildren(note(r.message, false));
            go.disabled = false;
            return;
          }
          void draw();
        });
        row.append(input, go, msg);
        host.appendChild(row);
        return;
      }
      if (!m.paired) {
        host.appendChild(el('p', undefined, `@${m.botName ?? '봇'} 에 연결했어요. 이제 휴대폰과 짝을 지어요.`));
        const code = el('div', 'mobile-code');
        code.append(el('span', 'org-hint', '휴대폰 텔레그램에서 '), el('strong', undefined, `@${m.botName ?? ''}`), el('span', 'org-hint', ' 를 찾아 이 숫자를 보내 주세요'), el('span', 'mobile-code-num', m.pairCode ?? '------'));
        host.appendChild(code);
        const row = el('div', 'org-row');
        const again = button('코드 새로 받기', 'btn btn-small');
        again.addEventListener('click', async () => {
          await window.rano.mobileNewCode();
          void draw();
        });
        const off = button('연결 끊기', 'btn btn-small btn-plain');
        off.addEventListener('click', async () => {
          await window.rano.mobileDisconnect();
          void draw();
        });
        row.append(again, off);
        host.appendChild(row);
        if (m.error) host.appendChild(note(m.error, false));
        // 짝짓기를 기다리는 동안 상태를 다시 본다
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (alive()) void draw();
        }, 2500);
        return;
      }
      host.appendChild(el('p', 'org-ok', `연결됨 · ${m.pairedName || '휴대폰'} ↔ @${m.botName ?? ''}${m.running ? '' : ' (멈춤)'}`));
      for (const [key, label, on] of [
        ['allRano', '맥에서 한 대화(내 말과 라노 답)도 휴대폰으로 받기 (끄면 휴대폰에서 보낸 말의 답만)', m.allRano],
        ['approvals', '승인 요청을 휴대폰으로 받고 승인·반려하기', m.approvals],
        ['keepAwake', '휴대폰 연결 중에는 맥이 잠들지 않게 하기 (화면은 꺼져도 돼요)', m.keepAwake],
      ] as const) {
        const lab = el('label', 'org-check');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = on;
        cb.addEventListener('change', async () => {
          await window.rano.mobileOptions({ [key]: cb.checked });
          if (key === 'keepAwake') void draw();
        });
        lab.append(cb, document.createTextNode(` ${label}`));
        host.appendChild(lab);
      }
      if (m.keepAwake)
        host.appendChild(el('p', m.keepingAwake ? 'org-ok' : 'org-hint', m.keepingAwake ? '지금 맥이 잠들지 않게 막고 있어요. 덮개를 닫으면 맥은 그래도 잠들어요(전원·외부 모니터를 연결했다면 깨어 있어요). 배터리를 더 써요.' : '연결이 다시 이어지면 잠자기를 막아요.'));
      host.appendChild(el('p', 'org-hint', '맥이 켜져 있고 라노 OS 가 실행 중일 때만 답해요. 회사 일 내용도 텔레그램 서버를 거쳐요.'));
      if (m.error) host.appendChild(note(m.error, false));
      const off = button('연결 끊기', 'btn btn-small btn-plain');
      off.addEventListener('click', async () => {
        await window.rano.mobileDisconnect();
        void draw();
      });
      host.appendChild(off);
    };
    void draw();
    return sec;
  }

  // ---------- 데이터 ----------
  private dataSection(st: SetupStatus, app: AppSettings): HTMLElement {
    const sec = el('section', 'settings-sec');
    sec.appendChild(el('h4', 'settings-title', '데이터와 버전'));
    const row = el('div', 'org-row');
    row.appendChild(el('code', 'mono setup-path', st.dataDir));
    const open = button('Finder에서 열기', 'btn btn-small');
    open.addEventListener('click', () => void window.rano.openDataFolder());
    row.appendChild(open);
    sec.appendChild(row);
    sec.appendChild(el('p', 'org-hint', `설정·기억·미션 기록·승인함 기록이 이 폴더에 있어요. 라노 OS ${app.version}`));
    const upRow = el('div', 'org-row');
    const up = button('새 버전 확인', 'btn btn-small');
    const result = el('div');
    up.addEventListener('click', async () => {
      up.disabled = true;
      result.replaceChildren(el('span', 'org-hint', '확인하는 중이에요…'));
      result.replaceChildren(await updateCheckLine());
      up.disabled = false;
    });
    upRow.append(up, result);
    sec.appendChild(upRow);
    // 오래된 임시 파일 정리: 리더가 조회 결과·스크립트를 잠깐 담아 둔 파일. 누를 때만, 휴지통으로 옮긴다
    const tmpRow = el('div', 'org-row');
    const tmpInfo = el('span', 'org-hint', '임시 파일 크기를 보는 중이에요…');
    const clean = button('오래된 임시 파일 정리', 'btn btn-small');
    clean.disabled = true;
    const drawTmp = async () => {
      const t = await window.rano.tmpScan().catch(() => null);
      if (!t) {
        tmpInfo.textContent = '임시 파일 크기를 보지 못했어요.';
        return;
      }
      tmpInfo.textContent = `임시 파일 ${t.total}(${t.totalFiles}개). 그중 ${t.days}일 넘은 것 ${t.oldFiles}개(${t.old}). 과제가 도는 미션의 파일은 빼요.`;
      clean.disabled = t.oldFiles === 0;
    };
    clean.addEventListener('click', async () => {
      if (!window.confirm('14일 넘은 임시 파일을 휴지통으로 옮길까요? (휴지통에서 되살릴 수 있어요. 결과 파일·시안·기록은 건드리지 않아요)')) return;
      clean.disabled = true;
      const r = await window.rano.tmpClean().catch(() => ({ ok: false, message: '정리하지 못했어요.' }));
      tmpInfo.textContent = r.message;
      setTimeout(() => void drawTmp(), 2500);
    });
    tmpRow.append(clean, tmpInfo);
    sec.appendChild(tmpRow);
    void drawTmp();
    return sec;
  }
}
