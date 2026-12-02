import { getWorkflowInvocation } from './invocation.js';

export default class MacroGlobals {
  /** @returns {string} */
  static $convo() {
    const { $convo } = MacroGlobals.event();
    if (typeof $convo !== 'string' || !$convo) {
      throw new Error('Missing Conversation ID in Workflow invocation');
    }
    return $convo;
  }

  /** @returns {import('@scout9/app').WorkflowEvent & {$convo: string}} */
  static event() {
    const invocation = getWorkflowInvocation();
    if (!invocation) throw new Error('No active Workflow invocation');
    return invocation.event;
  }
}
