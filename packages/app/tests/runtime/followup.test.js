import { FollowupSchema, WorkflowFunctionSchema, RuntimeWorkflowFunctionSchema } from '../../src/schemas.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';

const forms = ['One', { content: 'One', id: 'one', persist: true },
  ['One', { content: 'Two', id: 'two' }]];

test.each(forms.map(instructions => [instructions]))('Followup parser retains its existing instruction output: %p', instructions => {
  const input = { scheduled: 123, instructions };
  expect(FollowupSchema.parse(input)).toEqual(input);
});

describe.each([['public', WorkflowFunctionSchema], ['private', RuntimeWorkflowFunctionSchema]])
('%s Workflow function parser', (_, schema) => {
  test.each(forms.flatMap(instructions => [[instructions, false], [instructions, true]]))
  ('retains followup form %p with promise=%p', async (instructions, asynchronous) => {
    const response = { followup: { scheduled: 123, instructions } };
    const fn = schema.parse(() => asynchronous ? Promise.resolve(response) : response);
    expect(await fn(privateRuntimeEvent())).toEqual(response);
  });
});
