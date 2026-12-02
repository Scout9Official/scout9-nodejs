import type { Conversation, ConversationWorkflowStep, RuntimeConversationPatch } from '@scout9/app';
import { CompletionMessageIdsSchema, ConversationWorkflowStepSchema } from '@scout9/app/schemas';
import { z } from 'zod';

type Assert<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type TypedReferences = Assert<Equal<ConversationWorkflowStep['completionMessageIds'], string[] | undefined>>;
type SchemaReferences = Assert<Equal<z.infer<typeof ConversationWorkflowStepSchema>['completionMessageIds'], string[] | undefined>>;
type TypedIds = Assert<Equal<z.infer<typeof CompletionMessageIdsSchema>, string[]>>;
type NoPublicChecklist = Assert<'workflow' extends keyof Conversation ? false : true>;

const step: ConversationWorkflowStep = { order: 0, content: 'Synthetic', complete: true,
  completionMessageIds: ['existing_message'], applicable: true };
const patch: RuntimeConversationPatch = { workflow: { value: 0.5, complete: false, items: { step } } };
// @ts-expect-error references are optional string IDs, not copied Message records
const invalid: ConversationWorkflowStep = { ...step, completionMessageIds: [{ id: 'existing_message' }] };
// @ts-expect-error completion evidence does not widen public Conversation inputs
const publicRecord: Conversation = { $id: 'test', $agent: 'user', $customer: 'customer', channel: 'web', workflow: patch.workflow };
