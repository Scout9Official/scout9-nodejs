import { RuntimeMessageSchema, toPublicMessage } from '../runtime/schemas/message.js';
import { RuntimeMessagePrivateSchema } from '../runtime/schemas/private-state.js';
import { createCompletionUsage, addCompletionUsageFromPayload } from './utils.js';

/** @param {import('../public.d.ts').Message} message */
export function isTransformableMessage(message) {
  return message.role === 'agent' && !message.ignoreTransform && !message.tool_calls?.length;
}

/**
 * Adapt the internal batch callback to the existing public singular endpoint.
 * The adapter owns ID correlation; public response IDs/metadata are not echoes
 * of internal state and are never used to replace it.
 * @param {import('./spirits.js').TransformerFun} transform
 * @returns {import('./spirits.js').SpiritsBatchTransformer}
 */
export function createPublicBatchTransformer(transform) {
  return async request => {
    RuntimeMessageSchema.array().parse(request.addedMessages);
    if (new Set(request.addedMessages.map(message => message.id)).size !== request.addedMessages.length) {
      throw new Error('Batch transformation requires unique Message IDs');
    }
    const messages = [];
    const usage = createCompletionUsage();
    let hasUsage = false;
    try {
      for (const original of request.addedMessages) {
        if (!isTransformableMessage(original)) {
          messages.push(original);
          continue;
        }
        if (!original.content.trim()) throw new Error(`Empty input for Message ${original.id}`);
        const response = await transform({
          message: original.content,
          persona: request.persona.id,
          customer: request.customer,
          messages: request.messages.map(toPublicMessage),
          context: request.context,
          ...(request.model !== undefined ? { model: request.model } : {})
        });
        hasUsage = addCompletionUsageFromPayload(usage, response) || hasUsage;
        if (response?.errors?.length) throw new Error(response.errors.join('; '));
        if (typeof response?.message !== 'string' || !response.message.trim()) {
          throw new Error(`Empty transformation result for Message ${original.id}`);
        }
        messages.push({ ...original, content: response.message,
          contentGenerated: original.contentGenerated ?? original.content,
          contentTransformed: response.message });
      }
    } catch (error) {
      // A failed later call must not erase usage returned by earlier calls.
      throw Object.assign(new Error(error instanceof Error ? error.message : String(error), { cause: error }),
        hasUsage ? { usage } : {});
    }
    return { messages, ...(hasUsage ? { usage } : {}) };
  };
}

/**
 * Validate the complete response before emitting any additions. Reconcile only
 * by ID, retain input order/time/role, and preserve existing private provenance.
 * @param {import('./spirits.js').SpiritsBatchTransformResponse} response
 * @param {import('../public.d.ts').RuntimeMessage[]} originals
 * @returns {import('../public.d.ts').RuntimeMessage[]}
 */
export function reconcileTransformedMessages(response, originals) {
  if (response?.errors?.length) throw new Error(response.errors.join('; '));
  RuntimeMessageSchema.array().parse(response?.messages);
  const returned = response.messages;
  const byId = new Map(returned.map(message => [message.id, message]));
  const originalIds = new Set(originals.map(message => message.id));
  if (returned.length !== originals.length || byId.size !== returned.length || originalIds.size !== originals.length
      || returned.some(message => !originalIds.has(message.id))) {
    throw new Error('Transformation must return exactly one Message per original ID');
  }
  return originals.map(original => {
    if (!isTransformableMessage(original)) return original;
    const transformed = byId.get(original.id);
    if (!transformed.content.trim()) throw new Error(`Empty transformation result for Message ${original.id}`);
    const merged = { ...original, ...toPublicMessage(transformed), id: original.id,
      role: original.role, time: original.time,
      ...(original.mediaUrls !== undefined ? { mediaUrls: original.mediaUrls } : {}),
      contentGenerated: original.contentGenerated ?? original.content,
      contentTransformed: transformed.content };
    for (const key of Object.keys(RuntimeMessagePrivateSchema.shape)) {
      if (!(key in original) && key in transformed) merged[key] = transformed[key];
    }
    return merged;
  });
}
