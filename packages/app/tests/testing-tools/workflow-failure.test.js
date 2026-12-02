import { jest } from '@jest/globals';
import { Spirits } from '../../src/testing-tools/spirits.js';
import { RuntimeConversationSchema, RuntimeConversationPatchSchema, mergeRuntimeConversationPatch,
  WorkflowEventSchema } from '../../src/schemas.js';
import { spiritsInput } from '../fixtures/spirits-input.js';

const failure = { code: 'configured_business_rule', reason: 'Synthetic explicit rule outcome' };
const clone = value => JSON.parse(JSON.stringify(value));

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test.each(['manual_mode', 'policy_block', 'workflow_stagnation', 'opaque_legacy_hold'])
('two invocations and serialized callback patches retain terminal failure and hold %s despite ordinary rebuilds', async lockCode => {
  const input = spiritsInput();
  Object.assign(input.conversation, { locked: true, lockCode, lockedReason: 'Existing hold' });
  input.conversation.workflow.failure = { ...failure };
  let stored = clone(input.conversation);
  const patches = [];
  input.onSetConversation = state => { stored = RuntimeConversationSchema.parse(clone(state)); };
  input.onUpdateConversation = patch => {
    const parsed = RuntimeConversationPatchSchema.parse(clone(patch));
    patches.push(parsed);
    stored = mergeRuntimeConversationPatch(stored, parsed);
  };
  input.parser.mockResolvedValue({ intent: 'ordinary', context: { newFact: 'Synthetic' }, entities: [], contextMessages: [] });
  input.workflow = jest.fn(async event => {
    const parsed = WorkflowEventSchema.parse(clone(event));
    expect(parsed.conversation.workflow.failure).toEqual(failure);
    // Simulate a checklist rebuild using the mutable callback event, omitting failure.
    const { failure: omitted, ...rebuilt } = event.conversation.workflow;
    event.conversation.workflow = { ...rebuilt, value: rebuilt.value };
    return { instructions: 'Ordinary instruction', contextUpsert: { fact: 'Synthetic' },
      resetIntent: true, message: 'Must not send while held' };
  });
  for (let turn = 0; turn < 2; turn++) {
    input.conversation = clone(stored);
    const result = await Spirits.customer(input);
    expect(result.conversation.before.workflow.failure).toEqual(failure);
    expect(result.conversation.after.workflow.failure).toEqual(failure);
    expect(result.conversation.after).toMatchObject({ locked: true, lockCode, lockedReason: 'Existing hold' });
    expect(stored.workflow).toEqual(result.conversation.after.workflow);
    expect(stored.workflow.items.conditional.applicable).toBe(false);
    expect(stored.workflow.items.evaluated.applicable).toBe(true);
    expect(stored.workflow.items.legacy).not.toHaveProperty('applicable');
    expect(stored.workflow.items.conditional.$workflow).toBe('frozen_origin');
    expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
    input.messages = result.messages.after;
    input.message = result.message.after;
    input.context = result.context.after;
  }
  expect(patches.filter(patch => patch.workflow).every(patch => patch.workflow.failure.code === failure.code)).toBe(true);
  expect(patches.some(patch => patch.locked === false)).toBe(false);
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.transformer).not.toHaveBeenCalled();
});

test.each([
  conversation => { conversation.workflow = { ...conversation.workflow, failure: undefined, complete: true }; },
  conversation => { conversation.$workflow = 'stale_workflow'; },
  conversation => { conversation.workflow.failure = { ...failure, code: 'another_outcome' }; }
])('callback mutation cannot complete, move or replace recorded failure before generation or persistence', async mutate => {
  const input = spiritsInput();
  input.conversation.workflow.failure = { ...failure };
  const patches = [];
  input.onUpdateConversation = patch => patches.push(clone(patch));
  input.workflow = async event => { mutate(event.conversation); return { instructions: 'Synthetic' }; };
  await expect(Spirits.customer(input)).rejects.toThrow();
  expect(input.conversation.workflow.failure).toEqual(failure);
  expect(input.conversation.workflow.complete).toBe(false);
  expect(patches.some(patch => patch.workflow)).toBe(false);
  expect(input.generator).not.toHaveBeenCalled();
});

test('a callback that drops its checklist then throws cannot erase terminal state or fail the entire input batch', async () => {
  const input = spiritsInput();
  input.conversation.workflow.failure = { ...failure };
  Object.assign(input.conversation, { locked: true, lockCode: 'manual_mode', lockedReason: 'Existing hold' });
  input.workflow = async event => { delete event.conversation.workflow; throw new Error('Synthetic transient tool error'); };
  await expect(Spirits.customer(input)).rejects.toMatchObject({ step: 'workflow' });
  expect(input.conversation.workflow.failure).toEqual(failure);
  expect(input.conversation).toMatchObject({ locked: true, lockCode: 'manual_mode', lockedReason: 'Existing hold' });
  expect(input.messages.every(message => !Object.hasOwn(message, 'failure'))).toBe(true);
  expect(input.generator).not.toHaveBeenCalled();
});

test('Spirits rejects contradictory initial full records before parser or callbacks', async () => {
  const input = spiritsInput();
  input.conversation.workflow.failure = failure;
  input.conversation.workflow.complete = true;
  input.onSetConversation = jest.fn();
  await expect(Spirits.customer(input)).rejects.toThrow();
  expect(input.parser).not.toHaveBeenCalled();
  expect(input.onSetConversation).not.toHaveBeenCalled();
});

test('generator failure, negative sentiment, error-tag instruction, forwarding and cancellation do not infer business failure', async () => {
  for (const slot of [{ instructions: '<error>Synthetic</error>' }, { forward: true },
    { followup: { scheduled: 0, instructions: 'Cancelled synthetic followup' } }]) {
    const input = spiritsInput({ workflow: async () => slot });
    input.message.content = 'Synthetic negative sentiment';
    input.generator.mockRejectedValue(new Error('Synthetic provider/tool failure'));
    const result = await Spirits.customer(input);
    expect(result.conversation.after.workflow).not.toHaveProperty('failure');
    expect(result.messages.after.every(message => !Object.hasOwn(message, 'failure'))).toBe(true);
  }
});

test('a successful cancellation Workflow may remain complete without inferred failure', async () => {
  const input = spiritsInput();
  input.conversation.workflow.complete = true;
  Object.assign(input.conversation, { locked: true, lockCode: 'workflow_stagnation', lockedReason: 'Completed' });
  const result = await Spirits.customer(input);
  expect(result.conversation.after.workflow.complete).toBe(true);
  expect(result.conversation.after.workflow).not.toHaveProperty('failure');
  expect(result.conversation.after.locked).toBe(true);
});
