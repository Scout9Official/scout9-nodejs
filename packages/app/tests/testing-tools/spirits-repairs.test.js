import { jest } from '@jest/globals';
import { Spirits, createPublicBatchTransformer } from '../../src/testing-tools/spirits.js';
import { RuntimeConversationSchema, RuntimeMessageSchema } from '../../src/schemas.js';
import { spiritsInput } from '../fixtures/spirits-input.js';

beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

test('parsing identical text updates the current ID without overwriting an older Message or Conversation intent', async () => {
  const input = spiritsInput();
  input.conversation.intent = 'original_intent';
  const older = { ...input.message, id: 'older_message', intent: 'older_intent',
    time: '2026-11-09T00:00:00.000Z' };
  input.messages = [older, input.message];
  const update = jest.fn();
  input.onUpdateMessage = update;
  const result = await Spirits.customer(input);
  expect(result.message.after.id).toBe(input.message.id);
  expect(result.messages.after.find(message => message.id === older.id).intent).toBe('older_intent');
  expect(result.conversation.after.intent).toBe('original_intent');
  expect(update.mock.calls.filter(([patch]) => 'intent' in patch).map(([patch]) => patch.id))
    .toEqual([input.message.id]);
});

test('before and after snapshots detach nested state without converting Date or immutable Timestamp instances', async () => {
  class Timestamp {
    constructor(seconds, nanoseconds) { this.seconds = seconds; this.nanoseconds = nanoseconds; Object.freeze(this); }
    toDate() { return new Date(this.seconds * 1000); }
  }
  const input = spiritsInput();
  const stamp = new Timestamp(1794268800, 123456789);
  input.conversation.forwardedResponse = stamp;
  input.conversation.metadata = { date: new Date('2026-11-10T00:00:00.000Z') };
  input.context = { nested: { value: 1 } };
  input.workflow = async event => { event.context.nested.value = 2; return { instructions: 'Synthetic instruction' }; };
  const result = await Spirits.customer(input);
  expect(result.messages.before).toHaveLength(1);
  expect(result.messages.after.length).toBeGreaterThan(1);
  expect(result.message.before).not.toHaveProperty('intent');
  expect(result.context.before.nested.value).toBe(1);
  expect(result.context.after.nested.value).toBe(2);
  expect(result.conversation.before.forwardedResponse).toBeInstanceOf(Timestamp);
  expect(result.conversation.after.forwardedResponse).toBeInstanceOf(Timestamp);
  expect(result.conversation.before.metadata.date).toBeInstanceOf(Date);
  input.context.nested.value = 3;
  input.messages.push({ ...input.message, id: 'later_external_message' });
  expect(result.context.after.nested.value).toBe(2);
  expect(result.messages.after.some(message => message.id === 'later_external_message')).toBe(false);
});

test.each([
  { did: 'Synthetic condition', yes: { message: 'yes' }, no: { message: 'no' } },
  [{ keywords: ['yes'], message: 'first' }, { keywords: ['no'], message: 'second' }]
].map(anticipate => [anticipate]))('anticipation is nested, schema-valid, and retained in callback patches: %p', async anticipate => {
  const input = spiritsInput({ workflow: async () => ({ instructions: 'Synthetic instruction', anticipate }) });
  const patches = [];
  input.onUpdateConversation = patch => patches.push(patch);
  const result = await Spirits.customer(input);
  const parsed = RuntimeConversationSchema.parse(result.conversation.after);
  expect(parsed.anticipate).toEqual(result.conversation.after.anticipate);
  expect(parsed.anticipate.slots).toEqual(Array.isArray(anticipate)
    ? { 0: [{ message: 'first' }], 1: [{ message: 'second' }] }
    : { yes: [{ message: 'yes' }], no: [{ message: 'no' }] });
  expect(result.conversation.after).not.toHaveProperty('type');
  expect(patches.find(patch => patch.anticipate).anticipate).toEqual(parsed.anticipate);
});

