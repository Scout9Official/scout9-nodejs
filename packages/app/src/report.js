import { red, cyan, grey, bold, italic, yellow } from 'kleur/colors';
import { simplifyError } from './utils/index.js';

/**
 *
 * @param {import('zod').ZodError} zodError
 * @param {string} source
 * @returns {import('zod-validation-error').ValidationError}
 */
export function logUserValidationError(
  zodError,
  source,
) {
  const issues = zodError?.issues || [];

  console.log(red(`Scout9 Schema Validation Error at ${bold(source)}, fix these issues and rerun`));
  for (const {code, expected, received, path, message} of issues) {
    const pathStr = path.join('.');
    let text = '';
    const objectPath = red(`${italic('.' + pathStr)}`) + grey(':');
    switch (code) {
      case 'invalid_type':
        text = `Expected type ${cyan(expected)} but received ${yellow(received)}.`;
        break;
      case 'invalid_enum':
        text = `Expected one of ${expected.map(e => cyan(e)).join(', ')} but received ${yellow(received)}.`;
        break;
      default:
        text = yellow(`(${code}) ${message} .${pathStr}`);
    }
    console.log('\t', objectPath, grey(`${text}`));
  }

  const simplifiedError = simplifyError(zodError);
  console.error(`\n${red(simplifiedError.message)}\n`);

  return simplifiedError;
}
