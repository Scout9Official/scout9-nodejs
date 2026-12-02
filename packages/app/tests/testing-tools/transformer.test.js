import { jest } from '@jest/globals';
import { Scout9Api } from '@scout9/admin';
import { createPublicBatchTransformer, Spirits } from '../../src/testing-tools/spirits.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';
import { spiritsInput } from '../fixtures/spirits-input.js';
import { Scout9Test } from '../../src/testing-tools/dev.js';

function batch() {
  const event = privateRuntimeEvent();
  const first = { ...event.message, id: 'first', role: 'agent', content: 'Same text', mediaUrls: ['attachment:first'] };
  const second = { ...first, id: 'second', mediaUrls: ['attachment:second'], time: '2026-11-10T00:00:01.000Z' };
  return { addedMessages: [first, second], messages: event.messages,
    persona: { id: event.conversation.$agent, firstName: 'Synthetic' },
    customer: event.conversation.$customer, context: { public: 'allowed' } };
}

test('generated public client receives singular DTOs; order, IDs, private state and attachments stay local', async () => {
  const input = batch();
  const skipped = [
    { ...input.addedMessages[0], id: 'ignored', ignoreTransform: true },
    { ...input.addedMessages[0], id: 'tool', role: 'tool', tool_call_id: 'synthetic_call' },
    { ...input.addedMessages[0], id: 'system', role: 'system' },
    { ...input.addedMessages[0], id: 'calling_agent', content: '', tool_calls: [{ id: 'synthetic_call', type: 'function', function: { name: 'synthetic', arguments: '{}' } }] }
  ];
  input.addedMessages.splice(1, 0, ...skipped);
  const request = jest.fn(async () => ({ data: {
    message: `Transformed ${request.mock.calls.length}`,
    // A singular public response is not an ID/private-metadata echo.
    messages: [{ id: 'wrong_echo', content: 'Do not use this', workflowResults: { fake: true } }],
    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 }
  } }));
  const api = new Scout9Api(undefined, 'https://sdk.invalid', { request });
  const transform = createPublicBatchTransformer(dto => api.transform(dto).then(response => response.data));
  const result = await transform(input);
  expect(request).toHaveBeenCalledTimes(2);
  for (const [config] of request.mock.calls) {
    const dto = JSON.parse(config.data);
    expect(config.url).toContain('/v1/pmt-transform');
    expect(dto.message).toBe('Same text');
    expect(dto.persona).toBe(input.persona.id);
    expect(dto.customer).toBe(input.customer);
    expect(Object.keys(dto).sort()).toEqual(['context', 'customer', 'message', 'messages', 'persona']);
    expect(dto.messages[0]).not.toHaveProperty('workflowResults');
    expect(dto.messages[0]).not.toHaveProperty('receipt');
    expect(dto.messages[0]).not.toHaveProperty('contentEdited');
  }
  expect(result.messages.map(message => message.id)).toEqual(input.addedMessages.map(message => message.id));
  expect(result.messages[0].content).toBe('Transformed 1');
  expect(result.messages.at(-1).content).toBe('Transformed 2');
  for (let index = 0; index < input.addedMessages.length; index++) {
    const original = input.addedMessages[index];
    expect(result.messages[index].time).toBe(original.time);
    expect(result.messages[index].mediaUrls).toEqual(original.mediaUrls);
    expect(result.messages[index].workflowResults).toEqual(original.workflowResults);
    if (index > 0 && index < 5) expect(result.messages[index]).toBe(original);
  }
  expect(input.addedMessages[0].content).toBe('Same text');
  expect(result.usage).toMatchObject({ prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 });
});

