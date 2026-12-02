import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createSessionStore, loadCliCredential, loadOppCredential, login, selectOrganization } from '../../src/core/cli-login.js';

const webOrigin = 'https://web.example.invalid';
const session = {accessToken:'synthetic-cli-token', refreshToken:'synthetic-renewal', expiresAt:'2099-01-01T00:00:00Z', userId:'user'};
const savedSession = {userId:session.userId, refreshToken:session.refreshToken};
const choices = [{id:'org-a',name:'Organization A'},{id:'org-b',name:'Organization B'}];

test('loopback PKCE login checks the callback and persists only the exchanged session', async () => {
  let saved, redirectUri, codeChallenge, duplicateStatus, exchanges = 0;
  let allowExchange;
  const duplicateChecked = new Promise(resolve => {allowExchange = resolve;});
  const identity = await login({webOrigin, store:{save: value => {saved = value;}},
    async onSignedIn(credential) {
      assert.deepEqual(saved,savedSession);
      assert.equal(credential.organizationId,undefined);
      assert.equal(await credential.getAccessToken(), session.accessToken);
    },
    async open(link) {
      const url = new URL(link);
      assert.equal(url.origin,webOrigin);
      assert.equal(url.pathname,'/cli/authorize');
      assert.equal(url.searchParams.has('organizationId'),false);
      assert.equal(url.searchParams.get('codeChallengeMethod'),'S256');
      redirectUri = url.searchParams.get('redirectUri');
      codeChallenge = url.searchParams.get('codeChallenge');
      const state = url.searchParams.get('state');
      assert.match(redirectUri,/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      assert.ok(state);
      try {
        assert.equal((await fetch(redirectUri.replace('/callback','/wrong'))).status,404);
        assert.equal((await fetch(`${redirectUri}?code=synthetic&state=wrong`)).status,400);
        const callback = `${redirectUri}?code=synthetic&state=${state}`;
        const response = await fetch(callback);
        assert.equal(response.status,200);
        assert.equal(response.headers.get('cache-control'),'no-store');
        assert.equal(await response.text(),'OPP received the sign-in code. Return to the CLI.');
        duplicateStatus = (await fetch(callback)).status;
      } finally {allowExchange();}
    },
    async exchange(input) {
      await duplicateChecked;
      assert.equal(duplicateStatus,409);
      exchanges++;
      assert.equal(input.code,'synthetic');
      assert.equal(input.redirectUri,redirectUri);
      assert.equal(createHash('sha256').update(input.codeVerifier).digest('base64url'),codeChallenge);
      return session;
    }
  });
  assert.equal(exchanges,1);
  assert.deepEqual(saved,savedSession);
  assert.deepEqual(identity,{userId:'user',expiresAt:session.expiresAt});
  await assert.rejects(fetch(redirectUri));
});

test('login tears down on denial, interruption, timeout and an invalid exchange', async () => {
  const store = {save(){throw new Error('Do not save rejected logins');}};
  for (const [scenario, reason] of [['denial', /cancelled/], ['timeout', /timed out/], ['interrupt', /interrupted/], ['invalid', /usable CLI session/]]) {
    let redirectUri;
    const controller = new AbortController();
    await assert.rejects(login({webOrigin, store, signal:controller.signal,
      timeoutMs:scenario === 'timeout' ? 100 : 2000,
      async open(link) {
        const url = new URL(link);
        redirectUri = url.searchParams.get('redirectUri');
        const state = url.searchParams.get('state');
        if (scenario === 'denial') assert.equal((await fetch(`${redirectUri}?error=access_denied&state=${state}`)).status,200);
        if (scenario === 'invalid') assert.equal((await fetch(`${redirectUri}?code=good&state=${state}`)).status,200);
        if (scenario === 'interrupt') controller.abort();
      },
      exchange() {
        assert.equal(scenario,'invalid');
        return {...session,expiresAt:'2000-01-01T00:00:00Z'};
      }
    }), reason);
    await assert.rejects(fetch(redirectUri));
  }
});

test('OPP browser login opens the platform URL without provider configuration and does not save an unusable response', async () => {
  let saves = 0;
  await assert.rejects(login({webOrigin:'https://scout9.web.app',
    store:{save(){saves++;}},
    async open(link) {
      const url = new URL(link);
      assert.equal(url.origin, 'https://scout9.web.app');
      assert.equal(url.pathname, '/cli/authorize');
      const callback = new URL(url.searchParams.get('redirectUri'));
      callback.searchParams.set('code','synthetic');
      callback.searchParams.set('state',url.searchParams.get('state'));
      assert.equal((await fetch(callback)).status,200);
    },
    exchange: async () => ({firebaseCustomToken:'test-handover-value'}),
  }), /OPP did not return a usable CLI session/);
  assert.equal(saves, 0);
});

function keyringFixture() {
  const raw = new Map();
  const store = createSessionStore(async () => ({AsyncEntry:class {
    constructor(service, account) {assert.equal(service,'com.scout9.opp-cli');this.account=account;}
    getPassword(){return raw.get(this.account);}
    setPassword(value){raw.set(this.account,value);}
    deletePassword(){raw.delete(this.account);}
  }}));
  return {store,raw};
}

test('API-key automation bypasses session storage and ignores the retired Organization key', async () => {
  assert.deepEqual(await loadCliCredential({env:{SCOUT9_USER_API_KEY:'api-key'},store:{read(){throw new Error('Unexpected access');}}}),{key:'api-key'});
  const legacyEnv = {SCOUT9_API_KEY:'legacy-organization-key'};
  const {store} = keyringFixture();
  await assert.rejects(loadCliCredential({env:legacyEnv,store}),/Run scout9 login or set SCOUT9_USER_API_KEY/);
});

test('renewal rotates the refresh credential and preserves the separate Organization cache', async t => {
  const {store,raw} = keyringFixture();
  await store.save(savedSession);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  let calls = 0;
  const credential = await loadOppCredential({store, async refresh(payload) {
    calls++;
    if (calls === 1) assert.deepEqual(payload,{refreshToken:session.refreshToken});
    else assert.deepEqual(payload,{refreshToken:`renewal-${calls - 1}`});
    return {accessToken:`access-${calls}`,refreshToken:`renewal-${calls}`,expiresAt:new Date(clock+120000).toISOString(),
      userId: calls === 3 ? 'unexpected-user' : session.userId};
  }});
  assert.deepEqual(await Promise.all([credential.getAccessToken(),credential.getAccessToken()]),['access-1','access-1']);
  assert.deepEqual(await store.read(),{userId:'user',refreshToken:'renewal-1'});
  clock += 61000;
  assert.equal(await credential.getAccessToken(),'access-2');
  clock += 120000;
  await assert.rejects(credential.getAccessToken(),/different sign-in identity/);
  assert.deepEqual(await store.read(),{userId:'user',refreshToken:'renewal-2'});
  await selectOrganization(credential,choices,'org-a',store);
  await selectOrganization(credential,choices,'org-b',store);
  await assert.rejects(selectOrganization(credential,choices,'unavailable',store),/unavailable/);
  const scoped = await loadCliCredential({env:{},store});
  assert.equal(scoped.organizationId,'org-b');
  assert.equal(await store.readOrganization('different-user'),undefined);
  assert.deepEqual(JSON.parse(raw.get('selected-organization')),{userId:'user',organizationId:'org-b'});
  await store.clear();
  await store.clear();
  assert.equal(await store.read(),undefined);
  assert.equal(await store.readOrganization('user'),'org-b');
});

test('CLI auto-selects the sole Organization, remembers a selection, and prompts only when needed', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scout9-opp-cli-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const preload = fileURLToPath(new URL('../fixtures/opp-cli-transport.cjs', import.meta.url));
  const cli = fileURLToPath(new URL('../../scout9-app.js', import.meta.url));
  const exec = promisify(execFile);
  const env = {...process.env, SCOUT9_USER_API_KEY:'', TEST_CLI_AUTH_DIR:directory, FORCE_COLOR:'0'};
  function command(args, organizations = choices) {
    return exec(process.execPath, ['--require',preload,cli,...args], {
      cwd:directory, timeout:15000, env:{...env,TEST_ORGANIZATIONS:JSON.stringify(organizations)}
    });
  }
  const loginArgs = ['login','--web-origin',webOrigin];
  assert.equal(JSON.parse((await command(loginArgs,[choices[0]])).stdout).organizationId,'org-a');
  await command(['logout']);
  assert.equal(JSON.parse((await command(loginArgs)).stdout).organizationId,'org-a');
  assert.deepEqual(JSON.parse((await command(['admin','listOrganizations'])).stdout),{organizations:choices});
  assert.equal(JSON.parse((await command(['use','org-b'])).stdout).organizationId,'org-b');
  assert.deepEqual(JSON.parse((await command(['admin','organization','["org-b"]'])).stdout),choices[1]);
  const stored = JSON.parse(await readFile(join(directory,'active-session'),'utf8'));
  assert.deepEqual(stored,{userId:'opp-user',refreshToken:'test-renewal.next.next.next'});
  await command(['logout']);
  await assert.rejects(command(['admin','organization','["org-b"]']),error => /Run scout9 login/.test(error.stderr));

  const newChoices = [{id:'org-c',name:'Organization C'}, {id:'org-d',name:'Organization D'}];
  const noCachedSelection = await command(loginArgs,newChoices);
  assert.equal(JSON.parse(noCachedSelection.stdout).organizationId,undefined);
  assert.match(noCachedSelection.stderr,/scout9 admin listOrganizations/);
  await assert.rejects(command(['admin','organization','["org-c"]'],newChoices),error => /Select an Organization/.test(error.stderr));

  const terminal = spawn(process.execPath,['--require',preload,cli,'use'],{
    cwd:directory,timeout:15000,stdio:['pipe','pipe','pipe'],
    env:{...env,TEST_ORGANIZATIONS:JSON.stringify(newChoices),TEST_CLI_AUTH_TTY:'true'}
  });
  let stdout = '', stderr = '', answered = false;
  terminal.stdout.on('data',chunk => {stdout += chunk;});
  terminal.stderr.on('data',chunk => {
    stderr += chunk;
    if (!answered && stderr.includes('Select an Organization by number:')) {
      answered = true;
      terminal.stdin.write('2\n');
    }
  });
  const [status] = await once(terminal,'close');
  assert.equal(status,0,stderr);
  assert.ok(answered);
  assert.equal(JSON.parse(stdout).organizationId,'org-d');
  const calls = (await readFile(join(directory,'calls'),'utf8')).trim().split('\n');
  assert.deepEqual(calls.slice(0,3),['browser','/v1/utils-platform-login','/v1/organizations']);
  assert.equal(calls.filter(call => call === 'browser').length,3);
  assert.equal(calls.filter(call => call === '/v1/organization').length,1);
});

