import { instruct, type Followup, type Instruction, type WorkflowFunction,
  type RuntimeWorkflowFunction, type EventMacros } from '@scout9/app';
import { Spirits } from '@scout9/app/spirits';
import { FollowupSchema, WorkflowFunctionSchema, RuntimeWorkflowFunctionSchema } from '@scout9/app/schemas';

const scalar: EventMacros = instruct('One');
const options: EventMacros = instruct('One', { id: 'one', persist: false });
const strings: EventMacros = instruct(['One', 'Two']);
const objects: EventMacros = instruct([{ content: 'One', id: 'one', persist: true }]);
const mixed: EventMacros = instruct(['One', { content: 'Two', id: 'two', persist: false }]);
const empty: EventMacros = instruct([]);
const chained: EventMacros = instruct('One').instruct(['Two', { content: 'Three', persist: false }]);
// @ts-expect-error instruct does not accept numeric instructions
instruct(123);
// @ts-expect-error array instruction objects require content
instruct([{ id: 'one' }]);

const forms: (Instruction | Instruction[])[] = ['One', { content: 'One', id: 'one', persist: true },
  ['One', { content: 'Two', id: 'two' }]];
for (const instructions of forms) {
  const followup: Followup = { scheduled: 123, instructions };
  const parsedFollowup: Followup = FollowupSchema.parse(followup);
  const publicSync: WorkflowFunction = WorkflowFunctionSchema.parse(() => ({ followup }));
  const publicAsync: WorkflowFunction = WorkflowFunctionSchema.parse(async () => ({ followup }));
  const privateSync: RuntimeWorkflowFunction = RuntimeWorkflowFunctionSchema.parse(() => ({ followup }));
  const privateAsync: RuntimeWorkflowFunction = RuntimeWorkflowFunctionSchema.parse(async () => ({ followup }));
  const syncCallback: Parameters<typeof Spirits.customer>[0]['workflow'] = privateSync;
  const asyncCallback: Parameters<typeof Spirits.customer>[0]['workflow'] = privateAsync;
}

// Middleware's exact consumer assignment: parsed callback, no cast or wrapper.
const fn: RuntimeWorkflowFunction = async () => ({});
const callback: Parameters<typeof Spirits.customer>[0]['workflow'] = RuntimeWorkflowFunctionSchema.parse(fn);
const syncFn: RuntimeWorkflowFunction = () => ({});
const syncCallback: Parameters<typeof Spirits.customer>[0]['workflow'] = RuntimeWorkflowFunctionSchema.parse(syncFn);