test.each(['manual_mode', 'policy_block', 'workflow_stagnation', 'max_lock_attempts',
  'runtime_error', 'legacy_unknown_code', undefined])('hold %p survives progress, intent reset, callbacks and a second invocation', async code => {
  const input = spiritsInput();
  input.conversation = { ...input.conversation, locked: true, lockedReason: 'Existing hold', lockAttempts: 8 };
  if (code !== undefined) input.conversation.lockCode = code;
  input.conversation.workflow.complete = true;
  input.parser.mockResolvedValue({ intent: 'new_intent', intentScore: 1, context: { phone: 'synthetic' }, entities: [], contextMessages: [] });
  input.workflow.mockResolvedValue({ instructions: 'Ordinary instruction', resetIntent: true, message: 'Must not send' });
  let stored = { ...input.conversation };
  const emitted = [];
  input.onSetConversation = state => { stored = { ...state }; };
  input.onUpdateConversation = patch => { Object.assign(stored, patch); emitted.push(patch); };
  for (let turn = 0; turn < 2; turn++) {
    input.conversation = stored;
    const result = await Spirits.customer(input);
    expect(stored.locked).toBe(true);
    expect(stored.lockedReason).toBe('Existing hold');
    expect(stored.lockCode).toBe(code);
    expect(result.conversation.after).toEqual(stored);
    expect(result.conversation.after.workflow.complete).toBe(true);
    expect(result.conversation.after.workflow.items.legacy).not.toHaveProperty('applicable');
    expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
    input.messages = result.messages.after;
    input.message = result.message.after;
    input.context = result.context.after;
  }
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.transformer).not.toHaveBeenCalled();
  expect(emitted.some(patch => patch.locked === false)).toBe(false);
});

test('later counter thresholds and forwarding do not rewrite an existing hold reason', async () => {
  const input = spiritsInput();
  Object.assign(input.conversation, { locked: true, lockCode: 'policy_block', lockedReason: 'Existing policy hold', lockAttempts: 10 });
  input.config.maxLockAttempts = 0;
  input.workflow.mockResolvedValue({ forward: true });
  const result = await Spirits.customer(input);
  expect(result.conversation.after).toMatchObject({ locked: true, lockCode: 'policy_block', lockedReason: 'Existing policy hold', lockAttempts: 10 });
  expect(input.generator).not.toHaveBeenCalled();
});

test.each(['workflow_stagnation', 'max_lock_attempts'])('incomplete temporary hold %s does not recover from new Context/instructions alone', async lockCode => {
  const input = spiritsInput();
  Object.assign(input.conversation, { locked: true, lockCode, lockedReason: 'Unresolved requirement' });
  input.parser.mockResolvedValue({ context: { newFact: 'Synthetic' }, entities: [], contextMessages: [] });
  const result = await Spirits.customer(input);
  expect(result.conversation.after).toMatchObject({ locked: true, lockCode, lockedReason: 'Unresolved requirement' });
  expect(result.conversation.after.workflow.complete).toBe(false);
  expect(input.generator).not.toHaveBeenCalled();
});

test('a transient parser failure does not release or relabel an existing persisted hold', async () => {
  const input = spiritsInput();
  Object.assign(input.conversation, { locked: true, lockCode: 'manual_mode', lockedReason: 'Existing hold' });
  input.parser.mockRejectedValue(new Error('Synthetic parser failure'));
  const update = jest.fn();
  input.onUpdateConversation = update;
  await expect(Spirits.customer(input)).rejects.toMatchObject({ step: 'parse' });
  expect(input.conversation).toMatchObject({ locked: true, lockCode: 'manual_mode', lockedReason: 'Existing hold' });
  expect(update).not.toHaveBeenCalled();
  expect(input.generator).not.toHaveBeenCalled();
});

