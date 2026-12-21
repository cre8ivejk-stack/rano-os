// 라노가 쓰는 요령 고침안 도구 (0.9.33): role_text_show(지금 글 읽기), propose_role_fix(고침안 카드 만들기)
// 라노는 글을 직접 고치지 않아요. 카드만 만들고, 사용자가 카드에서 [반영]을 눌러야 고쳐져요.
import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { RoleFixService } from './roleFixService.js';

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) };
}

/** 조직 도구 서버의 도구 목록에 더할 요령 고침안 도구 두 개 */
export function roleFixTools(service: RoleFixService): SdkMcpToolDefinition<any>[] {
  const show = tool(
    'role_text_show',
    '미션의 일하는 방식을 적은 글을 읽습니다(읽기만): target 이 team 이면 팀 표, 역할 이름이면 그 역할 글의 본문. 요령 고침안을 만들기 전에 지금 글을 볼 때 씁니다.',
    { missionId: z.string().describe('미션 id'), target: z.string().describe('team 또는 그 미션의 역할 이름') },
    async (args) => {
      const r = service.show(String(args.missionId ?? ''), String(args.target ?? ''));
      return text(r.message, !r.ok);
    },
    { annotations: { readOnlyHint: true } },
  );

  const propose = tool(
    'propose_role_fix',
    [
      '사용자가 어떤 미션이 "일하는 방식"을 바로잡는 말을 하면(예: "메일을 두 번 읽는 것 같네", "이 일은 팀 없이 혼자 해", "보고를 더 짧게"), 그 미션의 역할 글 본문이나 팀 표를 고치자는 "요령 고침안" 카드를 대화에 보여 줍니다.',
      '이 도구는 카드만 만듭니다. 사용자가 카드에서 [반영]을 누르기 전에는 아무것도 바뀌지 않습니다. 반영하면 다음 과제부터 적용됩니다.',
      '먼저 role_text_show 로 지금 글을 읽고, 그 글을 고친 "전체"를 newText 에 넣습니다. 역할 글은 본문만 넣습니다(맨 위 --- 사이의 이름·도구·모델 줄은 앱이 그대로 둡니다).',
      '고침은 작게: 사용자가 말한 점을 지키게 하는 문장 몇 줄만 더하거나 바꾸고 나머지는 그대로 둡니다. 이번 한 번에만 해당하는 말(지금 과제에 덧붙일 지시)은 고침안이 아니라 과제에 전합니다.',
      '승인·권한을 풀라는 말, 비밀 값은 넣지 않습니다. 묻던 일을 묻지 않게 하는 것은 이 글로 되지 않습니다(앱의 승인 규칙이 정합니다). 그런 부탁이면 그렇게 알려 주세요.',
      'target 은 team(팀 표) 또는 그 미션의 역할 이름입니다. 회사 공용 역할은 고칠 수 없으니 그때는 team 에 덧붙이는 안으로 냅니다.',
      'why 에는 무엇이 좋아지는지, evidence 에는 사용자가 한 말을 그대로(또는 어느 과제의 일인지) 적습니다.',
      '부른 뒤에는 무엇을 어떻게 고치자는 카드인지 한두 문장으로 알리고, 마음에 들면 카드의 [반영]을 누르면 된다고 말해 주세요. 고쳤다고 말하지 마세요.',
    ].join('\n'),
    {
      missionId: z.string().describe('미션 id'),
      target: z.string().describe('team 또는 그 미션의 역할 이름'),
      newText: z.string().describe('고친 뒤의 글 전체(역할은 본문만)'),
      why: z.string().describe('무엇이 좋아지는지 한두 문장'),
      evidence: z.string().describe('근거: 사용자가 한 말, 어느 과제의 일인지'),
    },
    async (args) => {
      try {
        const r = service.propose({ missionId: String(args.missionId ?? ''), target: String(args.target ?? '').trim(), newText: String(args.newText ?? ''), why: String(args.why ?? ''), evidence: String(args.evidence ?? ''), from: 'rano' });
        if (!r.ok) return text(`고침안을 만들지 못했어요. ${r.message}`, true);
        return text(
          [
            '요령 고침안 카드를 대화에 보여 줬어요. 아직 고치지 않았고, 사용자가 카드에서 [반영]을 눌러야 글이 바뀌어요(다음 과제부터 적용).',
            `- 미션: ${r.proposal.missionName}`,
            `- 고칠 글: ${r.proposal.targetLabel}`,
            ...(r.proposal.sharedWith.length ? [`- 같은 글을 쓰는 다른 미션: ${r.proposal.sharedWith.join(', ')} (함께 바뀌어요)`] : []),
          ].join('\n'),
        );
      } catch {
        return text('고침안을 만들지 못했어요. 잠시 뒤 다시 해 주세요.', true);
      }
    },
  );

  return [show, propose];
}
