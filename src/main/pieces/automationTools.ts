// 라노가 쓰는 때맞춰 하는 일 도구: propose_automation(구성안 카드 만들기), automations_show(켜 둔 자동 일을 글로 보기)
// 라노는 자동 일을 직접 넣지 않아요. 구성안 카드만 만들고, 사용자가 카드에서 [넣기]를 눌러야 저장돼요.
import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { AutomationEngine } from './automationEngine.js';
import { AUTO_ACTION_LABEL, AUTO_ACTIONS, AUTO_TRIGGER_LABEL, AUTO_TRIGGERS, TELL_RANO_DAILY_MAX } from './automationRules.js';

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) };
}

/** 조직 도구 서버의 도구 목록에 더할 때맞춰 하는 일 도구 두 개 */
export function automationTools(engine: AutomationEngine): SdkMcpToolDefinition<any>[] {
  const propose = tool(
    'propose_automation',
    [
      '사용자가 "이럴 때마다 이렇게 해 줘", "매일 몇 시에 알려 줘"처럼 때맞춰 되풀이할 일을 말하면, 그 자동 일의 구성안 카드를 대화에 보여 줍니다.',
      '이 도구는 구성안 카드만 만듭니다. 사용자가 카드에서 [넣기]를 누르기 전에는 아무것도 저장되지 않고 실행되지도 않습니다. 자동 일 하나는 계기 하나에 정해진 행동 하나입니다.',
      `계기(trigger): ${AUTO_TRIGGERS.map((t) => `${t} = ${AUTO_TRIGGER_LABEL[t]}`).join(', ')}. daily 는 time 을 24시간 'HH:MM'(이 맥의 시각)으로 꼭 적어야 하고, 하루 여러 번이면 '09:00,13:00,17:00' 처럼 쉼표로 4개까지 적습니다. 다른 계기에는 time 을 쓰지 않습니다. 정한 요일에만 하려면("매주 월요일 9시") daily 에 days 를 'mon' · 'mon,thu' 처럼 더합니다(sun~sat, 비우면 매일).`,
      `행동(action): ${AUTO_ACTIONS.map((a) => `${a} = ${AUTO_ACTION_LABEL[a]}`).join(', ')}. text 는 라노에게 보낼 말, 알림 글, 할 일 제목으로 그대로 쓰입니다(200자까지).`,
      `tellRano 는 라노가 일하게 되어 사용량이 들고, 자동 일 하나가 하루 ${TELL_RANO_DAILY_MAX}번까지만 실행됩니다. 단순히 알려 주기만 하면 되는 일에는 phone(휴대폰 알림)이나 todo(할 일 만들기)를 권해 주세요.`,
      'missionId 는 등록된 미션 id 만 됩니다(비우면 모든 미션). daily 에는 missionId 를 쓸 수 없습니다.',
      'text 에 커밋·push·삭제를 하라거나 승인 카드를 승인하라고 시키는 말을 넣은 자동 일은 제안하지 마세요. 승인은 언제나 사용자가 직접 합니다.',
      '부른 뒤에는 카드가 언제 무엇을 하는지 한두 문장으로 알리고, 마음에 들면 카드의 [넣기]를 누르면 된다고 말해 주세요. 넣었다고 말하지 마세요.',
    ].join('\n'),
    {
      title: z.string().describe('자동 일 이름 (40자까지)'),
      trigger: z.enum(['report', 'approval', 'workDone', 'daily']).describe('report = 리더 보고 도착, approval = 새 승인 카드, workDone = 업무 끝냄, daily = 매일 정해진 시각'),
      missionId: z.string().optional().describe('한 미션의 일에만 할 때 그 미션 id (비우면 모든 미션, daily 에는 못 씀)'),
      time: z.string().optional().describe("daily 일 때 시각, 24시간 'HH:MM' (예: 09:00). 하루 여러 번이면 쉼표로 4개까지 (예: 09:00,13:00,17:00)"),
      days: z.string().optional().describe("daily 일 때 정한 요일에만 하려면: 'mon' 또는 'mon,thu' (sun·mon·tue·wed·thu·fri·sat). 비우면 매일"),
      action: z.enum(['tellRano', 'phone', 'todo']).describe('tellRano = 라노에게 말하기(하루 20번까지), phone = 휴대폰 알림, todo = 할 일 만들기'),
      text: z.string().describe('라노에게 보낼 말 / 알림 글 / 할 일 제목 (200자까지)'),
      why: z.string().describe('이 자동 일을 권하는 이유 한 줄'),
    },
    async ({ why, ...input }) => {
      try {
        const r = engine.propose(input, why);
        if (!r.ok) return text(`구성안을 만들지 못했어요. ${r.message}`, true);
        const { view } = r.proposal;
        return text(
          [
            '구성안 카드를 대화에 보여 줬어요. 아직 저장하지 않았고, 사용자가 카드에서 [넣기]를 눌러야 돌아가기 시작해요.',
            `- 이름: ${view.title}`,
            `- 언제: ${view.when}`,
            `- 하는 일: ${view.does}`,
          ].join('\n'),
        );
      } catch {
        return text('구성안을 만들지 못했어요. 잠시 뒤 다시 해 주세요.', true);
      }
    },
  );

  const show = tool(
    'automations_show',
    '사용자가 켜 둔 때맞춰 하는 일(자동 일)을 글로 돌려줍니다(이름, 언제, 하는 일, 오늘 실행한 횟수와 마지막 결과). "내 자동 일 보여 줘"처럼 물을 때 씁니다. 읽기만 합니다.',
    {},
    async () => text(engine.describe()),
    { annotations: { readOnlyHint: true } },
  );

  return [propose, show];
}
