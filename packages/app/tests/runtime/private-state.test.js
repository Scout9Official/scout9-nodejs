import { jest } from '@jest/globals';
import { ConversationSchema, MessageSchema, RuntimeConversationSchema, RuntimeMessageSchema,
  WorkflowEventSchema, WorkflowResponseSchema } from '../../src/schemas.js';
import { Spirits } from '../../src/testing-tools/spirits.js';
import { Scout9Test } from '../../src/testing-tools/dev.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';
import { Scout9Api } from '@scout9/admin';
import { run } from '../../src/core/index.js';

const clone = value => JSON.parse(JSON.stringify(value));

function spiritInput() {
  const event = privateRuntimeEvent();
  let id = 0;
  return {
    ...event,
    config: { agents: [event.agent], entities: [], llm: {}, pmt: {} },
    parser: jest.fn(async () => ({ intent: 'synthetic', intentScore: 0, context: {}, entities: [], contextMessages: [] })),
    contextualizer: jest.fn(async () => []),
    workflow: jest.fn(async () => ({ instructions: 'Synthetic instruction' })),
    generator: jest.fn(async () => ({ send: true, messages: [{
      id: 'generated_message', role: 'agent', content: 'Synthetic reply', time: '2026-11-10T00:00:10.000Z'
    }] })),
    transformer: jest.fn(async request => ({ messages: request.addedMessages })),
    idGenerator: prefix => `${prefix}_${++id}`,
    progress: jest.fn()
  };
}

test('Workflow event validation preserves the explicit private field inventory on platform round trips', () => {
  const input = privateRuntimeEvent();
  const expected = clone(input);
  // Retired channel-resolution data is deliberately outside the current inventory.
  delete expected.conversation.channelProps.channelResolutionPath;
  const output = WorkflowEventSchema.parse(clone(input));
  expect(output.conversation).toEqual(expected.conversation);
  expect(output.message).toEqual(expected.message);
  expect(output.messages[0]).toEqual(expected.message);
  expect(WorkflowEventSchema.parse(clone(output))).toEqual(output);
});

test('Scout9Test.send runs with injected API callbacks and preserves private platform state', async () => {
  const input = spiritInput();
  const api = {
    parse: jest.fn(async () => ({ data: await input.parser() })),
    contextualize: jest.fn(async () => ({ data: [] })),
    generate: jest.fn(async request => ({ data: await input.generator(request) })),
    transform: jest.fn(async request => ({ data: { message: `${request.message} transformed` } }))
  };
  const app = jest.fn(async event => {
    expect(event.conversation.forwardedResponse).toEqual(input.conversation.forwardedResponse);
    expect(event.messages[0].workflowResults).toEqual(input.message.workflowResults);
    return [{ instructions: 'Synthetic instruction' }, {progression:{events:[
      {eventId:'report-only-event',occurrenceId:'one',workflowId:'rental',status:'started'}
    ]}}];
  });
  const runner = new Scout9Test({
    api, app, project: { ...input.config, commands: [] },
    customer: { name: 'Test Customer', id: 'test_customer' }, conversation: input.conversation
  });
  runner.messages = input.messages;
  const previousGlobal = globalThis.SCOUT9;
  try {
    const result = await runner.send('Synthetic follow-up', false);
    expect(app).toHaveBeenCalledTimes(1);
    expect(api.contextualize).toHaveBeenCalledTimes(1);
    expect(api.transform).toHaveBeenCalledTimes(1);
    expect(result.conversation.after.workflow).toEqual({ ...input.conversation.workflow,
      progression: [{ workflowId: 'rental', occurrenceId: 'one', status: 'started' }] });
    expect(runner.messages[0].workflowResults).toEqual(input.message.workflowResults);
    expect(api.contextualize.mock.calls[0][0].conversation).not.toHaveProperty('workflow');
    expect(api.generate.mock.calls[0][0].messages[0]).not.toHaveProperty('workflowResults');
    expect(JSON.stringify(api.generate.mock.calls[0][0])).not.toContain('report-only-event');
  } finally {
    if (previousGlobal === undefined) delete globalThis.SCOUT9;
    else globalThis.SCOUT9 = previousGlobal;
    runner.teardown();
  }
});

