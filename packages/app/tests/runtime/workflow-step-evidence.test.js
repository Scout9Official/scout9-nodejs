import { jest } from '@jest/globals';
import { Buffer } from 'node:buffer';
import { Scout9Api } from '@scout9/admin';
import { CompletionMessageIdsSchema, completionReferencesWithinBudget,
  ConversationWorkflowStepSchema, ConversationWorkflowSchema, RuntimeConversationSchema,
  RuntimeConversationPatchSchema, WorkflowEventSchema, toPublicWorkflowEvent,
  toPublicConversation, ConversationSchema, ConversationCreateRequestSchema,
  ConversationUpdateRequestSchema, mergeRuntimeConversationPatch } from '../../src/schemas.js';
import { run } from '../../src/core/index.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';

const clone = value => JSON.parse(JSON.stringify(value));
const step = (ids, extra = {}) => ({ order: 0, content: 'Synthetic completed step', complete: true,
  ...(ids !== undefined ? { completionMessageIds: ids } : {}), ...extra });
const checklist = items => ({ value: 0.5, complete: false, items });
function citedConversation() {
  const conversation = privateRuntimeEvent().conversation;
  conversation.workflow.items.legacy.completionMessageIds = ['support_second', 'test_message'];
  return conversation;
}

test.each([true, undefined])('completed step with applicability %p preserves exact IDs/order and private description', applicable => {
  const input = step(['support_second', 'test_message'], applicable === undefined ? {} : { applicable });
  expect(ConversationWorkflowStepSchema.parse(clone(input))).toEqual(input);
  expect(ConversationWorkflowStepSchema.innerType().shape.completionMessageIds.description).toContain('[Private: runtime]');
});

test.each([[], null, [''], [' '], [' repeated', 'second'], ['trailing '], ['a/b'], ['/'],
  ['.'], ['..'], ['same', 'same'], [123],
  ['x'.repeat(257)], ['😀'.repeat(65)], ['a', 'b', 'c', 'd', 'e']].map(ids => [ids]))
('invalid reference lists reject without normalization or truncation: %p', ids => {
  expect(CompletionMessageIdsSchema.safeParse(ids).success).toBe(false);
  const workflow = checklist({ answer: step(ids) });
  expect(ConversationWorkflowSchema.safeParse(workflow).success).toBe(false);
  expect(RuntimeConversationPatchSchema.safeParse({ workflow }).success).toBe(false);
});

test('Message limits use UTF-8 bytes and preserve supplied values', () => {
  const ids = ['x'.repeat(256), '😀'.repeat(64), '.valid', 'last'];
  expect(Buffer.byteLength(ids[1], 'utf8')).toBe(256);
  expect(CompletionMessageIdsSchema.parse(ids)).toEqual(ids);
});

test.each(['...', '....', '.'.repeat(256)])('canonical dot rule permits longer all-dot Message ID %p', id => {
  expect(CompletionMessageIdsSchema.parse([id])).toEqual([id]);
  const workflow = checklist({ answer: step([id]) });
  expect(ConversationWorkflowSchema.parse(workflow)).toEqual(workflow);
  expect(RuntimeConversationPatchSchema.parse({ workflow }).workflow).toEqual(workflow);
});

test.each([{ complete: false }, { applicable: false }])('incomplete/inapplicable step cannot carry references: %p', patch => {
  expect(ConversationWorkflowStepSchema.safeParse(step(['test_message'], patch)).success).toBe(false);
});

test('completed legacy/incomplete/inapplicable uncited steps gain no default or handling metadata', () => {
  for (const input of [step(undefined), step(undefined, { complete: false }), step(undefined, { applicable: false })]) {
    expect(ConversationWorkflowStepSchema.parse(input)).toEqual(input);
    expect(ConversationWorkflowStepSchema.parse(input)).not.toHaveProperty('completionMessageIds');
    expect(ConversationWorkflowStepSchema.parse(input)).not.toHaveProperty('completion_handling');
  }
});

test('whole-checklist count accepts 32 references, counts each edge, and rejects 33', () => {
  const items = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`step_${i}`, step(['a', 'b', 'c', 'd'])]));
  expect(completionReferencesWithinBudget(items)).toBe(true);
  expect(ConversationWorkflowSchema.parse(checklist(items)).items).toEqual(items);
  const excessive = { ...items, extra: step(['a']) };
  expect(completionReferencesWithinBudget(excessive)).toBe(false);
  expect(ConversationWorkflowSchema.safeParse(checklist(excessive)).success).toBe(false);
});

test('whole-checklist JSON budget accepts exactly 8192 bytes and rejects 8193', () => {
  const overhead = Buffer.byteLength(JSON.stringify({ '': ['m'] }), 'utf8');
  const key = 'x'.repeat(8192 - overhead);
  const items = { [key]: step(['m']) };
  expect(completionReferencesWithinBudget(items)).toBe(true);
  expect(ConversationWorkflowSchema.safeParse(checklist(items)).success).toBe(true);
  expect(completionReferencesWithinBudget({ [key + 'x']: step(['m']) })).toBe(false);
  expect(ConversationWorkflowSchema.safeParse(checklist({ [key + 'x']: step(['m']) })).success).toBe(false);
});

