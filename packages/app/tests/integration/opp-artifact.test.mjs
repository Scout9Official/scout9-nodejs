import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import decompress from 'decompress';
import { create } from '../../../create-scout9/index.js';
import { archiveApp, stageApp } from '../../src/core/artifact.js';
import { Scout9Platform } from '../../src/platform.js';
import { workflowEvent } from '../fixtures/conversation-workflow.js';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(appRoot, 'scout9-app.js');

async function fixture(testContext, {types = null, local = false, jest = false, template = 'skeleton'} = {}) {
  const cwd = await mkdtemp(join(appRoot, '.test-opp-artifact-'));
  testContext.after(() => rm(cwd, {recursive:true,force:true}));
  await create(cwd, {name:'synthetic-app', template, types, jest});
  const file = join(cwd,'package.json');
  const manifest = JSON.parse(await readFile(file,'utf8'));
  if (types === 'typescript') manifest.devDependencies.typescript = require('typescript/package.json').version;
  if (local) manifest.dependencies['@scout9/app'] = 'file:..';
  await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
  // Fixture lock metadata stays local. A separate frozen-install smoke test
  // verifies the generated project against a real registry-derived lockfile.
  const {name, version, dependencies, devDependencies} = manifest;
  const packages = {'':{name,version,dependencies,devDependencies}};
  for (const [dependency, spec] of Object.entries({...dependencies,...devDependencies})) {
    packages[`node_modules/${dependency}`] = spec === 'file:..'
      ? {resolved:'..',link:true} : {version:spec.replace(/^\^/, ''),resolved:`https://registry.npmjs.org/${dependency}/synthetic.tgz`};
  }
  await writeFile(join(cwd,'package-lock.json'), JSON.stringify({name,version,lockfileVersion:3,packages}, null, 2) + '\n');
  return cwd;
}

async function fileMap(archive) {
  return Object.fromEntries((await decompress(archive)).filter(entry => entry.type === 'file').map(entry => [entry.path,entry.data.toString()]));
}

test('managed archive stages one runtime manifest, preserves the lock, and excludes developer files', async t => {
  const cwd = await fixture(t);
  assert.deepEqual(JSON.parse(await readFile(join(cwd,'opp.yaml'),'utf8')), {});
  await writeFile(join(cwd,'.env'),'SCOUT9_USER_API_KEY=synthetic-root-secret\n');
  await writeFile(join(cwd,'src','.env'),'TOKEN=synthetic-nested-secret\n');
  await writeFile(join(cwd,'src','credentials.json'),'"synthetic-key-file"');
  await writeFile(join(cwd,'Dockerfile'),'CUSTOM_RECIPE_SENTINEL');
  await writeFile(join(cwd,'config.js'),'LEGACY_CONFIG_SENTINEL');
  const legacyAgents = join(cwd,'src','entities','agents');
  await mkdir(legacyAgents,{recursive:true});
  await writeFile(join(legacyAgents,'index.js'),'export default { phone: "synthetic-contact" };');
  const archive = await archiveApp({cwd});
  assert.deepEqual(await archiveApp({cwd}),archive);
  const files = await fileMap(archive);
  assert.equal(files['package.json'],await readFile(join(cwd,'package.json'),'utf8'));
  assert.equal(files['package-lock.json'],await readFile(join(cwd,'package-lock.json'),'utf8'));
  assert.deepEqual(Object.keys(files).filter(path => !path.includes('/')).sort(),
    ['app.js','opp.json','package-lock.json','package.json']);
  assert.equal(files['opp.json'],'{}\n');
  assert.ok(files['src/app.js']);
  assert.doesNotMatch(Object.keys(files).join('\n'), /\.env|\.tar\.gz|credentials\.json|entities\/agents/);
  assert.doesNotMatch(JSON.stringify(files), /synthetic-root-secret|synthetic-nested-secret|synthetic-key-file|synthetic-contact|CUSTOM_RECIPE_SENTINEL|LEGACY_CONFIG_SENTINEL/);
});

