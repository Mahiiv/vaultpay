CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('Admin','Client')),
  password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES accounts(id),
  expires timestamptz NOT NULL
);

-- Only the deployment operator can request a new demo password reset.
CREATE TABLE IF NOT EXISTS demo_password_resets (
  reset_id uuid PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number integer GENERATED ALWAYS AS IDENTITY (START WITH 1001) UNIQUE,
  client_id uuid NOT NULL REFERENCES accounts(id),
  description text NOT NULL,
  cents integer NOT NULL CHECK (cents BETWEEN 1 AND 99999999),
  issued timestamptz NOT NULL DEFAULT now(),
  due date NOT NULL,
  request_id uuid NOT NULL UNIQUE,
  attempt integer NOT NULL DEFAULT 1,
  stripe_session text UNIQUE,
  payment_intent text UNIQUE,
  event_id text UNIQUE,
  paid_at timestamptz,
  status text NOT NULL DEFAULT 'Outstanding' CHECK (status IN ('Outstanding','Paid')),
  CHECK ((status='Paid') = (paid_at IS NOT NULL)),
  CHECK (status <> 'Paid' OR (stripe_session IS NOT NULL AND event_id IS NOT NULL AND payment_intent IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS client_history ON invoices(client_id, issued DESC);

-- A job is created in the same transaction as its payment. The document stays private.
CREATE TABLE IF NOT EXISTS receipts (
  invoice_id uuid PRIMARY KEY REFERENCES invoices(id),
  pdf bytea,
  sent_at timestamptz,
  retry_at timestamptz NOT NULL DEFAULT now(),
  tries integer NOT NULL DEFAULT 0
);
