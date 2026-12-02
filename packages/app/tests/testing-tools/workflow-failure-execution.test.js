import { jest } from '@jest/globals';
import { Spirits } from '../../src/testing-tools/spirits.js';
import { Scout9Test } from '../../src/testing-tools/dev.js';
import { RuntimeWorkflowFunctionSchema, RuntimeConversationPatchSchema,
  mergeRuntimeConversationPatch } from '../../src/schemas.js';
import { instruct } from '../../src/runtime/macros/event.js';
import { spiritsInput } from '../fixtures/spirits-input.js';

const failure = { code: 'configured_rule', reason: 'Synthetic configured outcome' };
const command = { workflowId: 'current_route', ...failure };
const clone = value => JSON.parse(JSON.stringify(value));
const workflowPatches = callback => callback.mock.calls.map(([patch]) => patch).filter(patch => patch.workflow);

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test('actual private function → Spirits applies one complete failure patch before legacy slot effects', async () => {
  const order = [];
  const input = spiritsInput({ workflow: RuntimeWorkflowFunctionSchema.parse(async () => [
    { workflowFailure: command },
    { instructions: 'Response-slot instruction', contextUpsert: { responseSlot: true }, message: 'Response-slot reply' }
  ]) });
  input.onUpdateConversation = jest.fn(patch => { if (patch.workflow) order.push('failure'); });
  input.onUpdateContext = patch => { if (patch.responseSlot) order.push('context'); };
  input.onAddMessage = message => { if (message.content.startsWith('Response-slot')) order.push(message.role); };
  const original = clone(input.conversation);
  const result = await Spirits.customer(input);
  const patches = workflowPatches(input.onUpdateConversation);
  expect(patches).toHaveLength(1);
  expect(patches[0]).toEqual({ workflow: { ...original.workflow, failure } });
  expect(RuntimeConversationPatchSchema.parse(clone(patches[0]))).toEqual(patches[0]);
  expect(order[0]).toBe('failure');
  expect(order).toContain('context');
  expect(result.conversation.before.workflow).not.toHaveProperty('failure');
  expect(result.conversation.after.workflow.failure).toEqual(failure);
  expect(result.conversation.after.workflow.items.legacy).not.toHaveProperty('applicable');
  expect(result.conversation.after.workflow.items.conditional.$workflow).toBe('frozen_origin');
  expect(result.conversation.after.locked).not.toBe(true);
  expect(input.generator).not.toHaveBeenCalled();
});

test.each([
  { workflowFailure: { ...command, workflowId: 'stale_route' } },
  { workflowFailure: { ...command, workflowId: 'frozen_origin' } },
  { workflowFailure: { code: command.code, reason: command.reason } },
  { workflowFailure: { ...command, code: 'conflicting_rule' } },
  { workflowFailure: { ...command, reason: 'Conflicting reason' } },
  { workflowFailure: null },
  { workflowFailure: { ...command, reason: 'x'.repeat(513) } }
])('whole-batch preflight rejects a bad later command before any failure write or response-slot effect: %p', invalid => {
  const input = spiritsInput({ workflow: async () => [
    { workflowFailure: command, forward: true, instructions: 'Must not execute',
      contextUpsert: { mustNotApply: true }, message: 'Must not send', resetIntent: true,
      anticipate: { did: 'Must not evaluate', yes: {}, no: {} },
      followup: { scheduled: 100, message: 'Must not schedule' } }, invalid
  ] });
  input.onUpdateConversation = jest.fn();
  input.onUpdateContext = jest.fn();
  input.onAddMessage = jest.fn();
  return expect(Spirits.customer(input)).rejects.toThrow().then(() => {
    expect(workflowPatches(input.onUpdateConversation)).toEqual([]);
    expect(input.onUpdateConversation.mock.calls.some(([patch]) => 'forwarded' in patch || 'anticipate' in patch || patch.locked === true)).toBe(false);
    expect(input.onUpdateContext.mock.calls.some(([patch]) => patch.mustNotApply)).toBe(false);
    expect(input.onAddMessage.mock.calls.some(([message]) => message.content.startsWith('Must not'))).toBe(false);
    expect(input.conversation.workflow).not.toHaveProperty('failure');
    expect(input.generator).not.toHaveBeenCalled();
    expect(input.transformer).not.toHaveBeenCalled();
  });
});

test.each(['completed', 'missing_workflow', 'missing_binding', 'existing_conflict', 'callback_switch', 'callback_completion'])
('preflight rejects %s state before failure callbacks', async kind => {
  const input = spiritsInput({ workflow: async event => {
    if (kind === 'callback_switch') event.conversation.$workflow = 'stale_route';
    if (kind === 'callback_completion') event.conversation.workflow.complete = true;
    return [{ instructions: 'Must not execute', workflowFailure: command }];
  } });
  if (kind === 'completed') input.conversation.workflow.complete = true;
  if (kind === 'missing_workflow') delete input.conversation.workflow;
  if (kind === 'missing_binding') delete input.conversation.$workflow;
  if (kind === 'existing_conflict') input.conversation.workflow.failure = { ...failure, code: 'recorded_rule' };
  input.onUpdateConversation = jest.fn();
  await expect(Spirits.customer(input)).rejects.toThrow();
  expect(workflowPatches(input.onUpdateConversation)).toEqual([]);
  expect(input.generator).not.toHaveBeenCalled();
});

