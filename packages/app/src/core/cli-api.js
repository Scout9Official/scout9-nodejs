import { File } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Configuration, Scout9Api } from '@scout9/admin';
import { z } from 'zod';

const opaqueId = z.string().min(1).max(128);
const dateTime = z.string().datetime({offset: true});
const headerValue = z.string().min(1).refine(value => !/[^\x21-\x7e]|,/.test(value));
export const organizationIdSchema = opaqueId.refine(id => headerValue.safeParse(id).success &&
  !id.includes('/') && id !== '.' && id !== '..');
const refreshTokenSchema = z.string().min(1).max(4096).refine(token => !/\s/.test(token));

export const cliSessionSchema = z.object({
  accessToken: headerValue,
  refreshToken: refreshTokenSchema,
  expiresAt: dateTime,
  userId: opaqueId
}).strict();
export const storedCliSessionSchema = cliSessionSchema.pick({userId: true, refreshToken: true});
const organizationsSchema = z.object({organizations: z.array(z.object({id: organizationIdSchema, name: z.string()}))});

const operationSchema = z.object({
  operationId: opaqueId,
  kind: z.literal('deploy'),
  organizationId: opaqueId,
  userId: opaqueId,
  status: z.enum(['queued', 'building', 'verifying', 'activating', 'activated', 'failed']),
  createdAt: dateTime,
  updatedAt: dateTime,
  releaseId: opaqueId.optional(),
  previousReleaseId: opaqueId.optional(),
  error: z.object({code: z.string(), message: z.string()}).optional()
});

/** @typedef {{userId: string, organizationId?: string, getAccessToken: (signal?: AbortSignal) => Promise<string>}} OppCliCredential */
/** @typedef {{key: string} | OppCliCredential} CliCredential */

function requireId(value, label) {
  if (!opaqueId.safeParse(value).success) throw new Error(`${label} must contain 1 to 128 characters`);
  return value;
}

function requireKey(value) {
  if (typeof value !== 'string' || value.length > 128 || !headerValue.safeParse(value).success) {
    throw new Error('Idempotency key must contain 1 to 128 visible header characters');
  }
  return value;
}

function transportOptions(token, organizationId, signal, timeout = 30000) {
  return {headers: {Authorization: token === undefined ? undefined : `Bearer ${token}`,
    'X-Organization-Id': organizationId}, signal, timeout, maxRedirects: 0};
}

/** Build per-request authorization without inheriting SDK defaults. @param {CliCredential} credential */
export async function requestOptions(credential, signal, timeout) {
  if ('key' in credential) {
    if (!headerValue.safeParse(credential.key).success) throw new Error('Invalid User API key');
    return transportOptions(credential.key, undefined, signal, timeout);
  }
  if (!organizationIdSchema.safeParse(credential.organizationId).success) {
    throw new Error('Select an Organization with scout9 use. Run scout9 admin listOrganizations to list your choices.');
  }
  return transportOptions(await accessToken(credential, signal), credential.organizationId, signal, timeout);
}

async function accessToken(credential, signal) {
  if (typeof credential?.getAccessToken !== 'function') throw new Error('Run scout9 login to sign in to OPP.');
  const token = await credential.getAccessToken(signal);
  if (!headerValue.safeParse(token).success) throw new Error('OPP returned an invalid access credential.');
  return token;
}

export function createAdminClient({basePath, transport, proxy} = {}) {
  return new Scout9Api(new Configuration({basePath, formDataCtor: FormData,
    baseOptions: transport ? {transport, proxy: false} : proxy === false ? {proxy: false} : undefined}));
}

export function safeHttpError(error, action) {
  const status = error?.response?.status;
  const hint = status === 401 ? ', credentials were rejected' : status === 403 ? ', access denied' : '';
  return new Error(Number.isInteger(status) ? `${action} failed (HTTP ${status}${hint})` : `${action} did not receive a valid HTTP response`);
}

/** @param {import('@scout9/admin').CliLoginExchangeRequest} payload */
export async function exchangeLogin(payload, {client = createAdminClient(), signal} = {}) {
  if (typeof client.exchangeCliLogin !== 'function') throw new Error('The installed Admin SDK lacks the CLI login method');
  const options = transportOptions(undefined, undefined, signal);
  const response = await client.exchangeCliLogin(payload, options).catch(error => {
    throw safeHttpError(error, 'Login exchange');
  });
  return requireCliSession(response.data);
}

export function requireCliSession(data) {
  const session = cliSessionSchema.safeParse(data);
  if (!session.success || Date.parse(session.data.expiresAt) <= Date.now()) {
    throw new Error('OPP did not return a usable CLI session. Contact your OPP administrator.');
  }
  return session.data;
}

