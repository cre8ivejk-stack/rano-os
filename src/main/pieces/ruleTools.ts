// 라노가 쓰는 승인 규칙 도구: propose_rule(구성안 카드 만들기), rules_show(지금 규칙을 글로 보기)
// 라노는 규칙을 직접 넣지 않아요. 구성안 카드만 만들고, 사용자가 카드에서 [넣기]를 눌러야 저장돼요.
// 구성안으로는 조이는 것(꼭 묻기·막기·묻지 않는 꼴 끄기)만 할 수 있어요. 풀거나 빼는 도구는 없어요.
import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { RULE_TOOL_LABEL, TRUST_SHAPES } from '../mission/userRules.js';
import type { RuleService } from './ruleService.js';

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) };
}

/** 묻지 않는 꼴 열쇠와 이름을 도구 설명에 넣을 글로 */
export function shapeGuide(): string {
  return TRUST_SHAPES.map((s) => `- ${s.key}: ${s.label}`).join('\n');
}

/** 조직 도구 서버의 도구 목록에 더할 승인 규칙 도구 두 개 */
export function ruleTools(service: RuleService): SdkMcpToolDefinition<any>[] {
  const propose = tool(
    'propose_rule',
    [
      '사용자가 어떤 미션에서 "이 일은 꼭 물어봐 줘", "이건 아예 못 하게 해 줘", "이건 다시 물어봐 줘"라고 하면, 그 승인 규칙의 구성안 카드를 대화에 보여 줍니다.',
      '이 도구는 구성안 카드만 만듭니다. 사용자가 카드에서 [넣기]를 누르기 전에는 아무것도 저장되지 않습니다.',
      '조이는 것만 할 수 있습니다: 꼭 묻기 규칙 더하기(kind ask), 막기 규칙 더하기(kind deny), 믿는 미션이 묻지 않는 꼴을 다시 묻게 끄기(kind shapeOff). 규칙을 빼거나, 꺼 둔 꼴을 다시 켜거나, 묻던 일을 묻지 않게 푸는 것은 이 도구로 할 수 없습니다. 그런 부탁을 받으면 사용자가 조직 › 맞춤에서 직접 하면 된다고 알려 주세요.',
      'kind 가 ask·deny 일 때는 tool(무엇을 볼지)과 pattern(어떤 꼴인지), name(규칙 이름, 40자까지)을 넣습니다. pattern 은 120자까지입니다.',
      `- bash(${RULE_TOOL_LABEL.bash}): 명령 글에 pattern 이 들어 있으면 걸립니다. * 는 아무 글자입니다. 예: npm publish`,
      `- write(${RULE_TOOL_LABEL.write}): 파일 경로가 pattern 꼴이면 걸립니다. * 는 폴더 하나 안의 아무 글자, ** 는 폴더 여러 개입니다. / 가 없는 꼴은 파일 이름만 봅니다. 예: **/migrations/**`,
      `- read(${RULE_TOOL_LABEL.read}): write 와 같은 경로 꼴입니다. 찾기 도구는 찾을 폴더를 적었을 때만 봅니다. 예: *.pem`,
      `- connector(${RULE_TOOL_LABEL.connector}): 외부 연결 도구 이름이 pattern 꼴이면 걸립니다. 예: *delete*`,
      'kind 가 shapeOff 일 때는 shapeKey 만 넣습니다(믿는 미션에서만 됩니다). 쓸 수 있는 shapeKey 는 아래뿐입니다.',
      shapeGuide(),
      'missionId 는 등록된 미션 id 만 됩니다. 막기 규칙은 사용자가 풀기 전까지 그 일을 아예 못 하게 하므로, 사용자가 "막아 줘"라고 분명히 말했을 때만 권하고 보통은 꼭 묻기를 권해 주세요.',
      '부른 뒤에는 카드가 무엇을 조이는지 한 문장으로 알리고, 마음에 들면 카드의 [넣기]를 누르면 된다고 말해 주세요. 넣었다고 말하지 마세요.',
    ].join('\n'),
    {
      missionId: z.string().describe('규칙을 넣을 미션 id'),
      kind: z.enum(['ask', 'deny', 'shapeOff']).describe('ask = 꼭 묻기, deny = 막기, shapeOff = 묻지 않는 꼴을 다시 묻게 끄기'),
      tool: z.enum(['bash', 'write', 'read', 'connector']).optional().describe('ask·deny 일 때 규칙이 볼 대상'),
      pattern: z.string().optional().describe('ask·deny 일 때 걸릴 꼴 (120자까지)'),
      name: z.string().optional().describe('ask·deny 일 때 규칙 이름 (40자까지, 카드에 "맞춤 규칙: 이름"으로 보임)'),
      shapeKey: z.string().optional().describe('shapeOff 일 때 끌 꼴의 열쇠'),
      why: z.string().describe('이 규칙을 권하는 이유 한 줄'),
    },
    async ({ why, ...input }) => {
      try {
        const r = service.propose(input, why);
        if (!r.ok) return text(`구성안을 만들지 못했어요. ${r.message}`, true);
        return text(
          [
            '구성안 카드를 대화에 보여 줬어요. 아직 저장하지 않았고, 사용자가 카드에서 [넣기]를 눌러야 규칙이 들어가요.',
            `- 미션: ${r.proposal.missionName}`,
            `- 내용: ${r.proposal.summary}`,
            ...(r.proposal.rule ? [`- 규칙 이름: ${r.proposal.rule.name}`] : []),
          ].join('\n'),
        );
      } catch {
        return text('구성안을 만들지 못했어요. 잠시 뒤 다시 해 주세요.', true);
      }
    },
  );

  const show = tool(
    'rules_show',
    '미션마다 사용자가 넣어 둔 승인 규칙(꼭 묻기·막기)과 다시 묻게 끈 꼴을 글로 돌려줍니다. 읽기만 합니다.',
    {},
    async () => {
      try {
        return text(service.describe());
      } catch {
        return text('승인 규칙을 읽지 못했어요. 잠시 뒤 다시 해 주세요.', true);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  return [propose, show];
}