test('managed archive retains Unicode filenames and paths longer than a USTAR header can hold', async t => {
  const cwd = await fixture(t);
  const unicodePath = 'src/東京.js';
  const nested = ['src', 'a'.repeat(90), 'b'.repeat(90), 'c'.repeat(90)];
  const longPath = [...nested, 'helper.js'].join('/');
  await mkdir(join(cwd, ...nested), {recursive:true});
  await writeFile(join(cwd, unicodePath), 'export const label = "東京";');
  await writeFile(join(cwd, longPath), 'export const helper = true;');

  const files = await fileMap(await archiveApp({cwd}));
  assert.equal(files[unicodePath], 'export const label = "東京";');
  assert.equal(files[longPath], 'export const helper = true;');
});

test('offline CLI build stages JavaScript without a project key and runs the stock Skeleton handler', {timeout:8000}, async t => {
  const cwd = await fixture(t,{local:true});
  await assert.rejects(readFile(join(cwd,'.env')), {code:'ENOENT'});
  assert.match(await readFile(join(cwd,'README.md'),'utf8'), /Authorization: Bearer <credential>/);
  for (const name of ['index.js','entities/agents/index.js','entities/customers/api.js','lib/customer-db.js']) {
    await assert.rejects(readFile(join(cwd,'src',name)),{code:'ENOENT'});
  }
  const pkg = JSON.parse(await readFile(join(cwd,'package.json'),'utf8'));
  assert.equal(pkg.scripts.test,undefined);
  assert.equal(pkg.dependencies['@scout9/crm'],undefined);
  const build = await exec(process.execPath, [cli,'build','--dest','preview'], {cwd,env:{...process.env,SCOUT9_API_KEY:''}});
  assert.match(build.stdout,/Staged OPP App/);
  const child = spawn(process.execPath, ['preview/app.js'], {cwd,env:{...process.env,
    HOST:'127.0.0.1',PORT:'0',DEV_MODE:'false',TEST_MODE:'false',SCOUT9_API_KEY:''},stdio:['ignore','pipe','pipe']});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child,'exit');
    }
  });
  const readUrl = new Promise((resolve,reject) => {
    child.once('error',reject);
    child.once('exit',code => reject(new Error(`Preview receiver exited with status ${code}`)));
    child.stdout.on('data',chunk => {
      const url = chunk.toString().match(/Running Scout9 app on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url) resolve(url);
    });
  });
  const event = workflowEvent();
  const answer = await fetch(await readUrl,{method:'POST',signal:AbortSignal.timeout(4000),headers:{'content-type':'application/json'},
    body:JSON.stringify({$convo:event.conversation.$id,event})});
  assert.equal(answer.status,200);
  const [slot] = await answer.json();
  assert.equal(slot.forward,true);
  assert.equal(slot.forwardNote,'@TODO implement');
  await assert.rejects(archiveApp({cwd}), /registry dependency/);
});

test('scaffolds expose npm test only when Jest is selected', async t => {
  for (const template of ['skeleton', 'default', 'advanced']) {
    const plain = await fixture(t,{template});
    const plainPackage = JSON.parse(await readFile(join(plain,'package.json'),'utf8'));
    assert.equal(plainPackage.scripts.test,undefined,template);

    const withJest = await fixture(t,{template,jest:true});
    const jestPackage = JSON.parse(await readFile(join(withJest,'package.json'),'utf8'));
    assert.equal(jestPackage.scripts.test,'npm run test:unit',template);
    assert.equal(jestPackage.scripts.pretest,undefined,template);
    assert.match(jestPackage.scripts['test:unit'],/jest$/,template);
    if (template === 'skeleton') assert.ok(await readFile(join(withJest,'src','app.test.js'),'utf8'));
  }
});

test('the CLI rejects retired standalone commands', async () => {
  const {stdout} = await exec(process.execPath, [cli,'--help']);
  assert.doesNotMatch(stdout,/^\s+(test|sync|organizations|config)\b/m);
  for (const command of ['test', 'sync', 'organizations', 'config']) {
    await assert.rejects(exec(process.execPath, [cli,command]), error =>
      error.code === 1 && error.stderr.includes(`Invalid command: ${command}`));
  }
});

