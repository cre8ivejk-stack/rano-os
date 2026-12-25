// 리포 리더 전용 도구(MCP): request_approval — 팀 구성안·수치 변경·결정 번복·추정값·외부 게시 등을 승인함에 올린다.
// propose_changes — 여러 파일 고치기를 한 장의 승인 카드로 올리고, 사용자가 고른 파일만 앱이 반영한다.
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { LEADER_MCP_NAME, MEMBER_MODEL_LABEL, type MemberModel, type ApprovalQueueApi, type BundleFile, type DecisionItem, type MissionConfig, type MissionTrackerApi, type TaskOutput } from '../../shared/types.js';
import { roleFixService } from '../pieces/roleFixService.js';
import { skillSaveService } from '../pieces/skillSaveService.js';
import { fileChangeFor, fileFingerprint, grantInfoFor, releaseCommandProblem, RUN_PLAN_KINDS, MSG_ALONE, redactCommand, maskLineSoft, type CommandGrant, type LeaderGuard } from './leaderPermissions.js';
import { checkPreviewFile, PREVIEW_EXTS } from '../approvals/previewSafety.js';
import { englishFields, koreanRetryMessage } from './koreanCheck.js';
import { makeImageToFile, type ImageMaker } from '../gemini/imageMaker.js';
import { watchNote } from './watchPaths.js';

export const LEADER_APPROVAL_KINDS = ['teamPlan', 'decision', 'numbers', 'reverseDecision', 'estimate', 'external', 'other'] as const;

export interface LeaderToolsDeps {
  mission: MissionConfig;
  approvals?: ApprovalQueueApi;
  tracker?: MissionTrackerApi;
  guard: LeaderGuard;
  signal?: AbortSignal; // 앱이 꺼지거나 과제가 중단되면 대기를 정리
  emitActivity?: (text: string) => void;
  pastReports?: (taskId?: string, query?: string) => string; // 이 미션의 지난 과제 보고 읽기
  checkLater?: (minutes: number, what: string) => string; // 몇 분 뒤 다시 확인 예약(결과 안내 글을 돌려준다)
  makeImage?: ImageMaker; // 이미지 만들기(설정 › 그림 만들기에서 Gemini 를 고른 때만). 있으면 make_image 도구를 붙인다 (0.9.29)
}

/**
 * 이 미션의 지난 과제 보고를 글로 만든다 (0.9.19): taskId 를 주면 그 과제의 보고 전문, 아니면 최근 과제 목록(query 가 있으면 제목·보고에 그 말이 든 것만).
 * 전에는 리더가 지난 보고를 모으려고 앱 기록 파일을 직접 읽으려다 승인 카드가 떴다.
 */