test('identical commands deduplicate within a batch and become no-op outcomes on the next turn', async () => {
  const input = spiritsInput({ workflow: async () => [{ workflowFailure: command }, { workflowFailure: { ...command } }] });
  input.conversation.lockAttempts = 3;
  input.config.maxLockAttempts = 3;
  let stored = clone(input.conversation);
  input.onSetConversation = state => { stored = clone(state); };
  input.onUpdateConversation = jest.fn(patch => { stored = mergeRuntimeConversationPatch(stored, clone(patch)); });
  for (let turn = 0; turn < 2; turn++) {
    input.conversation = clone(stored);
    const result = await Spirits.customer(input);
    expect(result.conversation.after.workflow.failure).toEqual(failure);
    expect(result.conversation.after).toMatchObject({ locked: true, lockCode: 'max_lock_attempts', lockAttempts: 4 });
    input.messages = result.messages.after;
    input.message = result.message.after;
    input.context = result.context.after;
  }
  expect(workflowPatches(input.onUpdateConversation)).toHaveLength(1);
});

test.each(['manual_mode', 'policy_block', 'workflow_stagnation', 'opaque_legacy_hold', undefined])
('failure execution and second-turn repetition preserve hold %p without generating/sending', async lockCode => {
  const input = spiritsInput({ workflow: async () => ({ workflowFailure: command,
    instructions: 'Ordinary instruction', contextUpsert: { ordinary: true }, resetIntent: true, message: 'Must not send' }) });
  Object.assign(input.conversation, { locked: true, lockedReason: 'Existing hold' });
  if (lockCode !== undefined) input.conversation.lockCode = lockCode;
  let stored = clone(input.conversation);
  input.onSetConversation = state => { stored = clone(state); };
  input.onUpdateConversation = jest.fn(patch => { stored = mergeRuntimeConversationPatch(stored, clone(patch)); });
  for (let turn = 0; turn < 2; turn++) {
    input.conversation = clone(stored);
    const result = await Spirits.customer(input);
    expect(result.conversation.after).toMatchObject({ locked: true, lockedReason: 'Existing hold' });
    expect(result.conversation.after.lockCode).toBe(lockCode);
    expect(stored.workflow.failure).toEqual(failure);
    expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
    input.messages = result.messages.after;
    input.message = result.message.after;
    input.context = result.context.after;
  }
  expect(workflowPatches(input.onUpdateConversation)).toHaveLength(1);
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.transformer).not.toHaveBeenCalled();
});

test('a repeated command and ordinary rebuild retain terminal failure without rewriting the outcome', async () => {
  const input = spiritsInput({ workflow: async event => {
    const { failure: omitted, ...rebuilt } = event.conversation.workflow;
    event.conversation.workflow = rebuilt;
    return { workflowFailure: command, instructions: 'Ordinary instruction' };
  } });
  input.conversation.workflow.failure = { ...failure };
  input.onUpdateConversation = jest.fn();
  const result = await Spirits.customer(input);
  expect(result.conversation.after.workflow.failure).toEqual(failure);
  expect(workflowPatches(input.onUpdateConversation)).toEqual([]);
});

test('authorized release fields stay consistent when a private command is applied', async () => {
  const input = spiritsInput({ workflow: async () => ({ workflowFailure: command, message: 'Synthetic final reply' }) });
  Object.assign(input.conversation, { locked: false, lockedReason: '', lockAttempts: 0 });
  delete input.conversation.lockCode;
  const result = await Spirits.customer(input);
  expect(result.conversation.after).toMatchObject({ locked: false, lockedReason: '', lockAttempts: 1 });
  expect(result.conversation.after).not.toHaveProperty('lockCode');
  expect(result.conversation.after.workflow.failure).toEqual(failure);
});

test('legacy macros can share a private response batch without losing the command', async () => {
  const input = spiritsInput({ workflow: async () => [instruct('Legacy macro instruction'),
    { workflowFailure: command, message: 'Synthetic reply' }] });
  const result = await Spirits.customer(input);
  expect(result.conversation.after.workflow.failure).toEqual(failure);
  expect(result.messages.after.some(message => message.content === 'Legacy macro instruction')).toBe(true);
});

test.each([false, true])('Scout9Test.send accepts %s promise-returning private callbacks and excludes commands from HTTP bodies', async asynchronous => {
  const input = spiritsInput();
  const api = {
    parse: jest.fn(async () => ({ data: { context: {}, entities: [], contextMessages: [] } })),
    contextualize: jest.fn(async () => ({ data: [] })),
    generate: jest.fn(async () => ({ data: { send: true, messages: [{ id: 'generated', role: 'agent', content: 'Synthetic', time: input.message.time }] } })),
    transform: jest.fn(async () => ({ data: { message: 'Transformed' } }))
  };
  const app = jest.fn(() => {
    const response = { workflowFailure: command, instructions: 'Synthetic' };
    return asynchronous ? Promise.resolve(response) : response;
  });
  const runner = new Scout9Test({ api, app, project: input.config, customer: input.customer,
    conversation: input.conversation });
  runner.messages = input.messages;
  const previousGlobal = globalThis.SCOUT9;
  try {
    const result = await runner.send('Synthetic follow-up', false);
    expect(result.conversation.after.workflow.failure).toEqual(failure);
    expect(runner.conversation.workflow.failure).toEqual(failure);
    expect(app).toHaveBeenCalledTimes(1);
    for (const fn of [api.parse, api.contextualize, api.generate, api.transform]) {
      for (const [payload] of fn.mock.calls) {
        expect(JSON.stringify(payload)).not.toContain(failure.code);
        expect(JSON.stringify(payload)).not.toContain('workflowFailure');
      }
    }
  } finally {
    if (previousGlobal === undefined) delete globalThis.SCOUT9;
    else globalThis.SCOUT9 = previousGlobal;
    runner.teardown();
  }
});
