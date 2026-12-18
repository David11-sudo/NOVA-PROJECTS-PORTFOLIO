
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server.js';

const categories = ['account', 'computer', 'network', 'data', 'employee', 'email', 'website', 'incident'];

const answers = Object.fromEntries(
  categories.flatMap(category =>
    Array.from({ length: 5 }, (_, i) => [
      `${category}-${i}`,
      'yes'
    ])
  )
);

const assessment = {
  profile: { businessName: 'Example Shop' },
  answers
};

const hash = createHash('sha256')
  .update(JSON.stringify(answers))
  .digest('hex');

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'nova-payments-'));
  const transactions = new Map();

  let nextRef = 1;
  let duplicateRef = null;

  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);

    if (parsed.pathname === '/transaction/initialize') {
      const ref = duplicateRef || `nova_test_${nextRef++}`;
      duplicateRef = null;

      const input = JSON.parse(options.body);

      transactions.set(ref, {
        reference: ref,
        status: 'success',
        amount: input.amount,
        currency: input.currency
      });

      return Response.json({
        status: true,
        data: {
          reference: ref,
          authorization_url: `https://checkout.paystack.com/${ref}`
        }
      });
    }

    const match = parsed.pathname.match(
      /^\/transaction\/verify\/(.+)$/
    );

    if (match) {
      const transaction = transactions.get(
        decodeURIComponent(match[1])
      );

      return Response.json(
        transaction
          ? { status: true, data: transaction }
          : {
              status: false,
              message: 'Transaction not found'
            },
        { status: transaction ? 200 : 404 }
      );
    }

    throw new Error(
      `Unexpected mocked Paystack request: ${url}`
    );
  };

  const config = {
    publicKey: 'pk_test_nova_testkey',
    secretKey: 'sk_test_0be7073e373ded76561ef82537502814eddb6477',
    priceNgn: 5000,
    currency: 'NGN',
    productName: 'NOVA Assessment',
    sessionSecret: 'unit-test-session-secret-with-32-chars-minimum',
    nodeEnv: 'test',
    storePath: join(dir, 'payments.json'),
    appPath: resolve('index.html')
  };

  const { server } = createApp({ config, fetchImpl });

  await new Promise(resolveListen =>
    server.listen(0, '127.0.0.1', resolveListen)
  );

  const origin = `http://127.0.0.1:${server.address().port}`;

  const req = (path, options = {}) =>
    fetch(origin + path, options);

  const start = async (cookie = '') => {
    const response = await req('/api/payment/initialize', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {})
      },
      body: JSON.stringify({
        email: 'buyer@example.com',
        assessment
      })
    });

    const payload = await response.json();

    return {
      response,
      payload,
      cookie:
        response.headers.get('set-cookie')?.split(';')[0] ||
        cookie
    };
  };

  const verify = (reference, cookie) =>
    req('/api/payment/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie
      },
      body: JSON.stringify({ reference })
    });

  return {
    req,
    start,
    verify,
    transactions,
    getDuplicate: () => duplicateRef,
    setDuplicate: ref => {
      duplicateRef = ref;
    },
    close: async () => {
      await new Promise(r => server.close(r));
      await rm(dir, { recursive: true, force: true });
    }
  };
}

test(
  'successful payment unlocks the matching assessment and survives a page refresh',
  async t => {
    const h = await harness();
    t.after(h.close);

    const first = await h.start();

    assert.equal(first.response.status, 200);

    assert.equal(
      (
        await h.req(
          `/api/access?assessmentHash=${hash}`,
          { headers: { cookie: first.cookie } }
        )
      ).status,
      200
    );

    const locked = await h.req(
      `/api/results?assessmentHash=${hash}`,
      { headers: { cookie: first.cookie } }
    );

    assert.equal(locked.status, 403);

    const paid = await h.verify(
      first.payload.reference,
      first.cookie
    );

    assert.equal(paid.status, 200);
    assert.equal((await paid.json()).verified, true);

    const access = await h.req(
      `/api/access?assessmentHash=${hash}`,
      { headers: { cookie: first.cookie } }
    );

    assert.equal((await access.json()).unlocked, true);

    const result = await h.req(
      `/api/results?assessmentHash=${hash}`,
      { headers: { cookie: first.cookie } }
    );

    assert.deepEqual(
      (await result.json()).answers,
      answers
    );

    assert.equal(
      (
        await h.req(
          '/api/access?assessmentHash=wrong',
          { headers: { cookie: first.cookie } }
        )
      ).status,
      200
    );

    assert.equal(
      (
        await (
          await h.req(
            '/api/access?assessmentHash=wrong',
            { headers: { cookie: first.cookie } }
          )
        ).json()
      ).unlocked,
      false
    );
  }
);

