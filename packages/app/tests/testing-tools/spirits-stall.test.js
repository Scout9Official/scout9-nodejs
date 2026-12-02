import { jest } from '@jest/globals';
import { Spirits } from '../../src/testing-tools/spirits.js';
import { RuntimeConversationSchema, RuntimeConversationPatchSchema, mergeRuntimeConversationPatch,
  toPublicConversation } from '../../src/runtime/schemas/conversation.js';
import { spiritsInput } from '../fixtures/spirits-input.js';
import { workflowConversation } from '../fixtures/conversation-workflow.js';

const priorStep = (occurrenceId, fields = {}) => ({
  workflowId: 'rental', occurrenceId, status: 'in_progress', stepId: 'review',
  stepNumber: 2, stepStatus: 'in_progress', furthestStepNumber: 2, completedStepIds: ['draft'], ...fields
});
const event = (eventId, occurrenceId, fields = {}) => ({
  eventId, workflowId: 'rental', occurrenceId, status: 'in_progress', stepId: 'review', stepNumber: 2, ...fields
});
const reply = 'What dates do you need it?';
const report = (...events) => ({message: reply, progression: {events}});
const state = (workflow = undefined) => ({...workflowConversation(), workflow, locked: false, lockAttempts: 3});

async function turn({conversation = state(), context = {}, parsedContext = {}, response = {}, ...overrides} = {}) {
  let stored = structuredClone(conversation);
  const input = spiritsInput({conversation: structuredClone(conversation), context: structuredClone(context),
    onUpdateConversation: jest.fn(patch => {
      stored = mergeRuntimeConversationPatch(stored, structuredClone(patch));
    }), ...overrides});
  input.parser.mockResolvedValue({context: parsedContext, entities: [], contextMessages: []});
  if (overrides.workflow === undefined) input.workflow.mockResolvedValue(response);
  const onError = jest.fn();
  const result = await Spirits.customer(input, onError);
  const reloaded = RuntimeConversationSchema.parse(JSON.parse(JSON.stringify(stored)));
  expect(reloaded.workflow).toEqual(result.conversation.after.workflow);
  expect(reloaded.lockAttempts).toBe(result.conversation.after.lockAttempts);
  return {input, reloaded, result, onError,
    replies: result.messages.after.filter(message => message.role === 'agent').map(message => message.content)};
}

test('private Workflow accepts full checklist, progression-only and combined state, and rejects incomplete or inconsistent records', () => {
  const checklist = workflowConversation().workflow;
  const progression = [priorStep('quote-a')];
  for (const workflow of [checklist, {progression}, {...checklist, progression}]) {
    expect(RuntimeConversationSchema.parse(state(workflow)).workflow).toEqual(workflow);
    expect(RuntimeConversationPatchSchema.parse({workflow})).toEqual({workflow});
    expect(toPublicConversation(state(workflow))).not.toHaveProperty('workflow');
  }
  for (const workflow of [{}, {value: 0, progression}, {progression: []},
    {progression: [...progression, priorStep('quote-a')]},
    {progression: [priorStep('quote-a', {completedStepIds: ['draft', 'draft']})]},
    {progression: [priorStep('quote-a', {stepId: undefined})]},
    {progression: [priorStep('quote-a', {furthestStepNumber: 1})]},
    {progression, failure: {code: 'declined', reason: 'Declined'}},
    {...checklist, progression, complete: true, failure: {code: 'declined', reason: 'Declined'}}]) {
    expect(RuntimeConversationPatchSchema.safeParse({workflow}).success).toBe(false);
  }
});

