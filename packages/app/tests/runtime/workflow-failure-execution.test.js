import { jest } from '@jest/globals';
import { RuntimeWorkflowResponseSlotSchema, RuntimeWorkflowResponseSchema, RuntimeWorkflowFunctionSchema,
  WorkflowResponseSlotSchema, WorkflowResponseSchema, WorkflowFunctionSchema } from '../../src/schemas.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';

const command = { workflowId: 'current_route', code: 'configured_rule', reason: 'Synthetic configured outcome' };
const slot = { instructions: 'Synthetic instruction', workflowFailure: command };

test.each([slot, [slot, { message: 'Legacy reply' }]])('private response parser retains single/array failure slots: %p', response => {
  expect(RuntimeWorkflowResponseSchema.parse(JSON.parse(JSON.stringify(response)))).toEqual(response);
  expect(RuntimeWorkflowResponseSlotSchema.parse(slot).workflowFailure).toEqual(command);
});

test.each([false, true])('actual private function parser executes %s promise-returning callback with existing event binding', async asynchronous => {
  const event = privateRuntimeEvent();
  const handler = jest.fn(input => {
    expect(input.conversation.$workflow).toBe('current_route');
    expect(input.conversation.workflow.items.conditional.$workflow).toBe('frozen_origin');
    return asynchronous ? Promise.resolve([slot]) : slot;
  });
  const result = await RuntimeWorkflowFunctionSchema.parse(handler)(event);
  expect(result).toEqual(asynchronous ? [slot] : slot);
  expect(handler).toHaveBeenCalledTimes(1);
});

test.each([null, { ...command, workflowId: undefined }, { ...command, code: ' ' },
  { ...command, reason: 'x'.repeat(513) }, { ...command, extra: true }])
('private response/function parsing rejects malformed commands: %p', async workflowFailure => {
  const response = { workflowFailure };
  expect(RuntimeWorkflowResponseSchema.safeParse(response).success).toBe(false);
  const handler = RuntimeWorkflowFunctionSchema.parse(async () => [slot, response]);
  await expect(handler(privateRuntimeEvent())).rejects.toThrow();
});

test('public response/function schemas remain separate and strip private commands', async () => {
  expect(WorkflowResponseSlotSchema.shape).not.toHaveProperty('workflowFailure');
  expect(WorkflowResponseSchema.parse(slot)).toEqual({ instructions: slot.instructions });
  expect(WorkflowResponseSchema.parse([slot])).toEqual([{ instructions: slot.instructions }]);
  expect(await WorkflowFunctionSchema.parse(async () => slot)(privateRuntimeEvent()))
    .toEqual({ instructions: slot.instructions });
});

test('private parsing preserves the ordinary schema behavior for legacy slots', () => {
  const legacy = [{ instructions: 'Synthetic', tasks: ['b', 'a'] },
    { message: { content: 'Reply', ignoreTransform: true } },
    { contextUpsert: { field: 'value' }, resetIntent: true,
      followup: { scheduled: 10, message: 'Later' } }];
  expect(RuntimeWorkflowResponseSchema.parse(legacy)).toEqual(WorkflowResponseSchema.parse(legacy));
  expect(RuntimeWorkflowResponseSchema.parse({})).toEqual({});
  expect(RuntimeWorkflowResponseSchema.parse([])).toEqual([]);
});
