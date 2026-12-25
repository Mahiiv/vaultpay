# AI assistance log

The user supplied the Sprint 20 VaultPay brief and asked Codex to implement and deploy it to the vaultpay repository. AI assistance covered the application, deployment configuration, tests, visual design and documentation. The items below summarize the instructions and implementation decisions. They are not a verbatim chat transcript.

## Authentication and invoice isolation

**Request.** Make Admin and Client views distinct. Reject client access to admin routes and invoices belonging to another client.

**Implementation.** The Express middleware checks JWT issuer, audience, algorithm and expiry, then joins the session with the current account. SQL limits client reads to the account ID. One ownership middleware covers the invoice, PDF and payment routes. The browser never supplies the role.

**Review.** Tests use separate accounts, revoke a session, attempt forbidden actions, and confirm that client lists remain separate. The dashboard guard and cookie flow were also exercised in Chromium.

## Stripe Checkout and signature verification

**Request.** Stop duplicate payments and accept only server-confirmed payments. Use Stripe's official constructEvent method.

**Implementation.** The webhook is registered before the JSON parser. Express passes the raw Buffer, Stripe-Signature header and endpoint signing secret to stripe.webhooks.constructEvent. No custom signature implementation is used. A valid event still needs a matching Checkout session, invoice reference, client, attempt number, USD total, payment intent, test mode and paid state. The update and receipt job share a transaction. Concurrent checkout uses a row lock, reuses open sessions and replaces only expired sessions. The redirect merely starts status polling.

**Review.** The tests stub Stripe session creation and retrieval. They sign local JSON fixtures using the SDK test helper, then exercise invalid signatures, mismatched totals, stale attempts, duplicate delivery and concurrent requests. These fixtures are isolated to tests. There is no payment simulation endpoint in the deployed server.

**Follow-up.** An invite-only signup screen led to a review of the official Stripe CLI sandbox documentation. The server now recognizes the temporary claimable sandbox key format. Tests cover key acceptance, missing webhook configuration and live key rejection without contacting Stripe. Provider-side permissions still need verification.

## PDF buffer and delivery

**Request.** Generate a professional receipt with the Nexus logo, details and a PAID stamp. Save it and email it to the registered client.

**Implementation.** PDFKit draws an original vector Nexus monogram, bill-to block, invoice number, dates, description and USD amounts. The generator collects data chunks, rejects stream errors and resolves Buffer.concat only at the end event. The worker stores the bytes in a PostgreSQL bytea column. Authenticated downloads and the Nodemailer attachment use those same bytes. A database lease coordinates retries. An HTTPS mail transport supports free hosting with SMTP port restrictions.

**Review.** Automated checks inspect PDF headers, download filenames, the address on the captured MIME envelope, and the complete Base64 attachment. A separate external test with provider credentials is necessary for actual inbox delivery.

## Interface and deployment

**Request.** Build both tracks, make the payment action responsive and deploy on an efficient platform.

**Implementation.** React guards the action synchronously and shows a busy state. Express serves the compiled Vite bundle and all API endpoints. The Render Blueprint uses private Postgres connectivity and generated deployment passwords. Stripe and email account credentials are provisioned separately.

**References.** [Stripe webhooks](https://docs.stripe.com/webhooks), [Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment), [Stripe idempotency](https://docs.stripe.com/api/idempotent_requests), [Nodemailer test capture](https://nodemailer.com/transports/stream), [Render Free](https://render.com/docs/free).

## Stripe sandbox validation

**Follow-up.** Configure and verify a temporary Stripe sandbox. The first real sandbox request returned a validation error for the older payment_method_types option. The installed Stripe SDK (API version 2026-12-16.endive) uses allowed_payment_method_types to filter Checkout methods. The server now requests cards through that field. A regression test checks the request shape and an isolated invoice successfully created a hosted test Checkout Session. Session creation alone does not establish payment.
