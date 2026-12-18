
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const env = {
  PAYSTACK_PUBLIC_KEY: 'pk_test_nova_testkey',
  PAYSTACK_SECRET_KEY: 'sk_test_0be7073e373ded76561ef82537502814eddb6477',
  PRODUCT_PRICE_NGN: '5000',
  PRODUCT_CURRENCY: 'NGN',
  PRODUCT_NAME: 'NOVA Business Security Assessment',
  SESSION_SECRET: 'unit-test-session-secret-with-32-chars-minimum',
  NODE_ENV: 'test',
};

const makeRequest = (path, options = {}) => {
  return new Request(`https://nova-test.example${path}`, {
    method: options.method || 'GET',
    headers: options.headers || {},
    body: options.body,
  });
};

test('Cloudflare Worker exports a fetch handler', () => {
  assert.ok(worker);
  assert.equal(typeof worker.fetch, 'function');
});

test('Worker responds to the root request', async () => {
  const response = await worker.fetch(
    makeRequest('/'),
    env,
    {}
  );

  assert.ok(response instanceof Response);
  assert.notEqual(response.status, 500);
});

test('Worker returns a response for an unknown route', async () => {
  const response = await worker.fetch(
    makeRequest('/this-route-does-not-exist'),
    env,
    {}
  );

  assert.ok(response instanceof Response);
  assert.ok(
    [200, 400, 404, 405].includes(response.status),
    `Unexpected status: ${response.status}`
  );
});

test('Worker does not expose the Paystack secret key', async () => {
  const response = await worker.fetch(
    makeRequest('/'),
    env,
    {}
  );

  const body = await response.text();

  assert.equal(body.includes(env.PAYSTACK_SECRET_KEY), false);
});

test('Worker handles payment initialization requests safely', async () => {
  const response = await worker.fetch(
    makeRequest('/api/payment/initialize', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    }),
    env,
    {}
  );

  assert.ok(response instanceof Response);
  assert.notEqual(response.status, 500);
});

test('Worker handles payment verification requests safely', async () => {
  const response = await worker.fetch(
    makeRequest('/api/payment/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reference: 'invalid_test_reference' }),
    }),
    env,
    {}
  );

  assert.ok(response instanceof Response);
  assert.notEqual(response.status, 500);
});

test('Worker rejects invalid payment references', async () => {
  const response = await worker.fetch(
    makeRequest('/api/payment/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({ reference: '' }),
    }),
    env,
    {}
  );

  assert.ok(response instanceof Response);
  assert.ok(response.status >= 400);
});

test('Worker handles malformed JSON without crashing', async () => {
  const response = await worker.fetch(
    makeRequest('/api/payment/initialize', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: '{invalid-json',
    }),
    env,
    {}
  );

  assert.ok(response instanceof Response);
  assert.notEqual(response.status, 500);
});
