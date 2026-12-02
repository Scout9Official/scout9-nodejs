import type { RuntimeWorkflowResponseSlot, RuntimeWorkflowResponse, RuntimeWorkflowFunction,
  WorkflowFailureCommand, WorkflowResponseSlot, WorkflowResponse, WorkflowEvent } from '@scout9/app';
import type { CustomerSpiritCallbacks } from '@scout9/app/spirits';
import { RuntimeWorkflowFunctionSchema, RuntimeWorkflowResponseSlotSchema } from '@scout9/app/schemas';
import { z } from 'zod';

type Assert<T extends true> = T;
type IsAny<T> = 0 extends (1 & T) ? true : false;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type TypedCommand = Assert<Equal<RuntimeWorkflowResponseSlot['workflowFailure'], WorkflowFailureCommand | undefined>>;
type CallbackUsesRuntime = Assert<Equal<CustomerSpiritCallbacks['workflow'], RuntimeWorkflowFunction>>;
type TypedResponse = Assert<Equal<IsAny<RuntimeWorkflowResponse>, false>>;
type TypedSchema = Assert<Equal<z.infer<typeof RuntimeWorkflowResponseSlotSchema>['workflowFailure'], WorkflowFailureCommand | undefined>>;
type PublicSeparation = Assert<'workflowFailure' extends keyof WorkflowResponseSlot ? false : true>;
type BoundExistingEvent = Assert<Equal<Parameters<RuntimeWorkflowFunction>[0], WorkflowEvent>>;

const command: WorkflowFailureCommand = { workflowId: 'current_route', code: 'rule', reason: 'Synthetic' };
const slot: RuntimeWorkflowResponseSlot = { workflowFailure: command, instructions: 'Synthetic' };
const single: RuntimeWorkflowFunction = () => slot;
const batch: RuntimeWorkflowFunction = async () => [{ instructions: 'Legacy' }, slot];
const checked = RuntimeWorkflowFunctionSchema.parse(batch);
const legacy: WorkflowResponse = { instructions: 'Legacy' };
const compatible: RuntimeWorkflowResponse = legacy;
// @ts-expect-error private execution commands do not expand the public response slot
const publicSlot: WorkflowResponseSlot = { workflowFailure: command };
// @ts-expect-error private commands still require a bound Workflow ID
const invalidSlot: RuntimeWorkflowResponseSlot = { workflowFailure: { code: 'rule', reason: 'Synthetic' } };
