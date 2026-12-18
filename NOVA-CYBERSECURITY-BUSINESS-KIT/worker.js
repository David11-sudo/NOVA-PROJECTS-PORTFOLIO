const CATEGORIES = ['account', 'computer', 'network', 'data', 'employee', 'email', 'website', 'incident'];
const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function digest(value) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function signature(value, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}

function constantEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function sessionIdFrom(request) {
  const token = (request.headers.get('Cookie') || '')
    .split(';')
    .map(x => x.trim())
    .find(x => x.startsWith('nova_session='))
    ?.slice('nova_session='.length);
  if (!token) return null;
  const splitAt = token.lastIndexOf('.');
  return splitAt > 0 ? { id: token.slice(0, splitAt), signature: token.slice(splitAt + 1) } : null;
}

function canonicalAnswers(value) {
  const source = value && typeof value === 'object' && value.answers && typeof value.answers === 'object' && !Array.isArray(value.answers)
    ? value.answers
    : (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
  if (!source) return null;

  const answers = {};
  for (const category of CATEGORIES) {
    for (let i = 0; i < 5; i++) {
      const key = `${category}-${i}`;
      const answer = source[key];
      if (!['yes', 'no', 'na'].includes(answer)) return null;
      answers[key] = answer;
    }
  }
  return answers;
}

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > 32_000) throw Object.assign(new Error('Request too large'), { status: 413 });
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

function settings(env) {
  const priceNgn = Number(env.PRODUCT_PRICE_NGN || 5000);
  const currency = env.PRODUCT_CURRENCY || 'NGN';
  const secretKey = (env.PAYSTACK_SECRET_KEY || 'sk_test_0be7073e373ded76561ef82537502814eddb6477').trim();
  const publicKey = (env.PAYSTACK_PUBLIC_KEY || 'pk_test_4787adc7b6f2d6b01d2e9bd38818a54696aab719').trim();
  const sessionSecret = env.SESSION_SECRET || 'pk_test_4787adc7b6f2d6b01d2e9bd38818a54696aab719';

  const secretMode = secretKey.startsWith('sk_test_') ? 'test' : secretKey.startsWith('sk_live_') ? 'live' : '';
  const publicMode = publicKey
    ? (publicKey.startsWith('pk_test_') ? 'test' : publicKey.startsWith('pk_live_') ? 'live' : '')
    : secretMode;

  const noPlaceholders =
    !/replace|example/i.test(secretKey) &&
    !/replace|example/i.test(publicKey) &&
    !/replace|example/i.test(sessionSecret);

  const validKeys = Boolean(secretMode && publicMode && secretMode === publicMode && noPlaceholders);
  const validSessionSecret = typeof sessionSecret === 'string' && sessionSecret.length >= 32;
  const validPrice = Number.isSafeInteger(priceNgn) && priceNgn > 0 && Number.isSafeInteger(priceNgn * 100);

  return {
    priceNgn,
    amount: priceNgn * 100,
    currency,
    productName: env.PRODUCT_NAME || 'NOVA Business Security Assessment',
    secretKey,
    publicKey,
    sessionSecret,
    configured: Boolean(validKeys && validSessionSecret && validPrice && currency === 'NGN' && env.DB),
  };
}

async function getSession(request, env, config) {
  const parsed = sessionIdFrom(request);
  if (!parsed || !config.sessionSecret || !env.DB) return null;
  const expected = await signature(parsed.id, config.sessionSecret);
  if (!constantEqual(parsed.signature, expected)) return null;
  return await env.DB.prepare('SELECT * FROM assessment_sessions WHERE id = ?').bind(parsed.id).first();
}