test('an externally authorized, normalized release stays consistent without inferring release from progress', async () => {
  const input = spiritsInput();
  Object.assign(input.conversation, { locked: true, lockCode: 'manual_mode', lockedReason: 'Existing hold' });
  const held = await Spirits.customer(input);
  // Simulate the existing authorized persistence boundary applying deletion.
  const released = { ...held.conversation.after, locked: false, lockAttempts: 0, lockedReason: '' };
  delete released.lockCode;
  const next = spiritsInput({ conversation: released });
  const result = await Spirits.customer(next);
  expect(result.conversation.after).toMatchObject({ locked: false, lockAttempts: 1, lockedReason: '' });
  expect(result.conversation.after).not.toHaveProperty('lockCode');
  expect(held.conversation.after.locked).toBe(true);
  expect(next.generator).toHaveBeenCalledTimes(1);
});

test.each([[], ['b', 'a', 'b', 'c', 'a']].map(tasks => [tasks]))('generation always sends explicit Actions in stable deduplicated order: %p', async tasks => {
  const input = spiritsInput({ workflow: async () => [{ tasks: tasks.slice(0, 3), instructions: 'Synthetic' }, { tasks: tasks.slice(3) }] });
  await Spirits.customer(input);
  const request = input.generator.mock.calls[0][0];
  expect(request.actions).toEqual([...new Set(tasks)]);
  expect(request).not.toHaveProperty('tasks');
});

test('a newly forwarded hold prevents generation and manual outgoing replies', async () => {
  const input = spiritsInput({ workflow: async () => ({ forward: true, instructions: 'Ordinary', message: 'Must not send' }) });
  const result = await Spirits.customer(input);
  expect(result.conversation.after.locked).toBe(true);
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.transformer).not.toHaveBeenCalled();
  expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
});

test('empty batch output locks through the error path and appends no invalid Message', async () => {
  const input = spiritsInput({ transformer: jest.fn(async () => ({ messages: [] })) });
  const onError = jest.fn();
  const result = await Spirits.customer(input, onError);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(result.conversation.after).toMatchObject({ locked: true, lockCode: 'runtime_error' });
  expect(result.messages.after.every(message => RuntimeMessageSchema.safeParse(message).success)).toBe(true);
  expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
});

test('equal generated text with distinct IDs is preserved through an entirely skipped batch', async () => {
  const input = spiritsInput();
  input.generator.mockResolvedValue({ send: true, messages: ['first', 'second'].map(id => ({ id,
    role: 'agent', content: 'Repeated text', ignoreTransform: true, time: input.message.time })) });
  const result = await Spirits.customer(input);
  expect(result.messages.after.filter(message => message.role === 'agent').map(message => message.id))
    .toEqual(['first', 'second']);
  expect(input.transformer).not.toHaveBeenCalled();
});

test('failed later singular transform reports consumed usage once without partially appending the batch', async () => {
  const single = jest.fn().mockResolvedValueOnce({ message: 'first transformed', usage: {
    prompt_tokens: 1, completion_tokens: 2, total_tokens: 3
  } }).mockResolvedValueOnce({ message: '', usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 } });
  const input = spiritsInput({ transformer: createPublicBatchTransformer(single), workflow: async () => ({
    instructions: 'Synthetic', message: { content: 'first', ignoreTransform: false }
  }) });
  // Two eligible manual replies in one batch, with no generation call.
  input.workflow = async () => [{ message: { content: 'first', ignoreTransform: false } },
    { instructions: 'Synthetic', message: { content: 'second', ignoreTransform: false } }];
  const error = jest.fn();
  const updates = [];
  input.onUpdateMessage = patch => updates.push(patch);
  const result = await Spirits.customer(input, error);
  expect(single).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledTimes(1);
  expect(result.usage).toMatchObject({ prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 });
  expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
  const committedIds = new Set(result.messages.after.map(message => message.id));
  expect(updates.every(patch => committedIds.has(patch.id))).toBe(true);
});
