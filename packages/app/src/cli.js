import fs from 'node:fs';
import { Console } from 'node:console';
import sade from 'sade';
import colors from 'kleur';
import { createInterface } from 'node:readline/promises';
import { Scout9Platform } from './platform.js';
import { run as runWorkflow } from './core/index.js';
import { coalesceToError } from './utils/index.js';
import { stageApp } from './core/artifact.js';
import { runTerminalDev } from './core/terminal-dev.js';
import { createReleaseClient, listOrganizations, organizationIdSchema } from './core/cli-api.js';
import { runAdminOperation } from './core/cli-admin.js';
import { createSessionStore, loadCliCredential, loadOppCredential, login, selectOrganization } from './core/cli-login.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
const prog = sade('scout9').version(pkg.version);
const appAuthHelp = 'Uses your OPP sign-in or SCOUT9_USER_API_KEY.';

/** @param {unknown} e */
function handle_error(e) {
    const error = coalesceToError(e);

    if (error.name === 'SyntaxError') throw error;

    console.error(colors.bold().red(`> ${error.message}`));
    if (error.stack) {
        console.error(colors.gray(error.stack.split('\n').slice(1).join('\n')));
    }

    process.exit(1);
}

prog
    .command('build')
    .describe('Stages a local OPP App preview with its locked dependencies')
    .example('build')
    .option('--dest', 'Fresh local staging directory', './build')
    .option('--src', 'Project source code folder', 'src')
    .action(async ({src, dest}) => {
        try {
            const {entry} = await stageApp({src, dest});
            console.log(`Staged OPP App. Start locally with node ${JSON.stringify(entry)}.`);
        } catch (e) {
            handle_error(e);
        }
    });

async function interruptible(action) {
    const controller = new AbortController();
    const interrupt = () => controller.abort();
    process.on('SIGINT', interrupt);
    try {
        return await action(controller.signal);
    } catch (e) {
        handle_error(e);
    } finally {
        process.off('SIGINT', interrupt);
    }
}

async function withProjectConsole(action) {
    const previous = globalThis.console;
    globalThis.console = new Console({stdout: process.stderr, stderr: process.stderr});
    try {
        return await action();
    } finally {
        globalThis.console = previous;
    }
}

function showOperation(operation) {
    const {operationId, kind, status, releaseId, organizationId, userId} = operation;
    const details = {operationId, kind, status, releaseId, organizationId, userId};
    process.stdout.write(`${JSON.stringify(details)}\n`);
}

async function chooseOrganization(choices, signal, previous) {
    if (choices.some(({id}) => id === previous)) return previous;
    if (choices.length === 1) return choices[0].id;
    if (choices.length === 0) {
        console.error('You have no available Organizations.');
        return undefined;
    }
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
        console.error('Run scout9 admin listOrganizations to list your choices, then scout9 use <organizationId>.');
        return undefined;
    }
    const terminal = createInterface({input: process.stdin, output: process.stderr});
    terminal.on('SIGINT', () => process.emit('SIGINT'));
    try {
        choices.forEach(({id, name}, index) => console.error(`${index + 1}. ${JSON.stringify(name)} (${id})`));
        const answer = (await terminal.question('Select an Organization by number: ', {signal})).trim();
        const index = /^\d+$/.test(answer) ? Number(answer) - 1 : -1;
        if (!choices[index]) throw new Error('Invalid selection. Run scout9 use to select an Organization.');
        return choices[index].id;
    } finally {
        terminal.close();
    }
}

prog.command('login')
    .describe('Sign in to OPP with a browser')
    .option('--web-origin', 'HTTPS OPP Web origin or explicit localhost HTTP origin')
    .option('--organization', 'Organization ID to select after sign-in')
    .action(options => interruptible(async signal => {
        let selected;
        const identity = await login({webOrigin: options['web-origin'], signal,
            async onSignedIn(credential, {store, client}) {
                const choices = await listOrganizations(credential, {client, signal});
                const previous = await store.readOrganization(credential.userId);
                if (previous && !choices.some(({id}) => id === previous)) await store.clearOrganization(credential.userId);
                const id = options.organization ?? await chooseOrganization(choices, signal, previous);
                if (id !== undefined) selected = await selectOrganization(credential, choices, id, store);
            }
        });
        console.log(JSON.stringify({...identity, organizationId: selected?.id}));
    }));

