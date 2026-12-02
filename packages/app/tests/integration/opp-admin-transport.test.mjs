import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Configuration, Scout9Api } from '@scout9/admin';
import { createReleaseClient, exchangeLogin, listOrganizations, refreshLogin, requestOptions, waitForActivation } from '../../src/core/cli-api.js';
import { run } from '../../src/core/index.js';
import { run as publicRun, sendEvent } from '../../src/exports.js';
import { context, did, does } from '../../src/runtime/macros/builder.js';
import { invokeWorkflow } from '../../src/runtime/macros/invocation.js';
import { privateRuntimeEvent } from '../fixtures/private-runtime.js';

test('public run rejects an invalid event without exiting the caller', async t => {
  const exit = t.mock.method(process, 'exit', () => { throw new Error('The App library tried to exit'); });
  assert.equal(sendEvent, publicRun);
  await assert.rejects(publicRun({}, {eventSource: 'fixture.json'}), /Invalid Workflow event in fixture\.json/);
  assert.equal(exit.mock.callCount(), 0);
});

function captureHttp(configuration = {}, replies = []) {
  const requests = [];
  const transport = {
    request(options, callback) {
      const parts = [];
      const request = new Writable({
        write(chunk, _encoding, done) {
          parts.push(chunk);
          done();
        },
        final(done) {
          requests.push({options, body: Buffer.concat(parts)});
          const {statusCode = 200, data = {}} = replies.shift() || {};
          const response = new PassThrough();
          response.statusCode = statusCode;
          response.headers = {'content-type': 'application/json'};
          callback(response);
          response.end(JSON.stringify(data));
          done();
        }
      });
      request.setTimeout = () => request;
      return request;
    }
  };
  const client = new Scout9Api(new Configuration({
    ...configuration,
    basePath: 'http://127.0.0.1',
    baseOptions: {proxy: false, transport, ...configuration.baseOptions}
  }));
  return {client, requests};
}

