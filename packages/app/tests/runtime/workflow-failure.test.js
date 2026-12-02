import { jest } from '@jest/globals';
import { Scout9Api } from '@scout9/admin';
import { ConversationSchema, ConversationCreateRequestSchema, ConversationUpdateRequestSchema,
  ConversationWorkflowSchema, ConversationWorkflowFailureSchema, RuntimeConversationSchema,
  RuntimeConversationPatchSchema, WorkflowEventSchema, WorkflowFunctionSchema,
  WorkflowFailureCommandSchema, WorkflowResponseSlotSchema, mergeRuntimeConversationPatch,
  validateWorkflowFailureCommand, toPublicConversation, toPublicWorkflowEvent } from '../../src/schemas.js';
import { run } from '../../src/core/index.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';

const failure = { code: 'configured_business_rule', reason: 'The configured synthetic rule concluded this need.' };
const clone = value => JSON.parse(JSON.stringify(value));
function failedConversation() {
  const conversation = privateRuntimeEvent().conversation;
  conversation.workflow.failure = { ...failure };
  return conversation;
}

test('full/patch JSON runtime round trips preserve explicit failure, legacy state, applicability and frozen references', () => {
  const input = failedConversation();
  for (const schema of [RuntimeConversationSchema, RuntimeConversationPatchSchema]) {
    const parsed = schema.parse(clone(input));
    expect(parsed.workflow).toEqual(input.workflow);
    expect(parsed.forwardedResponse).toEqual(input.forwardedResponse);
    expect(parsed.__testMetadata).toEqual(input.__testMetadata);
    expect(parsed.workflow.items.conditional.applicable).toBe(false);
    expect(parsed.workflow.items.evaluated.applicable).toBe(true);
    expect(parsed.workflow.items.legacy).not.toHaveProperty('applicable');
    expect(parsed.workflow.items.conditional.$workflow).toBe('frozen_origin');
  }
  expect(RuntimeConversationPatchSchema.parse({ workflow: input.workflow })).toEqual({ workflow: input.workflow });
  // A bound state patch is shallow; it does not accept an incomplete nested checklist.
  expect(RuntimeConversationPatchSchema.safeParse({ workflow: { failure } }).success).toBe(false);
});

test('legacy, completed and missing checklists acquire no failure default', () => {
  const input = privateRuntimeEvent().conversation;
  for (const complete of [true, false]) {
    const workflow = ConversationWorkflowSchema.parse({ ...input.workflow, complete });
    expect(workflow).not.toHaveProperty('failure');
    expect(RuntimeConversationPatchSchema.parse({ workflow }).workflow).not.toHaveProperty('failure');
  }
  delete input.workflow;
  expect(RuntimeConversationSchema.parse(input)).not.toHaveProperty('workflow');
  expect(RuntimeConversationPatchSchema.parse({ lockAttempts: 0 })).toEqual({ lockAttempts: 0 });
});

test.each([
  null, {}, [], { ...failure, code: '' }, { ...failure, code: ' \t' },
  { ...failure, reason: '' }, { ...failure, reason: '\n\t' },
  { ...failure, code: 'x'.repeat(129) }, { ...failure, reason: 'x'.repeat(513) },
  { ...failure, code: 'no_contact_by_deadline' }, { ...failure, status: 'failed' },
  { ...failure, code: 1 }, { ...failure, reason: null }
])('rejects invalid private failure without stripping it: %p', invalid => {
  expect(ConversationWorkflowFailureSchema.safeParse(invalid).success).toBe(false);
  const input = failedConversation();
  input.workflow.failure = invalid;
  expect(RuntimeConversationSchema.safeParse(input).success).toBe(false);
  expect(RuntimeConversationPatchSchema.safeParse({ workflow: input.workflow }).success).toBe(false);
  expect(WorkflowEventSchema.safeParse({ ...privateRuntimeEvent(), conversation: input }).success).toBe(false);
});

test('boundary lengths and intentional whitespace survive without normalization', () => {
  expect(ConversationWorkflowFailureSchema.parse({ code: 'x'.repeat(128), reason: 'x'.repeat(512) }))
    .toEqual({ code: 'x'.repeat(128), reason: 'x'.repeat(512) });
  expect(ConversationWorkflowFailureSchema.parse({ code: ' rule ', reason: ' reason ' }))
    .toEqual({ code: ' rule ', reason: ' reason ' });
});

test('completion/failure contradiction is rejected by full/patch/event/function entries', () => {
  const input = failedConversation();
  input.workflow.complete = true;
  expect(RuntimeConversationSchema.safeParse(input).success).toBe(false);
  expect(RuntimeConversationPatchSchema.safeParse({ workflow: input.workflow }).success).toBe(false);
  const handler = jest.fn(async () => ({ instructions: 'Synthetic' }));
  expect(() => WorkflowFunctionSchema.parse(handler)({ ...privateRuntimeEvent(), conversation: input })).toThrow();
  expect(handler).not.toHaveBeenCalled();
});

