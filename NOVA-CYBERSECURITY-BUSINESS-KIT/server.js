
import { createServer as httpCreateServer } from 'node:http';
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ROOT = dirname(fileURLToPath(import.meta.url));

async function loadDotEnv() {
  try {
    const contents = await readFile(resolve(ROOT, '.env'), 'utf8');
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (match && process.env[match[1]] === undefined) {
        let value = match[2];
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
        process.env[match[1]] = value;
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

const defaultConfig = () => ({
  publicKey: process.env.PAYSTACK_PUBLIC_KEY || '',
  secretKey: process.env.PAYSTACK_SECRET_KEY || '',
  priceNgn: Number(process.env.PRODUCT_PRICE_NGN || 5000),
  currency: process.env.PRODUCT_CURRENCY || 'NGN',
  productName: process.env.PRODUCT_NAME || 'NOVA Business Security Assessment',
  sessionSecret: process.env.SESSION_SECRET || '',
  appBaseUrl: process.env.APP_BASE_URL || 'https://nova-business-security-tech.workers.dev',
  nodeEnv: process.env.NODE_ENV || 'development',
  storePath: resolve(ROOT, process.env.PAYMENT_STORE_PATH || 'data/payments.json'),
  appPath: resolve(ROOT, 'index.html'),
});

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function canonicalAssessment(value) {
  if (!value || typeof value !== 'object' || !value.answers || typeof value.answers !== 'object') return null;
  const categoryIds = ['account', 'computer', 'network', 'data', 'employee', 'email', 'website', 'incident'];
  const answers = {};
  for (const category of categoryIds) {
    for (let i = 0; i < 5; i++) {
      const key = `${category}-${i}`;
      const answer = value.answers[key];
      if (!['yes', 'no', 'na'].includes(answer)) return null;
      answers[key] = answer;
    }
  }
  return { profile: value.profile && typeof value.profile === 'object' ? value.profile : {}, answers };
}

export function createApp({ config = defaultConfig(), fetchImpl = fetch, store = null, now = () => new Date() } = {}) {
  const sessions = store || new Map();
  const refs = new Map();
  let storeQueue = Promise.resolve();
  const ready = (async () => {
    if (store) return;
    try {
      const parsed = JSON.parse(await readFile(config.storePath, 'utf8'));
      for (const [key, value] of Object.entries(parsed.sessions || {})) sessions.set(key, value);
      for (const [key, value] of Object.entries(parsed.references || {})) refs.set(key, value);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  })();

  async function persist() {
    if (store) return;
    storeQueue = storeQueue.then(async () => {
      await mkdir(dirname(config.storePath), { recursive: true });
      const tmp = `${config.storePath}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ sessions: Object.fromEntries(sessions), references: Object.fromEntries(refs) }), { mode: 0o600 });
      await rename(tmp, config.storePath);
    });
    return storeQueue;
  }
  function configured() {
    const securePublicUrl = config.nodeEnv !== 'production' || /^https:\/\//.test(config.appBaseUrl);
    const secretMode = config.secretKey.startsWith('sk_test_') ? 'test' : config.secretKey.startsWith('sk_live_') ? 'live' : '';
    const publicMode = config.publicKey.startsWith('pk_test_') ? 'test' : config.publicKey.startsWith('pk_live_') ? 'live' : '';
    const noPlaceholders = Boolean(config.publicKey && config.secretKey && config.sessionSecret) &&
      !/replace|example/i.test(config.secretKey) &&
      !/replace|example/i.test(config.publicKey) &&
      !/replace|example/i.test(config.sessionSecret);

    return Boolean(secretMode && secretMode === publicMode && noPlaceholders && config.sessionSecret.length >= 32 && Number.isSafeInteger(config.priceNgn) && config.priceNgn > 0 && config.currency === 'NGN' && securePublicUrl);
  }
  function cookieValue(sessionId) {
    const sig = createHmac('sha256', config.sessionSecret).update(sessionId).digest('base64url');
    return `${sessionId}.${sig}`;
  }
  function sessionFrom(req) {
    const raw = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('nova_session='))?.slice('nova_session='.length);
    if (!raw) return null;
    const index = raw.lastIndexOf('.');
    if (index < 1) return null;
    const id = raw.slice(0, index), sig = raw.slice(index + 1);
    const expected = createHmac('sha256', config.sessionSecret).update(id).digest('base64url');
    return safeEqual(sig, expected) ? id : null;
  }
  function send(res, status, payload, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(JSON.stringify(payload));
  }
  async function body(req) {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (Buffer.byteLength(text) > 32_000) throw Object.assign(new Error('Request too large'), { status: 413 });
    }
    try { return JSON.parse(text || '{}'); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
  }
  async function paystack(path, options) {
    const response = await fetchImpl(`https://api.paystack.co${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${config.secretKey}`, 'Content-Type': 'application/json', ...options?.headers },
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.status) throw new Error(result?.message || 'Paystack request failed');
    return result.data;
  }

  const server = httpCreateServer(async (req, res) => {
    try {
      await ready;
      const url = new URL(req.url, 'https://nova-business-security-tech.workers.dev');
      if (req.method === 'GET' && url.pathname === '/api/config') {
        return send(res, 200, { productName: config.productName, priceNgn: config.priceNgn, currency: config.currency, publicKey: config.publicKey, paymentConfigured: configured() });
      }
      if (req.method === 'GET' && url.pathname === '/api/access') {
        const id = sessionFrom(req), session = id && sessions.get(id);
        const unlocked = Boolean(session?.status === 'paid' && session.verifiedAt && url.searchParams.get('assessmentHash') === session.assessmentHash);
        return send(res, 200, { unlocked, status: session?.status || 'unpaid' });
      }
      if (req.method === 'POST' && url.pathname === '/api/payment/initialize') {
        if (!configured()) return send(res, 503, { error: 'Payment is not configured. Set PAYSTACK_PUBLIC_KEY, PAYSTACK_SECRET_KEY and SESSION_SECRET in the server .env file.' });
        const input = await body(req);
        const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
        const assessment = canonicalAssessment(input.assessment);
        if (!/^\S+@\S+\.\S+$/.test(email)) return send(res, 400, { error: 'Enter a valid email address for your Paystack receipt.' });
        if (!assessment) return send(res, 400, { error: 'Complete all 40 assessment questions before checkout.' });
        const oldId = sessionFrom(req), old = oldId && sessions.get(oldId);
        const id = oldId || randomBytes(32).toString('base64url');
        const hash = createHash('sha256').update(JSON.stringify(assessment.answers)).digest('hex');
        if (old?.status === 'paid' && old.verifiedAt && old.assessmentHash === hash) return send(res, 409, { error: 'This assessment has already been paid for.', unlocked: true });
        const cookie = `nova_session=${cookieValue(id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${config.nodeEnv === 'production' ? '; Secure' : ''}`;
        if (old?.status === 'pending' && old.assessmentHash === hash && old.authorizationUrl) return send(res, 200, { authorizationUrl: old.authorizationUrl, reference: old.reference, amount: old.amount, currency: old.currency }, { 'Set-Cookie': cookie });
        const amount = config.priceNgn * 100;
        if (!Number.isSafeInteger(amount)) return send(res, 500, { error: 'Configured product price is invalid.' });
        const callbackUrl = `${config.appBaseUrl || url.origin}/?payment=return`;
        let transaction;
        try {
          transaction = await paystack('/transaction/initialize', { method: 'POST', body: JSON.stringify({ email, amount, currency: config.currency, callback_url: callbackUrl, metadata: { product: config.productName, assessment_hash: hash } }) });
        } catch { return send(res, 502, { error: 'Could not initialize Paystack checkout. Please try again.' }); }
        if (!transaction?.reference || !transaction?.authorization_url || refs.has(transaction.reference)) return send(res, 502, { error: 'Paystack returned an invalid or previously used reference.' });
        const record = { id, email, status: 'pending', reference: transaction.reference, authorizationUrl: transaction.authorization_url, amount, currency: config.currency, assessmentHash: hash, answers: assessment.answers, createdAt: now().toISOString(), verifiedAt: null };
        sessions.set(id, record); refs.set(transaction.reference, id); await persist();
        return send(res, 200, { authorizationUrl: transaction.authorization_url, reference: transaction.reference, amount, currency: config.currency }, { 'Set-Cookie': cookie });
      }
      if (req.method === 'POST' && url.pathname === '/api/payment/verify') {
        if (!configured()) return send(res, 503, { error: 'Payment verification is not configured on the server.' });
        const id = sessionFrom(req), session = id && sessions.get(id);
        if (!session) return send(res, 401, { error: 'No active assessment payment session.' });
        const input = await body(req), reference = typeof input.reference === 'string' ? input.reference : '';
        if (!reference || reference !== session.reference || refs.get(reference) !== id) return send(res, 400, { error: 'Transaction reference is invalid or does not belong to this assessment.' });
        if (session.status === 'paid' && session.verifiedAt) return send(res, 200, { verified: true, status: 'paid' });
        let transaction;
        try { transaction = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`, { method: 'GET' }); }
        catch { return send(res, 502, { error: 'Could not verify the Paystack transaction. Please retry verification.' }); }
        if (transaction.reference !== reference) return send(res, 400, { error: 'Verified transaction reference does not match.' });
        if (transaction.status === 'abandoned' || transaction.status === 'failed' || transaction.status === 'reversed') {
          session.status = transaction.status; await persist(); return send(res, 402, { verified: false, status: transaction.status, error: 'Payment was not successful.' });
        }
        if (transaction.status !== 'success') return send(res, 402, { verified: false, status: transaction.status || 'pending', error: 'Payment is not successful yet.' });
        if (transaction.amount !== session.amount || transaction.currency !== session.currency) {
          session.status = 'amount_mismatch'; await persist(); return send(res, 402, { verified: false, status: 'amount_mismatch', error: 'Payment amount or currency does not match the product price.' });
        }
        session.status = 'paid'; session.verifiedAt = now().toISOString(); await persist();
        return send(res, 200, { verified: true, status: 'paid' });
      }
      if (req.method === 'GET' && url.pathname === '/api/results') {
        const id = sessionFrom(req), session = id && sessions.get(id);
        if (!session || session.status !== 'paid' || !session.verifiedAt) return send(res, 403, { error: 'Verified payment is required to view results.' });
        if (url.searchParams.get('assessmentHash') !== session.assessmentHash) return send(res, 403, { error: 'The current assessment differs from the paid assessment.' });
        return send(res, 200, { unlocked: true, verifiedAt: session.verifiedAt, assessmentHash: session.assessmentHash, answers: session.answers });
      }
      if (req.method === 'GET' && url.pathname === '/') {
        const html = await readFile(config.appPath);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" });
        return res.end(html);
      }
      return send(res, 404, { error: 'Not found' });
    } catch (error) {
      return send(res, error.status || 500, { error: error.status ? error.message : 'An unexpected server error occurred.' });
    }
  });
  return { server, sessions, references: refs };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await loadDotEnv();
  const config = defaultConfig();
  const { server } = createApp({ config });
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => {
    console.log(`NOVA assessment available at http://localhost:${port}`);
    if (!config.secretKey || !config.publicKey || !config.sessionSecret || config.sessionSecret.length < 32) {
      console.warn('Paystack is not configured. Check your .env file.');
    }
  });
}