function header({options}, name) {
  return Object.entries(options.headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

const session = {accessToken:'synthetic-token', refreshToken:'synthetic-renewal', expiresAt:'2099-01-01T00:00:00Z', userId:'user'};
const credentialFrom = () => ({organizationId:'org', userId:'user', getAccessToken:async () => session.accessToken});

test('generated login exchange omits Authorization at the Axios transport', async () => {
  const {client, requests} = captureHttp({baseOptions:{headers:{Authorization:'Bearer unrelated', 'X-Organization-Id':'unrelated'}}}, [{data: session}]);
  const payload = {code: 'synthetic-code', codeVerifier: 'x'.repeat(43), redirectUri: 'http://127.0.0.1:12345/callback'};
  assert.deepEqual(await exchangeLogin(payload, {client}), session);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.path, '/v1/utils-platform-login');
  assert.ok(!Object.keys(request.options.headers).some(key => key.toLowerCase() === 'authorization'));
  assert.equal(header(request, 'x-organization-id'), undefined);
  assert.deepEqual(JSON.parse(request.body), payload);
});

test('generated renewal sends only the refresh token while discovery sends only Bearer', async () => {
  const renewed = {...session, refreshToken:'rotated-renewal'};
  const organizations = [{id:'org',name:'Test Organization'}];
  const {client,requests} = captureHttp({baseOptions:{headers:{Authorization:'Bearer unrelated','X-Organization-Id':'unrelated'}}}, [
    {data:renewed}, {data:{organizations}}, {statusCode:401,data:{message:'private-renewal-detail'}},
    {statusCode:503,data:{message:'private-provider-detail'}}
  ]);
  assert.deepEqual(await refreshLogin({refreshToken:session.refreshToken},{client}),renewed);
  assert.deepEqual(await listOrganizations(credentialFrom(),{client}),organizations);
  assert.deepEqual(requests.map(request => [request.options.method, request.options.path,
    header(request,'authorization'),header(request,'x-organization-id')]), [
    ['POST','/v1/utils-platform-login/refresh',undefined,undefined],
    ['GET','/v1/organizations',`Bearer ${session.accessToken}`,undefined],
  ]);
  assert.deepEqual(JSON.parse(requests[0].body),{refreshToken:session.refreshToken});
  await assert.rejects(listOrganizations({key:'synthetic-user-key'},{client}),/sign in to OPP/);
  await assert.rejects(refreshLogin({refreshToken:session.refreshToken},{client}),/^Error: Your OPP session could not be renewed\. Run scout9 login again/);
  await assert.rejects(refreshLogin({refreshToken:session.refreshToken},{client}),/^Error: OPP session renewal failed \(HTTP 503\)/);
});

test('an exchange response without a usable OPP session stops at the generated Admin client', async () => {
  const {client, requests} = captureHttp({}, [{data:{firebaseCustomToken:'test-handover-value'}}]);
  await assert.rejects(exchangeLogin({code:'issued-code',codeVerifier:'x'.repeat(43),
    redirectUri:'http://127.0.0.1:45000/callback'}, {client}), error => {
    assert.match(error.message,/OPP did not return a usable CLI session/);
    assert.doesNotMatch(error.message,/firebase|test-handover-value/i);
    return true;
  });
  assert.deepEqual(requests.map(({options}) => options.path), ['/v1/utils-platform-login']);
});

test('login exchange handles expired, replayed and rejected codes without echoing sensitive replies', async () => {
  const {client} = captureHttp({}, [410,409,401].map(statusCode => ({statusCode, data:{message:'synthetic-secret'}})));
  for (const status of [410,409,401]) {
    await assert.rejects(exchangeLogin({code:'issued-code',codeVerifier:'x'.repeat(43),redirectUri:'http://127.0.0.1:45000/callback'}, {client}), error => {
      assert.ok(error.message.includes(`HTTP ${status}`));
      assert.doesNotMatch(error.message,/synthetic-secret|issued-code/);
      return true;
    });
  }
});

test('generated upload serializes one gzip file using native FormData through Axios', async () => {
  const {client, requests} = captureHttp({formDataCtor: FormData}, [{statusCode:202,data:operation('queued')}]);
  const bytes = gzipSync(Buffer.from('Synthetic runtime archive contents'));
  const filename = 'scout9-runtime.tar.gz';
  await createReleaseClient({key:'synthetic-user-key'}, {client}).upload(bytes, {idempotencyKey:'synthetic-submission'});
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.path, '/v1/utils-platform-upload');
  assert.equal(header(request, 'authorization'), 'Bearer synthetic-user-key');
  assert.equal(header(request, 'x-organization-id'), undefined);
  assert.equal(header(request, 'idempotency-key'), 'synthetic-submission');
  const contentType = header(request, 'content-type');
  assert.match(contentType, /^multipart\/form-data; boundary=\S+$/);
  const form = await new Response(request.body, {headers: {'content-type': contentType}}).formData();
  assert.deepEqual([...form.keys()], ['file']);
  const file = form.get('file');
  assert.equal(file.name, filename);
  assert.equal(file.type, 'application/gzip');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
});

function operation(status, overrides = {}) {
  return {operationId:'00011', kind:'deploy', organizationId:'org', userId:'user', status,
    createdAt:'2026-11-24T12:00:00Z', updatedAt:'2026-11-24T12:00:01Z', ...overrides};
}

test('User session release activation follows the same operation through completion', async () => {
  const {client, requests} = captureHttp({formDataCtor:FormData}, [
    {statusCode:202, data:operation('queued')},
    {data:operation('building')},
    {data:operation('verifying', {releaseId:'r1'})},
    {data:operation('activating', {releaseId:'r1'})},
    {data:operation('activated', {releaseId:'r1'})}
  ]);
  const releases = createReleaseClient(credentialFrom(),{client});
  const initial = await releases.upload(Buffer.from('archive'));
  const states = [];
  const deployed = await waitForActivation(releases, initial, {pollMs:0,onOperation: value => states.push(value.status)});
  assert.deepEqual(states, ['queued','building','verifying','activating','activated']);
  assert.equal(deployed.releaseId,'r1');
  assert.equal(requests[1].options.path,'/v1/utils-platform-deployment?operationId=00011');
  assert.equal(requests.length, 5);
  assert.ok(requests.every(request=>header(request,'authorization')==='Bearer synthetic-token'));
  assert.ok(requests.every(request=>header(request,'x-organization-id')==='org'));
});

