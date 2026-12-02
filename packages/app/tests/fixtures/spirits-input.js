import { jest } from '@jest/globals';
import { privateRuntimeEvent } from './private-runtime.js';

export function spiritsInput(overrides = {}) {
  const event = privateRuntimeEvent();
  let sequence = 0;
  return {
    ...event, customer: { ...event.customer, id: event.conversation.$customer },
    config: { agents: [event.agent], entities: [], commands: [], llm: {}, pmt: {} },
    parser: jest.fn(async () => ({ intent: 'synthetic', intentScore: 0.5,
      context: {}, entities: [], contextMessages: [] })),
    contextualizer: jest.fn(async () => []),
    workflow: jest.fn(async () => ({ instructions: 'Synthetic instruction' })),
    generator: jest.fn(async () => ({ send: true, messages: [{ id: `draft_${++sequence}`,
      role: 'agent', content: 'Synthetic reply', time: '2026-11-10T00:01:00.000Z' }] })),
    transformer: jest.fn(async request => ({ messages: request.addedMessages })),
    progress: jest.fn(), idGenerator: prefix => `${prefix}_${++sequence}`,
    ...overrides
  };
}
