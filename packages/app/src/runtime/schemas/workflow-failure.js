import { z } from 'zod';

/** Private Workflow-owned outcome; never inferred from sentiment or runtime errors. */
export const ConversationWorkflowFailureSchema = z.object({
  code: z.string().min(1).max(128)
    .refine(value => value.trim().length > 0, 'Workflow failure code must not be blank')
    .refine(value => value !== 'no_contact_by_deadline',
      'No-contact deadline is reserved for the analytical deadline rule'),
  reason: z.string().min(1).max(512)
    .refine(value => value.trim().length > 0, 'Workflow failure reason must not be blank')
}).strict();

/** Private execution command only; absent from public REST/Workflow response slots. */
export const WorkflowFailureCommandSchema = ConversationWorkflowFailureSchema.extend({
  workflowId: z.string().min(1)
    .refine(value => value.trim().length > 0, 'A selected Workflow ID is required')
}).strict();