test('localhost login replaces the active User and fresh CLI processes use that User on hosted v1', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scout9-opp-cli-local-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const preload = fileURLToPath(new URL('../fixtures/opp-cli-transport.cjs', import.meta.url));
  const cli = fileURLToPath(new URL('../../scout9-app.js', import.meta.url));
  const exec = promisify(execFile);
  const env = {...process.env, SCOUT9_USER_API_KEY:'', TEST_CLI_AUTH_DIR:directory, FORCE_COLOR:'0',
    TEST_ORGANIZATIONS:JSON.stringify(choices), TEST_LOCAL_CLI:'',
    TEST_CLI_USER_ID:'qa-user', TEST_CLI_REFRESH_TOKEN:'qa-renewal', TEST_CLI_ORGANIZATION:'org-a'};
  const hostedSession = {userId:'previous-user', refreshToken:'old-hosted-session'};
  const hostedOrganization = {userId:'previous-user', organizationId:'org-b'};
  const retiredSession = {userId:'retired-local-user', refreshToken:'old-local-session'};
  const writeEntry = (file, value) => writeFile(join(directory,file),JSON.stringify(value));
  const readEntry = async file => JSON.parse(await readFile(join(directory,file),'utf8'));
  await writeEntry('active-session',hostedSession);
  await writeEntry('selected-organization',hostedOrganization);
  await writeEntry('local-active-session',retiredSession);

  const command = (args, overrides) => exec(process.execPath, ['--require',preload,cli,...args],
    {cwd:directory, timeout:15000, env:{...env,...overrides}});
  const localhostLogin = overrides => command(['login','--web-origin','http://localhost:3000'],
    {TEST_LOCAL_CLI:'true',...overrides});
  const output = async (args, overrides) => JSON.parse((await command(args,overrides)).stdout);

  await assert.rejects(localhostLogin({TEST_LOCAL_EXCHANGE_FAIL:'true'}),
    error => /Login exchange did not receive a valid HTTP response/.test(error.stderr));
  assert.deepEqual(await readEntry('active-session'),hostedSession);
  assert.deepEqual(await readEntry('selected-organization'),hostedOrganization);

  const loginResult = JSON.parse((await localhostLogin()).stdout);
  assert.equal(loginResult.userId,'qa-user');
  assert.equal(Object.hasOwn(loginResult,'organizationId'),false);
  assert.deepEqual(await readEntry('active-session'),{userId:'qa-user',refreshToken:'qa-renewal.next'});
  assert.deepEqual(await output(['admin','listOrganizations']),{organizations:choices});
  await assert.rejects(command(['admin','organization','["org-a"]']),error => /Select an Organization/.test(error.stderr));
  assert.deepEqual(await output(['use','org-a']),{organizationId:'org-a'});
  assert.equal(JSON.parse((await localhostLogin()).stdout).organizationId,'org-a');
  assert.deepEqual(await readEntry('selected-organization'),{userId:'qa-user',organizationId:'org-a'});
  assert.deepEqual(await output(['admin','organization','["org-a"]']),choices[0]);

  const dependencies = Object.fromEntries(['@scout9/app','@scout9/admin','body-parser','kleur','polka','zod','zod-validation-error']
    .map(name => [name,'1.0.0']));
  const project = {name:'qa-app-fixture',version:'1.0.0',type:'module',dependencies};
  const packages = {'':project};
  for (const [name,version] of Object.entries(dependencies)) packages[`node_modules/${name}`] = {version};
  await mkdir(join(directory,'src'));
  await writeFile(join(directory,'src','app.js'),'export default () => ({});\n');
  await writeEntry('package.json',project);
  await writeEntry('package-lock.json',{lockfileVersion:3,packages});
  const release = {operationId:'qa-operation',kind:'deploy',status:'activated',releaseId:'qa-release',organizationId:'org-a',userId:'qa-user'};
  assert.deepEqual(await output(['deploy','--idempotency-key','qa-fixture-deploy']),release);
  assert.deepEqual(await output(['status','qa-operation']),release);

  await command(['logout']);
  await assert.rejects(readEntry('active-session'), {code:'ENOENT'});
  await assert.rejects(command(['admin','listOrganizations']),error => /Run scout9 login/.test(error.stderr));
  assert.deepEqual(await readEntry('local-active-session'),retiredSession);
  await assert.rejects(readEntry('local-selected-organization'), {code:'ENOENT'});

  const calls = (await readFile(join(directory,'calls'),'utf8')).trim().split('\n');
  assert.deepEqual(calls.filter(call => call.startsWith('local:')),['local:/v1/utils-platform-login',
    'local:/v1/utils-platform-login','local:/v1/utils-platform-login/refresh','local:/v1/organizations',
    'local:/v1/utils-platform-login','local:/v1/utils-platform-login/refresh','local:/v1/organizations']);
  for (const endpoint of ['/v1/organization','/v1/utils-platform-upload','/v1/utils-platform-deployment']) {
    assert.equal(calls.filter(call => call === endpoint).length,1);
  }
});

test('local login requires an explicit loopback HTTP origin with a port', async t => {
  const previous = process.env.SCOUT9_WEB_ORIGIN;
  t.after(() => {
    if (previous === undefined) delete process.env.SCOUT9_WEB_ORIGIN;
    else process.env.SCOUT9_WEB_ORIGIN = previous;
  });
  process.env.SCOUT9_WEB_ORIGIN = 'http://localhost:3000';
  const open = t.mock.fn();
  const exchange = t.mock.fn();
  for (const webOrigin of [undefined, 'http://example.invalid:3000', 'http://localhost',
    'https://localhost:3000', 'http://localhost:3000/path', 'http://user@localhost:3000']) {
    await assert.rejects(login({webOrigin,open,exchange}),/explicit localhost HTTP origin/);
  }
  assert.equal(open.mock.callCount(),0);
  assert.equal(exchange.mock.callCount(),0);
});