/** @param {import('@scout9/admin').CliLoginRefreshRequest} payload */
export async function refreshLogin(payload, {client = createAdminClient(), signal} = {}) {
  if (typeof client.refreshCliLogin !== 'function') throw new Error('The installed Admin SDK lacks the CLI renewal method');
  const response = await client.refreshCliLogin(payload, transportOptions(undefined, undefined, signal)).catch(error => {
    if (error?.response?.status === 401) throw new Error('Your OPP session could not be renewed. Run scout9 login again.');
    throw safeHttpError(error, 'OPP session renewal');
  });
  return requireCliSession(response.data);
}

/** @param {OppCliCredential} credential */
export async function listOrganizations(credential, {client = createAdminClient(), signal} = {}) {
  if (typeof client.listOrganizations !== 'function') throw new Error('The installed Admin SDK lacks Organization discovery');
  const options = transportOptions(await accessToken(credential, signal), undefined, signal);
  const response = await client.listOrganizations(options).catch(error => {
    throw safeHttpError(error, 'Organization discovery');
  });
  const result = organizationsSchema.safeParse(response.data);
  if (!result.success || new Set(result.data.organizations.map(item => item.id)).size !== result.data.organizations.length) {
    throw new Error('Organization discovery returned an invalid list');
  }
  return result.data.organizations;
}

function parseOperation(response, expected = {}) {
  const result = operationSchema.safeParse(response.data);
  if (!result.success) throw new Error('The platform returned an invalid release operation');
  const operation = result.data;
  for (const field of ['operationId', 'kind', 'organizationId', 'userId', 'releaseId']) {
    if (expected[field] !== undefined && operation[field] !== expected[field]) {
      throw new Error(`The release operation returned an unexpected ${field}`);
    }
  }
  if (operation.status === 'activated' && !operation.releaseId) {
    throw new Error('The platform reported activation without a release ID');
  }
  return operation;
}

/** @param {CliCredential} credential */
export function createReleaseClient(credential, {client = createAdminClient(), basePath, transport} = {}) {
  if (basePath || transport) client = createAdminClient({basePath, transport});
  if (!credential) throw new Error('Run scout9 login or supply a User-bound API key');
  if (typeof client.platformUpload !== 'function' || typeof client.platformDeployment !== 'function') {
    throw new Error('The installed Admin SDK lacks the managed App release methods');
  }
  const scope = 'key' in credential ? {} : {organizationId: credential.organizationId, userId: credential.userId};

  async function submit(idempotencyKey, signal, request) {
    requireKey(idempotencyKey);
    const options = await requestOptions(credential, signal);
    let response;
    try {
      response = await request(idempotencyKey, options);
      return parseOperation(response, scope);
    } catch (error) {
      const failure = response ? error : safeHttpError(error, 'Release submission');
      throw new Error(`${failure.message}. Submission key ${JSON.stringify(idempotencyKey)}. Reuse it only for the same request.`);
    }
  }

  return {
    upload(bytes, {idempotencyKey = randomUUID(), signal} = {}) {
      const file = new File([bytes], 'scout9-runtime.tar.gz', {type: 'application/gzip'});
      return submit(idempotencyKey, signal, (key, options) => client.platformUpload(key, file, options));
    },
    async status(operationId, {signal, timeout} = {}) {
      requireId(operationId, 'Operation ID');
      const options = await requestOptions(credential, signal, timeout);
      const response = await client.platformDeployment(operationId, options).catch(error => {
        throw safeHttpError(error, 'Release status');
      });
      return parseOperation(response, {...scope, operationId});
    }
  };
}

export async function waitForActivation(client, initial, {
  signal, waitMs = 600000, pollMs = 2000, onOperation = () => {}
} = {}) {
  const {operationId, kind, organizationId, userId} = initial;
  const reference = JSON.stringify(operationId);
  const deadline = performance.now() + waitMs;
  let operation = initial;
  let reportedStatus;
  for (;;) {
    if (operation.status !== reportedStatus) {
      onOperation(operation);
      reportedStatus = operation.status;
    }
    if (operation.status === 'failed') {
      const code = operation.error?.code;
      const reason = typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? ` (${code})` : '';
      const recovery = code === 'receiver_verification_failed'
        ? '. The replacement may already be serving. To restore the previous version, redeploy its source.'
        : '';
      throw new Error(`Release operation ${reference} failed${reason}${recovery}`);
    }
    if (operation.status === 'activated') {
      return operation;
    }
    try {
      if (signal?.aborted) throw new Error('Waiting was interrupted');
      if (performance.now() >= deadline) throw new Error('Waiting timed out');
      await delay(Math.min(pollMs, Math.max(0, deadline - performance.now())), undefined, {signal});
      const timeout = Math.min(30000, Math.ceil(deadline - performance.now()));
      if (timeout <= 0) throw new Error('Waiting timed out');
      const result = await client.status(operationId, {signal, timeout});
      operation = parseOperation({data: result}, {operationId, kind, organizationId, userId, releaseId: operation.releaseId});
    } catch (error) {
      const message = signal?.aborted ? 'Waiting was interrupted' : error.message;
      throw new Error(`${message}. Check operation ${reference} with scout9 status.`);
    }
  }
}
