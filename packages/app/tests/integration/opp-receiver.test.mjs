import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Configuration, Scout9Api } from '@scout9/admin';
import { run } from '../../src/core/index.js';
import { workflowEvent } from '../fixtures/conversation-workflow.js';

test('stock HTTP Workflow route isolates overlapping turns and preserves progression', {timeout: 12000}, async () => {
  const work = await mkdtemp(fileURLToPath(new URL('../../.test-opp-receiver-', import.meta.url)));
  let child;
  try {
    await mkdir(join(work, 'src/commands/nested'), {recursive: true});
    await copyFile(new URL('../../src/core/templates/app.js', import.meta.url), join(work, 'app.js'));
    await writeFile(join(work, 'opp.json'), '{}\n');
    await writeFile(join(work, 'src/gate.js'), `
      export let start, release;
      export const started = new Promise(resolve => { start = resolve; });
      export const released = new Promise(resolve => { release = resolve; });
    `);
    await writeFile(join(work, 'src/app.js'), `
      import { createRequire } from 'node:module';
      import { context, did, does, reply } from '@scout9/app';
      import { start, started, release, released } from './gate.js';
      const { reply: commonJsReply } = createRequire(import.meta.url)('@scout9/app');
      export default event => {
        const id = event.conversation.$id;
        if (id === 'sync') return { instructions: 'Synchronous slot' };
        if (id === 'invalid-output') return {message: 123};
        if (id === 'report') return { progression: { events: [
          { eventId: 'finished', occurrenceId: 'c', workflowId: 'rental', status: 'completed' }
        ] } };
        if (id === 'public') return [
          { message: 'Ordinary reply', progression: { events: [
            { eventId: 'public-start', occurrenceId: 'public-test', workflowId: 'rental', status: 'started' }
          ] } },
          { instructions: 'Ordinary instruction' }
        ];
        if (id === 'failure') {
          reply('Discard this draft');
          throw new Error('Synthetic failure');
        }
        if (id === 'missing' || id === 'refused') return did('Check credential');
        if (id === 'clean') return reply('Clean');
        if (id === 'beta') return started.then(async () => {
          try {
            if (!await does('Check credential')) throw new Error('Unexpected macro reply');
            if (!await context('Check context credential')) throw new Error('Unexpected Context reply');
            return commonJsReply(event.customer.id);
          } finally { release(); }
        });
        reply('First Workflow slot');
        start();
        return released.then(async () => {
          if (!await did('Check credential')) throw new Error('Unexpected macro reply');
          return [{ progression: { events: [
            { eventId: 'event-a', occurrenceId: 'a', workflowId: 'rental', status: 'in_progress', stepId: 'check', stepStatus: 'failed' },
            { eventId: 'event-b', occurrenceId: 'b', workflowId: 'rental', status: 'started' }
          ] } }, reply(event.customer.id)];
        });
      };
    `);
    const legacyCommand = "export default () => ({ message: 'Legacy command reply' });";
    await writeFile(join(work, 'src/commands/check.js'), legacyCommand);
    await writeFile(join(work, 'src/commands/nested/child.js'), legacyCommand);
    await writeFile(join(work, 'boot.js'), `
      import assert from 'node:assert/strict';
      import { createRequire } from 'node:module';
      const axios = createRequire(import.meta.url)('axios');
      axios.defaults.adapter = async config => {
        const data = JSON.parse(config.data);
        const id = data.convoId;
        console.log('Synthetic macro request:', id);
        assert.ok(['alpha','beta','refused'].includes(id));
        assert.equal(config.headers.get('Authorization'), 'Bearer token-' + id);
        assert.equal(config.maxRedirects, 0);
        assert.equal(data.event.conversation.$id, id);
        assert.equal(data.event.customer.id, 'customer-' + id);
        assert.equal(data.event.conversation.$business, undefined);
        assert.equal(data.event.conversation.workflow, undefined);
        if (id === 'alpha') {
          assert.equal(data.event.conversation.locked, true);
          assert.equal(data.event.conversation.lockCode, undefined);
        }
        if (id === 'beta') assert.equal(data.event.conversation.lockCode, 'manual_mode');
        assert.ok(!JSON.stringify(data).includes('token-' + id));
        if (id === 'refused') throw Object.assign(new Error('token-refused'), {response:{status:401,data:'token-refused'}});
        return {status:200,data:{value:true},headers:{},config};
      };
      const { listen } = await import('./app.js');
      listen();
    `);
    child = spawn(process.execPath, ['boot.js'], {cwd: work, env: {...process.env,
      HOST: '127.0.0.1', PORT: '0', DEV_MODE: 'false', TEST_MODE: 'false', SCOUT9_API_KEY: 'synthetic-legacy'
    }, stdio: ['ignore', 'pipe', 'pipe']});
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics += chunk; });
    let stdout = '';
    const listening = await new Promise((resolve, reject) => {
      child.stdout.on('data', chunk => {
        stdout += chunk;
        const url = stdout.match(/Running Scout9 app on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        if (url) resolve(url);
      });
      child.once('error', reject);
      child.once('close', code => reject(new Error(`Receiver exited (${code})\n${diagnostics}`)));
    });
    const post = async (id, { route = '/', token, envelopeId = id, editEvent } = {}) => {
      const event = workflowEvent();
      event.conversation.$id = id;
      event.conversation.$business = 'synthetic-private-business';
      if (id === 'alpha') Object.assign(event.conversation, {locked:true,lockCode:'opaque_legacy_hold'});
      if (id === 'beta') Object.assign(event.conversation, {locked:true,lockCode:'manual_mode'});
      event.customer.id = `customer-${id}`;
      editEvent?.(event);
      const response = await fetch(listening + route, {method: 'POST', signal: AbortSignal.timeout(4000),
        headers: {'content-type': 'application/json', 'authorization': 'Bearer synthetic-invoker',
          ...(token ? {'X-OPP-App-Turn-Token': token} : {})}, body: JSON.stringify({$convo: envelopeId, event})});
      const isJson = response.headers.get('content-type')?.startsWith('application/json');
      return {status: response.status, body: isJson ? await response.json() : await response.text()};
    };

    const [workflow, secondWorkflow] = await Promise.all([
      post('alpha', {token: 'token-alpha'}),
      post('beta', {token: 'token-beta'})
    ]);
    assert.equal(workflow.status, 200);
    assert.deepEqual(workflow.body.slice(1), [{ message: 'First Workflow slot' }, { message: 'customer-alpha' }]);
    assert.deepEqual(workflow.body[0].progression.events.map(({occurrenceId,status}) => [occurrenceId,status]),
      [['a','in_progress'],['b','started']]);
    assert.deepEqual(secondWorkflow, {status: 200, body: [{message: 'customer-beta'}]});
    const legacy = await Promise.all(['/commands/check', '/commands/nested/child'].map(route => post('legacy', {route})));
    assert.deepEqual(legacy.map(({status}) => status), [404, 404]);
    assert.deepEqual(await post('report'), {status: 200, body: {progression:{events:[
      {eventId:'finished',occurrenceId:'c',workflowId:'rental',status:'completed'}
    ]}}});
    assert.deepEqual(await post('sync'), {status: 200, body: {instructions: 'Synchronous slot'}});
    const invalidInput = await post('sync', {editEvent: event => { delete event.conversation.$id; }});
    assert.equal(invalidInput.status, 400);
    assert.equal(invalidInput.body.status, 'Invalid WorkflowEvent Input');
    const invalidOutput = await post('invalid-output');
    assert.equal(invalidOutput.status, 500);
    assert.equal(invalidOutput.body.status, 'Invalid PMTFlowResponse Output');
    assert.deepEqual(await post('sync', {token: 'invalid,token'}), {
      status: 400, body: {error: 'Invalid Workflow turn credential header'}
    });
    assert.equal((await post('failure', {envelopeId: 'wrong'})).status, 400);
    assert.equal((await post('failure')).status, 500);
    assert.equal((await post('refused', {token: 'token-refused'})).status, 401);
    assert.deepEqual(await post('clean'), {status: 200, body: [{message: 'Clean'}]});

    // Simulate only the Middleware wire adapter. The SDK and managed receiver
    // run normally, while public binding and hosted issuance stay server-owned.
    const receiverResponses = [];
    const publicClient = new Scout9Api(new Configuration({baseOptions:{adapter: async config => {
      assert.equal(new URL(config.url).pathname, '/v1/utils-platform-run');
      assert.equal(config.headers.get('Authorization'), 'Bearer synthetic-user-key');
      assert.equal(config.headers.get('X-OPP-App-Turn-Token'), undefined);
      const event = JSON.parse(config.data);
      assert.equal(event.$convo, undefined);
      const response = await fetch(listening + '/', {method:'POST', signal:AbortSignal.timeout(4000),
        headers:{'content-type':'application/json',authorization:'Bearer synthetic-invoker'},
        body: JSON.stringify({$convo:event.conversation.$id, event})});
      const data = await response.json();
      receiverResponses.push(data);
      if (!response.ok) throw Object.assign(new Error('Receiver refused the callback'), {response:{status:response.status}});
      return {status:response.status,data,headers:{},config};
    }}}));
    const runPublic = id => {
      const event = workflowEvent();
      event.conversation.$id = id;
      return run(event, {client:publicClient,credential:{key:'synthetic-user-key'}});
    };
    assert.deepEqual(await runPublic('public'), [{message:'Ordinary reply'}, {instructions:'Ordinary instruction'}]);
    assert.equal(receiverResponses[0][0].progression.events[0].eventId, 'public-start');
    await assert.rejects(runPublic('missing'), /Public Workflow run failed \(HTTP 500\)/);
    assert.match(receiverResponses[1].error, /Hosted Workflow turn credential is missing/);
    const macroRequests = Array.from(stdout.matchAll(/Synthetic macro request: (\S+)/g), match => match[1]);
    assert.deepEqual(macroRequests.sort(), ['alpha','beta','beta','refused']);
    assert.equal((await fetch(listening + '/', {signal:AbortSignal.timeout(4000)})).status, 404);
    assert.equal((await fetch(listening + '/entity/legacy', {signal:AbortSignal.timeout(4000)})).status, 404);
    assert.doesNotMatch(stdout + diagnostics, /token-(alpha|beta|refused)|synthetic-invoker|synthetic-private-business/);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await rm(work, {recursive:true, force:true});
  }
});
