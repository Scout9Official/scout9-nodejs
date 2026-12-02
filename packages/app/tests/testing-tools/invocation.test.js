import { invokeWorkflow } from '../../src/testing-tools/spirits.js';
import { Scout9Test } from '../../src/testing-tools/dev.js';
import { instruct, instructSafe, reply } from '../../src/runtime/macros/event.js';
import { workflowEvent } from '../fixtures/conversation-workflow.js';

test('Scout9Test.workflow gives overlapping sync and async callbacks independent macro scopes', async () => {
  const {message: _a, ...a} = workflowEvent();
  const {message: _b, ...b} = workflowEvent();
  a.conversation.$id = 'conversation-a';
  b.conversation.$id = 'conversation-b';
  a.stagnationCount = 0;
  b.stagnationCount = 5;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const runner = new Scout9Test({app: event => {
    if (event.conversation.$id === 'conversation-b') return instructSafe('No next step');
    reply('First');
    return wait.then(() => instructSafe('Second'));
  }});
  const first = runner.workflow('First', a);
  const second = await runner.workflow('Second', b);
  release();
  const note = 'Instruct Exceeds event.stagnationCount >= 2: No next step';
  expect(second).toEqual([{forward:{note},forwardNote:note}]);
  expect(await first).toEqual([{message:'First'},{instructions:{content:'Second'}}]);
});

test('an abandoned async task cannot append slots to a later invocation', async () => {
  let resume;
  const deferred = new Promise(resolve => { resume = resolve; });
  let detached;
  await expect(invokeWorkflow(workflowEvent(), () => {
    detached = deferred.then(() => reply('Stale'));
    instruct('Discarded');
    throw new Error('Synthetic exception');
  })).rejects.toThrow('Synthetic exception');
  const rejected = expect(detached).rejects.toThrow('invocation has finished');
  const payload = await invokeWorkflow(workflowEvent(), async () => {
    resume();
    await rejected;
    const macros = reply('Current');
    return [macros, {instructions:'Standalone'}, macros];
  });
  expect(payload).toEqual([{message:'Current'},{instructions:'Standalone'}]);
});
