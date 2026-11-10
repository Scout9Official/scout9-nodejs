import { createBundle } from 'dts-buddy';
import { readFile, writeFile } from 'node:fs/promises';



await createBundle({
  output: 'types/index.d.ts',
  modules: {
    '@scout9/app': 'src/public.d.ts',
    '@scout9/app/testing-tools': 'src/testing-tools/index.js',
    '@scout9/app/spirits': 'src/testing-tools/spirits.js',
    '@scout9/app/schemas': 'src/schemas.js',
  },
  include: ['src'],
  compilerOptions: {
    baseUrl: '.',
    // Self-imports in JSDoc must resolve authored sources even after prebuild
    // removes the old bundle, or newly exported types can degrade to any.
    paths: {
      '@scout9/app': ['src/public.d.ts'],
      '@scout9/app/spirits': ['src/testing-tools/spirits.js'],
      '@scout9/app/testing-tools': ['src/testing-tools/index.js'],
      '@scout9/app/schemas': ['src/schemas.js']
    }
  }
});

// dts-buddy can retain trailing whitespace in inferred JSDoc/default objects.
const declarationPath = 'types/index.d.ts';
const declarations = await readFile(declarationPath, 'utf8');
await writeFile(declarationPath, declarations.replace(/[\t ]+$/gm, ''));

// @TODO uncomment once we fix public.d.ts auto generation
// import { dirname, resolve } from 'node:path';
// import { fileURLToPath } from 'node:url';
// import generatePublicDts from './generate-public-dts.js';
// const __dirname = dirname(fileURLToPath(import.meta.url));
// const outputFilePath = resolve(__dirname, '../src/public.d.ts');
// await generatePublicDts(outputFilePath);
