import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * @typedef {object} WorkflowInvocation
 * @property {import('@scout9/app').WorkflowEvent & {$convo: string}} event
 * @property {import('@scout9/app').EventMacros} [macros]
 * @property {string} [turnToken]
 * @property {boolean} requireTurnToken
 */

// The stock receiver can load ESM while customer code loads the CommonJS
// package. Share the AsyncLocalStorage instance across those entry points.
// Node still owns each invocation's store and its async lifetime.
const invocationKey = Symbol.for('@scout9/app/workflow-invocation/v1');
/** @type {AsyncLocalStorage<{ current?: WorkflowInvocation }>} */
const storage = globalThis[invocationKey] ??= new AsyncLocalStorage();

export function getWorkflowInvocation() {
  const scope = storage.getStore();
  if (scope && !scope.current) throw new Error('The Workflow invocation has finished');
  return scope?.current;
}

/** @param {import('@scout9/app').RuntimeWorkflowResponseSlot | import('@scout9/app').EventMacros} slot */
function serializeSlot(slot) {
  return slot && typeof slot === 'object' && 'toJSON' in slot && typeof slot.toJSON === 'function'
    ? slot.toJSON()
    : slot;
}

/**
 * Run a callback and serialize any returned macro builders in the same scope.
 * @param {import('@scout9/app').WorkflowEvent} event
 * @param {import('@scout9/app').RuntimeWorkflowFunction} callback
 * @param {{turnToken?: string, requireTurnToken?: boolean}} [options]
 * @returns {Promise<import('@scout9/app').RuntimeWorkflowResponseSlot | import('@scout9/app').RuntimeWorkflowResponseSlot[]>}
 */
export async function invokeWorkflow(event, callback, {turnToken, requireTurnToken = false} = {}) {
  const scope = { current: { event: { ...event, $convo: event.conversation.$id }, turnToken, requireTurnToken } };
  return storage.run(scope, async () => {
    try {
      const response = await callback(event);
      if (!Array.isArray(response)) return serializeSlot(response);

      const serialized = new Set();
      return response.flatMap(slot => {
        if (serialized.has(slot)) return [];
        if (slot && typeof slot === 'object' && 'toJSON' in slot && typeof slot.toJSON === 'function') {
          serialized.add(slot);
        }
        return serializeSlot(slot);
      });
    } finally {
      // Detached async work may still see the store. Clear its data and
      // prevent it from falling back to an unrelated macro scope.
      scope.current = undefined;
    }
  });
}
