import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createAdminClient, exchangeLogin, organizationIdSchema, refreshLogin, requireCliSession, storedCliSessionSchema } from './cli-api.js';

const service = 'com.scout9.opp-cli';
const sessionAccount = 'active-session';
const organizationAccount = 'selected-organization';
const defaultWebOrigin = 'https://scout9.web.app';
const localFunctionsBase = 'http://127.0.0.1:5001/jumpstart/us-central1';
const localWebHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const savedOrganizationSchema = storedCliSessionSchema.pick({userId: true}).extend({organizationId: organizationIdSchema});

export function createSessionStore(loadKeyring = () => import('@napi-rs/keyring')) {
  async function withEntry(account, action) {
    try {
      const {AsyncEntry} = await loadKeyring();
      const entry = new AsyncEntry(service, account, {linux: {store: 'secret-service'}});
      return await action(entry);
    } catch {
      throw new Error('Could not access the operating system credential store. Unlock it or use SCOUT9_USER_API_KEY.');
    }
  }
  async function readEntry(account, schema, invalidMessage) {
    const raw = await withEntry(account, entry => entry.getPassword());
    if (!raw) return undefined;
    try {
      const parsed = schema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // Invalid entries require sign-in or selection again.
    }
    throw new Error(invalidMessage);
  }
  const write = (account, value) => withEntry(account, entry => entry.setPassword(JSON.stringify(value)));
  const remove = account => withEntry(account, async entry => {
    if (await entry.getPassword() != null) await entry.deletePassword();
  });
  async function readOrganization(userId) {
    const selected = await readEntry(organizationAccount, savedOrganizationSchema,
      'The saved Organization is invalid. Select it again with scout9 use.');
    return selected?.userId === userId ? selected.organizationId : undefined;
  }
  return {
    read() {
      return readEntry(sessionAccount, storedCliSessionSchema, 'The saved OPP session is invalid. Run scout9 login again.');
    },
    save(session) {
      return write(sessionAccount, storedCliSessionSchema.parse(session));
    },
    readOrganization,
    selectOrganization(userId, organizationId) {
      return write(organizationAccount, savedOrganizationSchema.parse({userId, organizationId}));
    },
    async clearOrganization(userId) {
      if (await readOrganization(userId)) await remove(organizationAccount);
    },
    clear() {
      return remove(sessionAccount);
    }
  };
}

function cliCredential(userId, {store, refresh, initial}) {
  let cached = initial;
  let pending;
  return {
    userId,
    async getAccessToken(signal) {
      if (signal?.aborted) throw new Error('OPP credential request was interrupted.');
      if (Date.parse(cached?.expiresAt) > Date.now() + 60000) return cached.accessToken;
      pending ??= (async () => {
        const current = await store.read();
        if (current?.userId !== userId) throw new Error('The saved OPP sign-in changed. Run scout9 login again.');
        const next = requireCliSession(await refresh({refreshToken: current.refreshToken}, {signal}));
        if (next.userId !== userId) throw new Error('OPP returned a different sign-in identity. Run scout9 login again.');
        const latest = await store.read();
        if (latest?.userId !== userId) throw new Error('The saved OPP sign-in changed. Run scout9 login again.');
        if (latest.refreshToken === current.refreshToken && next.refreshToken !== current.refreshToken) {
          await store.save({userId, refreshToken: next.refreshToken});
        }
        cached = next;
        return cached.accessToken;
      })().finally(() => { pending = undefined; });
      return pending;
    },
  };
}

export async function loadOppCredential({store = createSessionStore(), refresh = refreshLogin} = {}) {
  const session = await store.read();
  if (!session) throw new Error('Run scout9 login or set SCOUT9_USER_API_KEY to a User-bound API key.');
  return cliCredential(session.userId, {store, refresh});
}

/** Automation uses the key's binding. Interactive commands use the saved Organization choice. */
export async function loadCliCredential({env = process.env, store = createSessionStore(), refresh} = {}) {
  if (env.SCOUT9_USER_API_KEY) return {key: env.SCOUT9_USER_API_KEY};
  const credential = await loadOppCredential({store, refresh});
  return {...credential, organizationId: await store.readOrganization(credential.userId)};
}

export async function selectOrganization(credential, choices, id, store = createSessionStore()) {
  const selected = choices.find(organization => organization.id === id);
  if (!selected) throw new Error('That Organization is unavailable. Run scout9 admin listOrganizations to list your choices.');
  await store.selectOrganization(credential.userId, selected.id);
  return selected;
}

