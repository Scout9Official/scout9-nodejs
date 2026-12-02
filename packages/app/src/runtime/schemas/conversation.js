import { z } from 'zod';
import { zId } from './utils.js';
import { CommandSchema } from './commands.js';
import { RuntimeConversationPrivateSchema } from './private-state.js';
import { ConversationWorkflowFailureSchema, WorkflowFailureCommandSchema } from './workflow-failure.js';
import { CompletionMessageIdsSchema, completionReferencesWithinBudget } from './workflow-step-evidence.js';
import { ConversationWorkflowProgressionSchema } from './workflow-progression.js';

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
    completionMessageIds: CompletionMessageIdsSchema.optional()
        .describe('[Private: runtime] Existing Messages supporting a completed step; not proof of handling provenance or Action success'),
    requires: z.array(ConversationWorkflowStepRequirementSchema).optional().nullable(),
    tasks: z.array(z.string()).optional().nullable(),
    $workflow: z.string().optional().describe('Frozen Workflow origin, independent of current routing'),
    $result: z.string().optional().describe('Configured Workflow result reference'),
    $source: z.string().optional().describe('Approved result source reference'),
    $action: z.string().optional().describe('Configured Action reference, not execution evidence')
}).superRefine((step, context) => {
    if (step.completionMessageIds !== undefined && (!step.complete || step.applicable === false)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['completionMessageIds'],
            message: 'Only completed applicable/unknown steps may retain supporting Messages' });
    }
});

const ConversationWorkflowChecklistSchema = z.object({
    value: z.number(),
    complete: z.boolean(),
    items: z.record(ConversationWorkflowStepSchema),
    failure: ConversationWorkflowFailureSchema.optional()
        .describe('Private Workflow-owned terminal failure; absent means no recorded failure'),
    progression: ConversationWorkflowProgressionSchema.optional()
}).superRefine((workflow, context) => {
    if (!completionReferencesWithinBudget(workflow.items)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['items'],
            message: 'Step completion references exceed the whole-checklist budget' });
    }
    if (workflow.complete && workflow.failure !== undefined) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['failure'],
            message: 'Workflow completion and failure cannot coexist' });
    }
});

export const ConversationWorkflowSchema = z.union([
    ConversationWorkflowChecklistSchema,
    z.object({
        value: z.never().optional(),
        complete: z.never().optional(),
        items: z.never().optional(),
        failure: z.never().optional(),
        progression: ConversationWorkflowProgressionSchema
    })
]);

/** Workflow event state; does not expand REST create/update inputs or private storage. */
export const RuntimeConversationSchema = ConversationSchema.extend({
    lockCode: z.string().optional().describe('Runtime hold reason, including unknown legacy codes; never an automatic release signal'),
    ...RuntimeConversationPrivateSchema.shape,
    $workflow: z.string().optional().describe('Current Workflow routing identifier'),
    workflow: ConversationWorkflowSchema.optional()
});

/** Bound-state callback patch; the receiving runner already selects the record. */
export const RuntimeConversationPatchSchema = RuntimeConversationSchema.partial();

/** Apply a bound shallow state patch without implicitly resetting a terminal outcome.
 * A nested Workflow patch supplies complete checklist or progression state.
 * Validation does not authenticate a callback or authorize a reset/release.
 * @param {import('../../public.d.ts').RuntimeConversation} previous
 * @param {import('../../public.d.ts').RuntimeConversationPatch} patch
 * @returns {import('../../public.d.ts').RuntimeConversation}
 */
export function mergeRuntimeConversationPatch(previous, patch) {
    RuntimeConversationSchema.parse(previous);
    RuntimeConversationPatchSchema.parse(patch);
    const next = { ...previous, ...patch };
    const progression = next.workflow?.progression ?? previous.workflow?.progression;
    // Carry only previously supplied citations for the same still-completed step
    // and frozen references in the same Workflow. Do not invent historical IDs,
    // resurrect removed steps, or transfer citations to a different binding.
    const priorItems = previous.workflow?.items;
    if (previous.$workflow === next.$workflow && priorItems) {
        const hasCitations = Object.values(priorItems).some(step => step.completionMessageIds !== undefined);
        if (!next.workflow?.items && hasCitations) next.workflow = previous.workflow;
        if (next.workflow?.items) {
            let items = next.workflow.items;
            for (const [id, step] of Object.entries(items)) {
                const prior = priorItems[id];
                if (step.completionMessageIds === undefined && prior?.completionMessageIds !== undefined
                    && step.complete && step.applicable !== false
                    && ['$workflow', '$result', '$source', '$action'].every(key => step[key] === prior[key])) {
                    items = { ...items, [id]: { ...step, completionMessageIds: [...prior.completionMessageIds] } };
                }
            }
            if (items !== next.workflow.items) next.workflow = { ...next.workflow, items };
        }
    }
    const failure = previous.workflow?.failure;
    if (failure !== undefined) {
        if (next.$workflow !== previous.$workflow) {
            throw new Error('Cannot switch a failed Workflow without an authorized reset');
        }
        if (next.workflow?.complete) {
            throw new Error('Workflow completion cannot replace terminal failure');
        }
        const supplied = next.workflow?.failure;
        if (supplied !== undefined && (supplied.code !== failure.code || supplied.reason !== failure.reason)) {
            throw new Error('Cannot replace terminal Workflow failure without an authorized reset');
        }
        next.workflow = next.workflow?.items ? { ...next.workflow, failure } : previous.workflow;
    }
    if (progression && next.workflow?.progression !== progression) {
        next.workflow = { ...next.workflow, progression };
    }
    RuntimeConversationSchema.parse(next);
    // Retain original transport/domain values rather than replacing them with Zod clones.
    return next;
}

/** Validate the internal command against full, server-bound current state.
 * This validator does not apply/persist a failure or provide caller authorization.
 * @param {unknown} command
 * @param {import('../../public.d.ts').RuntimeConversation} conversation
 * @returns {import('../../public.d.ts').WorkflowFailureCommand}
 */
export function validateWorkflowFailureCommand(command, conversation) {
    const parsed = WorkflowFailureCommandSchema.parse(command);
    const bound = RuntimeConversationSchema.parse(conversation);
    if (!bound.$workflow?.trim() || !bound.workflow?.items || parsed.workflowId !== bound.$workflow) {
        throw new Error('Workflow failure command must match the bound current Workflow');
    }
    if (bound.workflow.complete) {
        throw new Error('A completed Workflow cannot fail');
    }
    const existing = bound.workflow.failure;
    if (existing && (existing.code !== parsed.code || existing.reason !== parsed.reason)) {
        throw new Error('Workflow failure command contradicts the recorded terminal outcome');
    }
    return parsed;
}

/** Explicit public REST projection; never serialize runtime state by spreading it.
 * @param {unknown} conversation
 */
export const toPublicConversation = (conversation) => {
    const projected = ConversationSchema.omit({ lockCode: true }).parse(conversation);
    const code = ConversationSchema.shape.lockCode.safeParse(Reflect.get(conversation, 'lockCode'));
    return { ...projected, ...(code.success && code.data !== undefined ? { lockCode: code.data } : {}) };
};
