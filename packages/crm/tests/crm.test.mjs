import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import DefaultCRM, { Scout9CRM } from '../index.js';

const apiKey = 'opp_key_test_fixture';
const customer = { $id: 'customer-fixture', name: 'Example Customer' };

async function fixture(t, respond) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const observed = {
      url: new URL(request.url, 'http://127.0.0.1'),
      method: request.method,
      authorization: request.headers.authorization,
      body: body ? JSON.parse(body) : undefined,
    };
    requests.push(observed);
    const { status = 200, data, headers } = respond(observed);
    response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    response.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const crm = new Scout9CRM({ apiKey });
  crm.admin.basePath = `http://127.0.0.1:${server.address().port}`;
  return { crm, requests };
}

test('named and default imports share the CRM constructor and reject malformed keys', () => {
  assert.equal(Scout9CRM, DefaultCRM);
  assert.throws(() => new Scout9CRM(), /SCOUT9_USER_API_KEY/);
  for (const key of ['Bearer token', 'token,other', 'token\n', 123]) {
    assert.throws(() => new Scout9CRM({ apiKey: key }), /Invalid User API key/);
  }
});

test('Customer list and lookup send Bearer through Admin and omit an empty filter', async t => {
  const { crm, requests } = await fixture(t, ({ url }) => ({
    data: url.pathname === '/v1/customers' ? [customer] : customer,
  }));
  assert.deepEqual(await crm.query(), [customer]);
  assert.deepEqual(await crm.query({ field: 'name', operator: '==', value: customer.name }), [customer]);
  assert.deepEqual(await crm.get(customer.$id), customer);
  assert.deepEqual(requests.map(({ method, url, authorization }) => [
    method, url.pathname, [...url.searchParams], authorization,
  ]), [
    ['GET', '/v1/customers', [], `Bearer ${apiKey}`],
    ['GET', '/v1/customers', [['q', 'name,==,Example Customer']], `Bearer ${apiKey}`],
    ['GET', '/v1/customer', [['idOrEmailOrPhone', customer.$id]], `Bearer ${apiKey}`],
  ]);
});

test('Customer create, bulk create and singular delete preserve the public request shape', async t => {
  const { crm, requests } = await fixture(t, () => ({ data: { success: true, id: customer.$id } }));
  const create = { name: customer.name, email: 'customer@example.invalid' };
  await crm.add(create);
  await crm.add([create]);
  await crm.remove(customer.$id);
  assert.deepEqual(requests.map(({ method, url, body, authorization }) => [
    method, url.pathname, [...url.searchParams], body, authorization,
  ]), [
    ['POST', '/v1/customer', [], create, `Bearer ${apiKey}`],
    ['POST', '/v1/customers', [], { customers: [create] }, `Bearer ${apiKey}`],
    ['DELETE', '/v1/customer', [['id', customer.$id]], undefined, `Bearer ${apiKey}`],
  ]);
});

test('lookup returns null for 404, propagates auth errors, and stops at redirects', async t => {
  const { crm, requests } = await fixture(t, ({ url }) => {
    const id = url.searchParams.get('idOrEmailOrPhone');
    if (id === 'missing') return { status: 404, data: 'Customer not found' };
    if (id === 'redirect') return { status: 302, headers: { Location: '/unexpected' } };
    return { status: 401, data: 'Unauthorized' };
  });
  assert.equal(await crm.get('missing'), null);
  await assert.rejects(crm.get('unauthorized'), error => error.response.status === 401);
  await assert.rejects(crm.get('redirect'), error => error.response.status === 302);
  assert.equal(requests.length, 3);
});
