import { archiveApp } from './core/artifact.js';
import { createReleaseClient, waitForActivation } from './core/cli-api.js';

/**
 * Collection of Scout9 Platform commands
 */
export const Scout9Platform = {
  /** Build and activate the App selected by the deployment credential. */
  async deploy({cwd = process.cwd(), src = 'src', credential, idempotencyKey, signal, onOperation,
    client = createReleaseClient(credential), waitMs, pollMs} = {}) {
    const archive = await archiveApp({cwd, src});
    if (signal?.aborted) throw new Error('Deployment interrupted before submission');
    const initial = await client.upload(archive, {idempotencyKey, signal});
    return waitForActivation(client, initial, {signal, onOperation, waitMs, pollMs});
  }
};
