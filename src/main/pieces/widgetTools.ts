// 라노가 쓰는 화면 조각 도구: propose_widget(구성안 카드 만들기), widgets_show(켜 둔 칸을 글로 보기)
// 라노는 화면 조각을 직접 넣지 않아요. 구성안 카드만 만들고, 사용자가 카드에서 [넣기]를 눌러야 저장돼요.
import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { WidgetSpec } from '../../shared/types.js';
import { WIDGET_PART_LABEL, WIDGET_PARTS, WIDGET_SOURCE_LABEL, WIDGET_SOURCES, WIDGET_STATUSES } from './widgetData.js';
import type { WidgetStore } from './widgetStore.js';

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) };
}

/** 자료마다 쓸 수 있는 상태를 도구 설명에 넣을 글로 */
export function statusGuide(): string {
  return WIDGET_SOURCES.map((s) => {
    const list = WIDGET_STATUSES[s];
    return `- ${s}(${WIDGET_SOURCE_LABEL[s]}): ${list.length ? list.map((x) => `${x.value}(${x.label})`).join(', ') : '상태로 거르지 않음'}`;
  }).join('\n');
}

/** 다듬은 설정을 쉬운 말 몇 줄로 */
export function specSummary(spec: WidgetSpec): string {
  const out = [`제목: ${spec.title}`, `부품: ${WIDGET_PART_LABEL[spec.part]}`];
  if (spec.source) out.push(`자료: ${WIDGET_SOURCE_LABEL[spec.source]}`);
  if (spec.missionId) out.push(`미션: ${spec.missionId}`);
  if (spec.status?.length && spec.source) out.push(`상태: ${spec.status.map((v) => WIDGET_STATUSES[spec.source!].find((x) => x.value === v)?.label ?? v).join(', ')}`);
  if (spec.days) out.push(`기간: 최근 ${spec.days}일`);
  if (spec.part === 'list') out.push(`줄 수: ${spec.limit ?? 5}`);
  if (spec.text) out.push(`글: ${spec.text.length > 60 ? `${spec.text.slice(0, 59)}…` : spec.text}`);
  if (spec.button) out.push(`단추: [${spec.button.label}] → "${spec.button.say}"`);
  return out.map((l) => `- ${l}`).join('\n');
}

/** 조직 도구 서버의 도구 목록에 더할 화면 조각 도구 두 개 */
export function widgetTools(store: WidgetStore): SdkMcpToolDefinition<any>[] {
  const propose = tool(
    'propose_widget',
    [
      '사용자가 화면에 늘 보고 싶은 작은 칸(맞춤 칸)을 말하면, 그 칸의 구성안 카드를 대화에 보여 줍니다. 카드에는 지금 자료로 채운 미리 보기가 함께 나옵니다.',
      '이 도구는 구성안 카드만 만듭니다. 사용자가 카드에서 [넣기]를 누르기 전에는 아무것도 저장되지 않습니다. 맞춤 칸은 읽기만 하는 칸이고, 앱이 정한 자료와 부품만 씁니다.',
      `부품(part): ${WIDGET_PARTS.map((p) => `${p} = ${WIDGET_PART_LABEL[p]}`).join(', ')}. count·list 는 source 가 꼭 있어야 하고, text 는 text(보여 줄 글)가 꼭 있어야 합니다.`,
      `자료(source): ${WIDGET_SOURCES.map((s) => `${s} = ${WIDGET_SOURCE_LABEL[s]}`).join(', ')}.`,
      '자료마다 쓸 수 있는 상태(status) 값은 아래뿐입니다. 다른 값을 넣으면 거절됩니다.',
      statusGuide(),
      'missionId 는 등록된 미션 id 만 됩니다(비우면 모든 미션). days 는 1~90(missions·usage 에는 쓰지 않음), limit 는 1~10(목록만, 기본 5). 단추(button)를 넣으면 사용자가 누를 때 say 의 말이 라노에게 그대로 전해집니다.',
      '부른 뒤에는 카드가 무엇을 보여 주는지 한두 문장으로 알리고, 마음에 들면 카드의 [넣기]를 누르면 된다고 말해 주세요. 넣었다고 말하지 마세요.',
    ].join('\n'),
    {
      title: z.string().describe('칸 제목 (40자까지)'),
      part: z.enum(['count', 'list', 'text']).describe('count = 숫자 하나, list = 목록, text = 고정 글'),
      source: z.enum(['works', 'todos', 'approvals', 'outputs', 'missions', 'usage']).optional().describe('count·list 일 때 읽을 자료'),
      missionId: z.string().optional().describe('한 미션 것만 볼 때 그 미션 id (비우면 모든 미션)'),
      status: z.array(z.string()).optional().describe('이 상태인 것만 (자료마다 정해진 값만)'),
      days: z.number().optional().describe('최근 며칠 것만 (1~90)'),
      limit: z.number().optional().describe('목록 줄 수 (1~10, 기본 5)'),
      text: z.string().optional().describe('part 가 text 일 때 보여 줄 글 (400자까지)'),
      button: z
        .object({ label: z.string().describe('단추 이름 (20자까지)'), say: z.string().describe('누르면 라노에게 보낼 말 (200자까지)') })
        .optional()
        .describe('칸에 달 단추 (없어도 됨)'),
      why: z.string().describe('이 칸을 권하는 이유 한 줄'),
    },
    async ({ why, ...input }) => {
      try {
        const r = await store.propose(input, why);
        if (!r.ok) return text(`구성안을 만들지 못했어요. ${r.message}`, true);
        const { spec, view } = r.proposal;
        return text(
          [
            '구성안 카드를 대화에 보여 줬어요. 아직 저장하지 않았고, 사용자가 카드에서 [넣기]를 눌러야 화면에 들어가요.',
            specSummary(spec),
            `- 읽는 것: ${view.reads}`,
            ...(view.note ? [`- 미리 보기 안내: ${view.note}`] : []),
          ].join('\n'),
        );
      } catch {
        return text('구성안을 만들지 못했어요. 잠시 뒤 다시 해 주세요.', true);
      }
    },
  );

  const show = tool(
    'widgets_show',
    '사용자가 켜 둔 맞춤 칸을 지금 자료로 채워 글로 돌려줍니다(제목, 숫자나 목록이나 글). 휴대폰에서 "내 칸 보여 줘"처럼 물을 때 씁니다. 읽기만 합니다.',
    {},
    async () => text(await store.describe()),
    { annotations: { readOnlyHint: true } },
  );

  return [propose, show];
}
