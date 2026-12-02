import { jest } from '@jest/globals';
import { Spirits } from '../../src/testing-tools/spirits.js';
import { Scout9Test } from '../../src/testing-tools/dev.js';
import { RuntimeConversationSchema, RuntimeConversationPatchSchema, WorkflowEventSchema,
  mergeRuntimeConversationPatch } from '../../src/schemas.js';
import { spiritsInput } from '../fixtures/spirits-input.js';

const clone = value => JSON.parse(JSON.stringify(value));
function citedInput() {
  const input = spiritsInput();
  input.messages.unshift({ ...clone(input.message), id: 'support_second', role: 'agent', time: '2026-11-09T00:00:00.000Z' });
  input.conversation.workflow.items.legacy.completionMessageIds = ['support_second', input.message.id];
  return input;
}

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test.each([['manual_mode', true], ['policy_block', undefined], ['opaque_legacy', true]])
('two turns/rebuild callbacks preserve citations, failure and %s hold with applicability %p', async (lockCode, applicable) => {
  const input = citedInput();
  if (applicable !== undefined) input.conversation.workflow.items.legacy.applicable = applicable;
  input.conversation.workflow.failure = { code: 'existing_rule', reason: 'Recorded synthetic outcome' };
  Object.assign(input.conversation, { locked: true, lockCode, lockedReason: 'Existing hold' });
  let stored = clone(input.conversation);
  const patches = [];
  input.onSetConversation = state => { stored = RuntimeConversationSchema.parse(clone(state)); };
  input.onUpdateConversation = patch => {
    const parsed = RuntimeConversationPatchSchema.parse(clone(patch));
    patches.push(parsed);
    stored = mergeRuntimeConversationPatch(stored, parsed);
  };
  input.workflow = async event => {
    expect(WorkflowEventSchema.parse(clone(event)).conversation.workflow.items.legacy.completionMessageIds)
      .toEqual(['support_second', input.message.id]);
    const rebuilt = clone(event.conversation.workflow);
    delete rebuilt.items.legacy.completionMessageIds;
    rebuilt.items.legacy.content += ' reviewed';
    event.conversation.workflow = rebuilt;
    return { instructions: 'Ordinary instruction', contextUpsert: { progress: 'Synthetic' }, resetIntent: true, message: 'Must not send' };
  };
  for (let turn = 0; turn < 2; turn++) {
    input.conversation = clone(stored);
    const result = await Spirits.customer(input);
    expect(result.conversation.before.workflow.items.legacy.completionMessageIds).toEqual(['support_second', input.message.id]);
    expect(result.conversation.after.workflow.items.legacy.completionMessageIds).toEqual(['support_second', input.message.id]);
    expect(stored.workflow).toEqual(result.conversation.after.workflow);
    expect(stored.workflow.failure).toEqual({ code: 'existing_rule', reason: 'Recorded synthetic outcome' });
    expect(stored).toMatchObject({ locked: true, lockCode, lockedReason: 'Existing hold' });
    expect(stored.workflow.items.conditional.applicable).toBe(false);
    expect(stored.workflow.items.evaluated.applicable).toBe(true);
    expect(stored.workflow.items.conditional.$workflow).toBe('frozen_origin');
    expect(result.messages.after.some(message => message.content === 'Must not send')).toBe(false);
    input.messages = result.messages.after;
    input.message = result.message.after;
    input.context = result.context.after;
  }
  expect(patches.filter(patch => patch.workflow)).toHaveLength(2);
  expect(patches.filter(patch => patch.workflow).every(patch => patch.workflow.items.legacy.completionMessageIds.join(',') === 'support_second,test_message')).toBe(true);
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.transformer).not.toHaveBeenCalled();
});

test('citation-only read state is detached before a callback that rebuilds then throws', async () => {
  const input = citedInput();
  const before = clone(input.conversation);
  input.workflow = async event => { delete event.conversation.workflow.items.legacy.completionMessageIds; throw new Error('Synthetic tool error'); };
  await expect(Spirits.customer(input)).rejects.toMatchObject({ step: 'workflow' });
  expect(input.conversation.workflow).toEqual(before.workflow);
  expect(input.conversation.workflow).not.toHaveProperty('failure');
});

test('invalid incoming citations reject before parser or state callbacks', async () => {
  const input = citedInput();
  input.conversation.workflow.items.legacy.applicable = false;
  input.onSetConversation = jest.fn();
  await expect(Spirits.customer(input)).rejects.toThrow();
  expect(input.parser).not.toHaveBeenCalled();
  expect(input.onSetConversation).not.toHaveBeenCalled();
});

test('invalid callback evidence rejects before Workflow patches or generation', async () => {
  const input = citedInput();
  input.onUpdateConversation = jest.fn();
  input.workflow = async event => {
    event.conversation.workflow.items.legacy.completionMessageIds = ['duplicate', 'duplicate'];
    return { instructions: 'Must not execute' };
  };
  await expect(Spirits.customer(input)).rejects.toThrow();
  expect(input.onUpdateConversation.mock.calls.some(([patch]) => patch.workflow)).toBe(false);
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.conversation.workflow.items.legacy.completionMessageIds).toEqual(['support_second', input.message.id]);
});

test('uncited legacy completion and equal Message contents do not infer citations or handling provenance', async () => {
  const input = spiritsInput();
  input.messages.unshift({ ...clone(input.message), id: 'same_text_other_id', time: '2026-11-09T00:00:00.000Z' });
  const result = await Spirits.customer(input);
  expect(result.conversation.after.workflow.items.legacy).not.toHaveProperty('completionMessageIds');
  expect(result.conversation.after.workflow.items.legacy).not.toHaveProperty('completion_handling');
  expect(result.messages.after.every(message => !Object.hasOwn(message, 'completionMessageIds'))).toBe(true);
});

test('actual Scout9Test private entry retains references across two sends without forwarding them to public API bodies', async () => {
  const input = citedInput();
  const api = {
    parse: jest.fn(async () => ({ data: { context: {}, entities: [], contextMessages: [] } })),
    contextualize: jest.fn(async () => ({ data: [] })),
    generate: jest.fn(async () => ({ data: await input.generator() })),
    transform: jest.fn(async request => ({ data: { message: request.message } }))
  };
  const app = jest.fn(async event => {
    expect(event.conversation.workflow.items.legacy.completionMessageIds).toEqual(['support_second', 'test_message']);
    return { instructions: 'Synthetic instruction' };
  });
  const runner = new Scout9Test({ api, app, project: input.config, customer: input.customer, conversation: input.conversation });
  runner.messages = input.messages;
  const oldGlobal = globalThis.SCOUT9;
  try {
    for (let turn = 0; turn < 2; turn++) {
      const result = await runner.send('Synthetic follow-up', false);
      expect(result.conversation.after.workflow.items.legacy.completionMessageIds).toEqual(['support_second', 'test_message']);
      expect(runner.conversation.workflow.items.legacy.completionMessageIds).toEqual(['support_second', 'test_message']);
    }
    for (const method of Object.values(api)) for (const [request] of method.mock.calls) {
      expect(JSON.stringify(request)).not.toContain('completionMessageIds');
    }
  } finally {
    if (oldGlobal === undefined) delete globalThis.SCOUT9; else globalThis.SCOUT9 = oldGlobal;
    runner.teardown();
  }
});
