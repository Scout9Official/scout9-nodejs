import { jest } from '@jest/globals';
import { ConversationSchema, RuntimeConversationSchema, WorkflowEventSchema,
  WorkflowFunctionSchema } from '../../src/schemas.js';
import { workflowConversation, workflowEvent } from '../fixtures/conversation-workflow.js';

describe('Workflow runtime Conversation state', () => {
  test('actual event schema and JSON transport retain evaluated and unknown verdicts', () => {
    const input = workflowEvent();
    const output = WorkflowEventSchema.parse(JSON.parse(JSON.stringify(input)));
    expect(output.conversation).toEqual(input.conversation);
    const { items } = output.conversation.workflow;
    expect(items.conditional.applicable).toBe(false);
    expect(items.evaluated.applicable).toBe(true);
    expect(items.legacy.complete).toBe(true);
    expect(items.legacy).not.toHaveProperty('applicable');
    expect(items.unknown).not.toHaveProperty('applicable');
    expect(items.conditional.$workflow).toBe('frozen_origin');
    expect(items.conditional.complete).toBe(false);
  });

  test('validated Workflow functions receive the runtime extension', async () => {
    const handler = jest.fn(async () => ({ instructions: 'Synthetic instruction' }));
    await WorkflowFunctionSchema.parse(handler)(workflowEvent());
    expect(handler.mock.calls[0][0].conversation).toEqual(workflowConversation());
  });

  test('verdict-only patches survive parsing at an unchanged completion fraction', () => {
    const conversation = workflowConversation();
    const workflow = { ...conversation.workflow, items: {
      ...conversation.workflow.items,
      conditional: { ...conversation.workflow.items.conditional, applicable: true }
    } };
    const patch = RuntimeConversationSchema.partial().parse({ workflow });
    expect(patch.workflow.value).toBe(conversation.workflow.value);
    expect(patch.workflow.items.conditional.applicable).toBe(true);
    expect(patch.workflow.items.legacy).not.toHaveProperty('applicable');
  });

  test('public base stays separate; runtime preserves named private state and keeps scalar channels', () => {
    const input = { ...workflowConversation(), __testMetadata: { userPhone: 'test_phone', userName: 'Test User' }, privateUnknown: true };
    expect(ConversationSchema.parse(input)).not.toHaveProperty('workflow');
    expect(ConversationSchema.parse(input)).not.toHaveProperty('$workflow');
    expect(RuntimeConversationSchema.parse(input).__testMetadata).toEqual(input.__testMetadata);
    expect(ConversationSchema.parse(input)).not.toHaveProperty('__testMetadata');
    expect(RuntimeConversationSchema.parse(input)).not.toHaveProperty('privateUnknown');
    expect(RuntimeConversationSchema.parse(input).channel).toBe('web');
    expect(RuntimeConversationSchema.safeParse({ ...input, channel: { value: 'web' } }).success).toBe(false);
  });

  test.each([null, 'false', 0])('rejects non-boolean applicability %p', (applicable) => {
    const input = workflowConversation();
    input.workflow.items.conditional.applicable = applicable;
    expect(RuntimeConversationSchema.safeParse(input).success).toBe(false);
  });
});