test('updates interleaved occurrences through save/reload and never forgets an earlier step or unrelated checklist', async () => {
  const checklist = workflowConversation().workflow;
  checklist.items.legacy.completionMessageIds = ['test_message'];
  const untouched = priorStep('quote-c');
  const provided = [priorStep('quote-a'), priorStep('quote-b'), untouched];
  const first = await turn({conversation: state({...checklist, progression: provided}), response: report(
    event('a-3', 'quote-a', {stepId: 'confirm', stepNumber: 3}), event('b-2', 'quote-b'))});
  expect(first.reloaded).toMatchObject({lockAttempts: 3, locked: false});
  expect(first.replies).toEqual([reply]);
  expect(first.reloaded.workflow.progression).toEqual([
    {...priorStep('quote-a'), stepId: 'confirm', stepNumber: 3, furthestStepNumber: 3, stepStatus: undefined},
    provided[1], untouched
  ]);

  const second = await turn({conversation: first.reloaded, response: report(
    event('a-2', 'quote-a'), event('b-3', 'quote-b', {stepId: 'confirm', stepNumber: 3}))});
  expect(second.replies).toEqual([reply]);
  expect(second.reloaded.workflow.progression[0]).toMatchObject({stepNumber: 2, furthestStepNumber: 3});
  expect(second.reloaded.workflow.progression[2]).toEqual(untouched);

  const repeated = await turn({conversation: second.reloaded, response: {
    ...report(event('a-3', 'quote-a', {stepId: 'confirm', stepNumber: 3}),
      event('different-id', 'quote-b', {stepId: 'confirm', stepNumber: 3})),
    message: {content: reply, ignoreTransform: false}
  }});
  expect(repeated.reloaded).toMatchObject({lockAttempts: 4, locked: true, lockCode: 'max_lock_attempts'});
  expect(repeated.replies).toEqual([]);
  expect(repeated.input.transformer).not.toHaveBeenCalled();
  expect(repeated.reloaded.workflow).toMatchObject(checklist);
});

test('records the first completion of the current step, even without a step number, once', async () => {
  const completion = {status: 'completed', stepStatus: 'completed', stepNumber: undefined};
  const initial = state({progression: [priorStep('quote-a', {stepStatus: 'failed'})]});
  const first = await turn({conversation: initial, response: report(event('complete', 'quote-a', completion))});
  expect(first.replies).toEqual([reply]);
  expect(first.reloaded.lockAttempts).toBe(3);
  expect(first.reloaded.workflow.progression[0]).toEqual(priorStep('quote-a', {
    status: 'completed', stepStatus: 'completed', completedStepIds: ['draft', 'review']
  }));
  const repeated = await turn({conversation: first.reloaded, response: report(event('new-id', 'quote-a', completion))});
  expect(repeated.reloaded).toMatchObject({lockAttempts: 4, locked: true});
  expect(repeated.reloaded.workflow).toEqual(first.reloaded.workflow);
  expect(repeated.input.onUpdateConversation.mock.calls.every(([patch]) => !('workflow' in patch))).toBe(true);
});

test('a first explicit completion counts with no position baseline and is retained as evidence', async () => {
  const {reloaded, replies} = await turn({response: report(event('first', 'quote-a', {
    stepNumber: undefined, stepStatus: 'completed'
  }))});
  expect(reloaded.lockAttempts).toBe(3);
  expect(replies).toEqual([reply]);
  expect(reloaded.workflow.progression[0]).toMatchObject({stepId: 'review', completedStepIds: ['review']});
});

test('saves a baseline without advancing and preserves it across omitted reports and checklist rebuilds', async () => {
  const first = await turn({response: report(event('baseline', 'quote-a', {stepId: 'confirm', stepNumber: 3}))});
  expect(first.reloaded).toMatchObject({lockAttempts: 4, locked: true});
  expect(first.reloaded.workflow.progression[0]).toMatchObject({stepId: 'confirm', furthestStepNumber: 3});
  const workflow = jest.fn(async input => {
    input.conversation.workflow = workflowConversation().workflow;
    return {};
  });
  const next = await turn({conversation: first.reloaded, workflow});
  expect(next.reloaded.workflow).toEqual({...workflowConversation().workflow, ...first.reloaded.workflow});
  expect(next.reloaded.lockAttempts).toBe(4);
  expect(next.replies).toEqual([]);
});

test('a Workflow route change keeps Conversation-wide evidence and the previous stall count', async () => {
  const progression = [priorStep('quote-a')];
  const original = state({progression});
  const changed = mergeRuntimeConversationPatch(original, {$workflow: 'new_route', workflow: workflowConversation().workflow});
  expect(changed.workflow.progression).toEqual(progression);
  const {input, reloaded, replies} = await turn({conversation: changed, response: {message: reply}});
  expect(input.workflow.mock.calls[0][0].stagnationCount).toBe(3);
  expect(reloaded).toMatchObject({$workflow: 'new_route', lockAttempts: 4, workflow: {progression}});
  expect(replies).toEqual([]);
});

