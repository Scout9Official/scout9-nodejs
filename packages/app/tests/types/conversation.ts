import type { Conversation, Message, RuntimeMessage, RuntimeConversation, WorkflowEvent, ConversationWorkflow } from '@scout9/app';
import type { ConversationUpdateRequest, ConversationCreateRequest, ConversationWithId,
  ConversationGetResponse, ScheduleCreateRequest, MessageCreateRequest } from '@scout9/admin';
import { Spirits, type ConversationData, type CustomerSpiritCallbacks, type StatusCallback,
  type CustomerSpiritStateCallbacks } from '@scout9/app/spirits';
import { RuntimeConversationSchema, RuntimeMessageSchema, WorkflowEventSchema, toPublicMessage,
  toPublicConversation, toPublicWorkflowEvent, ConversationCreateRequestSchema,
  ConversationUpdateRequestSchema, RuntimeConversationPatchSchema, RuntimeMessagePatchSchema } from '@scout9/app/schemas';
import type { z } from 'zod';

type Assert<T extends true> = T;
type IsAny<T> = 0 extends (1 & T) ? true : false;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Input = Parameters<typeof Spirits.customer>[0];
type OptionalLogger = Assert<{} extends Pick<Input, 'progress'> ? true : false>;
type TypedLogger = Assert<Equal<IsAny<Input['progress']>, false>>;
type LoggerSignature = Assert<Equal<NonNullable<Input['progress']>, StatusCallback>>;
type NoStoredProgress = Assert<'progress' extends keyof ConversationData ? false : true>;
type PublicBoundary = Assert<'workflow' extends keyof Conversation ? false : true>;
type Verdict = Assert<Equal<NonNullable<ConversationWorkflow['items']>[string]['applicable'], boolean | undefined>>;
type TypedWorkflow = Assert<Equal<IsAny<ConversationWorkflow>, false>>;
type RuntimeState = Assert<Equal<WorkflowEvent['conversation'], RuntimeConversation>>;
type SchemaState = Assert<Equal<z.infer<typeof WorkflowEventSchema>['conversation']['workflow'], ConversationWorkflow | undefined>>;
type RequiredMessageIdentity = Assert<Equal<Message['id'], string>>;
type RequiredConversationIdentity = Assert<Equal<Conversation['$id'], string>>;
type RequiredWithIdIdentity = Assert<Equal<ConversationWithId['$id'], string>>;
type RequiredGetIdentity = Assert<Equal<ConversationGetResponse['$id'], string>>;
type RequiredSchemaMessageId = Assert<Equal<z.infer<typeof RuntimeMessageSchema>['id'], string>>;
type RequiredSchemaConversationId = Assert<Equal<z.infer<typeof RuntimeConversationSchema>['$id'], string>>;
type OptionalCreateId = Assert<Equal<ConversationCreateRequest['$id'], string | undefined>>;
type OptionalScheduleId = Assert<Equal<ScheduleCreateRequest['$id'], string | undefined>>;
type OptionalCreateSchemaId = Assert<Equal<z.infer<typeof ConversationCreateRequestSchema>['$id'], string | undefined>>;
type RequiredUpdateSchemaId = Assert<Equal<z.infer<typeof ConversationUpdateRequestSchema>['$id'], string>>;
type RequiredMessagePatchId = Assert<Equal<z.infer<typeof RuntimeMessagePatchSchema>['id'], string>>;
type NoPublicReceipt = Assert<'workflowResults' extends keyof Message ? false : true>;
type NoPublicContact = Assert<'forwardedResponse' extends keyof Conversation ? false : true>;
type NoPublicWorkflowWrite = Assert<'workflow' extends keyof ConversationUpdateRequest ? false : true>;
type RequiredTargetIdentity = Assert<{} extends Pick<ConversationUpdateRequest, '$id'> ? false : true>;
type NoCustomHtml = Assert<'messageHtml' extends keyof MessageCreateRequest ? false : true>;
type TypedPrivateMessage = Assert<Equal<IsAny<RuntimeMessage['workflowResults']>, false>>;
type TypedPrivateContact = Assert<Equal<IsAny<RuntimeConversation['forwardedResponse']>, false>>;
type EventMessage = Assert<Equal<WorkflowEvent['message'], RuntimeMessage>>;
type EventMessages = Assert<Equal<WorkflowEvent['messages'], RuntimeMessage[]>>;
type SchemaReceipt = Assert<Equal<z.infer<typeof RuntimeMessageSchema>['workflowResults'], RuntimeMessage['workflowResults']>>;
type TypedConversationPatchCallback = Assert<Equal<IsAny<Parameters<NonNullable<CustomerSpiritStateCallbacks['onUpdateConversation']>>[0]>, false>>;
type TypedMessagePatchCallback = Assert<Equal<IsAny<Parameters<NonNullable<CustomerSpiritStateCallbacks['onUpdateMessage']>>[0]>, false>>;

