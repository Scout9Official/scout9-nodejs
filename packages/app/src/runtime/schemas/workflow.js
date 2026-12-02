'use strict';

import { z } from 'zod';
import { zId } from './utils.js';
import { AgentConfigurationSchema, CustomerSchema } from './users.js';
import { MessageSchema, RuntimeMessageSchema } from './message.js';
import { ConversationContext, ConversationSchema, RuntimeConversationSchema, toPublicConversation } from './conversation.js';
import { WorkflowFailureCommandSchema } from './workflow-failure.js';
import { WorkflowProgressionSchema } from './workflow-progression.js';

export { WorkflowProgressionEventSchema, WorkflowProgressionSchema } from './workflow-progression.js';


export const ForwardSchema = z.union([
  z.boolean(),
  z.string(),
  z.object({
    to: z.string().optional(),
    mode: z.literal('immediately').optional(),
    note: z.string({description: 'Note to provide to the agent'}).optional()
  })
], {description: 'Forward input information of a conversation'});


export const InstructionObjectSchema = z.object({
  id: zId('Instruction ID')
    .describe('Unique ID for the instruction, this is used to remove the instruction later')
    .optional(),
  persist: z.boolean()
    .describe(
      'if true, the instruction persists the conversation, if false the instruction will only last for 1 auto reply')
    .default(true)
    .optional(),
  content: z.string()
});

export const WorkflowResponseMessageApiRequest = z.object({
  uri: z.string(),
  data: z.any().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  method: z.enum(['GET', 'POST', 'PUT']).optional()
});

/**
 * If its a string, it will be sent as a static string.
 * If it's a object or WorkflowResponseMessageAPI - it will use
 */
export const WorkflowResponseMessage = z.union([
  z.string(),

  /**
   * An api call that should be called later, must return a string or {message: string}
   */
  WorkflowResponseMessageApiRequest
]);


/**
 * The intended response provided by the WorkflowResponseMessageApiRequest
 */
export const WorkflowResponseMessageApiResponse = z.union([
  z.string(),
  z.object({
    message: z.string()
  }),
  z.object({
    text: z.string()
  }),
  z.object({
    data: z.object({
      message: z.string()
    })
  }),
  z.object({
    data: z.object({
      text: z.string()
    })
  })
]);

/**
 * The workflow response object slot
 */
export const InstructionSchema = z.union([
  z.string(),
  InstructionObjectSchema,
  z.array(z.union([z.string(), InstructionObjectSchema]))
]);

/**
 * Base follow up schema to follow up with the client
 */
export const FollowupBaseSchema = z.object({
  scheduled: z.number(),
  cancelIf: ConversationContext.optional(),
  overrideLock: z.boolean({description: 'This will still run even if the conversation is locked, defaults to false'})
    .optional()
});

/**
 * Data used to automatically follow up with the client in the future
 */
export const FollowupSchema = z.union([
  FollowupBaseSchema.extend({
    message: z.string({description: 'Manual message sent to client'})
  }),
  FollowupBaseSchema.extend({
    instructions: InstructionSchema
  })
]);


export const WorkflowConfigurationSchema = z.object({
  entities: z.array(
    zId('Workflow Folder', z.string()),
    {description: 'Workflow id association, used to handle route params'}
  )
    .min(1, 'Must have at least 1 entity')
    .max(15, 'Cannot have more than 15 entity paths'),
  entity: zId('Workflow Folder', z.string())
});

export const WorkflowsConfigurationSchema = z.array(WorkflowConfigurationSchema);

export const IntentWorkflowEventSchema = z.object({
  current: z.string().nullable(),
  flow: z.array(z.string()),
  initial: z.string().nullable()
});

export const WorkflowEventSchema = z.object({
  messages: z.array(RuntimeMessageSchema),
  conversation: RuntimeConversationSchema,
  context: z.any(),
  message: RuntimeMessageSchema,
  agent: AgentConfigurationSchema.omit({
    transcripts: true,
    audios: true,
    includedLocations: true,
    excludedLocations: true,
    model: true,
    context: true,
    pmt: true
  }),
  customer: CustomerSchema,
  intent: IntentWorkflowEventSchema,
  stagnationCount: z.number(),
  note: z.string({description: 'Any developer notes to provide'}).optional()
});

/** Public REST event projection; internal Workflow entry points use WorkflowEventSchema. */
export const PublicWorkflowEventSchema = WorkflowEventSchema.extend({
  conversation: ConversationSchema,
  messages: z.array(MessageSchema),
  message: MessageSchema
});

const WorkflowEventProjectionSchema = PublicWorkflowEventSchema.extend({
  conversation: z.unknown().transform(toPublicConversation)
});

/** @param {unknown} event */
export const toPublicWorkflowEvent = event => WorkflowEventProjectionSchema.parse(event);