prog.command('use [organizationId]')
    .describe('Select an Organization for subsequent CLI commands')
    .action(organizationId => interruptible(async signal => {
        const store = createSessionStore();
        const credential = await loadOppCredential({store});
        const choices = await listOrganizations(credential, {signal});
        const id = organizationId ?? await chooseOrganization(choices, signal);
        if (id !== undefined) {
            const selected = await selectOrganization(credential, choices, String(id), store);
            console.log(JSON.stringify({organizationId: selected.id}));
        }
    }));

prog.command('logout')
    .describe('Remove the saved OPP sign-in')
    .action(() => interruptible(async () => {
        await createSessionStore().clear();
        console.log('Cleared the local OPP CLI session.');
    }));

prog
    .command('deploy')
    .describe(`Build and deploy your managed App. ${appAuthHelp}`)
    .option('--src', 'Project source code folder', 'src')
    .option('--idempotency-key', 'Reuse a submission key only when retrying the same release request')
    .action(({src, 'idempotency-key': idempotencyKey}) => interruptible(async signal => {
        const credential = await loadCliCredential();
        await withProjectConsole(() => Scout9Platform.deploy({src, credential, idempotencyKey, signal,
            onOperation: showOperation}));
    }));

prog.command('status <operationId>')
    .describe(`Inspect a managed App release operation. ${appAuthHelp}`)
    .action(operationId => interruptible(async signal => {
        const client = createReleaseClient(await loadCliCredential());
        showOperation(await client.status(String(operationId), {signal}));
    }));

async function resolveDevOrganization(override) {
    if (override !== undefined) {
        const result = organizationIdSchema.safeParse(override);
        if (!result.success) throw new Error('Provide a valid Organization ID with --organization.');
        return result.data;
    }

    const store = createSessionStore();
    try {
        const session = await store.read();
        return session ? await store.readOrganization(session.userId) : undefined;
    } catch {
        console.error('Could not read the saved Organization. Use --organization to set it for this run.');
        return undefined;
    }
}

prog.command('dev')
    .describe('Run the local App Workflow in your terminal or read Customer messages from stdin')
    .option('--src', 'Project source code folder', 'src')
    .option('--dest', 'Fresh directory to keep the staged App')
    .option('--organization', 'Organization ID for this run (defaults to the saved selection)')
    .action(({src, dest, organization}) => interruptible(async signal => {
        const organizationId = await resolveDevOrganization(organization);
        await withProjectConsole(() => runTerminalDev({src, dest, organizationId, signal}));
    }));

prog.command('admin <operation> [data]')
    .describe('Call an OPP Admin operation with a positional JSON argument array')
    .example('admin listOrganizations')
    .example('admin organization \'["org-id"]\'')
    .example('admin agent \'["user-id"]\'')
    .example('admin entityRow \'["catalog","row-42"]\'')
    .action((operation, data) => interruptible(async signal => {
        console.log(JSON.stringify(await runAdminOperation(operation, data, signal)));
    }));

prog
    .command('run <eventPath>')
    .describe(`Run a Workflow event through the public OPP API. ${appAuthHelp}`)
    .option('--mode', 'Legacy run option', 'development')
    .option('--src', 'Legacy run option', './src')
    .action((eventPath, {mode}) => interruptible(async signal => {
        if (!['development', 'dev', 'd', 'production', 'prod', 'p'].includes(String(mode).trim().toLowerCase())) {
            throw new Error(`Invalid mode "${mode}"`);
        }
        if (!fs.existsSync(eventPath)) throw new Error(`Event file not found: ${eventPath}`);
        const event = JSON.parse(fs.readFileSync(eventPath, 'utf-8'));
        const result = await runWorkflow(event, {eventSource: eventPath, signal});
        console.log(JSON.stringify(result, null, 2));
    }));

prog.parse(process.argv, {string: ['web-origin', 'organization', 'idempotency-key'], unknown: arg => `Unknown option: ${arg}`});
