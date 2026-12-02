import { Buffer } from 'node:buffer';
import { z } from 'zod';

/** Message identity syntax only; existence/source admission remain server-owned. */
export const CompletionMessageIdsSchema = z.array(z.string().min(1)
  .refine(id => id === id.trim() && id !== '.' && id !== '..' && !id.includes('/')
    && Buffer.byteLength(id, 'utf8') <= 256, 'Invalid supporting Message ID'))
  .min(1).max(4)
  .refine(ids => new Set(ids).size === ids.length, 'Supporting Message IDs must be unique');

/** Count every step-to-Message reference and the UTF-8 JSON of cited steps only.
 * Bounds reject rather than dropping evidence or truncating identifiers.
 * @param {Record<string, {completionMessageIds?: string[]}>} items
 * @returns {boolean}
 */
export function completionReferencesWithinBudget(items) {
  const entries = Object.entries(items)
    .filter(([, step]) => step.completionMessageIds !== undefined)
    .map(([id, step]) => [id, step.completionMessageIds]);
  const references = Object.values(items).reduce((total, step) => total + (step.completionMessageIds?.length ?? 0), 0);
  return references <= 32 && Buffer.byteLength(JSON.stringify(Object.fromEntries(entries)), 'utf8') <= 8192;
}
