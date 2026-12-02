const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { join } = require('node:path');
const axios = require('axios');
const keyring = require('@napi-rs/keyring');

const directory = process.env.TEST_CLI_AUTH_DIR;
const organizations = JSON.parse(process.env.TEST_ORGANIZATIONS);
const local = process.env.TEST_LOCAL_CLI === 'true';
const userId = process.env.TEST_CLI_USER_ID ?? 'opp-user';
const accessToken = `synthetic-opp-bearer-${userId}`;
const refreshToken = process.env.TEST_CLI_REFRESH_TOKEN ?? 'test-renewal';
const expiresAt = '2099-01-01T00:00:00Z';
const trace = event => appendFileSync(join(directory, 'calls'), `${event}\n`);

if (process.env.TEST_CLI_AUTH_TTY === 'true') {
  Object.defineProperty(process.stdin, 'isTTY', {value:true});
  Object.defineProperty(process.stderr, 'isTTY', {value:true});
}

keyring.AsyncEntry = class {
  constructor(service, account) {
    assert.equal(service, 'com.scout9.opp-cli');
    assert.ok(['active-session', 'selected-organization'].includes(account));
    this.file = join(directory, account);
  }
  getPassword() { return existsSync(this.file) ? readFileSync(this.file, 'utf8') : null; }
  setPassword(value) { writeFileSync(this.file, value, { mode: 0o600 }); }
  deletePassword() { rmSync(this.file); }
};

const loopbackFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('CLI API calls must use Admin'); };
let redirectUri, codeChallenge;
childProcess.spawn = (_command, args) => {
  const browser = new EventEmitter();
  const url = new URL(args.at(-1));
  assert.equal(url.origin, local ? 'http://localhost:3000' : 'https://web.example.invalid');
  assert.equal(url.pathname, '/cli/authorize');
  assert.equal(url.searchParams.has('organizationId'), false);
  assert.equal(url.searchParams.get('codeChallengeMethod'), 'S256');
  trace('browser');
  redirectUri = url.searchParams.get('redirectUri');
  codeChallenge = url.searchParams.get('codeChallenge');
  assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  const callback = new URL(redirectUri);
  callback.searchParams.set('state', url.searchParams.get('state'));
  callback.searchParams.set('code', 'synthetic-code');
  void loopbackFetch(callback).then(response => browser.emit('exit', response.status === 200 ? 0 : 1),
    error => browser.emit('error', error));
  return browser;
};
syncBuiltinESMExports();

axios.defaults.adapter = async config => {
  const url = new URL(config.url);
  const emulatorPath = '/jumpstart/us-central1';
  assert.equal(url.origin, local ? 'http://127.0.0.1:5001' : 'https://us-central1-jumpstart.cloudfunctions.net');
  assert.equal(config.maxRedirects, 0);
  if (local) {
    assert.ok(url.pathname.startsWith(`${emulatorPath}/`));
    assert.equal(config.proxy, false);
  }
  const endpoint = local ? url.pathname.slice(emulatorPath.length) : url.pathname;
  trace(local ? `local:${endpoint}` : endpoint);
  const authorization = config.headers.get('Authorization');
  const organizationId = config.headers.get('X-Organization-Id');
  let data;
  if (endpoint === '/v1/utils-platform-login' || endpoint === '/v1/utils-platform-login/refresh') {
    assert.equal(authorization, undefined);
    assert.equal(organizationId, undefined);
    const input = JSON.parse(config.data);
    if (endpoint.endsWith('/refresh')) {
      assert.deepEqual(Object.keys(input), ['refreshToken']);
      assert.ok(input.refreshToken.startsWith(refreshToken));
      assert.match(input.refreshToken.slice(refreshToken.length), /^(?:\.next)*$/);
      data = {accessToken,refreshToken:`${input.refreshToken}.next`,expiresAt,userId};
    } else {
      assert.deepEqual(Object.keys(input).sort(), ['code', 'codeVerifier', 'redirectUri']);
      assert.equal(input.code, 'synthetic-code');
      assert.equal(input.redirectUri, redirectUri);
      assert.equal(createHash('sha256').update(input.codeVerifier).digest('base64url'), codeChallenge);
      if (local && process.env.TEST_LOCAL_EXCHANGE_FAIL === 'true') throw new Error('Simulated unavailable emulator');
      const exchangeExpiry = local ? new Date(Date.now() + 30_000).toISOString() : expiresAt;
      data = {accessToken,refreshToken,expiresAt:exchangeExpiry,userId};
    }
  } else {
    assert.equal(authorization, `Bearer ${accessToken}`);
    if (endpoint === '/v1/organizations') {
      assert.equal(organizationId, undefined);
      data = {organizations};
    } else {
      assert.ok(organizations.some(({id}) => id === organizationId));
      if (process.env.TEST_CLI_ORGANIZATION) assert.equal(organizationId, process.env.TEST_CLI_ORGANIZATION);
      if (endpoint === '/v1/organization') {
        assert.equal(config.method, 'get');
        assert.equal(url.searchParams.get('id'), organizationId);
        data = organizations.find(({id}) => id === organizationId);
      } else {
        assert.equal(local, false);
        if (endpoint === '/v1/utils-platform-upload') {
          assert.equal(config.method, 'post');
          assert.equal(config.headers.get('Idempotency-Key'), 'qa-fixture-deploy');
          assert.equal(config.data.get('file').name, 'scout9-runtime.tar.gz');
        } else {
          assert.equal(endpoint, '/v1/utils-platform-deployment');
          assert.equal(config.method, 'get');
          assert.equal(url.searchParams.get('operationId'), 'qa-operation');
        }
        data = {organizationId,userId,operationId:'qa-operation',kind:'deploy',status:'activated',
          releaseId:'qa-release',createdAt:expiresAt,updatedAt:expiresAt};
      }
    }
  }
  return {status:200,data,headers:{},config};
};