test('standalone test helper entry points retain runtime input internally and project public generation requests', async () => {
  const input = spiritInput();
  const api = { generate: jest.fn(async () => ({ data: { messages: [] } })) };
  const app = jest.fn(async () => ({ instructions: 'Synthetic instruction' }));
  const runner = new Scout9Test({ api, app, project: { ...input.config, commands: [] },
    customer: { name: 'Test Customer', id: 'test_customer' }, conversation: input.conversation });
  runner.messages = input.messages;
  await runner.load();
  await runner.workflow('Synthetic', { conversation: input.conversation, messages: input.messages });
  expect(app.mock.calls[0][0].messages[0].workflowResults).toEqual(input.message.workflowResults);
  expect(app.mock.calls[0][0].conversation.forwardedResponse).toEqual(input.conversation.forwardedResponse);
  await runner.generate({ conversation: input.conversation });
  const request = api.generate.mock.calls[0][0];
  expect(request.messages[0]).not.toHaveProperty('workflowResults');
  expect(request).not.toHaveProperty('convo');
  expect(request.actions).toEqual([]);
  expect(request.customerIdOrPhoneOrEmail).toBe(input.conversation.$customer);
  await runner.generate();
  expect(api.generate).toHaveBeenCalledTimes(2);
  runner.teardown();
});

test('public full records retain required path identities and exclude private and retired transport fields', () => {
  const { conversation, message } = privateRuntimeEvent();
  const publicMessage = MessageSchema.parse(message);
  const publicConversation = ConversationSchema.parse(conversation);
  expect(publicMessage.id).toBe(message.id);
  expect(publicConversation.$id).toBe(conversation.$id);
  for (const field of ['$workflowActions', 'workflowResults', 'receipt', 'contentEdited', 'channelProps']) {
    expect(publicMessage).not.toHaveProperty(field);
  }
  for (const field of ['$workflow', 'workflow', '$business', '__test', '__testMetadata', 'forwardedResponse', 'userName']) {
    expect(publicConversation).not.toHaveProperty(field);
  }
  expect(publicConversation.channelProps).toEqual({ subject: 'Public subject' });
});

test('actual Spirits entry preserves private state and callbacks while REST callbacks receive public projections', async () => {
  const input = spiritInput();
  const original = clone(input);
  const state = { conversation: {}, messages: new Map(input.messages.map(m => [m.id, clone(m)])) };
  input.onSetConversation = value => { state.conversation = clone(value); };
  input.onUpdateConversation = patch => Object.assign(state.conversation, clone(patch));
  input.onAddMessage = value => state.messages.set(value.id, clone(value));
  input.onUpdateMessage = patch => state.messages.set(patch.id, { ...state.messages.get(patch.id), ...clone(patch) });
  input.workflow = jest.fn(async event => {
    const parsed = WorkflowEventSchema.parse(event);
    expect(parsed.message.workflowResults).toEqual(original.message.workflowResults);
    expect(parsed.conversation.forwardedResponse).toEqual(original.conversation.forwardedResponse);
    return { instructions: 'Synthetic instruction' };
  });
  const result = await Spirits.customer(input);
  expect(state.conversation).toEqual(clone(result.conversation.after));
  expect(state.conversation.workflow).toEqual(original.conversation.workflow);
  expect(state.conversation.forwardedResponse).toEqual(original.conversation.forwardedResponse);
  expect(result.message.after.workflowResults).toEqual(original.message.workflowResults);
  expect(state.messages.get(input.message.id).receipt).toEqual(original.message.receipt);
  expect(input.contextualizer).toHaveBeenCalled();
  expect(input.generator).toHaveBeenCalled();
  expect(input.transformer).toHaveBeenCalled();
  const contextualizerRequest = input.contextualizer.mock.calls[0][0];
  expect(contextualizerRequest.conversation).not.toHaveProperty('forwardedResponse');
  expect(contextualizerRequest.conversation).not.toHaveProperty('workflow');
  for (const request of [contextualizerRequest, input.generator.mock.calls[0][0], input.transformer.mock.calls[0][0]]) {
    for (const message of [...request.messages, ...(request.addedMessages || [])]) {
      expect(message).not.toHaveProperty('workflowResults');
      expect(message).not.toHaveProperty('receipt');
      expect(message).not.toHaveProperty('contentEdited');
      expect(message).not.toHaveProperty('$workflowActions');
    }
  }
});

