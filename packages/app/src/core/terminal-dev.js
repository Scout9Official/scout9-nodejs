import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {stageApp} from './artifact.js';

function message(role, value) {
  const properties = typeof value === 'string' ? {content: value} : value;
  return {...properties, content: properties.content ?? '', id: randomUUID(), role, time: new Date().toISOString()};
}

async function interact(runAppWorkflow, organizationId, signal) {
  const {stdin, stdout, stderr} = process;
  const interactive = Boolean(stdin.isTTY && stderr.isTTY);
  const terminal = createInterface({input: stdin, output: interactive ? stderr : undefined, terminal: interactive, crlfDelay: Infinity});
  const close = () => terminal.close();
  terminal.on('SIGINT', () => process.emit('SIGINT'));
  signal.addEventListener('abort', close, {once: true});

  const agent = {id: 'local-agent'};
  const customer = {id: 'local-customer', name: 'Local Customer'};
  const conversation = {
    $id: randomUUID(), $agent: agent.id, $customer: customer.id, channel: 'web',
    ...(organizationId === undefined ? {} : {$business: organizationId})
  };
  const messages = [];
  let context = {};

  async function turn(content) {
    const current = message('customer', content);
    const response = await runAppWorkflow({conversation, agent, customer, message: current,
      messages: [...messages, current], context: structuredClone(context),
      intent: {current: null, flow: [], initial: null}, stagnationCount: 0});
    const slots = Array.isArray(response) ? response : [response];
    messages.push(current);
    for (const slot of slots) {
      if (slot.contextUpsert) context = {...context, ...slot.contextUpsert};
      if (slot.message !== undefined) messages.push(message('agent', slot.message));
    }
    if (!interactive) {
      stdout.write(`${JSON.stringify(response)}\n`);
    } else {
      for (const {message: reply} of slots) {
        const content = typeof reply === 'string' ? reply : reply?.content;
        if (content !== undefined) stdout.write(`App> ${content}\n`);
      }
    }
  }

  try {
    if (signal.aborted) throw new Error('Local App development was interrupted.');
    if (interactive) {
      stderr.write('Type a Customer message, /conversation to inspect state, or /exit to quit.\n');
      terminal.setPrompt('Customer> ');
      terminal.prompt();
    }
    for await (const line of terminal) {
      if (signal.aborted || line === '/exit') break;
      if (line === '/conversation') {
        stdout.write(`${JSON.stringify({conversation, messages, context})}\n`);
      } else if (line.trim()) {
        await turn(line);
      }
      if (interactive) terminal.prompt();
    }
    if (signal.aborted) throw new Error('Local App development was interrupted.');
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

export async function runTerminalDev({cwd = process.cwd(), src, dest, organizationId, signal}) {
  const temporary = dest === undefined ? await mkdtemp(join(cwd, '.opp-dev-')) : undefined;
  try {
    const {entry} = await stageApp({cwd, src, dest: dest ?? join(temporary, 'app')});
    const {runAppWorkflow} = await import(pathToFileURL(entry).href);
    await interact(runAppWorkflow, organizationId, signal);
  } finally {
    if (temporary) await rm(temporary, {recursive: true, force: true});
  }
}
