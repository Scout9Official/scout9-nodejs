// Synthetic runtime state only. The current route differs from the frozen origin.
export function workflowConversation() {
  return {
    $id: 'test_conversation',
    $agent: 'persona_1',
    $customer: 'test_customer',
    channel: 'web',
    $workflow: 'current_route',
    workflow: {
      value: 0.5,
      complete: false,
      items: {
        conditional: {
          order: 0, content: 'Conditional step', complete: false, applicable: false,
          requires: [{ condition: 'Existing condition' }],
          $workflow: 'frozen_origin', $result: 'configured_result',
          $source: 'approved_source', $action: 'configured_action'
        },
        evaluated: { order: 1, content: 'Applicable step', complete: false, applicable: true },
        legacy: { order: 2, content: 'Completed legacy step', complete: true },
        unknown: { order: 3, content: 'Unevaluated step', complete: false }
      }
    }
  };
}

export function workflowEvent() {
  const message = {
    id: 'test_message', role: 'customer', content: 'Synthetic message',
    time: '2026-11-10T00:00:00.000Z'
  };
  return {
    messages: [message], message, conversation: workflowConversation(), context: {},
    agent: { id: 'persona_1' }, customer: { name: 'Test Customer' },
    intent: { current: null, flow: [], initial: null }, stagnationCount: 0
  };
}
