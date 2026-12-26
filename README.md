# VaultPay

A test-mode billing portal for Nexus Corporate Services. React and Express share a single origin. PostgreSQL stores accounts, sessions, invoices, receipt jobs and PDF files.

[Open VaultPay](https://vaultpay-mahiiv-eg1m.onrender.com)

## Sign in

Open the [VaultPay sign-in page](https://vaultpay-mahiiv-eg1m.onrender.com/login). Use one email below and the **matching password provided privately** by the project owner. Passwords are case-sensitive. If your browser saved an older password, replace it before signing in.

| Account | Email | Opens |
| --- | --- | --- |
| Nexus administrator | `admin@nexus.example` | Billing overview and all clients |
| Meridian Studio | `billing@meridian.example` | Meridian invoices only |
| Atlas Partners | `billing@atlas.example` | Atlas invoices only |

There is no public registration or role selector. To change your password, open your profile menu and select **Change password**. Changing it signs you out on all devices.

### Demo account recovery for the deployment owner

The names `ADMIN_PASSWORD`, `CLIENT_PASSWORD` and `ATLAS_PASSWORD` identify private Render settings for Nexus, Meridian and Atlas respectively. Typing these names into the password field will fail. The app uses their values when creating the accounts. A password changed in the portal takes precedence after that.

To reset all three demo accounts together, set three distinct new passwords (16–180 characters each) in Render, set `DEMO_RESET_ID` to a new UUID, then save and deploy once. The server records the UUID, updates only the demo passwords and revokes their existing sessions in one transaction. Reusing that UUID or restarting the service leaves later password changes intact. Never publish passwords or service secrets.

## Try the billing flow

1. As Admin, use **Clients → Add client** to register a mailbox you control. Copy the password shown once and provide it privately. Sample addresses ending in .example skip external delivery.
2. Choose **New invoice**, select the client, enter the service, USD amount and due date. An invoice has one line item. The server stores integer cents. Dates use New York time.
3. Sign out from the profile menu and sign in as that client. Open the invoice, download its PDF, then choose **Pay invoice** after configuring Stripe.
4. Use Stripe's sandbox card `4242 4242 4242 4242`, any future expiry and a three-digit test CVC on the Stripe-hosted page. Never use real financial data.
5. After confirmation, check the paid receipt, the registered inbox and the server logs. If confirmation takes time, refresh the invoice. A redirect alone cannot change it.

## Render setup

The included render.yaml provisions a Node web service and a private PostgreSQL database on the free plans. Use a single Blueprint for the repository. For a service already running, add the following variables to that service directly. Do not create another Blueprint.

- In [Stripe Workbench](https://dashboard.stripe.com/test/workbench/webhooks), add the HTTPS service URL followed by `/api/webhooks/stripe` as a sandbox event destination. Select snapshot events for `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
- In Render, set **STRIPE_SECRET_KEY** to the [sandbox secret API key](https://dashboard.stripe.com/test/apikeys) and **STRIPE_WEBHOOK_SECRET** to the signing secret for that destination. The app only accepts test keys and ignores live payments. A publishable key is unnecessary for hosted Checkout.
- Set **MAIL_FROM** to an authorized sender and **RESEND_API_KEY** to a sending key from [Resend](https://resend.com/api-keys). The Nodemailer transport uses HTTPS. With a testing sender, use your own permitted recipient. For an SMTP host that allows outbound connections, omit RESEND_API_KEY and use SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS with TLS.
- Save and deploy. The admin footer indicates missing settings. Use a real sandbox Checkout on a portal invoice to verify your accounts and webhook. A generic sample event has no matching session.
- The service uses RENDER_EXTERNAL_URL. Set APP_URL to the exact public HTTPS origin only when using another domain.

**Review window.** [Render Free](https://render.com/docs/free) can sleep when idle, restricts SMTP ports 25, 465 and 587, and expires free Postgres after 30 days. Export or migrate before expiry. Background retries resume at startup. This build is for coursework, with no real charges.

## Temporary Stripe sandbox on Windows

For a short demo without a business account, Stripe's [CLI sandbox](https://docs.stripe.com/cli/sandbox) provides temporary test credentials. They expire after seven days unless claimed. For a 30-day evaluation, request access to a dedicated sandbox from the project owner. Never send anyone a screenshot showing keys or a claim link.

1. In PowerShell install the [Stripe CLI](https://github.com/stripe/stripe-cli#installation) with `winget install Stripe.StripeCLI`. Reopen PowerShell.
2. While signed out of the CLI, replace the example address with your own and run `stripe sandbox create --email you@example.com`. Keep the resulting **secret_key** private. A claimable sandbox can use an **rkcs_test_** key.
3. For this deployment only, run the following command once in the same CLI profile if your test key permits webhook creation. Other installations must use their own trusted service URL.

```powershell
stripe webhook_endpoints create --url="https://vaultpay-mahiiv-eg1m.onrender.com/api/webhooks/stripe" -d "enabled_events[0]=checkout.session.completed" -d "enabled_events[1]=checkout.session.async_payment_succeeded"
```

4. Set **STRIPE_SECRET_KEY** to the sandbox secret_key and **STRIPE_WEBHOOK_SECRET** to the endpoint's returned **secret** in Render Environment. Save and deploy. Never put them in GitHub. If the sandbox can't create a webhook, use a team-provided sandbox or the local listener below with its own signing secret.
5. Remove or replace expired credentials. Temporary sandbox availability and key permissions depend on Stripe. A working test checkout alone does not enable email delivery.

## Run locally

Use Node 24 and an empty PostgreSQL 17 database. Copy .env.example to .env. Set DATABASE_URL and generate separate random values for JWT_SECRET and each initial password. One way to generate each value locally is `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep the file private.

```sh
npm ci
npm test
npm run build
npm start
```

Open http://localhost:3000. For local payments, run `stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded --forward-to http://localhost:3000/api/webhooks/stripe` and use the CLI signing secret for that run. Use the deployed endpoint's own signing secret on Render.

## Access and payment checks

- POST /api/login creates a one-hour HttpOnly JWT cookie. Production cookies require HTTPS. The API also accepts that JWT as a Bearer token. Session revocation and role checks use the database. POST requests require JSON and cross-origin browser requests are rejected.
- GET /api/me, POST /api/logout and POST /api/password require an active session. The only public API handlers are login and Stripe's signed webhook. GET /healthz returns service readiness.
- Admins manage clients at /api/admin/clients and create invoices at /api/admin/invoices. GET /api/invoices lists only the permitted invoices. GET /api/invoices/:id, GET /api/invoices/:id/pdf and POST /api/invoices/:id/checkout enforce ownership. Checkout accepts an empty JSON object and is client-only.
- PostgreSQL row locks and Stripe idempotency keys protect concurrent checkout. Stripe signs the raw request body. The webhook checks session, mode, owner, amount, currency and payment state before one database transaction records payment and queues a receipt.
- PDFKit generates the stamped receipt once. A database lease coordinates email retries. Resend requests include an idempotency key. Plain SMTP delivery is at least once if the server stops after acceptance but before saving the result. Provider acceptance does not guarantee inbox placement.

## Verification

Run `npm test` for isolated PGlite tests or set TEST_DATABASE_URL to a fresh disposable PostgreSQL database before running. The tests insert data. Never point them at the deployed database. Stripe session calls are stubbed and events use Stripe's test signature helper. Nodemailer captures the MIME message in memory. These tests do not use a Stripe account or send external email.

For a manual Postman review, log in with a test client, retain its cookie, and check that GET /api/admin/clients returns 403. Use an invoice created for the second test client to check the same result for its detail, PDF and checkout endpoints. Visiting /admin/dashboard as a client opens /403.

See [Prompts.md](Prompts.md) for AI assistance and review notes.