export const DirectMessageSchema = MessageSchema.partial().omit({id: true, entities: true, time: true, role: true});

export const CompletionUsageSchema = z.object({
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
  total_tokens: z.number(),
  completion_tokens_details: z.object({
    accepted_prediction_tokens: z.number().optional(),
    audio_tokens: z.number().optional(),
    reasoning_tokens: z.number().optional(),
    rejected_prediction_tokens: z.number().optional(),
  }).optional(),
  prompt_tokens_details: z.object({
    audio_tokens: z.number().optional(),
    cached_tokens: z.number().optional(),
  }).optional(),
});

/**
 * The workflow response object slot
 */
export const WorkflowResponseSlotBaseSchema = z.object({
  contextUpsert: ConversationContext.optional(),
  followup: FollowupSchema.optional(),
  forward: ForwardSchema.optional(),
  forwardNote: z.string({description: 'Note to provide to the agent, recommend using forward object api instead'})
    .optional(),
  instructions: InstructionSchema.optional(),
  message: z.union([z.string(), DirectMessageSchema]).optional(),
  removeInstructions: z.array(z.string()).optional(),
  resetIntent: z.boolean().optional(),
  secondsDelay: z.number().optional(),
  scheduled: z.number().optional(),
  usage: CompletionUsageSchema.optional(),
});


const deleteSchema = z.object({
  entityType: z.string(),
  entityRecordId: z.string(),
  method: z.literal('delete')
});

const mutateSchema = z.object({
  entityType: z.string(),
  entityRecordId: z.string(),
  method: z.literal('mutate'),
  fields: z.record(
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.literal('#remove'),
      z.literal('#delete')
    ])
  )
});

export const EntityContextUpsertSchema = z.discriminatedUnion('method', [
  deleteSchema,
  mutateSchema
], {description: 'Metadata to provide a atomic transaction on a entity context record\n * @ingress auto/manual only'});

/**
 * The workflow response object slot
 */
export const DeferredWorkflowSlotSchema = WorkflowResponseSlotBaseSchema.extend({
  progression: z.never().optional()
});

export const WorkflowResponseSlotSchema = WorkflowResponseSlotBaseSchema.extend({
  progression: WorkflowProgressionSchema.optional(),
  anticipate: z.union([
    z.object({
      did: z.string({description: 'The prompt to check if true or false'}),
      yes: DeferredWorkflowSlotSchema,
      no: DeferredWorkflowSlotSchema
    }),
    z.array(DeferredWorkflowSlotSchema.extend({
      keywords: z.array(z.string()).min(1).max(20)
    }))
  ]).optional(),

  entityContextUpsert: z.array(EntityContextUpsertSchema).optional(),

  tasks: z.array(z.string({description: '@ingress=auto/manual only, If provided, it will send the user\'s workflow tasks to the PMT to execute custom business logic'}))
    .optional()
});

/**
 * The workflow response to send in any given workflow
 */
/** @param {Array<{progression?: unknown}>} slots @param {import('zod').RefinementCtx} ctx */
function checkResponseProgression(slots, ctx) {
  if (slots.filter(slot => slot.progression !== undefined).length > 1) {
    ctx.addIssue({code: 'custom', message: 'Only one top-level Workflow slot may report progression'});
  }
}

export const WorkflowResponseSchema = z.union([
  WorkflowResponseSlotSchema,
  z.array(WorkflowResponseSlotSchema).superRefine(checkResponseProgression)
]);

export const PublicWorkflowResponseSlotSchema = WorkflowResponseSlotSchema.omit({progression: true});
export const PublicWorkflowResponseSchema = z.union([
  PublicWorkflowResponseSlotSchema,
  z.array(PublicWorkflowResponseSlotSchema)
]);

/** @param {unknown} response */
export const toPublicWorkflowResponse = response => PublicWorkflowResponseSchema.parse(response);

export const WorkflowFunctionSchema = z.function()
  .args(WorkflowEventSchema)
  .returns(z.union([
    z.promise(WorkflowResponseSchema),
    WorkflowResponseSchema
  ]));

/** Private execution response; never substitute for public REST response parsing. */
export const RuntimeWorkflowResponseSlotSchema = WorkflowResponseSlotSchema.extend({
  workflowFailure: WorkflowFailureCommandSchema.optional()
});

export const RuntimeWorkflowResponseSchema = z.union([
  RuntimeWorkflowResponseSlotSchema,
  z.array(RuntimeWorkflowResponseSlotSchema).superRefine(checkResponseProgression)
]);

/** Existing internal event binding, with a separately typed private response. */
export const RuntimeWorkflowFunctionSchema = z.function()
  .args(WorkflowEventSchema)
  .returns(z.union([
    z.promise(RuntimeWorkflowResponseSchema),
    RuntimeWorkflowResponseSchema
  ]));