export function describePastReports(all: TaskOutput[], currentId: string | undefined, taskId?: string, query?: string): string {
  const items = all.filter((o) => o.taskId !== currentId && o.status !== 'running').sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  const when = (iso?: string) => {
    const d = new Date(iso ?? '');
    return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const id = (taskId ?? '').trim();
  if (id) {
    const hits = id.length >= 8 ? items.filter((o) => o.taskId.startsWith(id)) : [];
    if (hits.length !== 1) return `과제 "${id}" 를 찾지 못했어요. taskId 없이 불러 목록에서 과제 id 를 확인하세요.`;
    const o = hits[0];
    const report = (o.leaderReport ?? '').trim() || '(보고가 남아 있지 않아요)';
    return `과제 ${o.taskId} · ${when(o.startedAt)} · ${o.title} · ${o.status === 'done' ? '완료' : '중단'}\n결과 폴더 이름: ${o.taskId}\n\n${maskText(report.length > 30000 ? `${report.slice(0, 30000)}\n… (뒤는 잘렸어요)` : report)}`;
  }
  const q = (query ?? '').trim().toLowerCase();
  const picked = (q ? items.filter((o) => `${o.title}\n${o.leaderReport ?? ''}`.toLowerCase().includes(q)) : items).slice(0, 40);
  if (!picked.length) return q ? `"${query}" 가 든 지난 과제가 없어요.` : '지난 과제가 없어요.';
  const first = (t?: string) => (t ?? '').split('\n').map((l) => l.trim()).find((l) => l && !/^#+\s*$/.test(l))?.slice(0, 90) ?? '';
  return `이 미션의 지난 과제 ${picked.length}건(최신순). 보고 전문은 taskId 를 넣어 다시 부르세요:\n${picked.map((o) => `- ${o.taskId.slice(0, 8)} · ${when(o.startedAt)} · ${o.title} · ${o.status === 'done' ? '완료' : '중단'}${first(o.leaderReport) ? ` · ${first(o.leaderReport)}` : ''}`).join('\n')}`;
}

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) };
}

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** team.md 의 "## 현재 편성" 을 승인된 구성으로 바꾸고 "## 이력" 에 한 줄 더한다. (앱이 쓰는 미션 홈 파일) */
export async function updateTeamFile(home: string, plan: { title: string; what: string; taskTitle?: string }): Promise<void> {
  const file = path.join(home, 'team.md');
  let src = '';
  try {
    src = await fs.readFile(file, 'utf-8');
  } catch {
    src = '# 팀 편성\n';
  }
  const stamp = today();
  const current = `## 현재 편성\n- 승인: ${stamp}${plan.taskTitle ? ` · 과제: ${plan.taskTitle}` : ''}\n- 구성안: ${plan.title}\n${plan.what
    .trim()
    .split('\n')
    .map((l) => (l.trim().startsWith('-') ? l.trim() : `- ${l.trim()}`))
    .filter((l) => l !== '- ')
    .join('\n')}\n`;
  const historyLine = `- ${stamp} 팀 구성안 승인: ${plan.title}${plan.taskTitle ? ` (과제: ${plan.taskTitle})` : ''}`;

  const sections = src.split(/^(?=## )/m);
  let hasCurrent = false;
  let hasHistory = false;
  const next = sections.map((sec) => {
    if (/^## 현재 편성\s*$/m.test(sec.split('\n')[0])) {
      hasCurrent = true;
      return current + '\n';
    }
    if (/^## 이력\s*$/m.test(sec.split('\n')[0])) {
      hasHistory = true;
      return `${sec.trimEnd()}\n${historyLine}\n\n`;
    }
    return sec;
  });
  let out = next.join('');
  if (!hasCurrent) out = `${out.trimEnd()}\n\n${current}`;
  if (!hasHistory) out = `${out.trimEnd()}\n\n## 이력\n${historyLine}\n`;
  out = out.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';

  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, out, 'utf-8');
  await fs.rename(tmp, file);
}

/** 카드에 보일 스크립트 내용: 비밀로 보이는 줄은 가린다 */
function maskText(t: string): string {
  return t
    .split('\n')
    .map(maskLineSoft)
    .join('\n');
}

export function createLeaderMcpServer(deps: LeaderToolsDeps) {
  const { mission, guard } = deps;
  // 영어로 쓴 카드는 사용자에게 보이기 전에 돌려보낸다(과제마다 3번까지. 그래도 영어면 일이 멈추지 않게 그대로 올린다) (0.9.22)
  const koreanRetries = new Map<string, number>();
  const englishCard = (taskId: string, fields: Record<string, string | undefined>): string | null => {
    const names = englishFields(fields);
    if (!names.length) return null;
    const n = koreanRetries.get(taskId) ?? 0;
    if (n >= 3) return null;
    koreanRetries.set(taskId, n + 1);
    try {
      deps.tracker?.activity('앱', '영어로 쓴 카드를 한국어로 다시 쓰게 했어요');
    } catch {
      // 무시
    }
    return koreanRetryMessage(names);
  };
  const requestApproval = tool(
    'request_approval',
    [
      '사용자 승인이 필요한 결정을 앱의 승인함에 올리고, 사용자가 결정할 때까지 기다립니다.',
      '언제 쓰나:',
      '- teamPlan: 과제를 받으면 팀원을 부르기 전에 반드시 먼저. what 에 역할별로 맡길 일, why 에 이유, recommendation 에 권장 구성.',
      '  understanding 에 과제 이해(목적·결과를 쓰는 사람·완료 기준), memberModels 에 역할마다 추천 모델(opus/sonnet)과 이유, 검수가 필요 없으면 skipReview 에 이유를 넣는다. 사용자가 카드에서 모델·검수를 바꿔 승인할 수 있다.',
      '  읽고 조사·정리만 하는 과제면 readOnly: true 를 붙인다(묻지 않고 바로 시작, 추천 모델·검수대로, 이 과제 동안 바꾸는 일은 앱이 막음).',
      '- 지우기 확인: kind other 로 올리고 deletePaths 에 지울 위치를 넣으면, 승인 뒤 그 위치만 지우는 명령은 다시 묻지 않는다.',
      '- numbers: 수치 레지스트리의 상태를 바꿀 때 / reverseDecision: 기존 결정(ADR 등)을 뒤집을 때',
      '- estimate: 확인되지 않은 추정값을 쓸 때 / external: 다른 사람 공간(Confluence 등)에 게시·수정하거나 메일·제출할 때',
      '- decision: 사용자가 골라야 할 일. items 에 항목마다 안 2~3개(key A/B/C, label 한 줄, detail 장단점)와 recommended(권장안 key)를 넣으면 사용자가 카드에서 안을 고른다.',
      '  화면·기능처럼 "기획 후 구현"인 과제는 먼저 planGate: true 로 올린다. 고르기 전에는 작업 폴더를 고칠 수 없다(앱이 막음).',
      '  안마다 시안(HTML 와이어프레임 등)을 시안 폴더에 만들고 options[].preview 에 그 파일 이름(또는 절대 경로)을 넣으면 사용자가 [시안 열기]로 본다.',
      '- other: 그 밖에 사용자 판단이 필요한 일',
      '파일 쓰기·명령 실행은 도구를 쓰면 앱이 자동으로 승인함에 올리므로 이 도구로 따로 올리지 않습니다.',
      '결과로 승인·반려·수정 요청과 사유가 돌아옵니다. 반려되면 우회하지 말고 보고에 적습니다.',
      '모든 글은 비개발자도 읽을 수 있는 쉬운 한국어로 씁니다.',
    ].join('\n'),
    {
      kind: z.enum(LEADER_APPROVAL_KINDS).describe('승인 종류'),
      title: z.string().describe('한 줄 제목 (예: "리뉴얼 설계 팀 구성안")'),
      what: z.string().describe('무엇을 하려는지. teamPlan 이면 역할별로 맡길 일을 한 줄씩'),
      why: z.string().describe('왜 하려는지'),
      recommendation: z.string().describe('권장안 한 줄'),
      detail: z.string().optional().describe('자세한 내용(근거 문서 위치 등). 비밀 값은 넣지 않습니다'),
      items: z
        .array(
          z.object({
            question: z.string().describe('무엇을 정할지'),
            options: z
              .array(
                z.object({
                  key: z.string().describe('A, B, C …'),
                  label: z.string().describe('안 한 줄 설명'),
                  detail: z.string().optional().describe('장단점'),
                  preview: z.string().optional().describe('시안 파일 이름(시안 폴더 안) 또는 절대 경로'),
                }),
              )
              .min(2)
              .max(5),
            recommended: z.string().describe('권장안 key'),
          }),
        )
        .optional()
        .describe('decision 일 때 항목별 안'),
      planGate: z.boolean().optional().describe('기획 단계 결정이면 true (승인되면 구현을 시작할 수 있음)'),
      readOnly: z
        .boolean()
        .optional()
        .describe('teamPlan 일 때만: 이번 과제가 읽고 조사·정리만 하면 true. 사용자에게 묻지 않고 바로 시작하고, 이 과제 동안 작업 폴더 쓰기·삭제·커밋·외부 쓰기는 앱이 막는다'),
      understanding: z
        .string()
        .optional()
        .describe('teamPlan 일 때: 과제 이해 1~3줄 — 사용자가 왜 이 일을 시키는지(목적), 결과를 누가 어디에 쓰는지, 무엇이면 끝인지(완료 기준). 팀 구성과 모델은 이 판단에 맞춘다'),
      memberModels: z
        .array(
          z.object({
            role: z.string().describe('팀 편성에 있는 역할 이름'),
            model: z.enum(['opus', 'sonnet']).describe('추천 모델'),
            reason: z.string().describe('이 일에 이 모델을 추천하는 이유 한 줄'),
          }),
        )
        .optional()
        .describe('teamPlan 일 때: 부를 역할마다 추천 모델. 판단·설계·코드 변경·검수처럼 틀리면 안 되는 일은 opus, 자료 읽기·정리·문서 초안·단순 반복은 sonnet'),
      skipReview: z
        .string()
        .optional()
        .describe('teamPlan 일 때: 검수 없이 진행하자고 추천하면 그 이유 한 줄(예: 이미 검수받은 결과의 단순 후속 수정). 비우면 검수를 받는 것으로 추천한다'),
      deletePaths: z
        .array(z.string())
        .max(20)
        .optional()
        .describe('지우기를 확인받을 때: 지울 파일·폴더(작업 폴더 기준 경로 또는 절대 경로). 승인되면 이 과제 동안 이 위치만 지우는 명령은 다시 묻지 않는다'),
    },
    async (args, extra) => {
      const task = guard.currentTask();
      if (task && guard.isAlone(task.id)) return text(MSG_ALONE, true);
      if (!deps.approvals) return text('지금은 승인함이 연결되지 않았어요. 보고에 "승인이 필요한 일"로 적어 주세요.', true);
      if (!task) return text('진행 중인 과제가 없어 승인을 올릴 수 없어요.', true);
      {
        const fields: Record<string, string | undefined> = { 제목: args.title, '무엇을(what)': args.what, '왜(why)': args.why, '권장안(recommendation)': args.recommendation, '자세히(detail)': args.detail, '과제 이해(understanding)': args.understanding };
        (args.items ?? []).forEach((it, i) => {
          fields[`${i + 1}번 항목 질문`] = it.question;
          for (const o of it.options) fields[`${i + 1}번 항목 ${o.key}안`] = `${o.label} ${o.detail ?? ''}`;
        });
        const back = englishCard(task.id, fields);
        if (back) return text(back, true);
      }
      // 팀 구성안의 과제 이해와 역할별 추천 모델
      const understanding = args.kind === 'teamPlan' ? (args.understanding ?? '').trim() : '';
      const recModels = new Map<string, { model: 'opus' | 'sonnet'; reason: string }>();
      if (args.kind === 'teamPlan') {
        for (const m of args.memberModels ?? []) {
          if (!mission.roles.includes(m.role)) return text(`"${m.role}" 은(는) 이 미션 팀에 없는 역할이에요. 팀 편성에 있는 역할(${mission.roles.join(', ')})만 넣어 주세요.`, true);
          recModels.set(m.role, { model: m.model, reason: m.reason.trim() });
        }
      }
      const recSkip = args.kind === 'teamPlan' ? (args.skipReview ?? '').trim() : '';
      const planWhat = understanding ? `과제 이해: ${understanding}\n\n${args.what}` : args.what;
      const modelLine = (r: string, m: MemberModel) => `- ${r}: ${MEMBER_MODEL_LABEL[m]}${recModels.get(r)?.reason ? ` — ${recModels.get(r)!.reason}` : ''}`;
      // 읽고 정리만 하는 과제의 팀 구성: 묻지 않고 바로 시작한다(바꾸는 일은 이 과제 동안 앱이 막음). 모델은 리더 추천대로
      if (args.kind === 'teamPlan' && args.readOnly) {
        guard.markTeamApproved(task.id);
        guard.markSolo(task.id, false);
        guard.markReadOnly(task.id, true);
        if (recModels.size) guard.setMemberModels(task.id, Object.fromEntries([...recModels].map(([r, v]) => [r, v.model])));
        guard.setReviewSkipped(task.id, !!recSkip);
        let teamNote = '';
        try {
          await updateTeamFile(mission.home, {
            title: `${args.title} (읽기만, 자동 승인)`,
            what: [planWhat, ...[...recModels].map(([r, v]) => modelLine(r, v.model)), ...(recSkip ? [`- 검수 생략: ${recSkip}`] : [])].join('\n'),
            taskTitle: task.title,
          });
        } catch {
          teamNote = ' (팀 편성 문서는 갱신하지 못했어요)';
        }
        try {
          deps.tracker?.activity(guard.leaderLabel, `팀 구성(읽기만) 바로 시작: ${args.title}`);
        } catch {
          // 무시
        }
        deps.emitActivity?.(
          `${guard.leaderLabel}: 읽고 정리만 하는 과제라 팀 구성은 묻지 않고 바로 시작해요 (${args.title}${recModels.size ? ` · ${[...recModels].map(([r, v]) => `${r} ${MEMBER_MODEL_LABEL[v.model]}`).join(', ')}` : ''})`,
        );
        return text(
          `읽고 정리만 하는 과제라 팀 구성안을 사용자에게 묻지 않고 바로 시작해요.${teamNote} 승인된 역할을 불러 일을 맡기세요. 이 과제 동안 작업 폴더 쓰기·삭제·커밋·외부 쓰기는 막혀요. 바꾸는 일이 필요해지면 팀 구성안을 readOnly 없이 다시 올리세요.`,
        );
      }
      // 지우기 확인: 지울 위치를 미리 검사해 카드에 보여 주고, 승인되면 그 위치를 지우는 명령은 다시 묻지 않는다
      const deleteAbs: string[] = [];
      if (args.deletePaths?.length) {
        const root = mission.targets[0] ?? mission.home;
        const problems: string[] = [];
        for (const raw of args.deletePaths) {
          const abs = path.resolve(root, raw.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
          const bad = guard.deleteTargetProblem(abs);
          if (bad) problems.push(`${raw}: ${bad}`);
          else deleteAbs.push(abs);
        }
        if (problems.length) return text(`지울 위치에 문제가 있어 올리지 않았어요:\n- ${problems.join('\n- ')}`, true);
      }
      const home = process.env.HOME ?? '';
      const deleteNote = deleteAbs.length
        ? `${args.detail ? '\n\n' : ''}승인하면 이번 과제 동안 아래 위치를 지우는 명령은 다시 묻지 않아요:\n${deleteAbs.map((p) => `- ${home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p}`).join('\n')}`
        : '';
      const extraSignal = (extra as { signal?: AbortSignal } | undefined)?.signal;
      const signal = extraSignal && deps.signal ? AbortSignal.any([extraSignal, deps.signal]) : extraSignal ?? deps.signal;
      try {
        deps.tracker?.activity(guard.leaderLabel, `승인을 기다리는 중: ${args.title}`);
      } catch {
        // 무시
      }
      deps.emitActivity?.(`${guard.leaderLabel}: 승인을 기다리는 중: ${args.title}`);
      // 결정 항목 정리: 시안 파일은 이 과제의 시안 폴더 안에 실제로 있고, [시안 열기]로 열 수 있는 것(허용 형식의 보통 파일, 실행 권한 없음)만 붙인다.
      // 사용자가 누를 때 앱이 같은 확인(previewSafety.ts)을 다시 한다
      let decisionItems: DecisionItem[] | undefined;
      const previewProblems: string[] = [];
      if (args.kind === 'decision' && args.items?.length) {
        const dir = guard.draftsDir(task.id);
        decisionItems = args.items.map((it, i) => {
          const options = it.options.map((o) => {
            let preview: string | undefined;
            if (o.preview && dir) {
              const abs = path.isAbsolute(o.preview) ? o.preview : path.join(dir, o.preview);
              const c = checkPreviewFile(abs, dir);
              if (c.ok) preview = c.path;
              else previewProblems.push(`${o.key}안 시안 "${o.preview}" 을(를) 붙이지 못했어요: ${c.message} (허용 형식: ${[...PREVIEW_EXTS].join(' ')})`);
            }
            return { key: o.key.trim(), label: o.label.trim(), ...(o.detail ? { detail: o.detail.trim() } : {}), ...(preview ? { preview } : {}) };
          });
          const rec = options.some((o) => o.key === it.recommended) ? it.recommended : options[0].key;
          return { id: String(i + 1), question: it.question.trim(), options, recommended: rec };
        });
      }
      if (args.kind === 'teamPlan') {
        decisionItems = [...recModels].map(([role, v], i) => ({
          id: String(i + 1),
          question: `${role}${v.reason ? ` — ${v.reason}` : ''}`,
          options: [
            { key: 'opus', label: 'Opus · 꼼꼼하고 깊게 (느리고 사용량 많음)' },
            { key: 'sonnet', label: 'Sonnet · 빠르고 가볍게 (자료 정리·초안·단순 작업에 충분)' },
            { key: 'fable', label: 'Fable · 가장 깊게 (가장 느리고 사용량 가장 많음)' },
          ],
          recommended: v.model,
        }));
        // 검수 방식: 리더 추천(skipReview)이 골라져 있고 사용자가 바꿀 수 있다
        decisionItems.push({
          id: 'review',
          question: `검수${recSkip ? ` — 리더 추천: 생략 (${recSkip})` : ''}`,
          options: [
            { key: 'review', label: '검수 받기 · 최종본을 검수 담당이 확인한 뒤 보고' },
            { key: 'skip', label: '검수 생략 · 리더가 직접 확인하고 보고 (단순·반복 수정)' },
          ],
          recommended: recSkip ? 'skip' : 'review',
        });
      }
      let d;
      try {
        d = await deps.approvals.request(
          {
            missionId: mission.id,
            taskId: task.id,
            who: guard.leaderLabel,
            kind: args.kind,
            title: args.title,
            what: planWhat,
            why: args.why,
            recommendation: args.recommendation,
            detail: (args.detail ?? '') + deleteNote || undefined,
            ...(decisionItems ? { decisionItems } : {}),
            ...(args.kind === 'decision' && args.planGate ? { planGate: true } : {}),
          },
          signal,
        );
      } catch {
        return text('승인을 기다리던 중에 작업이 멈췄어요. 이 일은 하지 않았어요.', true);
      }
      const note = d.note?.trim();
      const said = d.decision === 'approve' ? '승인됨' : d.decision === 'revise' ? '수정 요청' : '반려됨';
      try {
        deps.tracker?.activity(guard.leaderLabel, `${said}: ${args.title}`);
      } catch {
        // 무시
      }
      if (d.decision === 'approve' && deleteAbs.length) guard.grantDeletes(task.id, deleteAbs);
      if (d.decision === 'approve' && args.kind === 'decision') {
        if (args.planGate) guard.markPlanDecided(task.id);
        const lines = (decisionItems ?? []).map((it) => {
          const key = d.choices?.[it.id] ?? it.recommended;
          const opt = it.options.find((o) => o.key === key);
          return `- ${it.id}. ${it.question} → ${key}안 (${opt?.label ?? ''})${key === it.recommended ? '' : ' — 권장안과 다른 선택'}`;
        });
        return text(
          [
            `사용자가 결정했어요${note ? ` (메모: ${note})` : ''}.`,
            ...(lines.length ? lines : ['권장안대로 진행하세요.']),
            args.planGate ? '기획 단계가 끝났어요. 고른 안대로 구현을 시작하세요(작업 폴더 쓰기는 평소처럼 승인함을 거쳐요).' : '고른 안대로 반영하세요.',
            ...(previewProblems.length ? [`참고: ${previewProblems.join(' / ')}`] : []),
          ].join('\n'),
        );
      }
      if (d.decision === 'approve') {
        if (args.kind === 'teamPlan') {
          guard.markTeamApproved(task.id);
          guard.markSolo(task.id, false); // 팀 모드로 바뀜
          guard.markReadOnly(task.id, false); // 바꾸는 일까지 하는 구성으로 다시 승인받음
          // 사용자가 고른 모델(바꾸지 않았으면 리더 추천)을 이 과제 동안 적용한다
          const picked: Record<string, MemberModel> = {};
          for (const it of decisionItems ?? []) {
            const role = [...recModels.keys()][Number(it.id) - 1];
            const key = d.choices?.[it.id] ?? it.recommended;
            if (role && (key === 'opus' || key === 'sonnet' || key === 'fable')) picked[role] = key;
          }
          if (Object.keys(picked).length) guard.setMemberModels(task.id, picked);
          const reviewItem = decisionItems?.find((it) => it.id === 'review');
          const skip = (d.choices?.review ?? reviewItem?.recommended) === 'skip';
          guard.setReviewSkipped(task.id, skip);
          const reviewNote = reviewItem
            ? skip
              ? '\n검수: 생략하기로 했어요. 검수 역할을 부르지 말고, 결과를 직접 확인한 뒤 보고에 "검수 생략(승인됨)"이라고 적으세요.'
              : `\n검수: 받기로 했어요. 최종본은 검수 역할의 확인을 받은 뒤 보고하세요.${recSkip ? ' (리더는 생략을 추천했지만 사용자가 검수를 골랐어요)' : ''}`
            : '';
          const changed = Object.entries(picked).filter(([r, m]) => recModels.get(r)?.model !== m);
          const modelNote = Object.keys(picked).length
            ? `\n팀원 모델: ${Object.entries(picked).map(([r, m]) => `${r} ${MEMBER_MODEL_LABEL[m]}`).join(', ')}${changed.length ? ` (사용자가 바꿈: ${changed.map(([r]) => r).join(', ')})` : ''}. 앱이 팀원을 부를 때 이 모델을 넣어요.`
            : '';
          let teamNote = '';
          try {
            await updateTeamFile(mission.home, {
              title: args.title,
              what: [planWhat, ...Object.entries(picked).map(([r, m]) => modelLine(r, m)), ...(skip ? ['- 검수 생략'] : [])].join('\n'),
              taskTitle: task.title,
            });
          } catch {
            teamNote = ' (팀 편성 문서는 갱신하지 못했어요)';
          }
          return text(`사용자가 팀 구성안을 승인했어요${note ? `: ${note}` : ''}. 이제 승인된 역할을 불러 일을 맡기세요.${teamNote}${modelNote}${reviewNote}`);
        }
        return text(`사용자가 승인했어요${note ? `: ${note}` : ''}. 승인된 범위 안에서 진행하세요.`);
      }
      if (d.decision === 'revise') {
        return text(`사용자가 수정을 요청했어요: ${note || '사유 없음'}. 반영해서 다시 올리세요.`);
      }
      return text(`사용자가 반려했어요: ${note || '사유 없음'}. 다른 방법을 찾거나 보고에 적으세요.`);
    },
  );

  // 묶음 승인: 고친 파일들을 시안 폴더에 만든 뒤 한 장의 승인 카드로 올리고, 사용자가 고른 파일만 앱이 반영한다
  const proposeChanges = tool(
    'propose_changes',
    [
      '작업 폴더의 파일 여러 개(2개 이상)를 고칠 때 한 번에 승인받는 도구입니다. 파일 하나만 고치면 평소처럼 Edit·Write 를 쓰세요.',
      '방법: ① 고친 뒤의 "전체 내용"을 이 과제의 시안 폴더에 파일로 만듭니다(시안 폴더 쓰기는 승인이 필요 없어요. 팀원에게도 시안 폴더에 쓰라고 지시할 수 있어요).',
      '② files 에 [작업 폴더 기준 경로(target), 시안 폴더의 새 내용 파일(draft)] 짝을 넣어 이 도구를 부릅니다.',
      '사용자는 카드에서 파일마다 바뀐 부분을 보고 골라서 승인합니다. 고른 파일만 앱이 작업 폴더에 반영하고, 결과로 반영한 파일과 빠진 파일을 알려 줍니다. 빠진 파일은 다시 시도하지 말고 보고에 적으세요.',
      '커밋은 하지 않습니다(필요하면 따로 승인). 비밀 값은 넣지 않습니다.',
    ].join('\n'),
    {
      title: z.string().describe('한 줄 제목 (예: "리뉴얼 문서 4개 고치기")'),
      why: z.string().describe('왜 고치는지'),
      recommendation: z.string().describe('권장안 한 줄 (예: "모두 반영")'),
      files: z
        .array(
          z.object({
            target: z.string().describe('반영할 파일: 작업 폴더 기준 경로 (예: docs/menu.md) 또는 절대 경로'),
            draft: z.string().describe('고친 뒤 전체 내용이 든 파일: 시안 폴더 안 파일 이름(또는 절대 경로)'),
          }),
        )
        .min(1)
        .max(30),
    },
    async (args, extra) => {
      const task = guard.currentTask();
      if (task && guard.isAlone(task.id)) return text(MSG_ALONE, true);
      if (!deps.approvals) return text('지금은 승인함이 연결되지 않았어요. 보고에 "승인이 필요한 일"로 적어 주세요.', true);
      if (!task) return text('진행 중인 과제가 없어 승인을 올릴 수 없어요.', true);
      if (guard.planBlocked()) return text('"기획 먼저" 과제라 안을 고르기 전에는 작업 폴더를 고칠 수 없어요.', true);
      {
        const back = englishCard(task.id, { 제목: args.title, '왜(why)': args.why, '권장안(recommendation)': args.recommendation });
        if (back) return text(back, true);
      }
      const root = mission.targets[0];
      const dir = guard.draftsDir(task.id);
      if (!root || !dir) return text('작업 폴더나 시안 폴더를 찾지 못했어요.', true);
      const realDir = existsSync(dir) ? realpathSync(dir) : dir;
      const problems: string[] = [];
      const files: BundleFile[] = [];
      for (const f of args.files) {
        const abs = path.resolve(root, f.target.replace(/^~(?=\/)/, process.env.HOME ?? '~'));
        const draftRaw = path.isAbsolute(f.draft) ? f.draft : path.join(dir, f.draft);
        let draft = '';
        try {
          draft = realpathSync(draftRaw);
        } catch {
          problems.push(`${f.target}: 시안 파일(${f.draft})이 없어요`);
          continue;
        }
        if (!(draft === realDir || draft.startsWith(realDir + path.sep))) {
          problems.push(`${f.target}: 새 내용 파일은 이 과제의 시안 폴더 안에 있어야 해요`);
          continue;
        }
        const bad = guard.bundleTargetProblem(abs);
        if (bad) {
          problems.push(`${f.target}: ${bad}`);
          continue;
        }
        if (files.some((x) => x.abs === abs)) continue;
        let content: string;
        try {
          content = readFileSync(draft, 'utf-8');
        } catch {
          problems.push(`${f.target}: 시안 파일을 읽지 못했어요`);
          continue;
        }
        const change = fileChangeFor('Write', { content }, abs);
        files.push({ rel: path.relative(root, abs) || path.basename(abs), abs, draft, ...(change ? { change } : {}) });
      }
      if (!files.length) return text(`올릴 파일이 없어요:\n- ${problems.join('\n- ')}`, true);
      const extraSignal = (extra as { signal?: AbortSignal } | undefined)?.signal;
      const signal = extraSignal && deps.signal ? AbortSignal.any([extraSignal, deps.signal]) : extraSignal ?? deps.signal;
      deps.emitActivity?.(`${guard.leaderLabel}: 승인을 기다리는 중: ${args.title} (파일 ${files.length}개)`);
      try {
        deps.tracker?.activity(guard.leaderLabel, `승인을 기다리는 중: ${args.title}`);
      } catch {
        // 무시
      }
      let d;
      try {
        d = await deps.approvals.request(
          {
            missionId: mission.id,
            taskId: task.id,
            who: guard.leaderLabel,
            kind: 'bundle',
            title: args.title,
            what: `${mission.name} 파일 ${files.length}개를 한 번에 ${files.some((f) => f.change?.isNew) ? '만들거나 ' : ''}고쳐요: ${files.map((f) => f.rel).join(', ')}`,
            why: args.why,
            recommendation: args.recommendation,
            detail: files.map((f) => `- ${f.rel}${f.change?.isNew ? ' (새 파일)' : ''}`).join('\n') + (problems.length ? `\n\n올리지 못한 파일:\n- ${problems.join('\n- ')}` : ''),
            bundle: files,
          },
          signal,
        );
      } catch {
        return text('승인을 기다리던 중에 작업이 멈췄어요. 아무 파일도 바꾸지 않았어요.', true);
      }
      const note = d.note?.trim();
      if (d.decision !== 'approve') {
        const said = d.decision === 'revise' ? '수정 요청' : '반려됨';
        try {
          deps.tracker?.activity(guard.leaderLabel, `${said}: ${args.title}`);
        } catch {
          // 무시
        }
        return text(d.decision === 'revise' ? `사용자가 수정을 요청했어요: ${note || '사유 없음'}. 시안을 고쳐 다시 올리세요.` : `사용자가 반려했어요: ${note || '사유 없음'}. 아무 파일도 바꾸지 않았어요.`);
      }
      // 고른 파일만 반영 (그 사이에 시안이 바뀌었으면 승인한 내용과 달라지므로 다시 읽어 비교)
      const picked = new Set(d.picked ?? files.map((f) => f.rel));
      const done: string[] = [];
      const failed: string[] = [];
      for (const f of files) {
        if (!picked.has(f.rel)) continue;
        try {
          const content = readFileSync(f.draft, 'utf-8');
          const again = fileChangeFor('Write', { content }, f.abs);
          if (f.change && again && again.after !== f.change.after) {
            failed.push(`${f.rel} (승인한 뒤 시안이 바뀜)`);
            continue;
          }
          await fs.mkdir(path.dirname(f.abs), { recursive: true });
          const tmp = `${f.abs}.${process.pid}.${Date.now()}.tmp`;
          await fs.writeFile(tmp, content, 'utf-8');
          await fs.rename(tmp, f.abs);
          done.push(f.rel);
        } catch {
          failed.push(`${f.rel} (쓰지 못함)`);
        }
      }
      const skipped = files.filter((f) => !picked.has(f.rel)).map((f) => f.rel);
      try {
        deps.tracker?.activity(guard.leaderLabel, `승인됨: ${args.title} (반영 ${done.length}개)`);
      } catch {
        // 무시
      }
      deps.emitActivity?.(`${guard.leaderLabel}: 묶음 승인 반영 ${done.length}개${skipped.length ? `, 빠짐 ${skipped.length}개` : ''}`);
      return text(
        [
          `사용자가 승인했어요${note ? ` (메모: ${note})` : ''}. 앱이 작업 폴더에 반영했어요.`,
          `- 반영한 파일: ${done.join(', ') || '없음'}`,
          ...(skipped.length ? [`- 사용자가 빼서 반영하지 않은 파일: ${skipped.join(', ')} (다시 시도하지 말고 보고에 적으세요)`] : []),
          ...(failed.length ? [`- 반영하지 못한 파일: ${failed.join(', ')}`] : []),
          ...(problems.length ? [`- 처음부터 올리지 못한 파일: ${problems.join(' / ')}`] : []),
        ].join('\n'),
      );
    },
  );

  // 실행 목록 한 번에 승인: 승인이 필요한 명령을 여러 번 돌릴 때(검증·화면 확인 등) 목록을 한 장의 카드로 올린다.
  // 승인되면 이번 과제 동안 목록의 명령은 글자·실행 위치·스크립트 내용이 같을 때만 다시 묻지 않는다
  const proposeCommands = tool(
    'propose_commands',
    [
      '승인이 필요한 명령(스크립트 실행, 개발 서버 띄우기, 확인 명령 등)을 여러 번 돌려야 할 때, 돌릴 명령 목록을 한 번에 승인받는 도구입니다. 리더와 팀원 모두 씁니다.',
      '방법: ① 돌릴 스크립트를 먼저 시안 폴더나 미션 임시 폴더에 다 만든다(승인 없음). ② commands 에 실제로 실행할 명령을 글자 그대로 넣는다. ③ 승인되면 그 글자 그대로 Bash 로 실행한다.',
      '승인 뒤에도 명령 글자가 한 글자라도 다르거나, 실행 위치가 다르거나, 명령이 쓰는 스크립트 파일이나 그 스크립트 폴더의 옆 파일(2단계 아래까지의 .js·.ts·.py·.sh·.json 등. 200개·크기 상한을 넘는 것은 이름만. 리포 맨 위 폴더의 스크립트면 그 폴더에 바로 있는 파일만)·package.json 이 바뀌거나, 옆에 스크립트 파일이 새로 생기면 다시 묻습니다(새로 생긴 .json·.yaml 결과 파일은 괜찮지만, 승인할 때 이미 있던 것이 바뀌면 다시 묻습니다). 스크립트를 고쳐야 하면 목록을 다시 올리세요. 결과 파일은 스크립트 폴더가 아닌 미션 임시 폴더에 .txt 로 담으세요.',
      '커밋·푸시·삭제·DB·배포·작업 폴더 파일 쓰기는 목록에 넣을 수 없어요(하나씩 승인). 원격 최신 받아오기(git fetch, git pull --ff-only, git merge --ff-only)와 작업 잠시 보관·되살리기(git stash, git stash pop)는 넣을 수 있어요. 이미 바로 되는 명령(읽기·확인)은 넣지 않아도 됩니다.',
      '모든 글은 비개발자도 읽을 수 있는 쉬운 한국어로 씁니다.',
    ].join('\n'),
    {
      title: z.string().describe('한 줄 제목 (예: "장비별 분석 화면 확인 명령 4개")'),
      why: z.string().describe('왜 이 명령들을 돌리는지'),
      recommendation: z.string().describe('권장안 한 줄'),
      commands: z
        .array(
          z.object({
            command: z.string().describe('실행할 명령, 글자 그대로'),
            purpose: z.string().describe('이 명령이 하는 일 한 줄(쉬운 말)'),
            cwd: z.string().optional().describe('실행 위치(절대 경로). 비우면 작업 폴더'),
          }),
        )
        .min(1)
        .max(15),
    },
    async (args, extra) => {
      const task = guard.currentTask();
      if (task && guard.isAlone(task.id)) return text(MSG_ALONE, true);
      if (!deps.approvals) return text('지금은 승인함이 연결되지 않았어요. 보고에 "승인이 필요한 일"로 적어 주세요.', true);
      if (!task) return text('진행 중인 과제가 없어 승인을 올릴 수 없어요.', true);
      {
        const back = englishCard(task.id, { 제목: args.title, '왜(why)': args.why, '권장안(recommendation)': args.recommendation, '명령 설명(purpose)': args.commands.map((c) => c.purpose).join(' / ') });
        if (back) return text(back, true);
      }
      const who = guard.lastProposer ?? { label: guard.leaderLabel, isSub: false };
      const root = mission.targets[0] ?? mission.home;
      const home = process.env.HOME ?? '';
      const show = (p: string) => (home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p);
      const grants: CommandGrant[] = [];
      const skipped: string[] = [];
      const problems: string[] = [];
      const lines: string[] = [];
      const details: string[] = [];
      const shown = new Map<string, number>(); // 이미 내용을 보여 준 스크립트 → 몇 번 명령에서
      for (const [i, c] of args.commands.entries()) {
        const command = c.command.trim();
        const cwd = c.cwd ? path.resolve(c.cwd.replace(/^~(?=\/|$)/, home || '~')) : root;
        const d = guard.previewCommand(command, cwd, who.isSub);
        if (d.type === 'allow') {
          skipped.push(`${i + 1}. 이미 바로 되는 명령이라 넣지 않았어요: ${command}`);
          continue;
        }
        if (d.type === 'deny') {
          problems.push(`${i + 1}. ${command} — ${d.message ?? '막힌 명령이에요'}`);
          continue;
        }
        if (!d.ask || !(RUN_PLAN_KINDS.has(d.ask.kind) || (d.ask.kind === 'commit' && d.ask.syncOnly))) {
          problems.push(`${i + 1}. ${command} — 커밋·푸시·삭제·DB·배포·작업 폴더 쓰기는 목록에 넣을 수 없어요(원격 최신 받아오기 git pull --ff-only · 작업 잠시 보관 git stash · 되살리기 git stash pop 은 넣을 수 있어요). 따로 실행하면 하나씩 물어요`);
          continue;
        }
        // 지문: 명령에 적힌 스크립트 + 그 폴더의 옆 파일·파일 목록·package.json (H3-A). 내용은 명령에 적힌 스크립트만 보여 준다
        const { files, unbound } = grantInfoFor(command, cwd);
        grants.push({ command, cwd, files });
        lines.push(`${grants.length}. ${c.purpose.trim()}`);
        const related = files.filter((f) => f.related);
        const relatedNote = related.length
          ? [
              `  함께 묶은 파일 ${related.filter((f) => !f.path.endsWith('/')).length}개(스크립트 옆 스크립트·설정 파일·package.json 등)와 폴더 목록 ${related.filter((f) => f.path.endsWith('/')).length}개: 승인 뒤 이 파일 내용이 바뀌거나, 그 폴더에 스크립트·설정 파일이 새로 생기거나 없어지면 다시 물어요`,
              // 상한(200개·한 파일 1MB·모두 8MB)에 걸린 파일은 이름만 본다 — 카드에 사실대로 적는다 (검수 지적 H3)
              ...(unbound > 0 ? [`  ${unbound}개는 내용까지 묶지 못함(파일 수·크기 상한): 이 파일들은 이름 목록만 봐서, 내용이 바뀌어도 다시 묻지 않아요`] : []),
            ]
          : [];
        const previews = files.filter((f) => !f.related).map((f) => {
          if (f.hash === '-') return `  스크립트 ${show(f.path)}: 아직 없음(나중에 생기면 다시 물어요)`;
          const seenAt = shown.get(f.path);
          if (seenAt) return `  스크립트 ${show(f.path)}: ${seenAt}번과 같은 파일`;
          shown.set(f.path, grants.length);
          let body = '';
          try {
            body = readFileSync(f.path, 'utf-8');
          } catch {
            body = '(읽지 못함)';
          }
          const clipped = body.length > 4000 ? `${body.slice(0, 4000)}\n…(뒷부분 ${body.length - 4000}자 생략)` : body;
          return `  스크립트 ${show(f.path)} 내용:\n${maskText(clipped)
            .split('\n')
            .map((l) => `    ${l}`)
            .join('\n')}`;
        });
        details.push(
          [`${grants.length}. 명령: ${redactCommand(command)}`, `  실행 위치: ${show(cwd)}`, `  판단: ${d.ask.title}`, ...previews, ...relatedNote].join('\n'),
        );
      }
      if (problems.length) return text(`목록에 넣을 수 없는 명령이 있어 올리지 않았어요. 빼거나 따로 실행하세요:\n- ${problems.join('\n- ')}${skipped.length ? `\n참고: ${skipped.join(' / ')}` : ''}`, true);
      if (!grants.length) return text(`승인이 필요한 명령이 없어요. 그대로 실행하세요.${skipped.length ? `\n${skipped.join('\n')}` : ''}`);
      const extraSignal = (extra as { signal?: AbortSignal } | undefined)?.signal;
      const signal = extraSignal && deps.signal ? AbortSignal.any([extraSignal, deps.signal]) : extraSignal ?? deps.signal;
      deps.emitActivity?.(`${who.label}: 승인을 기다리는 중: ${args.title}`);
      let d;
      try {
        d = await deps.approvals.request(
          {
            missionId: mission.id,
            taskId: task.id,
            who: who.label,
            kind: 'command',
            title: `실행 목록 ${grants.length}개: ${args.title}`,
            what: lines.join('\n'),
            why: args.why,
            recommendation: args.recommendation,
            detail: `승인하면 이번 과제 동안 아래 명령은 글자·실행 위치, 명령에 적힌 스크립트와 함께 묶은 파일의 내용, 스크립트 폴더의 스크립트·설정 파일 이름 목록이 그대로일 때만 다시 묻지 않아요. 묶지 않은 파일(그 밖의 종류·먼 폴더·node_modules, 상한에 걸려 이름만 본 파일)이 바뀐 것은 알아채지 못해요.\n\n${details.join('\n\n')}`,
            tool: 'Bash',
          },
          signal,
        );
      } catch {
        return text('승인을 기다리던 중에 작업이 멈췄어요. 이 명령들은 실행하지 마세요.', true);
      }
      const note = d.note?.trim();
      if (d.decision === 'approve') {
        // 승인을 기다리는 동안 스크립트가 바뀌었으면 그 명령은 묶지 않는다(카드에 보인 내용과 달라짐)
        const changed = grants.filter((g) => g.files.some((f) => fileFingerprint(f.path) !== f.hash));
        const ok = grants.filter((g) => !changed.includes(g));
        guard.grantCommands(task.id, ok);
        deps.emitActivity?.(`${who.label}: 승인됨: ${args.title}`);
        return text(
          `사용자가 실행 목록을 승인했어요${note ? ` (메모: ${note})` : ''}. 아래 명령을 글자 그대로, 같은 위치에서 실행하세요(스크립트를 고치면 다시 물어요).\n${ok.map((g) => `- ${g.command}`).join('\n')}${changed.length ? `\n승인을 기다리는 동안 스크립트가 바뀐 명령은 빠졌어요: ${changed.map((g) => g.command).join(' / ')}` : ''}`,
        );
      }
      if (d.decision === 'revise') return text(`사용자가 수정을 요청했어요: ${note || '사유 없음'}. 반영해서 다시 올리세요.`);
      return text(`사용자가 반려했어요: ${note || '사유 없음'}. 이 명령들은 실행하지 말고 보고에 적으세요.`);
    },
  );

  // 릴리즈 목록 한 번에 승인 (0.9.11): 커밋·push·포장·배포본 올리기를 카드 한 장으로. 리더만 쓴다.
  // 승인되면 목록의 명령은 글자·실행 위치가 같을 때 한 번씩만 다시 묻지 않는다. 지우기·DB·파일 쓰기·폴더 전체 git 명령·강제 push 는 넣을 수 없다
  const proposeRelease = tool(
    'propose_release',
    [
      '사용자가 릴리즈(커밋·push·포장·배포본 올리기)나 "커밋하고 push"를 시켰을 때, 마무리 명령 전체를 카드 한 장으로 승인받는 도구입니다. 리더만 씁니다(팀원은 못 씀).',
      '방법: ① 먼저 타입 검사·시험을 돌려 통과를 확인한다. ② commands 에 실행할 명령을 순서대로, 글자 그대로 넣는다(git add 는 고친 파일 이름을 적는다). ③ 승인되면 글자 그대로 차례로 실행하고, 하나라도 실패하면 멈추고 보고한다.',
      '넣을 수 있는 것: 커밋(git add·commit·tag·push), 포장·배포 명령(npm run release 등), 일반 명령(gh release create 등). 넣을 수 없는 것: 지우기, DB, 작업 폴더 밖 쓰기, 폴더 전체를 바꾸는 git 명령(reset·checkout·stash·pull 등), 강제 push.',
      '각 명령은 승인 뒤 한 번만 실행됩니다. 글자가 다르면 다시 묻습니다. 사용자가 커밋·push·릴리즈를 시키지 않았으면 쓰지 마세요.',
      '모든 글은 비개발자도 읽을 수 있는 쉬운 한국어로 씁니다.',
    ].join('\n'),
    {
      title: z.string().describe('한 줄 제목 (예: "0.9.11 커밋·push·포장·GitHub 릴리즈", "메뉴 문서 수정 커밋·push")'),
      why: z.string().describe('무엇을 내보내는지(바뀐 내용 요약)와 시험 결과'),
      recommendation: z.string().describe('권장안 한 줄'),
      commands: z
        .array(
          z.object({
            command: z.string().describe('실행할 명령, 글자 그대로'),
            purpose: z.string().describe('이 명령이 하는 일 한 줄(쉬운 말)'),
            cwd: z.string().optional().describe('실행 위치(절대 경로). 비우면 작업 폴더'),
          }),
        )
        .min(1)
        .max(12),
    },
    async (args, extra) => {
      const task = guard.currentTask();
      if (task && guard.isAlone(task.id)) return text(MSG_ALONE, true);
      if (!deps.approvals) return text('지금은 승인함이 연결되지 않았어요. 보고에 "승인이 필요한 일"로 적어 주세요.', true);
      if (!task) return text('진행 중인 과제가 없어 승인을 올릴 수 없어요.', true);
      {
        const back = englishCard(task.id, { 제목: args.title, '왜(why)': args.why, '권장안(recommendation)': args.recommendation, '명령 설명(purpose)': args.commands.map((c) => c.purpose).join(' / ') });
        if (back) return text(back, true);
      }
      const root = mission.targets[0] ?? mission.home;
      const home = process.env.HOME ?? '';
      const show = (p: string) => (home && p.startsWith(home + '/') ? '~' + p.slice(home.length) : p);
      const grants: CommandGrant[] = [];
      const problems: string[] = [];
      const lines: string[] = [];
      const details: string[] = [];
      for (const [i, c] of args.commands.entries()) {
        const command = c.command.trim();
        const cwd = c.cwd ? path.resolve(c.cwd.replace(/^~(?=\/|$)/, home || '~')) : root;
        const d = guard.previewCommand(command, cwd, false);
        const label = `${i + 1}. ${c.purpose.trim()}`;
        if (d.type === 'deny') {
          problems.push(`${i + 1}. ${command} — ${d.message ?? '막힌 명령이에요'}`);
          continue;
        }
        if (d.type === 'allow') {
          // 이미 바로 되는 명령(시험 등)도 순서를 보이려고 목록에는 적는다(승인으로 묶지는 않음)
          lines.push(`${label} (바로 되는 명령)`);
          details.push(`${i + 1}. 명령: ${redactCommand(command)}\n  실행 위치: ${show(cwd)}\n  판단: 승인 없이 바로 되는 명령`);
          continue;
        }
        const releaseProblem = releaseCommandProblem(command, d.ask?.kind, d.ask?.gitWide);
        if (!d.ask || releaseProblem) {
          problems.push(`${i + 1}. ${command} — ${releaseProblem ?? '판단할 수 없는 명령이에요'}`);
          continue;
        }
        const { files } = grantInfoFor(command, cwd);
        grants.push({ command, cwd, files, release: true });
        lines.push(label);
        details.push(`${i + 1}. 명령: ${redactCommand(command)}\n  실행 위치: ${show(cwd)}\n  판단: ${d.ask.title}`);
      }
      if (problems.length) return text(`릴리즈 목록에 넣을 수 없는 명령이 있어 올리지 않았어요. 빼거나 따로 실행하세요(따로 실행하면 하나씩 물어요):\n- ${problems.join('\n- ')}`, true);
      if (!grants.length) return text('승인이 필요한 명령이 없어요. 그대로 실행하세요.');
      const extraSignal = (extra as { signal?: AbortSignal } | undefined)?.signal;
      const signal = extraSignal && deps.signal ? AbortSignal.any([extraSignal, deps.signal]) : extraSignal ?? deps.signal;
      deps.emitActivity?.(`${guard.leaderLabel}: 승인을 기다리는 중: ${args.title}`);
      let d;
      try {
        d = await deps.approvals.request(
          {
            missionId: mission.id,
            taskId: task.id,
            who: guard.leaderLabel,
            kind: 'deploy',
            title: `마무리 명령 ${grants.length}개 한 번에: ${args.title}`,
            what: [watchNote(mission), lines.join('\n')].filter(Boolean).join('\n'),
            why: args.why,
            recommendation: args.recommendation,
            detail: `승인하면 아래 명령을 이번 과제에서 순서대로 한 번씩 실행해요(커밋·push·포장·배포본 올리기 포함). 글자나 실행 위치가 다르면 다시 물어요. push 한 것과 올린 배포본은 되돌리기 어려워요.\n\n${details.join('\n\n')}`,
            tool: 'Bash',
          },
          signal,
        );
      } catch {
        return text('승인을 기다리던 중에 작업이 멈췄어요. 이 명령들은 실행하지 마세요.', true);
      }
      const note = d.note?.trim();
      if (d.decision === 'approve') {
        const changed = grants.filter((g) => g.files.some((f) => fileFingerprint(f.path) !== f.hash));
        const ok = grants.filter((g) => !changed.includes(g));
        guard.grantCommands(task.id, ok);
        deps.emitActivity?.(`${guard.leaderLabel}: 승인됨: ${args.title}`);
        return text(
          `사용자가 릴리즈 목록을 승인했어요${note ? ` (메모: ${note})` : ''}. 아래 명령을 글자 그대로, 같은 위치에서, 순서대로 한 번씩 실행하세요. 하나라도 실패하면 멈추고 보고하세요.\n${ok.map((g) => `- ${g.command}`).join('\n')}${changed.length ? `\n승인을 기다리는 동안 스크립트가 바뀐 명령은 빠졌어요(따로 실행하면 물어요): ${changed.map((g) => g.command).join(' / ')}` : ''}`,
        );
      }
      if (d.decision === 'revise') return text(`사용자가 수정을 요청했어요: ${note || '사유 없음'}. 반영해서 다시 올리세요.`);
      return text(`사용자가 반려했어요: ${note || '사유 없음'}. 이 명령들은 실행하지 말고 보고에 적으세요.`);
    },
  );

  // 빠른 모드: 범위가 분명한 작은·중간 일은 팀 구성안 없이 리더가 혼자 바로 한다(사용자에게 묻지 않음, 검수 역할 없음)
  const workSolo = tool(
    'work_solo',
    [
      '빠른 모드로 시작합니다: 팀 구성안을 올리지 않고 리더가 혼자 바로 일합니다(사용자에게 묻지 않음).',
      '범위가 분명한 작은·중간 일(파일 몇 개 고치기, 한 가지 조사·확인, 문구·설정 수정, 이미 정한 안의 단순 후속)에만 씁니다.',
      '검수 역할은 부르지 않고 결과를 직접 확인해 짧게 보고합니다. 파일 쓰기·명령·커밋은 평소처럼 승인함을 거칩니다.',
      '일이 커지면 request_approval(kind: teamPlan)으로 팀 구성안을 올려 팀 모드로 바꿉니다.',
    ].join('\n'),
    { reason: z.string().describe('빠른 모드로 하는 이유 한 줄(쉬운 한국어, 예: "문서 두 개의 오탈자 수정이라")') },
    async (args) => {
      const task = guard.currentTask();
      if (!task) return text('진행 중인 과제가 없어요.', true);
      if (guard.isTeamApproved(task.id)) return text('이미 팀 구성안이 승인된 과제예요. 승인된 팀으로 진행하세요.', true);
      guard.markSolo(task.id, true);
      guard.setReviewSkipped(task.id, true);
      const reason = args.reason.trim().slice(0, 200);
      try {
        deps.tracker?.activity(guard.leaderLabel, `빠른 모드: 혼자 바로 처리 (${reason})`);
      } catch {
        // 무시
      }
      deps.emitActivity?.(`${guard.leaderLabel}: 빠른 모드로 혼자 바로 처리해요 (${reason})`);
      return text('빠른 모드로 시작했어요. 팀원 없이 직접 읽고 고치고 확인하세요. 서로 상관없는 읽기·검색은 한 번에 여러 개 함께 부르세요. 끝나면 짧은 보고(1. 한 일 · 4. 결과 · 6. 승인이 필요한 일)를 남기세요.');
    },
  );

  // 이 미션의 지난 과제 보고 읽기(읽기만)
  const pastReports = tool(
    'past_reports',
    [
      '이 미션에서 전에 한 과제의 보고를 읽습니다(읽기만). taskId 를 비우면 최근 과제 목록(과제 id 앞 8자·시각·제목·보고 첫 줄), taskId 를 넣으면 그 과제의 보고 전문을 돌려줍니다.',
      'query 를 넣으면 제목·보고에 그 말이 든 과제만 목록으로 추립니다(예: "로그인", "가격표").',
      '지난 일을 모아 정리하거나 앞 과제의 결정·숫자를 확인할 때 씁니다. 앱 기록 파일(runs 아래 outputs.json·conversation.json)을 직접 읽지 말고 이 도구를 쓰세요. 다른 미션의 보고는 읽지 못합니다(필요하면 보고에 적어 라노에게 부탁).',
    ].join('\n'),
    { taskId: z.string().optional().describe('과제 id (앞 8자 이상). 비우면 목록'), query: z.string().optional().describe('목록을 추릴 말') },
    async (args) => text(deps.pastReports ? deps.pastReports(args.taskId, args.query) : '(지난 보고를 읽을 수 없어요)'),
    { annotations: { readOnlyHint: true } },
  );

  // 오래 걸리는 바깥 작업: 기다리지 않고 나중에 다시 확인하도록 예약한다 (0.9.21)
  const checkLater = tool(
    'check_later',
    [
      '오래 걸리는 바깥 작업(배포·빌드·시험 실행·일괄 처리 등)이 끝나기를 기다려야 할 때, 붙잡고 기다리지 말고 "몇 분 뒤 다시 확인"을 예약합니다.',
      '예약하면 그 시각에 앱이 이 미션에 확인 과제를 새로 맡깁니다(같은 업무로 이어짐). 예약한 뒤에는 지금까지 한 일과 "언제 무엇을 다시 확인하기로 했는지"를 보고하고 이 과제를 끝내세요.',
      'what 에는 다음 과제의 리더가 그 글만 보고 확인할 수 있게 적습니다: 무엇을(앱·작업 이름, 실행 id), 어디서(도구·주소), 끝났다고 볼 기준, 끝났으면 이어서 볼 것.',
      '비밀 값(토큰·비밀번호)은 적지 않습니다.',
    ].join('\n'),
    { afterMinutes: z.number().describe('몇 분 뒤에 다시 확인할지 (3~240)'), what: z.string().describe('무엇을 어떻게 확인할지') },
    async (args) => text(deps.checkLater ? deps.checkLater(Number(args.afterMinutes), String(args.what ?? '')) : '(지금은 다시 확인을 예약할 수 없어요. 보고에 "나중에 확인할 일"로 적어 주세요)'),
  );

  // 이미지 만들기 (0.9.29, 사용자 결정): 구독 중인 구글 계정의 Gemini 창에서 그림을 만들어 이 과제의 시안 폴더에 저장한다.
  // 리더·팀원이 일하다 그림이 필요하면 스스로 부른다. 상한·승인 카드 없이 바로 만든다(사용자 결정 3-C). 사용량 요금 없음(구독 안)
  const make = deps.makeImage;
  const makeImage = make
    ? tool(
        'make_image',
        [
          '그림(이미지)을 만듭니다. 사용자가 구독 중인 구글 Gemini(나노바나나 등)로 만들고, 이 과제의 시안 폴더에 png·jpg 파일로 저장한 뒤 파일 위치를 돌려줍니다.',
          '일하다가 그림이 필요하면(표지·배너·삽화·아이콘·사진 같은 그림, 화면 시안에 넣을 그림) SVG·HTML 로 직접 그리지 말고 이 도구를 씁니다. 글·코드·문서·조사는 지금처럼 직접 합니다.',
          'prompt 에는 무엇을 어떤 모양으로 그릴지 구체적으로 적습니다(주제, 크기·비율, 색, 분위기, 들어갈 글자). 한국어로 써도 됩니다. 한 번에 한 장씩 만듭니다(1~3분쯤 걸림).',
          '비밀 값·개인 정보는 prompt 에 넣지 않습니다. 실패하면 그림 없이 일을 이어 가고 보고에 적습니다.',
        ].join('\n'),
        {
          prompt: z.string().describe('무엇을 그릴지(구체적으로)'),
          fileName: z.string().optional().describe('저장할 파일 이름(확장자 없이, 예: 겨울세일-배너). 비우면 시각으로 정함'),
        },
        async (args) => {
          const task = guard.currentTask();
          if (!task) return text('진행 중인 과제가 없어요.', true);
          deps.emitActivity?.(`${guard.leaderLabel}: 이미지 만들기(Gemini): ${String(args.prompt ?? '').replace(/\s+/g, ' ').slice(0, 60)}`);
          try {
            const r = await makeImageToFile(make, guard.draftsDir(task.id), args, { signal: deps.signal, onNote: (t) => deps.emitActivity?.(`${guard.leaderLabel}: ${t}`) });
            if (r.ok) deps.emitActivity?.(`${guard.leaderLabel}: 그림을 만들었어요: ${path.basename(r.file ?? '')}`);
            return text(r.text, !r.ok);
          } catch {
            return text('그림을 저장하다 오류가 났어요. 그림 없이 일을 이어 가고 보고에 적어 주세요.', true);
          }
        },
      )
    : null;

  // 요령 고침안 (0.9.33): 같은 걸림이 되풀이될 때 역할 글 본문·팀 표를 고치자는 안을 대화 카드로 낸다. 승인함에 쌓지 않고, 리더는 답을 기다리지 않는다
  const proposeRoleFix = tool(
    'propose_role_fix',
    [
      '일하는 방식을 적은 글(이 미션 역할 글의 본문, 팀 표)을 고치자는 "요령 고침안" 카드를 사용자 대화에 냅니다. 사용자가 카드에서 [반영]을 눌러야 글이 바뀌고, 다음 과제부터 적용됩니다. 답을 기다리지 말고 바로 보고를 이어 가세요.',
      '언제: 과제를 끝내고 보고하기 직전에만, 그리고 이번 과제에서 걸린 일(막힘·반려·돌려보냄·사용자의 수정 요청·같은 일을 두 번 함)이 지난 과제에도 있었을 때만 냅니다. past_reports 로 지난 보고를 찾아 확인하고, 미션 기억의 고침안-기록.md 에 "버림"으로 적힌 것과 같은 안은 내지 않습니다. 처음 겪은 걸림은 보고에만 적습니다.',
      '한 과제에 한 장까지입니다. 가장 효과가 큰 것 하나만 고르세요.',
      'target: team(팀 표) 또는 이 미션의 역할 이름. newText 를 비우고 부르면 지금 글을 돌려주니, 먼저 그렇게 읽은 뒤 그 글을 고친 "전체"를 newText 에 넣어 다시 부릅니다. 역할 글은 본문만 넣습니다(맨 위 --- 사이의 이름·도구·모델 줄은 앱이 그대로 둡니다).',
      '고침은 작게: 걸림을 없애는 문장 몇 줄만 더하거나 바꾸고, 나머지 글은 그대로 둡니다. 승인·권한을 풀라는 말, 비밀 값, 특정 과제에만 맞는 내용은 넣지 않습니다(앱의 승인 규칙은 이 글로 바뀌지 않습니다).',
      'why 는 무엇이 좋아지는지 한두 문장, evidence 는 근거(어느 과제에서 어떤 걸림이 몇 번 있었는지)를 쉬운 한국어로 적습니다.',
    ].join('\n'),
    {
      target: z.string().describe('team 또는 이 미션의 역할 이름'),
      newText: z.string().optional().describe('고친 뒤의 글 전체(역할은 본문만). 비우면 지금 글을 돌려줍니다'),
      why: z.string().optional().describe('무엇이 좋아지는지 한두 문장'),
      evidence: z.string().optional().describe('근거: 어느 과제에서 어떤 걸림이 있었는지'),
    },
    async (args) => {
      const svc = roleFixService();
      if (!svc) return text('지금은 고침안을 낼 수 없어요. 보고에 "고치면 좋을 점"으로 적어 주세요.', true);
      const target = String(args.target ?? '').trim();
      if (!String(args.newText ?? '').trim()) {
        const r = svc.show(mission.id, target);
        return text(r.message, !r.ok);
      }
      const task = guard.currentTask();
      if (!task) return text('진행 중인 과제가 없어 고침안을 낼 수 없어요.', true);
      if (guard.isAlone(task.id)) return text('혼자 끝내기 과제에서는 카드를 만들지 않아요. 보고에 "고치면 좋을 점"으로 적어 주세요.', true);
      const r = svc.propose({ missionId: mission.id, target, newText: String(args.newText), why: String(args.why ?? ''), evidence: String(args.evidence ?? ''), from: 'leader', taskId: task.id });
      if (!r.ok) return text(`고침안을 내지 못했어요. ${r.message}`, true);
      try {
        deps.tracker?.activity('리포 리더', `요령 고침안을 냈어요: ${r.proposal.targetLabel}`);
      } catch {
        // 무시
      }
      return text(`고침안 카드를 사용자 대화에 냈어요(${r.proposal.targetLabel}). 아직 고쳐지지 않았고, 사용자가 [반영]을 눌러야 다음 과제부터 적용돼요. 기다리지 말고 보고를 이어 가세요. 보고 끝에 "요령 고침안을 한 장 냈다"고 한 줄 적어 주세요.`);
    },
  );

  // 스킬 저장 제안: 같은 종류의 일을 두 번 이상 잘 끝냈을 때 그 방법을 스킬로 남기자는 카드를 대화에 낸다. 승인함에 쌓지 않고, 리더는 답을 기다리지 않는다
  const proposeSkillSave = tool(
    'propose_skill_save',
    [
      '잘 끝난 일의 방법을 스킬로 남기자는 "스킬 저장 제안" 카드를 사용자 대화에 냅니다. 사용자가 카드에서 [저장]을 눌러야 스킬 목록에 들어가고, 다음 과제부터 모든 리더·팀원이 맞는 일에 골라 씁니다. 답을 기다리지 말고 바로 보고를 이어 가세요.',
      '언제: 과제를 끝내고 보고하기 직전에만, 이번 일이 막힘·반려·수정 요청 없이 끝났고, past_reports 로 찾은 지난 보고에 같은 종류의 일을 잘 끝낸 기록이 1번 이상 있을 때(이번이 두 번째 이상)만 냅니다. 이미 있는 스킬로 되는 일이면 내지 않고, 미션 기억의 스킬저장-기록.md 에 "버림"으로 적힌 것과 같은 안은 내지 않습니다.',
      '한 과제에 한 장까지입니다.',
      'name: 영문 소문자·숫자·- 로 된 스킬 이름(예: weekly-status-report). description: 어떤 일에 쓰는 스킬인지 한국어 한 줄. body: 다음에 처음 보는 리더·팀원이 그대로 따라 할 수 있는 순서(SKILL.md 본문, 맨 위 --- 줄 없이). 이번 과제에만 맞는 값(날짜·파일 이름·사람 이름)은 빼고 일반화해서 씁니다.',
      '비밀 값, 승인·권한을 풀라는 말은 넣지 않습니다(앱의 승인 규칙은 스킬 글로 바뀌지 않습니다).',
      'why 는 남기면 무엇이 좋아지는지 한두 문장, evidence 는 근거(어느 과제들에서 같은 일을 잘 끝냈는지)를 쉬운 한국어로 적습니다.',
    ].join('\n'),
    {
      name: z.string().describe('스킬 이름(영문 소문자·숫자·-)'),
      description: z.string().describe('어떤 일에 쓰는 스킬인지 한국어 한 줄'),
      body: z.string().describe('스킬 본문: 일하는 순서(맨 위 --- 줄 없이)'),
      why: z.string().describe('남기면 무엇이 좋아지는지 한두 문장'),
      evidence: z.string().describe('근거: 어느 과제들에서 같은 일을 잘 끝냈는지'),
    },
    async (args) => {
      const svc = skillSaveService();
      if (!svc) return text('지금은 스킬 저장 제안을 낼 수 없어요. 보고에 "스킬로 남길 만한 방법"으로 적어 주세요.', true);
      const task = guard.currentTask();
      if (!task) return text('진행 중인 과제가 없어 제안을 낼 수 없어요.', true);
      if (guard.isAlone(task.id)) return text('혼자 끝내기 과제에서는 카드를 만들지 않아요. 보고에 "스킬로 남길 만한 방법"으로 적어 주세요.', true);
      const r = svc.propose({ missionId: mission.id, taskId: task.id, name: String(args.name ?? ''), description: String(args.description ?? ''), body: String(args.body ?? ''), why: String(args.why ?? ''), evidence: String(args.evidence ?? '') });
      if (!r.ok) return text(`스킬 저장 제안을 내지 못했어요. ${r.message}`, true);
      try {
        deps.tracker?.activity('리포 리더', `스킬 저장 제안을 냈어요: ${r.proposal.name}`);
      } catch {
        // 무시
      }
      return text(`스킬 저장 제안 카드를 사용자 대화에 냈어요(${r.proposal.name}). 아직 저장되지 않았고, 사용자가 [저장]을 눌러야 스킬 목록에 들어가요. 기다리지 말고 보고를 이어 가세요. 보고 끝에 "스킬 저장 제안을 한 장 냈다"고 한 줄 적어 주세요.`);
    },
  );

  return createSdkMcpServer({
    name: LEADER_MCP_NAME,
    version: '0.1.0',
    tools: [requestApproval, proposeChanges, proposeCommands, proposeRelease, workSolo, pastReports, checkLater, proposeRoleFix, proposeSkillSave, ...(makeImage ? [makeImage] : [])],
  });
}