test('custom TypeScript entry is compiled using the project lock and staged as JavaScript', async t => {
  const cwd = await fixture(t,{types:'typescript'});
  await rm(join(cwd,'src','app.js'));
  await writeFile(join(cwd,'src','app.ts'), 'export default function App(): {message: string} { return {message: "compiled"}; }\n');
  await writeFile(join(cwd,'tsconfig.json'), JSON.stringify({include:['src/app.ts'],compilerOptions:{target:'ES2022',module:'NodeNext',skipLibCheck:true,noEmit:true}}));
  const staged = await stageApp({cwd,dest:'preview'});
  const files = await fileMap(await archiveApp({cwd}));
  await assert.rejects(readFile(join(staged.directory,'Dockerfile')), {code:'ENOENT'});
  assert.match(files['src/app.js'],/return \{ message: "compiled" \}/);
  assert.equal(files['src/app.ts'],undefined);
  assert.equal(staged.entry,join(cwd,'preview','app.js'));
});

test('staging refuses lock drift, nested destinations and preexisting output', async t => {
  const cwd = await fixture(t);
  await assert.rejects(stageApp({cwd,dest:'src/build'}),/separate from the project source/);
  await mkdir(join(cwd,'existing'));
  await writeFile(join(cwd,'existing','preserve'),'untouched');
  await assert.rejects(stageApp({cwd,dest:'existing'}),/fresh staging directory/);
  assert.equal(await readFile(join(cwd,'existing','preserve'),'utf8'),'untouched');
  const lockPath = join(cwd,'package-lock.json');
  const lock = JSON.parse(await readFile(lockPath,'utf8'));
  lock.packages[''].dependencies.kleur = '0.0.0';
  await writeFile(lockPath,JSON.stringify(lock));
  await assert.rejects(stageApp({cwd}), /does not match dependencies.kleur/);
});

test('local builds and deploy archives share one strict YAML, JSON, or JavaScript manifest', async t => {
  const cwd = await fixture(t);
  const preload = join(cwd, 'transport.cjs');
  await writeFile(preload, `require('axios').defaults.adapter = () => { throw new Error('Unexpected HTTP request'); };`);
  const command = (...args) => exec(process.execPath, ['--require',preload,cli,...args], {cwd});
  const yaml = join(cwd, 'opp.yaml');
  const json = join(cwd, 'opp.json');
  const js = join(cwd, 'opp.js');
  const build = (dest = 'preview-rejected') => command('build', '--dest', dest);
  async function assertManifest(dest) {
    await build(dest);
    assert.equal(await readFile(join(cwd, dest, 'opp.json'), 'utf8'), '{}\n');
  }
  await assertManifest('preview-yaml');
  await writeFile(json, '{}');
  await assert.rejects(build(), error => /Found opp.yaml, opp.json/.test(error.stderr));
  await assert.rejects(archiveApp({cwd}), /Found opp.yaml, opp.json/);
  await rm(yaml);
  await assertManifest('preview-json');
  const files = await fileMap(await archiveApp({cwd}));
  assert.equal(files['opp.json'], '{}\n');
  await writeFile(json, '{"llm":{"apiKey":"synthetic-secret"}}');
  await assert.rejects(build(), error => /must contain an empty object/.test(error.stderr) &&
    !error.stderr.includes('synthetic-secret'));
  await rm(json);
  await assertManifest('preview-default');
  assert.equal((await fileMap(await archiveApp({cwd})))['opp.json'], '{}\n');
  await writeFile(js, 'export default Object.freeze({});');
  await assertManifest('preview-js');
  const stagedJs = await fileMap(await archiveApp({cwd}));
  assert.equal(stagedJs['opp.json'], '{}\n');
  assert.equal(Object.hasOwn(stagedJs, 'opp.js'), false);
  await writeFile(js, 'export default {managedRuntime: false};');
  await assert.rejects(archiveApp({cwd}), /opp.js must contain an empty object/);
  await writeFile(js, 'throw new Error("conflicting module must never run");');
  await writeFile(yaml, '[invalid:');
  await assert.rejects(build(), error => /Found opp.yaml, opp.js/.test(error.stderr));
  await rm(js);
  await assert.rejects(build(), error => /Could not load opp.yaml/.test(error.stderr));
  await assert.rejects(command('dev', '--organization', 'fixture-org'), error => /Could not load opp.yaml/.test(error.stderr));
});