const logger: StatusCallback = (message, level, type, payload) => {};
const callbacks: Pick<CustomerSpiritCallbacks, 'progress'> = {};
callbacks.progress = logger;
// @ts-expect-error progress is a logging callback, not a stored checklist
callbacks.progress = { value: 0, complete: false, items: {} };
// @ts-expect-error logger message must be a string
logger(42);
// @ts-expect-error logger level is a known severity
logger('message', 'debug');

const onUpdate: NonNullable<CustomerSpiritStateCallbacks['onUpdateConversation']> = patch => {
  const verdict: boolean | undefined = patch.workflow?.items?.step.applicable;
};
onUpdate({ workflow: { value: 0, complete: false, items: {
  step: { order: 0, content: 'Synthetic', complete: true, applicable: false },
  legacy: { order: 1, content: 'Legacy', complete: true }
} } });
onUpdate({ workflow: { progression: [{ workflowId: 'rental', occurrenceId: 'quote-a', status: 'started' }] } });
// @ts-expect-error A progression-only record cannot supply a partial checklist.
onUpdate({ workflow: { value: 0, progression: [{ workflowId: 'rental', occurrenceId: 'quote-a', status: 'started' }] } });
// @ts-expect-error A saved progression snapshot must include an occurrence.
onUpdate({ workflow: { progression: [] } });
const parsed: RuntimeConversation = RuntimeConversationSchema.parse({});
const privateMessage: RuntimeMessage = RuntimeMessageSchema.parse({});
const publicMessage: Message = toPublicMessage(privateMessage);
const publicConversation: Conversation = toPublicConversation(parsed);
const publicEvent = toPublicWorkflowEvent({});
type NoPublicEventProof = Assert<'forwardedResponse' extends keyof typeof publicEvent.conversation ? false : true>;
const onMessage: NonNullable<CustomerSpiritStateCallbacks['onUpdateMessage']> = patch => {
  const user: string | undefined = patch.workflowResults?.$user;
};
onMessage({ id: 'test_message', generated: 'static', ignoreProcess: false });
// @ts-expect-error mutable callback patches still need their target identity
onMessage({ ignoreProcess: false });

const create: ConversationCreateRequest = { $agent: 'test_user', $customer: 'test_customer', channel: 'web' };
const createParsed: ConversationCreateRequest = ConversationCreateRequestSchema.parse(create);
const schedule: ScheduleCreateRequest = { ...create, scheduled: '2026-11-10T00:00:00Z', initialMessage: 'Synthetic' };
const update: ConversationUpdateRequest = { $id: 'target', locked: true };
const boundPatch = RuntimeConversationPatchSchema.parse({ locked: true });
// @ts-expect-error a create input without an assigned identity is not a full record
const fullConversation: Conversation = create;
// @ts-expect-error a full Message must contain its document identity
const fullMessage: Message = { role: 'customer', content: 'Synthetic', time: '2026-11-10T00:00:00Z' };
// @ts-expect-error public updates must select their target
const missingTarget: ConversationUpdateRequest = { locked: true };
