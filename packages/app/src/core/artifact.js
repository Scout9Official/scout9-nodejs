import archiver from 'archiver';
import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { loadRuntimeManifest } from './runtime-manifest.js';

const exec = promisify(execFile);
const templates = new URL('./templates/', import.meta.url);
const dependencyFields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const receiverDependencies = ['@scout9/app', '@scout9/admin', 'body-parser',
  'kleur', 'polka', 'zod', 'zod-validation-error'];

async function exists(filepath) {
  return access(filepath, fsConstants.F_OK).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function assertRegistryDependency(key, spec) {
  if (typeof spec !== 'string' || /^(?:\.|\/|~\/|[a-z]+:|git@)|[\\/@?#]/i.test(spec)) {
    throw new Error(`The managed artifact requires a registry dependency for ${key}`);
  }
}

async function lockedProject(root, deployable) {
  const manifest = await readFile(path.join(root, 'package.json'));
  const lockfile = await readFile(path.join(root, 'package-lock.json')).catch(error => {
    if (error.code === 'ENOENT') throw new Error('A matching package-lock.json is required. Run npm install in the App project first.');
    throw error;
  });
  const pkg = JSON.parse(manifest.toString());
  const lock = JSON.parse(lockfile.toString());
  if (pkg.type !== 'module') throw new Error('The App project package.json must set "type": "module"');
  if (!lock.packages?.[''] || lock.lockfileVersion < 2 || pkg.workspaces) {
    throw new Error('Use a standalone App project with an npm lockfile that lists its packages');
  }
  for (const key of ['name', 'version']) {
    if (pkg[key] !== lock.packages[''][key]) throw new Error(`package-lock.json does not match package.json for ${key}`);
  }
  for (const field of dependencyFields) {
    const expected = pkg[field] ?? {};
    const recorded = lock.packages[''][field] ?? {};
    const names = new Set([...Object.keys(expected), ...Object.keys(recorded)]);
    for (const name of names) {
      if (expected[name] !== recorded[name]) throw new Error(`package-lock.json does not match ${field}.${name}`);
      if (deployable) assertRegistryDependency(name, expected[name]);
    }
  }
  for (const name of receiverDependencies) {
    if (!pkg.dependencies?.[name] || !lock.packages[`node_modules/${name}`]) {
      throw new Error(`Add ${name} to the App's locked runtime dependencies`);
    }
  }
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name) continue;
    if (deployable && (entry.link || !name.startsWith('node_modules/'))) {
      throw new Error('Managed artifacts require registry packages in package-lock.json');
    }
    if (entry.resolved?.startsWith('http:') || entry.resolved?.startsWith('https:')) {
      const url = new URL(entry.resolved);
      if (url.username || url.password || url.search || url.hash) {
        throw new Error('The lockfile contains a registry URL with embedded credentials or parameters');
      }
    }
    if (deployable && entry.resolved && !entry.resolved.startsWith('https:')) {
      throw new Error('Managed artifacts require HTTPS registry packages in package-lock.json');
    }
  }
  return {manifest, lockfile, lock};
}

async function sourceFiles(root, relative = '') {
  const files = [];
  const entries = await readdir(path.join(root, relative), {withFileTypes:true});
  for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const name = entry.name;
    const key = path.join(relative, name);
    if (name.startsWith('.') || name === 'node_modules' || /(?:\.test|\.spec)\./.test(name) ||
        /^(?:credentials|secrets|service-account)(?:\.|$)/i.test(name)) continue;
    if (key === path.join('entities', 'agents')) continue;
    if (entry.isSymbolicLink()) throw new Error('Symlinks in App sources are unsupported');
    if (entry.isDirectory()) files.push(...await sourceFiles(root, key));
    else if (entry.isFile() && /\.(?:[cm]?js|[cm]?ts|json)$/.test(name)) files.push(key);
  }
  return files;
}

async function copySources(source, destination, files) {
  for (const file of files) {
    const output = path.join(destination, file);
    await mkdir(path.dirname(output), {recursive:true});
    await copyFile(path.join(source, file), output);
  }
}

