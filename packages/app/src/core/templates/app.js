import polka from 'polka';
import bodyParser from 'body-parser';
import { WorkflowEventSchema, WorkflowResponseSchema } from '@scout9/app/schemas';
import { invokeWorkflow } from '@scout9/app/spirits';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ZodError } from 'zod';
import { fromError } from 'zod-validation-error';

import projectApp from './src/app.js';


const app = polka();
app.use(bodyParser.json());

function sendJson(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {'Content-Type': 'application/json'});
  res.end(json);
}

function sendValidationError(res, code, status, error) {
  const message = fromError(error).message;
  console.error(status, message);
  sendJson(res, code, {status, error: message, errors: [message]});
}

function sendRuntimeError(res, thrown) {
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  const code = [error.response?.status, error.code, error.status]
    .find(status => Number.isInteger(status) && status >= 400 && status <= 599) ?? 500;
  const name = error.response?.statusText || error.name || 'Runtime Error';
  const message = `(${error.constructor.name}) PMTFlow Runtime Error: ${error.message || 'Unknown error'}`;
  console.error(`${code} Error: ${message}`);
  sendJson(res, code, {name, error: message, code});
}

async function executeWorkflow(event, options) {
  return WorkflowResponseSchema.safeParse(await invokeWorkflow(event, projectApp, options));
}

app.post('/', async (req, res) => {
  const event = WorkflowEventSchema.safeParse(req.body?.event);
  if (!event.success) return sendValidationError(res, 400, 'Invalid WorkflowEvent Input', event.error);
  if (req.body.$convo !== event.data.conversation.$id) {
    return sendJson(res, 400, {error: 'Conversation ID mismatch in Workflow envelope'});
  }
  const turnToken = req.headers['x-opp-app-turn-token'];
  if (turnToken !== undefined && (typeof turnToken !== 'string' || !turnToken || /[\s,]/.test(turnToken))) {
    return sendJson(res, 400, {error: 'Invalid Workflow turn credential header'});
  }

  try {
    const result = await executeWorkflow(event.data, {turnToken, requireTurnToken: true});
    if (!result.success) return sendValidationError(res, 500, 'Invalid PMTFlowResponse Output', result.error);
    sendJson(res, 200, result.data);
  } catch (error) {
    if (error instanceof ZodError) return sendValidationError(res, 400, 'Invalid PMTFlow Input', error);
    sendRuntimeError(res, error);
  }
});

export async function runAppWorkflow(event) {
  const result = await executeWorkflow(WorkflowEventSchema.parse(event));
  if (!result.success) throw result.error;
  return result.data;
}

export function listen() {
  app.listen(Number(process.env.PORT || 8080), process.env.HOST, error => {
    if (error) throw error;
    const host = process.env.HOST || 'localhost';
    console.log(`Running Scout9 app on http://${host}:${app.server.address().port}`);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) listen();