test(
  'restarting checkout for the same pending assessment reuses its transaction reference',
  async t => {
    const h = await harness();
    t.after(h.close);

    const first = await h.start();
    const resumed = await h.start(first.cookie);

    assert.equal(resumed.response.status, 200);

    assert.equal(
      resumed.payload.reference,
      first.payload.reference
    );
  }
);

test(
  'failed and abandoned transactions do not unlock results',
  async t => {
    const h = await harness();
    t.after(h.close);

    const failed = await h.start();

    h.transactions.get(
      failed.payload.reference
    ).status = 'failed';

    assert.equal(
      (
        await h.verify(
          failed.payload.reference,
          failed.cookie
        )
      ).status,
      402
    );

    assert.equal(
      (
        await h.req(
          `/api/results?assessmentHash=${hash}`,
          { headers: { cookie: failed.cookie } }
        )
      ).status,
      403
    );

    const abandoned = await h.start();

    h.transactions.get(
      abandoned.payload.reference
    ).status = 'abandoned';

    assert.equal(
      (
        await h.verify(
          abandoned.payload.reference,
          abandoned.cookie
        )
      ).status,
      402
    );

    assert.equal(
      (
        await (
          await h.req(
            `/api/access?assessmentHash=${hash}`,
            { headers: { cookie: abandoned.cookie } }
          )
        ).json()
      ).unlocked,
      false
    );
  }
);

test(
  'incorrect amount and currency fail verification',
  async t => {
    const h = await harness();
    t.after(h.close);

    const amount = await h.start();

    h.transactions.get(
      amount.payload.reference
    ).amount = 499999;

    assert.equal(
      (
        await h.verify(
          amount.payload.reference,
          amount.cookie
        )
      ).status,
      402
    );

    assert.equal(
      (
        await (
          await h.req(
            `/api/access?assessmentHash=${hash}`,
            { headers: { cookie: amount.cookie } }
          )
        ).json()
      ).unlocked,
      false
    );

    const currency = await h.start();

    h.transactions.get(
      currency.payload.reference
    ).currency = 'USD';

    assert.equal(
      (
        await h.verify(
          currency.payload.reference,
          currency.cookie
        )
      ).status,
      402
    );
  }
);

test(
  'invalid or another session transaction reference is rejected',
  async t => {
    const h = await harness();
    t.after(h.close);

    const first = await h.start();
    const second = await h.start();

    assert.equal(
      (
        await h.verify(
          'made-up-reference',
          first.cookie
        )
      ).status,
      400
    );

    assert.equal(
      (
        await h.verify(
          first.payload.reference,
          second.cookie
        )
      ).status,
      400
    );
  }
);

test(
  'Paystack reference cannot be assigned to two assessment sessions',
  async t => {
    const h = await harness();
    t.after(h.close);

    const first = await h.start();

    h.setDuplicate(first.payload.reference);

    const second = await h.start();

    assert.equal(second.response.status, 502);
  }
);

test(
  'incomplete assessments cannot start checkout',
  async t => {
    const h = await harness();
    t.after(h.close);

    const response = await h.req(
      '/api/payment/initialize',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          email: 'buyer@example.com',
          assessment: {
            ...assessment,
            answers: {
              'account-0': 'yes'
            }
          }
        })
      }
    );

    assert.equal(response.status, 400);
  }
);
