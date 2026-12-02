/**
 * Detach the mutable records/arrays owned by a turn. Keep immutable domain
 * values (including Firestore Timestamps) as their original class instances.
 * @template T
 * @param {T} value
 * @param {WeakMap<object, object>} [seen]
 * @returns {T}
 */
export function snapshotState(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return /** @type {T} */ (new Date(value.getTime()));
  if (seen.has(value)) return /** @type {T} */ (seen.get(value));
  if (Array.isArray(value)) {
    const copy = [];
    seen.set(value, copy);
    for (const item of value) copy.push(snapshotState(item, seen));
    return /** @type {T} */ (copy);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return value;
  const copy = Object.create(prototype === null ? null : Object.prototype);
  seen.set(value, copy);
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {value: snapshotState(value[key], seen), enumerable: true,
      configurable: true, writable: true});
  }
  return copy;
}
