import type { PublicWorkflowResponseSlot, WorkflowFunction, WorkflowProgression } from '@scout9/app';
import type { WorkflowProgression as WireProgression } from '@scout9/admin';
import { WorkflowFunctionSchema, WorkflowResponseSchema, toPublicWorkflowResponse } from '@scout9/app/schemas';

declare const wire: WireProgression;
const progression: WorkflowProgression = wire;
const matchesWire: WireProgression = progression;
const sync: WorkflowFunction = WorkflowFunctionSchema.parse(() => ({progression: matchesWire}));
const async: WorkflowFunction = WorkflowFunctionSchema.parse(async () => [{message:'reply'}, {progression}]);
const response = WorkflowResponseSchema.parse([{message:'reply',progression}]);
const projected = toPublicWorkflowResponse(response);
const slot: PublicWorkflowResponseSlot = Array.isArray(projected) ? projected[0] : projected;
// @ts-expect-error Public run slots omit the report.
slot.progression;
void [sync, async];