async function compileSources(root, source, output, lock) {
  const require = createRequire(path.join(root, 'package.json'));
  let tsc, compilerVersion;
  try {
    tsc = require.resolve('typescript/bin/tsc');
    compilerVersion = require('typescript/package.json').version;
  } catch {
    throw new Error('Install the App project’s locked TypeScript compiler to build TypeScript sources');
  }
  if (lock.packages['node_modules/typescript']?.version !== compilerVersion) {
    throw new Error('The installed TypeScript compiler does not match the App lockfile. Run npm ci.');
  }
  const project = path.join(root, 'tsconfig.json');
  if (!await exists(project)) throw new Error('TypeScript App sources require a project tsconfig.json');
  try {
    await exec(process.execPath, [tsc, '--project', project, '--rootDir', source, '--outDir', output,
      '--noEmit', 'false', '--noEmitOnError', 'true', '--incremental', 'false', '--composite', 'false',
      '--sourceMap', 'false', '--inlineSourceMap', 'false', '--declaration', 'false', '--declarationMap', 'false',
      '--pretty', 'false'], {cwd:root, timeout:120000});
  } catch {
    throw new Error('TypeScript staging failed. Check the App tsconfig and run the project’s TypeScript check for diagnostics.');
  }
}

/** Builds a fresh directory. Preview may resolve dependencies from a local SDK checkout. */
export async function stageApp({cwd = process.cwd(), src = 'src', dest = 'build', deployable = false} = {}) {
  const root = await realpath(cwd);
  const source = await realpath(path.resolve(root, src));
  if (!inside(root, source)) throw new Error('The App source directory must be inside the project');
  const destination = path.resolve(root, dest);
  const parent = await realpath(path.dirname(destination));
  const output = path.join(parent, path.basename(destination));
  if (output === root || output === source || inside(source, output) || inside(output, root) || inside(output, source)) {
    throw new Error('Choose a staging directory separate from the project source');
  }
  if (await exists(output)) throw new Error('Choose a fresh staging directory with --dest');
  const runtime = await loadRuntimeManifest(root);
  const {manifest, lockfile, lock} = await lockedProject(root, deployable);
  const inputs = await sourceFiles(source);
  const hasTs = inputs.some(file => /(?<!\.d)\.[cm]?ts$/.test(file));
  if (!inputs.includes('app.js') && !inputs.includes('app.ts')) throw new Error('Expected src/app.js or src/app.ts');
  if (inputs.includes('app.js') && inputs.includes('app.ts')) throw new Error('Choose just one App entry, app.js or app.ts');

  await mkdir(output);
  try {
    if (hasTs) {
      const emitted = await mkdtemp(path.join(tmpdir(), 'scout9-compiled-'));
      try {
        await compileSources(root, source, emitted, lock);
        const emittedFiles = await sourceFiles(emitted);
        // Respect the source allowlist in emitted output too. The compiler may
        // see project-local configuration and test files while checking types.
        const allowed = new Set(inputs.map(file => file.replace(/\.([cm]?)ts$/, '.$1js')));
        const compiled = emittedFiles.filter(file => allowed.has(file));
        await copySources(emitted, path.join(output, 'src'), compiled);
        await copySources(source, path.join(output, 'src'), inputs.filter(file => !/\.[cm]?ts$/.test(file) && !compiled.includes(file)));
      } finally {
        await rm(emitted, {recursive:true, force:true});
      }
    } else {
      await copySources(source, path.join(output, 'src'), inputs);
    }
    if (!await exists(path.join(output, 'src/app.js'))) throw new Error('The staged App entry must be src/app.js');
    await writeFile(path.join(output, 'package.json'), manifest);
    await writeFile(path.join(output, 'package-lock.json'), lockfile);
    await writeFile(path.join(output, 'opp.json'), `${JSON.stringify(runtime)}\n`);
    await copyFile(new URL('app.js', templates), path.join(output, 'app.js'));
    return {directory: output, entry: path.join(output, 'app.js')};
  } catch (error) {
    await rm(output, {recursive:true, force:true});
    throw error;
  }
}

export async function archiveApp({cwd = process.cwd(), src = 'src'} = {}) {
  const temporary = await mkdtemp(path.join(tmpdir(), 'scout9-artifact-'));
  try {
    const {directory} = await stageApp({cwd, src, dest:path.join(temporary, 'app'), deployable:true});
    const archive = archiver('tar', {gzip:true, gzipOptions:{level:9}});
    const stream = new PassThrough();
    const chunks = [];
    stream.on('data', chunk => { chunks.push(chunk); });
    archive.on('error', error => stream.destroy(error));
    archive.pipe(stream);
    const complete = finished(stream);
    const paths = ['app.js','opp.json','package-lock.json','package.json',
      ...((await sourceFiles(path.join(directory,'src'))).map(file => path.join('src', file)))];
    for (const filename of paths) {
      archive.append(await readFile(path.join(directory, filename)), {
        name: filename.split(path.sep).join('/'), mode: 0o644, date: new Date(0)
      });
    }
    await Promise.all([archive.finalize(), complete]);
    return Buffer.concat(chunks);
  } finally {
    await rm(temporary, {recursive:true, force:true});
  }
}