test('terminal App dev runs the staged Workflow across turns in scripted and interactive sessions', {timeout:15000}, async t => {
  const cwd = await fixture(t,{local:true});
  await writeFile(join(cwd,'src','app.js'), `
    import { reply } from '@scout9/app';
    console.log('Workflow module loaded');
    export default async ({ conversation, message, messages, context }) => {
      console.log('Workflow diagnostic');
      if (message.content === 'Fail') throw new Error('Synthetic Workflow failure');
      if (message.content === 'Organization') return reply(conversation.$business ?? 'No Organization');
      const previous = context.last ?? 'none';
      return [reply(previous + ':' + messages.length + ':' + message.content), {contextUpsert:{last: message.content}}];
    };
  `);
  const preload = join(cwd,'terminal.cjs');
  await writeFile(preload, `
    require('axios').defaults.adapter = () => { throw new Error('Unexpected HTTP request'); };
    globalThis.fetch = () => { throw new Error('Unexpected fetch'); };
    const assert = require('node:assert/strict');
    const entries = JSON.parse(process.env.TEST_DEV_STORE);
    require('@napi-rs/keyring').AsyncEntry = class {
      constructor(service, account) {
        assert.equal(service, 'com.scout9.opp-cli');
        this.account = account;
      }
      getPassword() {
        if (entries === null) throw new Error('Synthetic credential-store failure');
        return entries[this.account] === undefined ? null : JSON.stringify(entries[this.account]);
      }
    };
    if (process.env.TEST_INTERACTIVE) for (const stream of [process.stdin, process.stderr]) {
      Object.defineProperty(stream, 'isTTY', {value:true});
    }
  `);
  async function session(input, {interactive = false, store = {}, args = []} = {}) {
    const child = spawn(process.execPath,['--require',preload,cli,'dev',...args],{
      cwd, stdio:['pipe','pipe','pipe'], env:{...process.env,TEST_INTERACTIVE:interactive ? '1' : '',TEST_DEV_STORE:JSON.stringify(store)}
    });
    let stdout = '', stderr = '', answered = false;
    child.stdout.on('data',chunk => {stdout += chunk;});
    child.stderr.on('data',chunk => {
      stderr += chunk;
      if (interactive && !answered && stderr.includes('Customer>')) {
        answered = true;
        child.stdin.end(input);
      }
    });
    if (!interactive) child.stdin.end(input);
    const [code] = await once(child,'close');
    return {code,stdout,stderr};
  }
  const scripted = await session('First\nSecond\n/conversation\n');
  assert.equal(scripted.code,0,scripted.stderr);
  assert.match(scripted.stderr,/Workflow module loaded/);
  assert.match(scripted.stderr,/Workflow diagnostic/);
  const [first, second, state] = scripted.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(first[0].message,'none:1:First');
  assert.equal(second[0].message,'First:3:Second');
  assert.deepEqual(state.messages.map(({role,content}) => [role,content]),
    [['customer','First'],['agent','none:1:First'],['customer','Second'],['agent','First:3:Second']]);
  assert.deepEqual(state.context,{last:'Second'});
  assert.equal(Object.hasOwn(state.conversation, '$business'), false);

  const selected = {
    'active-session': {userId: 'local-user', refreshToken: 'synthetic-token'},
    'selected-organization': {userId: 'local-user', organizationId: 'saved-org'}
  };
  const ordinaryInput = 'Organization\n/conversation\n';
  const saved = await session(ordinaryInput,{store:selected});
  assert.equal(saved.code,0,saved.stderr);
  const [savedReply,savedState] = saved.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(savedReply[0].message,'saved-org');
  assert.equal(savedState.conversation.$business,'saved-org');

  const interactive = await session('Hello\n/conversation\n/exit\n',{interactive:true,store:selected});
  assert.equal(interactive.code,0,interactive.stderr);
  assert.match(interactive.stdout,/App> none:1:Hello/);
  assert.match(interactive.stdout,/"role":"customer"/);
  assert.match(interactive.stdout,/"\$business":"saved-org"/);

  const overridden = await session(ordinaryInput,{store:selected,args:['--organization','override-org']});
  assert.equal(overridden.code,0,overridden.stderr);
  const [overrideReply,overrideState] = overridden.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(overrideReply[0].message,'override-org');
  assert.equal(overrideState.conversation.$business,'override-org');
  const offlineOverride = await session(ordinaryInput,{store:null,args:['--organization','offline-org']});
  assert.equal(offlineOverride.code,0,offlineOverride.stderr);
  assert.match(offlineOverride.stdout,/"message":"offline-org"/);
  assert.doesNotMatch(offlineOverride.stderr,/saved Organization/);

  const foreignSelection = await session(ordinaryInput,{store:{...selected,
    'selected-organization': {userId:'different-user',organizationId:'foreign-org'}}});
  assert.equal(foreignSelection.code,0,foreignSelection.stderr);
  assert.match(foreignSelection.stdout,/"message":"No Organization"/);
  const unavailableStore = await session(ordinaryInput,{store:null});
  assert.equal(unavailableStore.code,0,unavailableStore.stderr);
  assert.match(unavailableStore.stdout,/"message":"No Organization"/);
  assert.match(unavailableStore.stderr,/Could not read the saved Organization/);

  const invalid = await session('',{store:selected,args:['--organization','bad/id']});
  assert.equal(invalid.code,1);
  assert.match(invalid.stderr,/valid Organization ID/);
  assert.doesNotMatch(invalid.stderr,/Workflow module loaded/);
  const failure = await session('Fail\n');
  assert.equal(failure.code,1);
  assert.equal(failure.stdout,'');
  assert.match(failure.stderr,/Synthetic Workflow failure/);
  assert.equal((await readdir(cwd)).some(name => name.startsWith('.opp-dev-')),false);
});