async function openBrowser(url) {
  const command = process.platform === 'darwin' ? ['open'] : process.platform === 'win32'
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler'] : ['xdg-open'];
  const child = spawn(command[0], [...command.slice(1), url], {stdio:'ignore', windowsHide:true});
  const [code] = await once(child, 'exit').catch(() => [1]);
  if (code !== 0) throw new Error('Could not open a browser for OPP sign-in.');
}

function signInTarget(webOrigin) {
  let origin;
  try { origin = new URL(webOrigin ?? process.env.SCOUT9_WEB_ORIGIN ?? defaultWebOrigin); } catch { /* handled below */ }
  const host = origin?.hostname;
  const local = typeof webOrigin === 'string' && origin?.protocol === 'http:' && !!origin.port && localWebHosts.has(host);
  const loopback = host && (localWebHosts.has(host) || /(?:^|\.)localhost\.?$|^127(?:\.\d+){3}$|^\[::ffff:7f/i.test(host));
  if (!origin || (!local && (origin.protocol !== 'https:' || loopback)) || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('Use the HTTPS origin of OPP Web or pass an explicit localhost HTTP origin with --web-origin.');
  }
  return {authorizeUrl: new URL('/cli/authorize', origin), local};
}

export async function login({webOrigin, store, exchange = exchangeLogin, refresh = refreshLogin,
  open = openBrowser, onSignedIn, signal, timeoutMs = 120000} = {}) {
  const {authorizeUrl, local} = signInTarget(webOrigin);
  if (signal?.aborted) throw new Error('OPP sign-in was interrupted.');
  const client = local ? createAdminClient({basePath: localFunctionsBase, proxy: false}) : undefined;
  store ??= createSessionStore();
  const renew = (input, options) => refresh(input, {...options, client});
  const state = randomBytes(32).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  let callbackOrigin, resolveCode, rejectCode, received = false;
  const codeResult = new Promise((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
  const interrupted = () => rejectCode(new Error('OPP sign-in was interrupted.'));
  const listener = createServer({requestTimeout:5000, headersTimeout:5000}, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    let callback;
    try { callback = new URL(request.url, callbackOrigin); } catch { /* handled below */ }
    if (!callback || callback.origin !== callbackOrigin || callback.pathname !== '/callback' ||
        request.headers.host !== new URL(callbackOrigin).host || request.method !== 'GET') {
      response.writeHead(404).end('Unknown OPP callback.');
      return;
    }
    if (received) {
      response.writeHead(409).end('The OPP callback was already received.');
      return;
    }
    const states = callback.searchParams.getAll('state');
    const codes = callback.searchParams.getAll('code');
    const errors = callback.searchParams.getAll('error');
    if (states.length !== 1 || states[0] !== state ||
        !((codes.length === 1 && codes[0] && errors.length === 0) ||
        (errors.length === 1 && errors[0] === 'access_denied' && codes.length === 0))) {
      response.writeHead(400).end('Invalid OPP callback.');
      return;
    }
    received = true;
    if (errors.length) {
      response.writeHead(200).end('OPP sign-in cancelled. You can close this page.');
      rejectCode(new Error('OPP sign-in was cancelled.'));
      return;
    }
    response.writeHead(200).end('OPP received the sign-in code. Return to the CLI.');
    resolveCode(codes[0]);
  });

  let timer, session;
  try {
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    callbackOrigin = `http://127.0.0.1:${listener.address().port}`;
    const redirectUri = `${callbackOrigin}/callback`;
    for (const [name, value] of Object.entries({redirectUri, codeChallenge, codeChallengeMethod: 'S256', state})) {
      authorizeUrl.searchParams.set(name, value);
    }
    timer = setTimeout(() => rejectCode(new Error('OPP sign-in timed out. Run scout9 login to try again.')), timeoutMs);
    signal?.addEventListener('abort', interrupted, {once:true});
    if (signal?.aborted) interrupted();
    Promise.resolve().then(() => open(authorizeUrl.href)).catch(rejectCode);
    const code = await codeResult;
    if (signal?.aborted) throw new Error('OPP sign-in was interrupted.');
    clearTimeout(timer);
    session = requireCliSession(await exchange({code, codeVerifier, redirectUri}, {signal, client}));
    if (signal?.aborted) throw new Error('OPP sign-in was interrupted.');
    await store.save({userId: session.userId, refreshToken: session.refreshToken});
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', interrupted);
    if (listener.listening) {
      await new Promise(resolve => {
        listener.close(resolve);
        listener.closeAllConnections();
      });
    }
  }
  await onSignedIn?.(cliCredential(session.userId, {store, refresh: renew, initial: session}), {store, client});
  return {userId: session.userId, expiresAt: session.expiresAt};
}
