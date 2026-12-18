# NOVA Business Security Assessment

## Run locally

Requires Node.js 20 or later. No npm packages or paid APIs are needed to run the application server; Paystack is contacted only when checkout or verification is requested.

1. Copy `.env.example` to `.env`.
2. Add your Paystack **test** secret key to `PAYSTACK_SECRET_KEY` and a random `SESSION_SECRET` of at least 32 characters.
3. Start the app with `npm start` and open `http://localhost:3000`.

Without a valid secret key and session secret, the assessment still opens, but checkout stays disabled. For local development, use Paystack test keys and Paystack's test payment methods. Do not use live keys until the deployed site uses HTTPS and you have completed test transactions.

## Free Cloudflare deployment

The Cloudflare deployment uses a Worker for the payment API, D1 for durable payment/session records, and Worker Static Assets for `index.html`. It does not deploy `server.js` or `data/payments.json`. The free Workers plan currently includes up to 100,000 requests/day; D1 has free storage and query quotas, and operations can fail when daily limits are reached. Check Cloudflare's current [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) before a production launch.

1. Create/sign in to a Cloudflare account and install Node.js 20+ locally.
2. In this project folder, run `npx wrangler login` and authorize Wrangler in the browser.
3. Create the database: `npx wrangler d1 create nova-business-security-assessment`. Copy the returned database ID into `database_id` in `wrangler.toml`.
4. Create its tables: `npx wrangler d1 execute nova-business-security-assessment --remote --file=./schema.sql`.
5. Add server secrets interactively so they are not written into source files:

   ```powershell
   npx wrangler secret put PAYSTACK_SECRET_KEY
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put PAYSTACK_PUBLIC_KEY
   ```

   Use matching Paystack test keys first. The public key is safe to expose; storing it as a Worker secret here keeps setup simple. The secret key and session secret must remain server-side.

6. For local Worker testing, copy `.dev.vars.example` to `.dev.vars`, put test values in it, then initialize local D1 with `npx wrangler d1 execute nova-business-security-assessment --local --file=./schema.sql` and run `npx wrangler dev`. `.dev.vars` is ignored by Git. Local checkout redirects back to `localhost`.
7. Deploy with `npx wrangler deploy`. Wrangler prints the app's `workers.dev` URL. Open it, complete the assessment, and use Paystack test mode.

For a custom domain, set `APP_BASE_URL` to its canonical HTTPS origin in the Worker variables. It is optional when using the provided `workers.dev` URL. Do not use Cloudflare Pages' static-only upload; the Worker must handle the payment endpoints. The app uses only Cloudflare Workers and D1 on the free tier, but Paystack may charge transaction fees when you accept real payments.

## Paystack configuration

- `PAYSTACK_PUBLIC_KEY`: optional public `pk_test_...` or `pk_live_...` key. It is returned by `/api/config` and may be public. This integration uses Paystack's hosted checkout URL, so the public key is not used to create or verify transactions.
- `PAYSTACK_SECRET_KEY`: `sk_test_...` or `sk_live_...`. Keep this only in the server environment or a private `.env` file. It is never sent to the browser. Never commit `.env`.
- `PRODUCT_PRICE_NGN`: product price in naira. Defaults to `5000`; the server converts it to kobo for Paystack.
- `PRODUCT_CURRENCY`: currently must be `NGN`.
- `PRODUCT_NAME`: product label shown in checkout.
- `SESSION_SECRET`: random server-only signing key of at least 32 characters. Generate one with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`.
- `PORT`: server port (defaults to `3000`).
- `APP_BASE_URL`: canonical app origin used for Paystack's return URL (for example `https://assessment.example.com`). In production, use your HTTPS domain; production checkout stays disabled without it.
- `PAYMENT_STORE_PATH`: optional private JSON payment store path; default is `./data/payments.json`.

Set values in `.env` for local use, or in the deployment provider's private environment-variable settings for production. The key has no frontend entry in `index.html`: the optional public key is set in `.env` as `PAYSTACK_PUBLIC_KEY`; the secret key is set in `.env`/server settings as `PAYSTACK_SECRET_KEY`.

## Payment and access behavior

The app requires all 40 questions to be answered before checkout. `POST /api/payment/initialize` sends the receipt email and answer snapshot to the server, calculates an assessment fingerprint, then initializes a transaction with Paystack using the server secret. The browser is redirected to Paystack's hosted checkout. On return, `POST /api/payment/verify` asks Paystack's verification API for the transaction and checks its reference, successful status, amount, and currency. A signed HttpOnly cookie binds that verified payment to the assessment. The results endpoint checks both server-side verified payment and the current assessment fingerprint; the browser's localStorage cannot create paid status.

The server persists transaction references, email, assessment answers, and verified status in `data/payments.json`. Protect this file and its host with appropriate filesystem access and backups. Keep the server up to date and define a retention/deletion process suitable for your customers and applicable privacy obligations. Do not expose the payment store as a static file. The current app intentionally does not serve arbitrary files.

## Deployment

Deploy to any Node.js 20+ host that supports a long-running Node process and persistent private storage. No paid service is required by the code, though provider free tiers and availability can change. Build/deploy the repository, set the environment variables above in the host's secret/configuration settings, set `NODE_ENV=production` and the canonical HTTPS `APP_BASE_URL`, choose a persistent private location for `PAYMENT_STORE_PATH`, and run `npm start`. Put the app behind HTTPS; in production the session cookie is marked Secure and only travels over HTTPS. Configure the host to route `/api/*` and `/` to this same Node process. Do not deploy the app as a static-only site: that would remove secure payment verification.

Paystack test mode requires test keys and a test checkout. Test the deployed HTTPS URL before switching both keys to live mode. Never test live payments with test credentials or publish keys in GitHub.

## Tests

Run `npm test`. The test suite uses a mocked Paystack API response and makes no real payment. It covers successful verification, failed and abandoned payments, incorrect amount/currency, invalid and reused references, locked direct results access, refresh access after successful payment, and incomplete assessment rejection.
