import { Configuration, Scout9Api } from '@scout9/admin';
import { WorkflowEventSchema, toPublicWorkflowEvent, toPublicWorkflowResponse } from '../runtime/index.js';
import { simplifyError } from '../utils/error.js';
import { requestOptions, safeHttpError } from './cli-api.js';
import { loadCliCredential } from './cli-login.js';

/**
 * Run a Workflow event through the public OPP API.
 *
 * @param {WorkflowEvent} event - every workflow receives an event object
 * @param {Object} options
 * @param {string} options.eventSource - the source path of the event
 * @returns {Promise<import('@scout9/app').PublicWorkflowResponse>}
 */
export async function run(event, {eventSource, credential, client, signal} = {}) {
  const result = WorkflowEventSchema.safeParse(event);
  if (!result.success) {
    const label = eventSource ? `Invalid Workflow event in ${eventSource}` : 'Invalid Workflow event';
    throw simplifyError(result.error, label);
  }
  const scout9 = client ?? new Scout9Api(new Configuration());
  const options = await requestOptions(credential ?? await loadCliCredential(), signal);
  const response = await scout9.runPlatform(toPublicWorkflowEvent(result.data), options)
    .catch(error => { throw safeHttpError(error, 'Public Workflow run'); });
  return toPublicWorkflowResponse(response.data);
}
