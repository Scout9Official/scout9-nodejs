import { z } from 'zod';
import { zId } from './utils.js';
import { CommandSchema } from './commands.js';
import { RuntimeConversationPrivateSchema } from './private-state.js';

export const ConversationContext = z.record(
    z.union([
        z.any(),
        z.string(),
        z.number(),
        z.boolean(),
        z.null(),
        z.array(
            z.union([z.string(), z.number(), z.boolean(), z.null()])
        )
    ])
);

export const ConversationAnticipateSchema = z.object({
    type: z.enum(['did', 'literal', 'context'], {description: 'Determines the runtime to address the next response'}),
    slots: z.record(z.string(), z.array(z.any())),
    did: z.string({description: 'For type \'did\''}).optional(),
    map: z.array(z.object({
        slot: z.string(),
        keywords: z.array(z.string())
    }), {description: 'For literal keywords, this map helps point which slot the keyword matches to'}).optional()
});

export const ConversationChannelPropsSchema = z.object({
    subject: z.string({description: 'Subject line for email-style channels such as Gmail and Outlook'}).optional(),
    platformEmailThreadId: z.string({description: 'Provider thread id used to sync Gmail/Outlook channel messages with this conversation'}).optional(),
    smsMessageSid: z.string({description: 'Twilio message sid that initiated this conversation'}).optional()
});

// Public transport shape. Runtime-owned Workflow state is added separately below.
export const ConversationSchema = z.object({
    $id: zId('Conversation ID', {description: 'Required full-record identity derived from the Conversation document path'}),
    $agent: zId('Conversation Agent ID', {description: 'The user id assigned to this conversation'}),
    $customer: zId('Conversation Customer ID', {description: 'Customer this conversation is with'}),
    initialContexts: z.array(z.string(), {description: 'Initial contexts to load when starting the conversation'})
        .optional(),
    channel: z.enum([
        'web',
        'demo_phone_test',
        'sms_phone',
        'outlook',
        'gmail',
        'iphone',
        'android',
        'teams',
        'discord',
        'whatsapp'
    ]),
    channelProps: ConversationChannelPropsSchema.optional(),
    locked: z.boolean({description: 'Whether automated replies are locked and the conversation requires a policy outcome or manual intervention'}).optional().nullable(),
    lockCode: z.enum(['workflow_stagnation', 'max_lock_attempts', 'runtime_error', 'manual_mode', 'policy_block'], {
        description: 'Machine-readable lock reason'
    }).optional(),
    lockedReason: z.string({description: 'Human-readable locked reason'}).optional().nullable(),
    lockAttempts: z.number({description: 'Number of consecutive workflow/context no-progress attempts'}).optional().nullable(),
    forwardedTo: z.string({description: 'Contact that received a forward handoff'}).optional().nullable(),
    forwarded: z.string({description: 'ISO 8601 datetime string for when the conversation was forwarded'}).optional().nullable(),
    forwardNote: z.string({description: 'Operator or workflow note attached to the forward'}).optional().nullable(),
    initiated: z.string({description: 'ISO 8601 datetime string for when this conversation was initiated'}).optional(),
    intent: z.string({description: 'Detected intent attached at conversation start or first customer message'}).optional().nullable(),
    intentScore: z.number({description: 'Confidence score for the detected intent'}).optional().nullable(),
    read: z.string({description: 'ISO 8601 datetime string for when the account user read this conversation in the app'}).optional(),
    metadata: z.record(z.any(), {description: 'Server-assigned conversation metadata'}).optional(),
    anticipate: ConversationAnticipateSchema.optional(),
    command: CommandSchema.optional(),
    ingress: z.enum(['auto', 'manual', 'app', 'webhook'], {
        description: 'Overrides the Persona Model ingress mode for this conversation'
    }).optional()
});

/** Creation can ask the server to assign identity; this is not a full record. */
export const ConversationCreateRequestSchema = ConversationSchema.extend({
    $id: ConversationSchema.shape.$id.optional(),
    idPrefix: z.string().optional()
});

/** A public REST update selects its target and may supply only changed fields. */
export const ConversationUpdateRequestSchema = ConversationSchema.partial().extend({
    $id: ConversationSchema.shape.$id
});

export const ConversationWorkflowStepRequirementSchema = z.object({
    name: z.string().optional().nullable(),
    condition: z.string()
});

/** Runtime read state only; configured references do not prove Action success. */
export const ConversationWorkflowStepSchema = z.object({
    order: z.number(),
    content: z.string(),
    complete: z.boolean(),
    // Omitted means unknown, independently of completion (including legacy items).
    applicable: z.boolean().optional(),
    requires: z.array(ConversationWorkflowStepRequirementSchema).optional().nullable(),
    tasks: z.array(z.string()).optional().nullable(),
    $workflow: z.string().optional().describe('Frozen Workflow origin, independent of current routing'),
    $result: z.string().optional().describe('Configured Workflow result reference'),
    $source: z.string().optional().describe('Approved result source reference'),
    $action: z.string().optional().describe('Configured Action reference, not execution evidence')
});

export const ConversationWorkflowSchema = z.object({
    value: z.number(),
    complete: z.boolean(),
    items: z.record(ConversationWorkflowStepSchema)
});

/** Workflow event state; does not expand REST create/update inputs or private storage. */
export const RuntimeConversationSchema = ConversationSchema.extend({
    ...RuntimeConversationPrivateSchema.shape,
    $workflow: z.string().optional().describe('Current Workflow routing identifier'),
    workflow: ConversationWorkflowSchema.optional()
});

/** Bound-state callback patch; the receiving runner already selects the record. */
export const RuntimeConversationPatchSchema = RuntimeConversationSchema.partial();

/** Explicit public REST projection; never serialize runtime state by spreading it.
 * @param {unknown} conversation
 */
export const toPublicConversation = (conversation) => ConversationSchema.parse(conversation);
