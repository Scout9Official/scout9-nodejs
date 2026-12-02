import {createAdminClient, listOrganizations, requestOptions, safeHttpError} from './cli-api.js';
import {loadCliCredential, loadOppCredential} from './cli-login.js';

// Required and optional operation arguments, excluding Axios options.
const scopedOperations = {
  organization: [1],
  agent: [1], agents: [0, 2], agentRegister: [1], agentUpdate: [1], agentDelete: [1],
  agentsCreate: [1], agentsUpdate: [1], agentsDelete: [0, 1],
  customer: [1, 1], customers: [0, 2], customerCreate: [1], customerUpdate: [1], customerDelete: [1],
  customersCreate: [1], customersUpdate: [1], customersDelete: [0, 1],
  listEntities: [0, 2], deleteCatalogEntity: [1],
  entityCorpus: [1], putEntityCorpus: [2], entitySchema: [1], putEntitySchema: [2],
  entityModel: [1], parseEntityModel: [2], listEntityRows: [1, 5],
  entityRow: [2], putEntityRow: [3], patchEntityRow: [3], deleteEntityRow: [2]
};

function readArguments(operation, data, required, optional = 0) {
  let values;
  try {
    values = data === undefined ? [] : JSON.parse(data);
  } catch {
    throw new Error('Admin arguments must be a JSON array.');
  }
  if (!Array.isArray(values) || values.length < required || values.length > required + optional ||
      values.slice(0, required).some(value => value === null)) {
    throw new Error(`${operation} expects ${required} required and ${optional} optional arguments in a JSON array.`);
  }
  return Array.from({length: required + optional}, (_, index) => values[index] ?? undefined);
}

export async function runAdminOperation(operation, data, signal) {
  if (operation === 'listOrganizations') {
    readArguments(operation, data, 0);
    return {organizations: await listOrganizations(await loadOppCredential(), {signal})};
  }
  if (!Object.hasOwn(scopedOperations, operation)) throw new Error('Unknown Admin operation.');
  const args = readArguments(operation, data, ...scopedOperations[operation]);
  const client = createAdminClient();
  if (typeof client[operation] !== 'function') throw new Error(`The installed Admin SDK lacks ${operation}.`);
  const options = await requestOptions(await loadCliCredential(), signal);
  const response = await client[operation](...args, options).catch(error => {
    throw safeHttpError(error, `Admin ${operation}`);
  });
  return response.data ?? null;
}