test('the normal deploy entry sends the managed archive and waits for activation without project credentials', async t => {
  const cwd = await fixture(t);
  const initial = {status:'queued',operationId:'deploy-1',kind:'deploy',organizationId:'org',userId:'user',
    createdAt:'2026-11-24T00:00:00Z',updatedAt:'2026-11-24T00:00:00Z'};
  const client = {
    async upload(bytes, options) {
      assert.equal(options.idempotencyKey,'one-logical-release');
      const files = await fileMap(bytes);
      assert.ok(files['src/app.js']);
      assert.equal(Object.hasOwn(files,'Dockerfile'),false);
      assert.equal(Object.hasOwn(files,'config.js'),false);
      assert.equal(files['opp.json'],'{}\n');
      return initial;
    },
    status(id) {
      assert.equal(id,initial.operationId);
      return {...initial,status:'activated',releaseId:'release-1'};
    }
  };
  const states = [];
  const activated = await Scout9Platform.deploy({cwd,client,pollMs:0,idempotencyKey:'one-logical-release',onOperation: value => states.push(value.status)});
  assert.deepEqual(states,['queued','activated']);
  assert.equal(activated.releaseId,'release-1');
});

test('the CLI dispatches deploy, status, run and Admin operations with a User Bearer key', {timeout:15000}, async t => {
  const cwd = await fixture(t);
  await rm(join(cwd,'opp.yaml'));
  await writeFile(join(cwd,'opp.js'), 'console.log(\'Manifest diagnostic\'); export default {};');
  await writeFile(join(cwd,'.env'),'SCOUT9_API_KEY=synthetic-obsolete-organization-key\n');
  const event = workflowEvent();
  await writeFile(join(cwd,'event.json'),JSON.stringify(event));
  const preload = join(cwd,'transport.cjs');
  await writeFile(preload, `
    const assert = require('node:assert/strict');
    const axios = require('axios');
    axios.defaults.adapter = async config => {
      assert.equal(config.headers.get('Authorization'),'Bearer synthetic-cli-key');
      const url = new URL(config.url);
      const kind = process.env.TEST_RELEASE_KIND;
      if (kind === 'run') {
        assert.equal(url.pathname,'/v1/utils-platform-run');
        assert.equal(config.method,'post');
        assert.equal(JSON.parse(config.data).conversation.$id,process.env.TEST_CONVERSATION);
        return {status:200,data:{message:'Synthetic public reply'},headers:{},config};
      }
      if (kind === 'organization' || kind === 'agent') {
        const id = kind === 'organization' ? 'org' : 'user';
        assert.equal(url.pathname,'/v1/' + kind);
        assert.equal(url.searchParams.get('id'),id);
        assert.equal(config.method,'get');
        assert.equal(config.headers.get('X-Organization-Id'),undefined);
        return {status:200,data:{id},headers:{},config};
      }
      if (kind === 'entity-page') {
        assert.equal(url.pathname,'/v1/entities/catalog/rows');
        assert.equal(url.searchParams.get('next'),'page-token');
        assert.equal(url.searchParams.has('limit'),false);
        return {status:200,data:{rows:[]},headers:{},config};
      }
      if (kind === 'entity-patch') {
        assert.equal(url.pathname,'/v1/entities/catalog/rows/row-42');
        assert.equal(config.method,'patch');
        assert.deepEqual(JSON.parse(config.data),{data:{label:'Updated',nullable:null}});
        return {status:200,data:{id:'row-42'},headers:{},config};
      }
      const common = {operationId:'00011',kind,organizationId:'org',userId:'user',createdAt:'2026-11-24T00:00:00Z',updatedAt:'2026-11-24T00:00:00Z'};
      const releaseId = 'release-new';
      if (url.pathname.endsWith('-deployment')) {
        assert.equal(url.searchParams.get('operationId'),'00011');
        return {status:200,data:{...common,status:'activated',releaseId},headers:{},config};
      }
      assert.equal(config.headers.get('Idempotency-Key'),'00004');
      assert.equal(url.pathname,'/v1/utils-platform-upload');
      assert.deepEqual([...config.data.keys()],['file']);
      const file = config.data.get('file');
      assert.equal(file.type,'application/gzip');
      assert.ok(file.size > 0);
      return {status:202,data:{...common,status:'queued'},headers:{},config};
    };
  `);
  const run = async (kind, ...args) => {
    const {stdout, stderr} = await exec(process.execPath,['--require',preload,cli,...args],{cwd,
      env:{...process.env,SCOUT9_USER_API_KEY:'synthetic-cli-key',TEST_RELEASE_KIND:kind,TEST_CONVERSATION:event.conversation.$id}});
    assert.doesNotMatch(stdout + stderr,/synthetic-cli-key|synthetic-obsolete-organization-key/);
    if (['run','organization','agent','entity-page','entity-patch'].includes(kind)) return JSON.parse(stdout);
    return stdout.trim().split('\n').map(JSON.parse);
  };
  const deployed = await run('deploy','deploy','--idempotency-key','00004');
  assert.deepEqual(deployed.map(value=>value.status),['queued','activated']);
  assert.equal(deployed[1].releaseId,'release-new');
  const [status] = await run('deploy','status','00011');
  assert.equal(status.status,'activated');
  assert.deepEqual(await run('run','run','event.json'),{message:'Synthetic public reply'});
  assert.deepEqual(await run('organization','admin','organization','["org"]'),{id:'org'});
  assert.deepEqual(await run('agent','admin','agent','["user"]'),{id:'user'});
  assert.deepEqual(await run('entity-page','admin','listEntityRows','["catalog",null,"page-token"]'),{rows:[]});
  assert.deepEqual(await run('entity-patch','admin','patchEntityRow','["catalog","row-42",{"data":{"label":"Updated","nullable":null}}]'),{id:'row-42'});
  for (const operation of ['config', 'runPlatformConfig', 'updateEntity']) {
    await assert.rejects(run('organization','admin',operation,'[]'), error => /Unknown Admin operation/.test(error.stderr));
  }
  await assert.rejects(run('organization','admin','organization'), error => /1 required/.test(error.stderr));
  await assert.rejects(run('organization','admin','entityRow','["catalog"]'), error => /2 required/.test(error.stderr));
});
