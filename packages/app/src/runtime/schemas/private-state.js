import { z } from 'zod';

// Portable internal transport, not a Firestore document validator. Object forms
// retain nanosecond precision across JSON; no clock, identity or proof is inferred.
export const RuntimeTimestampSchema = z.union([
  z.string().datetime({ offset: true }),
  z.object({ _seconds: z.number().int(), _nanoseconds: z.number().int().min(0).max(999999999) }),
  z.object({ seconds: z.number().int(), nanoseconds: z.number().int().min(0).max(999999999) })
]);

export const RuntimeContactProofSchema = z.object({
  schemaVersion: z.literal(1),
  actor: z.object({ kind: z.literal('auth_user'), $authUser: z.string(),
    source: z.literal('authenticated_web_callable') }),
  status: z.literal('recorded'),
  handoffAt: RuntimeTimestampSchema
}).describe('Private server-owned receipt transport; parsing does not authenticate the actor');

export const RuntimeForwardedResponseSchema = z.union([
  z.object({ observedAt: RuntimeTimestampSchema, source: z.enum(['forwarded_sms', 'web_chat']),
    $message: z.string(), proof: RuntimeContactProofSchema.optional() }),
  RuntimeTimestampSchema
]);

export const RuntimeConversationPrivateSchema = z.object({
  $business: z.string().optional(),
  __test: z.boolean().optional(),
  __testMetadata: z.object({
    userPhone: z.string(), userName: z.string(), userEmail: z.string().optional(),
    twilioPhone: z.string().optional(), scout9Email: z.string().optional(),
    generationLimit: z.number().optional()
  }).optional(),
  forwardedResponse: RuntimeForwardedResponseSchema.optional(),
  overrideOnCreated: z.boolean().optional(),
  customerEmail: z.string().optional(), customerName: z.string().optional(),
  customerPhone: z.string().optional(), customerPhoto: z.string().optional(),
  userEmail: z.string().optional(), userName: z.string().optional(),
  userPhone: z.string().optional(), userPhoto: z.string().optional()
});

export const RuntimeWorkflowResultMeasurementSchema = z.object({
  $result: z.string(), $source: z.string(), $entity: z.string(), $field: z.string(),
  label: z.string(), desiredDirection: z.enum(['higher', 'lower', 'neutral']).optional(),
  value: z.number().finite(), unit: z.string(), currency: z.string().nullable(),
  aggregation: z.enum(['sum', 'count', 'min', 'max', 'average', 'latest'])
});
const observation = z.object({
  $workflow: z.string(), businessKey: z.string(),
  measurements: z.array(RuntimeWorkflowResultMeasurementSchema)
});
export const RuntimeWorkflowResultsSchema = z.object({
  $user: z.string(),
  observations: z.array(z.discriminatedUnion('kind', [
    observation.extend({ kind: z.literal('context') }),
    observation.extend({ kind: z.literal('action'), action: z.object({
      $action: z.string(), toolCallId: z.string(), observedAt: z.string(),
      $inputMessage: z.string(), ingress: z.enum(['auto', 'manual'])
    }) })
  ]))
}).describe('Private server-owned result transport; capture, size/conflict checks and trust remain server-owned');

const deliveryStatuses = z.enum(['queued', 'sending', 'sent', 'failed', 'delivered', 'undelivered',
  'accepted', 'scheduled', 'read', 'partially_delivered', 'canceled']);
const smsReceipt = z.object({ sid: z.string(), status: z.string(), from: z.string().optional(), to: z.string().optional() });
const receiptFields = z.object({
  time: RuntimeTimestampSchema, contextApplied: z.array(z.string()).optional(),
  error: z.string().optional(), errorCode: z.string().optional(),
  $user: z.string().optional(), providerMessageKey: z.string().optional(),
  deliveryStatus: deliveryStatuses.optional(),
  metricsDeliveryScope: z.object({ schema_version: z.literal(1), user_id: z.string(),
    provider_message_key: z.string(), status: deliveryStatuses }).optional()
});
export const RuntimeMessageReceiptSchema = z.union([
  receiptFields.extend({ channel: z.discriminatedUnion('value', [
    smsReceipt.extend({ value: z.literal('sms_phone') }),
    z.object({ value: z.literal('web') }),
    z.object({ value: z.literal('gmail'), status: z.enum(['sent', 'received']) }),
    z.object({ value: z.literal('sendgrid'), status: z.enum(['sent', 'received']) })
  ]) }),
  receiptFields.extend({ environment: z.union([
    smsReceipt.extend({ type: z.literal('phone') }), z.object({ type: z.literal('web') }),
    z.object({ type: z.literal('email'), status: z.enum(['sent', 'received']) })
  ]) })
]);

export const RuntimeMessagePrivateSchema = z.object({
  $workflowActions: z.array(z.string()).optional(),
  workflowResults: RuntimeWorkflowResultsSchema.optional(),
  channelProps: z.object({ platformMessageId: z.string().optional(), globalMessageId: z.string().optional(),
    smsMessageSid: z.string().optional(), from: z.string().optional(), to: z.string().optional() }).optional(),
  contentEdited: z.string().optional(), contentEditedContext: z.string().optional(),
  contentEditedInsertWorkflowActions: z.array(z.string()).optional(),
  contentEditedPriorTasks: z.array(z.string()).optional(),
  contentEditedRemoveWorkflowActions: z.array(z.string()).optional(),
  contentEditedTask: z.string().optional(), contentEditedTaskLastUpdate: RuntimeTimestampSchema.optional(),
  contextLoaded: RuntimeTimestampSchema.nullable().optional(),
  generated: z.union([z.boolean(), z.literal('static')]).optional(),
  ignoreProcess: z.boolean().nullable().optional(),
  receipt: RuntimeMessageReceiptSchema.optional(), replyTo: z.string().optional()
});
