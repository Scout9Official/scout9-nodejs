import { workflowEvent } from './conversation-workflow.js';

export function privateRuntimeEvent() {
  const event = workflowEvent();
  const timestamp = { _seconds: 1794268800, _nanoseconds: 123456789 };
  Object.assign(event.conversation, {
    $business: 'test_business', __test: false,
    __testMetadata: { userPhone: 'test_phone', userName: 'Test User', generationLimit: 0,
      userEmail: 'test@example.invalid', twilioPhone: 'test_twilio_phone', scout9Email: 'test_internal_email' },
    forwardedResponse: {
      observedAt: timestamp, source: 'web_chat', $message: 'test_contact_message',
      proof: { schemaVersion: 1, actor: { kind: 'auth_user', $authUser: 'test_auth_user',
        source: 'authenticated_web_callable' }, status: 'recorded', handoffAt: timestamp }
    },
    overrideOnCreated: false,
    customerName: 'Private Customer', customerEmail: 'private_customer@example.invalid',
    customerPhone: 'private_phone', customerPhoto: 'private_customer_photo',
    userName: 'Private User', userEmail: 'private_user@example.invalid',
    userPhone: 'private_user_phone', userPhoto: 'private_user_photo',
    channelProps: { subject: 'Public subject', channelResolutionPath: 'retired_private_path' }
  });
  Object.assign(event.message, {
    $workflowActions: ['configured_action'],
    channelProps: { platformMessageId: 'private_provider_id', globalMessageId: 'private_global_id',
      smsMessageSid: 'private_sid', from: 'private_from', to: 'private_to' },
    contentEdited: 'Private correction', contentEditedContext: 'Private correction context',
    contentEditedInsertWorkflowActions: ['insert_action'], contentEditedPriorTasks: ['prior_task'],
    contentEditedRemoveWorkflowActions: ['remove_action'], contentEditedTask: 'private_task',
    contentEditedTaskLastUpdate: timestamp, contextLoaded: timestamp,
    generated: 'static', ignoreProcess: false, replyTo: 'private_parent',
    receipt: { time: timestamp, contextApplied: ['private_key'], channel: { value: 'web' },
      error: 'Synthetic error', errorCode: 'synthetic_code',
      $user: 'test_user', providerMessageKey: 'a'.repeat(64), deliveryStatus: 'delivered' },
    workflowResults: { $user: 'test_user', observations: [{
      kind: 'action', $workflow: 'frozen_origin', businessKey: 'private_business_key',
      action: { $action: 'configured_action', toolCallId: 'test_tool_call',
        observedAt: '2026-11-10T00:00:00.123456Z', $inputMessage: 'test_message', ingress: 'auto' },
      measurements: [{ $result: 'configured_result', $source: 'approved_source',
        $entity: 'test_entity', $field: 'test_field', label: 'Synthetic', desiredDirection: 'higher',
        value: 0, unit: 'count', currency: null, aggregation: 'count' }]
    }] }
  });
  return event;
}