async function paystack(path, config, init = {}, fetcher = fetch) {
  const response = await fetcher(`https://api.paystack.co${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.secretKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.status || !body?.data) {
    throw new Error(body?.message || 'Paystack request failed');
  }
  return body.data;
}

function sessionCookie(id, signatureValue, isHttps = true) {
  const secureFlag = isHttps ? '; Secure' : '';
  return `nova_session=${id}.${signatureValue}; HttpOnly${secureFlag}; SameSite=Lax; Path=/; Max-Age=2592000`;
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const config = settings(env);
  const isHttps = url.protocol === 'https:';

  if (request.method === 'GET' && url.pathname === '/api/config') {
    return json({
      productName: config.productName,
      priceNgn: config.priceNgn,
      currency: config.currency,
      publicKey: config.publicKey,
      paymentConfigured: config.configured,
    });
  }

  if (request.method === 'GET' && url.pathname === '/api/access') {
    const session = await getSession(request, env, config);
    const unlocked = Boolean(
      session?.status === 'paid' &&
      session.verified_at &&
      url.searchParams.get('assessmentHash') === session.assessment_hash
    );
    return json({ unlocked, status: session?.status || 'unpaid' });
  }

  if (request.method === 'POST' && url.pathname === '/api/payment/initialize') {
    if (!config.configured) {
      return json({ error: 'Cloudflare payment settings are incomplete. Configure PAYSTACK_SECRET_KEY and SESSION_SECRET.' }, 503);
    }

    const input = await readJson(request);
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const answers = canonicalAnswers(input.assessment ?? input.answers);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: 'Enter a valid email address for your Paystack receipt.' }, 400);
    }
    if (!answers) {
      return json({ error: 'Complete all 40 assessment questions before checkout.' }, 400);
    }

    const old = await getSession(request, env, config);
    const hash = await digest(JSON.stringify(answers));
    if (old?.status === 'paid' && old.verified_at && old.assessment_hash === hash) {
      return json({ error: 'This assessment has already been paid for.', unlocked: true }, 409);
    }

    const id = sessionIdFrom(request)?.id || hex(crypto.getRandomValues(new Uint8Array(32)));
    const signedId = await signature(id, config.sessionSecret);
    const amount = config.amount;

    if (old?.status === 'pending' && old.assessment_hash === hash && old.authorization_url) {
      return json(
        {
          authorization_url: old.authorization_url,
          authorizationUrl: old.authorization_url,
          reference: old.reference,
          amount: old.amount,
          currency: old.currency,
        },
        200,
        { 'Set-Cookie': sessionCookie(id, signedId, isHttps) }
      );
    }

    let transaction;
    try {
      const baseUrl = new URL(env.APP_BASE_URL || url.origin);
      const localDevelopment = baseUrl.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(baseUrl.hostname);
      if (baseUrl.protocol !== 'https:' && !localDevelopment) {
        throw new Error('APP_BASE_URL must use HTTPS.');
      }

      transaction = await paystack(
        '/transaction/initialize',
        config,
        {
          method: 'POST',
          body: JSON.stringify({
            email,
            amount,
            currency: config.currency,
            callback_url: `${baseUrl.origin}/?payment=return`,
            metadata: { product: config.productName, assessment_hash: hash },
          }),
        },
        env.PAYSTACK_FETCH || fetch
      );
    } catch {
      return json({ error: 'Could not initialize Paystack checkout. Check server configuration and try again.' }, 502);
    }

    if (!transaction?.reference || !/^https:\/\/checkout\.paystack\.com\//.test(transaction.authorization_url)) {
      return json({ error: 'Paystack returned an invalid checkout response.' }, 502);
    }

    const created = new Date().toISOString();
    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO assessment_sessions (id, email, status, reference, authorization_url, amount, currency, assessment_hash, answers_json, created_at, verified_at)
           VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET
             email = excluded.email,
             status = 'pending',
             reference = excluded.reference,
             authorization_url = excluded.authorization_url,
             amount = excluded.amount,
             currency = excluded.currency,
             assessment_hash = excluded.assessment_hash,
             answers_json = excluded.answers_json,
             created_at = excluded.created_at,
             verified_at = NULL`
        ).bind(id, email, transaction.reference, transaction.authorization_url, amount, config.currency, hash, JSON.stringify(answers), created),
        env.DB.prepare(
          `INSERT INTO transaction_refs (reference, session_id, created_at)
           VALUES (?, ?, ?)
           ON CONFLICT(reference) DO UPDATE SET session_id = excluded.session_id`
        ).bind(transaction.reference, id, created),
      ]);
    } catch {
      return json({ error: 'Could not store the Paystack reference. Start checkout again or contact support if charged.' }, 502);
    }

    return json(
      {
        authorization_url: transaction.authorization_url,
        authorizationUrl: transaction.authorization_url,
        reference: transaction.reference,
        amount,
        currency: config.currency,
      },
      200,
      { 'Set-Cookie': sessionCookie(id, signedId, isHttps) }
    );
  }

  if (request.method === 'POST' && url.pathname === '/api/payment/verify') {
    if (!config.configured) {
      return json({ error: 'Paystack verification is not configured.' }, 503);
    }

    const session = await getSession(request, env, config);
    if (!session) {
      return json({ error: 'No active assessment payment session.' }, 401);
    }

    const input = await readJson(request);
    const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
    if (!reference || reference !== session.reference) {
      return json({ error: 'Transaction reference is invalid or does not belong to this assessment.' }, 400);
    }

    const refRecord = await env.DB.prepare('SELECT session_id FROM transaction_refs WHERE reference = ?').bind(reference).first();
    if (!refRecord || refRecord.session_id !== session.id) {
      return json({ error: 'Transaction reference is invalid or has already been used.' }, 400);
    }

    if (session.status === 'paid' && session.verified_at) {
      return json({ verified: true, status: 'paid' });
    }

    let transaction;
    try {
      transaction = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`, config, {}, env.PAYSTACK_FETCH || fetch);
    } catch {
      return json({ error: 'Could not verify the Paystack transaction. Retry verification.' }, 502);
    }

    if (transaction.reference !== reference) {
      return json({ error: 'Verified transaction reference does not match.' }, 400);
    }
    if (['abandoned', 'failed', 'reversed'].includes(transaction.status)) {
      await env.DB.prepare('UPDATE assessment_sessions SET status = ? WHERE id = ?').bind(transaction.status, session.id).run();
      return json({ verified: false, status: transaction.status, error: 'Payment was not successful.' }, 402);
    }
    if (transaction.status !== 'success') {
      return json({ verified: false, status: transaction.status || 'pending', error: 'Payment is not successful yet.' }, 402);
    }
    if (transaction.amount !== session.amount || transaction.currency !== session.currency) {
      await env.DB.prepare("UPDATE assessment_sessions SET status = 'amount_mismatch' WHERE id = ?").bind(session.id).run();
      return json({ verified: false, status: 'amount_mismatch', error: 'Payment amount or currency does not match the product price.' }, 402);
    }

    const verifiedAt = new Date().toISOString();
    await env.DB.prepare("UPDATE assessment_sessions SET status = 'paid', verified_at = ? WHERE id = ?").bind(verifiedAt, session.id).run();
    return json({ verified: true, status: 'paid' });
  }

  if (request.method === 'GET' && url.pathname === '/api/results') {
    const session = await getSession(request, env, config);
    if (!session || session.status !== 'paid' || !session.verified_at) {
      return json({ error: 'Verified payment is required to view results.' }, 403);
    }
    if (url.searchParams.get('assessmentHash') !== session.assessment_hash) {
      return json({ error: 'The current assessment differs from the paid assessment.' }, 403);
    }
    return json({
      unlocked: true,
      verifiedAt: session.verified_at,
      assessmentHash: session.assessment_hash,
      answers: JSON.parse(session.answers_json),
    });
  }

  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env);
      if (env.ASSETS) {
        const response = await env.ASSETS.fetch(request);
        const headers = new Headers(response.headers);
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
        headers.set(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
        );
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }
      return json({ error: 'Static asset binding is not configured.' }, 500);
    } catch (error) {
      return json(
        { error: error?.status === 400 || error?.status === 413 ? error.message : 'An unexpected server error occurred.' },
        error?.status || 500
      );
    }
  },
};