test('actual Scout9Test.send serializes explicit Actions and singular transforms through the generated client', async () => {
  const event = privateRuntimeEvent();
  const request = jest.fn(async config => {
    const path = new URL(config.url).pathname;
    if (path === '/v1/parse') return { data: { intent: 'synthetic', context: {}, entities: [], contextMessages: [] } };
    if (path === '/v1/contextualize') return { data: { messages: [] } };
    if (path === '/v1/generate') return { data: { send: true, messages: [{ id: 'rest_draft', role: 'agent', content: 'Draft', time: event.message.time }] } };
    if (path === '/v1/pmt-transform') return { data: { message: 'REST transformed text' } };
    throw new Error(`Unexpected synthetic request ${path}`);
  });
  const api = new Scout9Api(undefined, 'https://sdk.invalid', { request });
  const runner = new Scout9Test({ api, app: async () => ({ instructions: 'Synthetic', tasks: ['action_b', 'action_a', 'action_b'] }),
    customer: { name: 'Test Customer', id: event.conversation.$customer }, conversation: event.conversation,
    project: { agents: [event.agent], entities: [], commands: [], llm: {}, pmt: {} } });
  runner.messages = event.messages;
  const previousGlobal = globalThis.SCOUT9;
  try {
    const result = await runner.send('Synthetic follow-up', false);
    const sent = request.mock.calls.map(([config]) => ({ path: new URL(config.url).pathname, body: JSON.parse(config.data) }));
    const generation = sent.find(value => value.path === '/v1/generate').body;
    expect(generation.actions).toEqual(['action_b', 'action_a']);
    expect(generation).not.toHaveProperty('tasks');
    const transform = sent.find(value => value.path === '/v1/pmt-transform').body;
    expect(transform.message).toBe('Draft');
    expect(transform.persona).toBe(event.agent.id);
    expect(transform).not.toHaveProperty('addedMessages');
    expect(transform.messages[0]).not.toHaveProperty('workflowResults');
    const reply = result.messages.after.find(message => message.id === 'rest_draft');
    expect(reply.content).toBe('REST transformed text');
    expect(reply.contentGenerated).toBe('Draft');
    expect(result.conversation.after.locked).not.toBe(true);
  } finally {
    if (previousGlobal === undefined) delete globalThis.SCOUT9;
    else globalThis.SCOUT9 = previousGlobal;
    runner.teardown();
  }
});

test('all-skipped and empty batches make no singular endpoint call and invent no usage', async () => {
  const call = jest.fn();
  const transform = createPublicBatchTransformer(call);
  const input = batch();
  input.addedMessages = input.addedMessages.map(message => ({ ...message, ignoreTransform: true }));
  const result = await transform(input);
  expect(result.messages).toEqual(input.addedMessages);
  expect(result).not.toHaveProperty('usage');
  expect(await transform({ ...input, addedMessages: [] })).toEqual({ messages: [] });
  expect(call).not.toHaveBeenCalled();
});

test.each([undefined, {}, { message: '' }, { message: '   ' }, { errors: ['Synthetic failure'] },
  { message: 'text', errors: ['Synthetic failure'] }])('invalid/failed singular response is rejected without retry: %p', async response => {
  const call = jest.fn(async () => response);
  await expect(createPublicBatchTransformer(call)(batch())).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
});

test('a rejected endpoint call propagates its cause with no retry', async () => {
  const cause = new Error('Synthetic unavailable provider');
  const call = jest.fn(async () => { throw cause; });
  await expect(createPublicBatchTransformer(call)(batch())).rejects.toMatchObject({ cause });
  expect(call).toHaveBeenCalledTimes(1);
});

test('internal structured replies are correlated by ID and restored to original order/time', async () => {
  const input = spiritsInput();
  input.generator.mockResolvedValue({ send: true, messages: batch().addedMessages
    .map(message => ({ ...message, contextLoaded: null, ignoreProcess: null })) });
  input.transformer.mockImplementation(async request => ({ messages: [...request.addedMessages].reverse()
    .map(message => ({ ...message, content: `${message.id} transformed`, time: '2099-01-01T00:00:00.000Z' })) }));
  const result = await Spirits.customer(input);
  const originals = input.transformer.mock.calls[0][0].addedMessages;
  const replies = result.messages.after.filter(message => message.role === 'agent');
  expect(replies.map(message => message.id)).toEqual(['first', 'second']);
  expect(replies.map(message => message.time)).toEqual(originals.map(message => message.time));
  expect(replies.map(message => message.content)).toEqual(['first transformed', 'second transformed']);
  expect(replies[0].workflowResults).toEqual(batch().addedMessages[0].workflowResults);
  expect(replies[0].contextLoaded).toBeNull();
  expect(replies[0].ignoreProcess).toBeNull();
});

test.each(['duplicate', 'missing', 'unknown'])('invalid structured batch IDs fail atomically: %s', async kind => {
  const input = spiritsInput();
  input.generator.mockResolvedValue({ send: true, messages: batch().addedMessages });
  input.transformer.mockImplementation(async request => {
    const messages = request.addedMessages.map(message => ({ ...message }));
    if (kind === 'duplicate') messages[1].id = messages[0].id;
    if (kind === 'missing') delete messages[1].id;
    if (kind === 'unknown') messages[1].id = 'unknown_id';
    return { messages };
  });
  const onError = jest.fn();
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await Spirits.customer(input, onError);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(result.messages.after.some(message => message.role === 'agent')).toBe(false);
    expect(result.conversation.after.locked).toBe(true);
  } finally { error.mockRestore(); }
});