test('public runPlatform excludes private input and projects App progression out of replies', async () => {
  const input = privateRuntimeEvent();
  const snapshot = clone(input);
  const request = jest.spyOn(Scout9Api.prototype, 'runPlatform').mockResolvedValue({data: [
    {instructions: 'Synthetic'},
    {message: 'Reply', progression: {events: [{eventId: 'start', occurrenceId: 'one', workflowId: 'rental', status: 'started'}]}}
  ]});
  try {
    expect(await run(input, {credential:{key:'synthetic-user-key'}})).toEqual([{instructions: 'Synthetic'}, {message: 'Reply'}]);
    const output = request.mock.calls[0][0];
    expect(output.conversation).not.toHaveProperty('workflow');
    expect(output.conversation).not.toHaveProperty('forwardedResponse');
    expect(output.message).not.toHaveProperty('workflowResults');
    expect(output.messages[0]).not.toHaveProperty('receipt');
    expect(input).toEqual(snapshot);
  } finally {
    request.mockRestore();
  }
});

test('private schemas strip unlisted paths and never infer proofs, receipts, or applicability', () => {
  const event = privateRuntimeEvent();
  const unknown = { ...event.message, unknownPrivate: true, $metricsActionResults: { synthetic: true } };
  const output = RuntimeMessageSchema.parse(unknown);
  expect(output).not.toHaveProperty('unknownPrivate');
  expect(output).not.toHaveProperty('$metricsActionResults');
  expect(RuntimeMessageSchema.parse({ id: 'test_reply', role: 'agent', content: 'Synthetic', time: event.message.time }))
    .not.toHaveProperty('workflowResults');
  const conversation = RuntimeConversationSchema.parse({ ...event.conversation, forwardedResponse: {
    observedAt: event.message.time, source: 'web_chat', $message: 'test_contact' } });
  expect(conversation.forwardedResponse).not.toHaveProperty('proof');
  expect(conversation.workflow.items.legacy).not.toHaveProperty('applicable');
  const reply = WorkflowResponseSchema.parse({ message: event.message });
  expect(reply.message).not.toHaveProperty('receipt');
  expect(reply.message).not.toHaveProperty('workflowResults');
});

test.each([
  '2026-11-10T00:00:00.123456789Z',
  { seconds: 1794268800, nanoseconds: 123456789 },
  { _seconds: 1794268800, _nanoseconds: 123456789 }
])('private timestamp transport preserves existing precision without inventing contact proof: %p', timestamp => {
  const event = privateRuntimeEvent();
  event.conversation.forwardedResponse = timestamp;
  event.message.receipt = { time: timestamp, environment: { type: 'email', status: 'sent' },
    metricsDeliveryScope: { schema_version: 1, user_id: 'test_user',
      provider_message_key: 'b'.repeat(64), status: 'sent' } };
  event.message.contextLoaded = null;
  event.message.ignoreProcess = null;
  const output = WorkflowEventSchema.parse(clone(event));
  expect(output.conversation.forwardedResponse).toEqual(timestamp);
  expect(output.message.receipt).toEqual(event.message.receipt);
  expect(output.message.contextLoaded).toBeNull();
});

test('public transformer round trip retains matched internal Message metadata', async () => {
  const input = spiritInput();
  const internal = { ...clone(input.message), id: 'generated_message', role: 'agent', content: 'Synthetic reply' };
  input.generator.mockResolvedValue({ send: true, messages: [internal] });
  const result = await Spirits.customer(input);
  const outbound = input.transformer.mock.calls[0][0].addedMessages[0];
  const added = result.messages.after.find(message => message.id === outbound.id);
  expect(outbound).not.toHaveProperty('workflowResults');
  expect(added.workflowResults).toEqual(internal.workflowResults);
  expect(added.receipt).toEqual(internal.receipt);
});