test('actual Workflow function/event entries retain valid failure', async () => {
  const input = { ...privateRuntimeEvent(), conversation: failedConversation() };
  const handler = jest.fn(async event => {
    expect(event.conversation.workflow.failure).toEqual(failure);
    return { instructions: 'Synthetic instruction' };
  });
  await WorkflowFunctionSchema.parse(handler)(clone(input));
  expect(handler).toHaveBeenCalledTimes(1);
  expect(WorkflowEventSchema.parse(clone(input)).conversation.workflow.failure).toEqual(failure);
});

test('public schemas and actual runPlatform transport omit private failure intentionally', async () => {
  const event = { ...privateRuntimeEvent(), conversation: failedConversation() };
  const before = clone(event);
  for (const schema of [ConversationSchema, ConversationCreateRequestSchema, ConversationUpdateRequestSchema]) {
    expect(schema.parse(event.conversation)).not.toHaveProperty('workflow');
  }
  expect(toPublicConversation(event.conversation)).not.toHaveProperty('workflow');
  expect(toPublicWorkflowEvent(event).conversation).not.toHaveProperty('workflow');
  const request = jest.spyOn(Scout9Api.prototype, 'runPlatform').mockResolvedValue({ data: { instructions: 'Synthetic' } });
  try {
    await run(event, {credential:{key:'synthetic-user-key'}});
    expect(request.mock.calls[0][0].conversation).not.toHaveProperty('workflow');
    expect(JSON.stringify(request.mock.calls[0][0])).not.toContain(failure.code);
    expect(event).toEqual(before);
  } finally { request.mockRestore(); }
});

test('bound shallow patches retain omitted failure and domain timestamps without mutating inputs', () => {
  const input = failedConversation();
  const before = clone(input);
  const { failure: omitted, ...rebuilt } = clone(input.workflow);
  for (const patch of [{ lockAttempts: 0 }, { workflow: rebuilt }, { workflow: undefined }]) {
    const next = mergeRuntimeConversationPatch(input, patch);
    expect(next.workflow.failure).toEqual(failure);
    expect(next.forwardedResponse).toBe(input.forwardedResponse);
    expect(next.workflow.items).toEqual(input.workflow.items);
  }
  expect(input).toEqual(before);
  expect(rebuilt).not.toHaveProperty('failure');
  const legacy = privateRuntimeEvent().conversation;
  expect(mergeRuntimeConversationPatch(legacy, { lockAttempts: 0 }).workflow).not.toHaveProperty('failure');
});

test.each([
  input => ({ workflow: { ...input.workflow, failure: undefined, complete: true } }),
  input => ({ workflow: { ...input.workflow, failure: { ...failure, reason: 'Changed' } } }),
  () => ({ $workflow: 'different_workflow' }),
  () => ({ $workflow: undefined }),
  () => ({ workflow: null })
])('ordinary patches cannot reset terminal failure or move it to another Workflow', makePatch => {
  const input = failedConversation();
  const before = clone(input);
  expect(() => mergeRuntimeConversationPatch(input, makePatch(input))).toThrow();
  expect(input).toEqual(before);
});

test('candidate command validation binds the current route, never frozen step origin, and applies nothing', () => {
  const input = privateRuntimeEvent().conversation;
  const before = clone(input);
  const command = { workflowId: input.$workflow, ...failure };
  expect(validateWorkflowFailureCommand(command, input)).toEqual(command);
  expect(input).toEqual(before);
  expect(WorkflowFailureCommandSchema.parse(command)).toEqual(command);
  expect(WorkflowResponseSlotSchema.shape).not.toHaveProperty('workflowFailure');
  expect(() => validateWorkflowFailureCommand({ ...command, workflowId: 'frozen_origin' }, input)).toThrow(/bound current Workflow/);
  const alreadyFailed = failedConversation();
  expect(validateWorkflowFailureCommand(command, alreadyFailed)).toEqual(command);
  expect(() => validateWorkflowFailureCommand({ ...command, code: 'other' }, alreadyFailed)).toThrow(/contradicts/);
});

test.each([
  [command => ({ ...command, workflowId: undefined }), input => input],
  [command => ({ ...command, workflowId: ' ' }), input => input],
  [command => ({ ...command, workflowId: 'stale_workflow' }), input => input],
  [command => ({ ...command, unexpected: true }), input => input],
  [command => command, input => ({ ...input, $workflow: undefined })],
  [command => command, input => ({ ...input, workflow: undefined })],
  [command => command, input => ({ ...input, workflow: { ...input.workflow, complete: true } })]
])('candidate command rejects missing/stale/contradictory binding without applying state', (editCommand, editInput) => {
  const input = privateRuntimeEvent().conversation;
  const command = { workflowId: input.$workflow, ...failure };
  expect(() => validateWorkflowFailureCommand(editCommand(command), editInput(input))).toThrow();
  expect(input.workflow).not.toHaveProperty('failure');
});
