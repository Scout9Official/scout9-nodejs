import { z } from 'zod';

const boundedText = (min, max) => z.string().refine(value => {
  const length = Array.from(value).length;
  return length >= min && length <= max;
}, {message: `Expected ${min}–${max} characters`});
const progressionId = boundedText(1, 128);
const stepIndex = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const position = {
  occurrenceId: progressionId,
  workflowId: progressionId,
  status: z.enum(['started', 'in_progress', 'completed', 'failed']),
  stepId: progressionId.optional(),
  stepNumber: stepIndex.optional(),
  stepStatus: z.enum(['in_progress', 'completed', 'failed', 'not_completed']).optional()
};

export const WorkflowProgressionEventSchema = z.object({
  ...position,
  eventId: progressionId,
  workflowLabel: boundedText(1, 160).optional(),
  stepLabel: boundedText(1, 160).optional(),
  stepCount: stepIndex.optional(),
  percentComplete: z.number().min(0).max(100).optional(),
  failureCode: progressionId.optional(),
  failureReason: boundedText(0, 512).optional()
}).strict().superRefine((event, ctx) => {
  if (event.stepId === undefined && [event.stepLabel, event.stepNumber, event.stepCount, event.stepStatus].some(value => value !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['stepId'], message: 'stepId is required when reporting step fields'});
  }
  if (event.status !== 'failed' && (event.failureCode !== undefined || event.failureReason !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['status'], message: 'Failure metadata requires a failed Workflow outcome'});
  }
});

export const WorkflowProgressionSchema = z.object({
  events: z.array(WorkflowProgressionEventSchema).min(1)
}).strict();

/** @param {{workflowId: string, occurrenceId: string}} entry */
export const workflowOccurrenceKey = ({workflowId, occurrenceId}) => JSON.stringify([workflowId, occurrenceId]);

const WorkflowOccurrenceSnapshotSchema = z.object({
  ...position,
  furthestStepNumber: stepIndex.optional(),
  completedStepIds: z.array(progressionId)
    .refine(ids => new Set(ids).size === ids.length, 'Expected unique completed step IDs').optional()
}).strict().superRefine((entry, ctx) => {
  if (entry.stepId === undefined && (entry.stepNumber !== undefined || entry.stepStatus !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['stepId'], message: 'stepId is required when storing step fields'});
  }
  if (entry.stepNumber !== undefined && entry.furthestStepNumber !== undefined && entry.stepNumber > entry.furthestStepNumber) {
    ctx.addIssue({code: 'custom', path: ['furthestStepNumber'], message: 'Furthest step must include the current position'});
  }
});

export const ConversationWorkflowProgressionSchema = z.array(WorkflowOccurrenceSnapshotSchema).nonempty()
  .refine(entries => new Set(entries.map(workflowOccurrenceKey)).size === entries.length,
    'Expected unique Workflow and occurrence pairs')
  .describe('[Private: runtime] Saved progression for each reported Workflow occurrence');