test('an uncertain submission is not repeated and explicit retry can reuse the same key and archive', async () => {
  const {client, requests} = captureHttp({formDataCtor:FormData}, [
    {statusCode:503,data:{code:'Unavailable',message:'sensitive-synthetic-detail'}},
    {statusCode:202,data:operation('queued')}
  ]);
  const releases = createReleaseClient({key:'synthetic-key'},{client});
  await assert.rejects(releases.upload(Buffer.from('archive'),{idempotencyKey:'retry-key'}), error => {
    assert.match(error.message, /HTTP 503.*retry-key/);
    assert.doesNotMatch(error.message, /sensitive-synthetic-detail|synthetic-key/);
    return true;
  });
  assert.equal(requests.length,1);
  await releases.upload(Buffer.from('archive'),{idempotencyKey:'retry-key'});
  assert.equal(requests.length,2);
  for (const request of requests) {
    assert.equal(header(request, 'idempotency-key'), 'retry-key');
    const archive = (await new Response(request.body, {headers:{'content-type':header(request,'content-type')}}).formData()).get('file');
    assert.equal(await archive.text(),'archive');
  }
});

test('release polling refuses target changes, failed activation, malformed success, timeout and interruption', async () => {
  const {client} = captureHttp({}, [
    {data:operation('queued',{userId:'someone-else'})},
    {data:operation('failed',{error:{code:'BuildFailed',message:'private diagnostic'}})},
    {data:operation('activated')}
  ]);
  const releases = createReleaseClient({key:'synthetic-key'},{client});
  const initial = operation('queued');
  await assert.rejects(waitForActivation(releases,initial,{pollMs:0}), /unexpected userId.*00011/);
  await assert.rejects(waitForActivation(releases,initial,{pollMs:0}), {
    message: 'Release operation "00011" failed (BuildFailed)'
  });
  await assert.rejects(waitForActivation(releases,initial,{pollMs:0}), /without a release ID.*00011/);
  await assert.rejects(waitForActivation(releases,initial,{waitMs:0}), /timed out.*00011/);
  const controller = new AbortController();
  const pending = waitForActivation(releases,initial,{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending, /interrupted.*00011/);
});

test('failed receiver verification gives recovery guidance and stops release polling', async () => {
  const {client, requests} = captureHttp({}, [{data:operation('failed', {error:{
    code:'receiver_verification_failed', message:'private diagnostic'
  }})}]);
  const releases = createReleaseClient({key:'synthetic-key'}, {client});

  await assert.rejects(waitForActivation(releases, operation('verifying'), {pollMs:0}), {
    message: 'Release operation "00011" failed (receiver_verification_failed). The replacement may already be serving. To restore the previous version, redeploy its source.'
  });
  assert.deepEqual(requests.map(({options}) => [options.method, options.path]), [
    ['GET', '/v1/utils-platform-deployment?operationId=00011']
  ]);
});

test('generated PMT calls carry the selected Service Rep in both request bodies', async () => {
  const {client, requests} = captureHttp();
  const train = {persona:'selected-user', model:'training-model'};
  const transform = {persona:'selected-user', message:'Synthetic draft'};
  await client.train(train);
  await client.transform(transform);
  assert.deepEqual(requests.map(({body}) => JSON.parse(body.toString())), [train, transform]);
});

test('release credential and access refusals are redacted for both authentication methods', async () => {
  for (const credential of [{key:'synthetic-key'},credentialFrom()]) {
    const {client,requests} = captureHttp({formDataCtor:FormData}, [{statusCode:401,data:{message:'revoked-secret'}},
      {statusCode:403,data:{message:'unavailable-private-user'}}]);
    const releases = createReleaseClient(credential,{client});
    await assert.rejects(releases.upload(Buffer.from('archive')), error => {
      assert.match(error.message,/HTTP 401.*credentials were rejected/);
      assert.doesNotMatch(error.message,/revoked-secret|synthetic-token|synthetic-key/);
      return true;
    });
    await assert.rejects(releases.status('another-operation'), error => {
      assert.match(error.message,/HTTP 403.*access denied/);
      assert.doesNotMatch(error.message,/unavailable-private-user|synthetic-token|synthetic-key/);
      return true;
    });
    assert.equal(requests.length,2);
  }
});

test('User-scoped Organization reads and Workflow preview use the generated routes', async () => {
  const result = {message:'Ordinary',progression:{events:[{eventId:'evt',occurrenceId:'occ',workflowId:'wf',status:'started'}]}};
  const organization = {id:'org',name:'Fixture Organization',context:'Fixture Context'};
  const event = privateRuntimeEvent();
  event.conversation.locked = true;
  event.conversation.lockCode = 'opaque_legacy_hold';
  for (const [credential, expected] of [[credentialFrom(), session.accessToken], [{key:'synthetic-user-key'}, 'synthetic-user-key']]) {
    const {client,requests} = captureHttp({},[{data:result},{data:organization}]);
    assert.equal(client.config,undefined);
    assert.equal(client.runPlatformConfig,undefined);
    assert.deepEqual(await run(event,{client,credential}),{message:'Ordinary'});
    assert.deepEqual((await client.organization(organization.id,await requestOptions(credential))).data,organization);
    const [workflow, profile] = requests;
    assert.equal(workflow.options.path,'/v1/utils-platform-run');
    assert.equal(profile.options.path,'/v1/organization?id=org');
    assert.equal(workflow.options.method,'POST');
    assert.equal(profile.options.method,'GET');
    for (const request of requests) {
      assert.equal(header(request,'authorization'),`Bearer ${expected}`);
      assert.equal(header(request,'x-organization-id'),credential.organizationId);
      assert.equal(header(request,'x-opp-app-turn-token'),undefined);
    }
    const body = JSON.parse(workflow.body);
    assert.equal(body.conversation.$id,event.conversation.$id);
    assert.equal(body.$convo,undefined);
    assert.equal(body.conversation.workflow,undefined);
    assert.equal(body.conversation.locked,true);
    assert.equal(body.conversation.lockCode,undefined);
    assert.equal(body.message.workflowResults,undefined);
  }
  const {client,requests} = captureHttp();
  await assert.rejects(run(event,{client,credential:{...credentialFrom(),organizationId:undefined}}),/scout9 use/);
  assert.equal(requests.length,0);
  assert.equal(event.conversation.lockCode,'opaque_legacy_hold');
});

test('local macros use the OPP User API key through Admin as Bearer', async t => {
  const axios = createRequire(import.meta.url)('axios');
  const priorKey = process.env.SCOUT9_USER_API_KEY;
  const priorAdapter = axios.defaults.adapter;
  t.after(() => {
    axios.defaults.adapter = priorAdapter;
    if (priorKey === undefined) delete process.env.SCOUT9_USER_API_KEY;
    else process.env.SCOUT9_USER_API_KEY = priorKey;
  });
  process.env.SCOUT9_USER_API_KEY = 'synthetic-user-key';
  const responses = {
    '/v1/utils-macros-did': {value:true}, '/v1/utils-macros-does': {value:false},
    '/v1/utils-macros-context': {value:{answer:true}}
  };
  const paths = [];
  const auth = [];
  axios.defaults.adapter = async config => {
    const path = new URL(config.url).pathname;
    paths.push(path);
    auth.push(config.headers.get('Authorization'));
    assert.ok(Object.hasOwn(responses,path));
    return {status:200,data:responses[path],headers:{},config};
  };
  const event = privateRuntimeEvent();
  await invokeWorkflow(event, async () => {
    assert.equal(await did('Synthetic historical check'), true);
    assert.equal(await does('Synthetic current check'), false);
    assert.deepEqual(await context('Synthetic Context check'), {answer:true});
    return {};
  });
  assert.deepEqual(paths, Object.keys(responses));
  assert.deepEqual(auth, paths.map(() => 'Bearer synthetic-user-key'));
});
