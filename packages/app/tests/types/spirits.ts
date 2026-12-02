import { createPublicBatchTransformer, type SpiritsBatchTransformRequest,
  type SpiritsBatchTransformResponse, type SpiritsBatchTransformer, type TransformerFun,
  type CustomerSpiritCallbacks } from '@scout9/app/spirits';
import type { Message, AgentConfiguration, RuntimeMessage, RuntimeConversation, Conversation } from '@scout9/app';
import type { ForwardRequestForwardOneOfModeEnum, PmtTrainRequest, PmtTransformRequest,
  WorkflowResponseSlotForwardOneOfModeEnum } from '@scout9/admin';

type Assert<T extends true> = T;
type IsAny<T> = 0 extends (1 & T) ? true : false;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type BatchHasNoRequiredSingularMessage = Assert<'message' extends keyof SpiritsBatchTransformRequest ? false : true>;
type TypedBatch = Assert<Equal<IsAny<SpiritsBatchTransformRequest>, false>>;
type TypedResponse = Assert<Equal<IsAny<SpiritsBatchTransformResponse>, false>>;
type TypedItems = Assert<Equal<SpiritsBatchTransformRequest['addedMessages'], Message[]>>;
type TypedUser = Assert<Equal<SpiritsBatchTransformRequest['persona'], AgentConfiguration>>;
type TypedHistory = Assert<Equal<SpiritsBatchTransformRequest['messages'], Message[]>>;
type TypedContext = Assert<Equal<SpiritsBatchTransformRequest['context'], Record<string, unknown>>>;
type TypedStructuredResponse = Assert<Equal<SpiritsBatchTransformResponse['messages'], RuntimeMessage[]>>;
type CallbackBoundary = Assert<Equal<CustomerSpiritCallbacks['transformer'], SpiritsBatchTransformer>>;
type SingularBoundary = Assert<Equal<Parameters<TransformerFun>[0], PmtTransformRequest>>;
type RequiredTrainingUser = Assert<Equal<PmtTrainRequest['persona'], string>>;
type RequiredTransformUser = Assert<Equal<PmtTransformRequest['persona'], string>>;
type StandaloneForwardTiming = Assert<Equal<ForwardRequestForwardOneOfModeEnum, 'immediately' | 'after-reply'>>;
type WorkflowForwardTiming = Assert<Equal<WorkflowResponseSlotForwardOneOfModeEnum, 'immediately'>>;
type RuntimeLegacyHold = Assert<Equal<RuntimeConversation['lockCode'], string | undefined>>;
type PublicKnownHold = Assert<Equal<Extract<Conversation['lockCode'], 'legacy_unknown_code'>, never>>;

const message: Message = { id: 'test_message', role: 'agent', content: 'Synthetic', time: '2026-11-10T00:00:00Z' };
const batch: SpiritsBatchTransformRequest = { addedMessages: [message], persona: { id: 'test_user' },
  customer: 'test_customer', messages: [message], context: { nested: { allowed: true } } };
const internal: SpiritsBatchTransformer = async request => ({ messages: request.addedMessages });
const singular: TransformerFun = async request => ({ message: request.message });
const adapted: SpiritsBatchTransformer = createPublicBatchTransformer(singular);
// @ts-expect-error a batch callback requires structured Messages, not only final text
const badResponse: SpiritsBatchTransformer = async () => ({ message: 'Synthetic' });
// @ts-expect-error a batch request is not the public singular request
const badSingular: PmtTransformRequest = batch;
// @ts-expect-error public endpoint takes a string User ID rather than configuration
const badUser: PmtTransformRequest = { message: 'Synthetic', persona: batch.persona };