test('JSON budget measures UTF-8 bytes and excludes uncited step keys', () => {
  const key = 'é'.repeat(4500);
  expect(JSON.stringify({ [key]: ['m'] }).length).toBeLessThan(8192);
  expect(completionReferencesWithinBudget({ [key]: step(['m']) })).toBe(false);
  expect(completionReferencesWithinBudget({ [key]: step(undefined) })).toBe(true);
});

test('full, shallow-patch and actual Workflow-event JSON paths retain private evidence and other metadata', () => {
  const conversation = citedConversation();
  for (const schema of [RuntimeConversationSchema, RuntimeConversationPatchSchema]) {
    const parsed = schema.parse(clone(conversation));
    expect(parsed.workflow).toEqual(conversation.workflow);
    expect(parsed.forwardedResponse).toEqual(conversation.forwardedResponse);
  }
  expect(RuntimeConversationPatchSchema.parse({ workflow: clone(conversation.workflow) }).workflow).toEqual(conversation.workflow);
  const event = { ...privateRuntimeEvent(), conversation };
  expect(WorkflowEventSchema.parse(clone(event)).conversation.workflow).toEqual(conversation.workflow);
  expect(conversation.workflow.items.conditional.applicable).toBe(false);
  expect(conversation.workflow.items.evaluated.applicable).toBe(true);
  expect(conversation.workflow.items.conditional.$workflow).toBe('frozen_origin');
  expect(RuntimeConversationSchema.parse(conversation).workflow.items.legacy).not.toHaveProperty('applicable');
});

test('ordinary same-Workflow checklist rebuilds retain existing citations at unchanged fraction without mutating inputs', () => {
  const input = citedConversation();
  const before = clone(input);
  const rebuilt = clone(input.workflow);
  delete rebuilt.items.legacy.completionMessageIds;
  const merged = mergeRuntimeConversationPatch(input, { workflow: rebuilt });
  expect(merged.workflow.value).toBe(before.workflow.value);
  expect(merged.workflow.items.legacy.completionMessageIds).toEqual(['support_second', 'test_message']);
  expect(merged.forwardedResponse).toBe(input.forwardedResponse);
  expect(input).toEqual(before);
  expect(rebuilt.items.legacy).not.toHaveProperty('completionMessageIds');
  expect(mergeRuntimeConversationPatch(input, { lockAttempts: 0 }).workflow).toEqual(input.workflow);
  expect(mergeRuntimeConversationPatch(input, { workflow: undefined }).workflow).toEqual(input.workflow);
});

test.each(['incomplete', 'inapplicable', 'new_workflow', 'new_binding', 'removed_step'])
('omitted citations are not transferred to %s state', kind => {
  const input = citedConversation();
  const workflow = clone(input.workflow);
  delete workflow.items.legacy.completionMessageIds;
  const patch = { workflow };
  if (kind === 'incomplete') workflow.items.legacy.complete = false;
  if (kind === 'inapplicable') workflow.items.legacy.applicable = false;
  if (kind === 'new_workflow') patch.$workflow = 'different_route';
  if (kind === 'new_binding') workflow.items.legacy.$workflow = 'different_origin';
  if (kind === 'removed_step') delete workflow.items.legacy;
  const result = mergeRuntimeConversationPatch(input, patch);
  if (kind === 'removed_step') expect(result.workflow.items).not.toHaveProperty('legacy');
  else expect(result.workflow.items.legacy).not.toHaveProperty('completionMessageIds');
});

test('retained citations remain subject to the final whole-checklist budget', () => {
  const input = citedConversation();
  input.workflow.items = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`step_${i}`, step(['a', 'b', 'c', 'd'])]));
  const rebuilt = clone(input.workflow);
  delete rebuilt.items.step_0.completionMessageIds;
  rebuilt.items.extra = step(['a', 'b', 'c', 'd']);
  expect(ConversationWorkflowSchema.safeParse(rebuilt).success).toBe(true);
  expect(() => mergeRuntimeConversationPatch(input, { workflow: rebuilt })).toThrow(/budget/);
});

test('public schemas/projections and actual injected runPlatform HTTP input omit the private checklist', async () => {
  const conversation = citedConversation();
  for (const schema of [ConversationSchema, ConversationCreateRequestSchema, ConversationUpdateRequestSchema]) {
    expect(schema.parse(conversation)).not.toHaveProperty('workflow');
  }
  expect(toPublicConversation(conversation)).not.toHaveProperty('workflow');
  const event = { ...privateRuntimeEvent(), conversation };
  expect(toPublicWorkflowEvent(event).conversation).not.toHaveProperty('workflow');
  const request = jest.spyOn(Scout9Api.prototype, 'runPlatform').mockResolvedValue({ data: {} });
  try {
    await run(event, {credential:{key:'synthetic-user-key'}});
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(request.mock.calls[0][0])).not.toContain('completionMessageIds');
  } finally { request.mockRestore(); }
});
