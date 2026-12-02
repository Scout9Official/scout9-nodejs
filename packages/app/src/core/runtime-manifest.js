import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {CORE_SCHEMA, load} from 'js-yaml';

const filenames = ['opp.yaml', 'opp.json', 'opp.js'];

async function readManifestFile(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

export async function loadRuntimeManifest(cwd = process.cwd()) {
  const inputs = await Promise.all(filenames.map(name => readManifestFile(resolve(cwd, name))));
  const present = filenames.filter((_, index) => inputs[index] !== undefined);
  if (present.length > 1) {
    throw new Error(`Use only one OPP runtime manifest. Found ${present.join(', ')}.`);
  }
  const [name] = present;
  if (name === undefined) return {};

  const source = inputs[filenames.indexOf(name)];
  let manifest;
  try {
    if (name === 'opp.yaml') manifest = load(source, {schema: CORE_SCHEMA});
    if (name === 'opp.json') manifest = JSON.parse(source);
    if (name === 'opp.js') {
      const url = pathToFileURL(resolve(cwd, name));
      url.search = createHash('sha256').update(source).digest('hex');
      ({default: manifest} = await import(url.href));
    }
  } catch {
    throw new Error(`Could not load ${name}.`);
  }
  const prototype = manifest && typeof manifest === 'object' ? Object.getPrototypeOf(manifest) : undefined;
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(manifest).length !== 0) {
    throw new Error(`${name} must contain an empty object. This runtime has no App-editable settings yet.`);
  }
  return {};
}