test('uses the saved comparison even when the checklist callback mutates its Workflow input', async () => {
  const checklist = workflowConversation().workflow;
  const conversation = state({...checklist, progression: [priorStep('quote-a')]});
  const workflow = jest.fn(async ({conversation: evaluated}) => {
    evaluated.workflow.items.evaluated.complete = true;
    evaluated.workflow.progression[0].furthestStepNumber = 99;
    evaluated.workflow.progression[0].completedStepIds.length = 0;
    return report(event('moved', 'quote-a', {stepId: 'confirm', stepNumber: 3}));
  });
  const {reloaded, replies} = await turn({conversation, workflow});
  expect(reloaded.workflow.items.evaluated.complete).toBe(true);
  expect(reloaded.workflow.progression[0]).toMatchObject({furthestStepNumber: 3, completedStepIds: ['draft']});
  expect(reloaded.lockAttempts).toBe(3);
  expect(replies).toEqual([reply]);
});

test.each([
  ['new parser value', {source: 'chat'}, [], 3],
  ['same parser value', {equipment: 'old'}, [], 4],
  ['correction from Workflow', {}, [{equipment: 'updated'}], 3],
  ['Workflow restores parser value', {equipment: 'updated'}, [{equipment: 'old'}], 4],
  ['Workflow patches cancel out', {}, [{equipment: 'updated'}, {equipment: 'old'}], 4]
])('%s uses the net Context and applies each patch in order once', async (_name, parsedContext, patches, attempts) => {
  const onUpdateContext = jest.fn();
  const {reloaded, replies} = await turn({context: {equipment: 'old'}, parsedContext, onUpdateContext,
    response: [{message: reply}, ...patches.map(contextUpsert => ({contextUpsert}))]});
  expect(onUpdateContext.mock.calls).toEqual([parsedContext, ...patches].map(patch => [patch]));
  expect(reloaded.lockAttempts).toBe(attempts);
  expect(replies).toEqual(attempts === 3 ? [reply] : []);
});

test('status and repeated instructions count once and prevent generation on stall four', async () => {
  const {input, reloaded, replies} = await turn({response: [{instructions: ['Ask for dates', 'Ask for dates']},
    {progression: {events: [event('status', 'quote-a', {stepId: undefined, stepNumber: undefined, status: 'started'})]}}]});
  expect(reloaded.lockAttempts).toBe(4);
  expect(input.onUpdateConversation.mock.calls.filter(([patch]) => 'lockAttempts' in patch)).toHaveLength(1);
  expect(input.generator).not.toHaveBeenCalled();
  expect(input.transformer).not.toHaveBeenCalled();
  expect(replies).toEqual([]);
});

test('resetIntent skips the threshold, preserves an existing hold, and never resets when forwarding', async () => {
  const response = {message: reply, resetIntent: true};
  const held = {locked: true, lockCode: 'manual_mode', lockedReason: 'Assigned to human'};
  const reset = await turn({response});
  expect(reset.reloaded).toMatchObject({lockAttempts: 0, locked: false, intent: null, intentScore: null});
  expect(reset.replies).toEqual([reply]);
  const resetHeld = await turn({response, conversation: {...state(), ...held}});
  expect(resetHeld.reloaded).toMatchObject({...held, lockAttempts: 0});
  expect(resetHeld.replies).toEqual([]);
  const forwarded = await turn({response: {...response, forward: true, forwardNote: 'Needs review'}});
  expect(forwarded.result.conversation).toMatchObject({forward: true, forwardNote: 'Needs review'});
  expect(forwarded.reloaded).toMatchObject({lockAttempts: 4, locked: true});
  expect(forwarded.replies).toEqual([]);
});

test('an injected PMT rejection prevents delivery even when accepted Context changed', async () => {
  const response = {message: {content: reply, ignoreTransform: false}, contextUpsert: {equipment: 'confirmed'}};
  const transformer = jest.fn(async () => { throw new Error('Draft rejected by PMT'); });
  const result = await turn({transformer, response});
  expect(result.reloaded).toMatchObject({lockAttempts: 3, locked: true, lockCode: 'runtime_error',
    lockedReason: 'API: Draft rejected by PMT'});
  expect(result.onError).toHaveBeenCalledTimes(1);
  expect(transformer).toHaveBeenCalledTimes(1);
  expect(result.replies).toEqual([]);
  const accepted = await turn({response});
  expect(accepted.input.transformer).toHaveBeenCalledTimes(1);
  expect(accepted.reloaded).toMatchObject({lockAttempts: 3, locked: false});
  expect(accepted.replies).toEqual([reply]);
});
