import type { Conversation, RuntimeConversation, RuntimeConversationPatch,
  ConversationWorkflowFailure, WorkflowFailureCommand, WorkflowResponseSlot } from '@scout9/app';
import { ConversationWorkflowFailureSchema, WorkflowFailureCommandSchema,
  mergeRuntimeConversationPatch, validateWorkflowFailureCommand } from '@scout9/app/schemas';
import { z } from 'zod';

type Assert<T extends true> = T;
type IsAny<T> = 0 extends (1 & T) ? true : false;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type PrivateFailure = Assert<Equal<NonNullable<RuntimeConversation['workflow']>['failure'], ConversationWorkflowFailure | undefined>>;
type FailureIsTyped = Assert<Equal<IsAny<ConversationWorkflowFailure>, false>>;
type SchemaFailure = Assert<Equal<z.infer<typeof ConversationWorkflowFailureSchema>, ConversationWorkflowFailure>>;
type SchemaCommand = Assert<Equal<z.infer<typeof WorkflowFailureCommandSchema>, WorkflowFailureCommand>>;
type NoPublicWorkflow = Assert<'workflow' extends keyof Conversation ? false : true>;
type NoPublicCommand = Assert<'workflowFailure' extends keyof WorkflowResponseSlot ? false : true>;

const failure: ConversationWorkflowFailure = { code: 'synthetic_rule', reason: 'Synthetic configured outcome' };
const command: WorkflowFailureCommand = { workflowId: 'current_workflow', ...failure };
const conversation: RuntimeConversation = { $id: 'synthetic', $agent: 'user', $customer: 'customer', channel: 'web',
  $workflow: 'current_workflow', workflow: { value: 0, complete: false, items: {}, failure } };
const patch: RuntimeConversationPatch = { workflow: conversation.workflow };
const merged: RuntimeConversation = mergeRuntimeConversationPatch(conversation, patch);
const checked: WorkflowFailureCommand = validateWorkflowFailureCommand(command, conversation);
// @ts-expect-error command must identify the selected Workflow
const unbound: WorkflowFailureCommand = failure;
// @ts-expect-error unknown failure keys are not part of the typed runtime contract
const unknown: ConversationWorkflowFailure = { ...failure, status: 'failed' };
// @ts-expect-error failure is private, absent from the public record
const publicRecord: Conversation = { $id: 'synthetic', $agent: 'user', $customer: 'customer', channel: 'web', workflow: conversation.workflow };
// @ts-expect-error no public response-slot command is implemented
const publicSlot: WorkflowResponseSlot = { workflowFailure: command };
