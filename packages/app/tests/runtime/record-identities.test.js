import { jest } from '@jest/globals';
import { Scout9Api } from '@scout9/admin';
import { ConversationSchema, MessageSchema, RuntimeConversationSchema, RuntimeMessageSchema,
  ConversationCreateRequestSchema, ConversationUpdateRequestSchema, RuntimeConversationPatchSchema,
  RuntimeMessagePatchSchema, WorkflowEventSchema } from '../../src/schemas.js';
import { Spirits } from '../../src/testing-tools/spirits.js';
import { Scout9Test } from '../../src/testing-tools/dev.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';

describe('full SDK record identities', () => {
  test.each([
    ['public Conversation', ConversationSchema, 'conversation', '$id'],
    ['runtime Conversation', RuntimeConversationSchema, 'conversation', '$id'],
    ['public Message', MessageSchema, 'message', 'id'],
    ['runtime Message', RuntimeMessageSchema, 'message', 'id']
  ])('%s rejects a missing identity and retains a supplied identity', (_, schema, key, id) => {
    const input = privateRuntimeEvent()[key];
    const missing = { ...input };
    delete missing[id];
    expect(schema.safeParse(missing).success).toBe(false);
    expect(schema.parse(input)[id]).toBe(input[id]);
  });

  test.each(['conversation', 'message', 'messages'])('actual Workflow event validation rejects missing %s identity', key => {
    const input = privateRuntimeEvent();
    if (key === 'conversation') delete input.conversation.$id;
    else if (key === 'message') input.message = { ...input.message, id: undefined };
    else input.messages = [{ ...input.message, id: undefined }];
    expect(WorkflowEventSchema.safeParse(input).success).toBe(false);
  });
});

test('creation sends an ID-free request and receives server assignment through the generated client', async () => {
  const input = { $agent: 'test_user', $customer: 'test_customer', channel: 'web', idPrefix: 'test' };
  const payload = ConversationCreateRequestSchema.parse(input);
  expect(payload).not.toHaveProperty('$id');
  const request = jest.fn(async () => ({ data: {
    success: true, id: 'server_assigned', initiated: '2026-11-10T00:00:00.000Z'
  } }));
  const api = new Scout9Api(undefined, 'https://sdk.invalid', { request });
  const response = await api.conversationCreate(payload);
  expect(JSON.parse(request.mock.calls[0][0].data)).toEqual(payload);
  expect(response.data.id).toBe('server_assigned');
  expect(ConversationSchema.parse({ ...payload, $id: response.data.id }).$id).toBe('server_assigned');
  expect(ConversationCreateRequestSchema.parse({ ...input, $id: 'supplied_id' }).$id).toBe('supplied_id');
  expect(ConversationCreateRequestSchema.safeParse({ channel: 'web' }).success).toBe(false);
});

test('REST updates and Message patches require only target identity; bound Conversation patches stay partial', () => {
  expect(ConversationUpdateRequestSchema.parse({ $id: 'target', locked: true }))
    .toEqual({ $id: 'target', locked: true });
  expect(ConversationUpdateRequestSchema.safeParse({ locked: true }).success).toBe(false);
  expect(RuntimeMessagePatchSchema.parse({ id: 'target', ignoreProcess: false }))
    .toEqual({ id: 'target', ignoreProcess: false });
  expect(RuntimeMessagePatchSchema.safeParse({ ignoreProcess: false }).success).toBe(false);
  expect(RuntimeConversationPatchSchema.parse({ lockAttempts: 0 })).toEqual({ lockAttempts: 0 });
  const { workflow } = privateRuntimeEvent().conversation;
  const patch = RuntimeConversationPatchSchema.parse({ workflow });
  expect(patch.workflow.value).toBe(0.5);
  expect(patch.workflow.items.conditional.applicable).toBe(false);
  expect(patch.workflow.items.evaluated.applicable).toBe(true);
  expect(patch.workflow.items.legacy).not.toHaveProperty('applicable');
  expect(patch.workflow.items.conditional.$workflow).toBe('frozen_origin');
});

test.each(['conversation', 'message', 'messages'])('Spirits rejects missing %s identity before callbacks or API work', async key => {
  const input = privateRuntimeEvent();
  input.parser = jest.fn();
  input.onSetConversation = jest.fn();
  if (key === 'conversation') delete input.conversation.$id;
  else if (key === 'message') input.message = { ...input.message, id: undefined };
  else input.messages = [{ ...input.message, id: undefined }];
  await expect(Spirits.customer(input)).rejects.toThrow();
  expect(input.parser).not.toHaveBeenCalled();
  expect(input.onSetConversation).not.toHaveBeenCalled();
});

test('Scout9Test.send rejects a create-only Conversation before parser/API calls', async () => {
  const event = privateRuntimeEvent();
  const create = ConversationCreateRequestSchema.parse(event.conversation);
  delete create.$id;
  const api = { parse: jest.fn() };
  const app = jest.fn();
  const runner = new Scout9Test({ api, app, conversation: create,
    customer: { id: event.conversation.$customer, name: 'Test Customer' },
    project: { agents: [event.agent], entities: [], commands: [], llm: {}, pmt: {} }
  });
  await expect(runner.send('Synthetic', false)).rejects.toThrow();
  expect(api.parse).not.toHaveBeenCalled();
  expect(app).not.toHaveBeenCalled();
  runner.teardown();
});
