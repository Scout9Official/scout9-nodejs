/**
 * Builder Macros
 * used to build and guide a application logic in relation to the Scout9 conversation state.
 */
import { Configuration, Scout9Api } from '@scout9/admin';
import { requestOptions } from '../../core/cli-api.js';
import { loadCliCredential } from '../../core/cli-login.js';
import MacroGlobals from './globals.js';
import { getWorkflowInvocation } from './invocation.js';
import { toPublicWorkflowEvent } from '../schemas/workflow.js';

function currentMacroEvent() {
  const convoId = MacroGlobals.$convo();
  const event = MacroGlobals.event();
  if (getWorkflowInvocation().turnToken) return {convoId, event: toPublicWorkflowEvent(event)};
  return { convoId, event: { ...event, conversation: { ...event.conversation, $id: convoId, id: convoId } } };
}

function handleAxiosResponse(res) {
  if (res.status === 200) {
    return res.data;
  }
  throw new Error('Unexpected macro response');
}

async function createMacroClient() {
  const { turnToken, requireTurnToken } = getWorkflowInvocation();
  if (requireTurnToken && !turnToken) throw new Error('Hosted Workflow turn credential is missing');
  const baseOptions = turnToken
    ? {headers: {Authorization: `Bearer ${turnToken}`}, maxRedirects: 0}
    : await requestOptions(await loadCliCredential());
  return new Scout9Api(new Configuration({baseOptions}));
}

/** Keep Axios configuration and response data out of runtime diagnostics. */
function macroRequestFailed(error) {
  const code = error?.response?.status;
  throw Object.assign(new Error(Number.isInteger(code) ? `Macro request failed (HTTP ${code})` : 'Macro request failed'),
    Number.isInteger(code) ? {status: code} : {});
}

/**
 * Util function to prevent macros sending event payloads larger than x kilobytes
 */
function processPayload(payload, maxKb = 250) {
  if ((Buffer.byteLength(JSON.stringify(payload.event), 'utf8') / 1024) > maxKb) {
    const {event, ...rest} = payload; // Remove event from payload, too large
    return rest;
  } else {
    return payload;
  }
}


/**
 * The `did` macro takes a given prompt and infers a binary `true` or `false` result in relation to the prompt's subject actor and the prompt's inquiry.
 * @param {string} prompt
 * @return {Promise<boolean>}
 */
export async function did(prompt) {
  const { convoId, event } = currentMacroEvent();
  const client = await createMacroClient();
  const {value} = await client.did(processPayload({
    prompt,
    convoId,
    event,
    cache: !event.context?.__no_cache
  }))
    .then(handleAxiosResponse)
    .catch(macroRequestFailed);
  return value;
}

/**
 * The `does` macro takes a given prompt and infers a binary `true` or `false` result in relation to the prompt's subject actor and the prompt's inquiry for the given immediate message
 *
 * Only use this if you want to evaluate the latest message, otherwise use did() which uses all messages
 * @param {string} prompt
 * @param {'customer' | 'agent'} [relation]
 * @return {Promise<boolean>}
 */
export async function does(prompt, relation = 'customer') {
  const { convoId, event } = currentMacroEvent();
  const client = await createMacroClient();

  const {value} = await client.does(
    processPayload({
      prompt,
      convoId,
      role: relation,
      event,
      cache: !event.context?.__no_cache
    })
  )
    .then(handleAxiosResponse)
    .catch(macroRequestFailed);
  return value;
}

/**
 * @typedef {import('@scout9/admin').MacroContextInputExamples} ContextExamples
 * @typedef {import('@scout9/admin').MacroContextValue} ContextOutput
 */

/**
 * The `context` macro, similar to the `did` macro, takes a natural statement and checks the entire conversation state and extracts or infers a metadata composition result.
 *
 * @example - inferring what a user requested
 * const response = await context(`What pizzas did the user want to order?`);
 * {
 *   "order": {
 *     "pizzas": [
 *       {"size": "small", "toppings": ["cheese"], quantity: 1}
 *     ]
 *   }
 * }
 *
 * @param {string} prompt - Prompt to infer a context data set to use in your workflow code.
 * @param {ContextExamples} [examples] - Examples to the macro to ensure a consistent data structure.
 * @return {Promise<ContextOutput>}
 */
export async function context(prompt, examples) {
  const { convoId, event } = currentMacroEvent();
  const client = await createMacroClient();
  const {value} = await client.captureContext(
    processPayload({
      prompt,
      examples,
      convoId,
      event,
      cache: !event.context?.__no_cache
    }))
    .then(handleAxiosResponse)
    .catch(macroRequestFailed);
  return value;
}
