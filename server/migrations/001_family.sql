-- Up Migration
CREATE TABLE family (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE adult (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES family (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL UNIQUE REFERENCES "user" (id) ON DELETE CASCADE,
  -- What a profile made for them is first called.
  name TEXT NOT NULL,
  -- May invite adults, and answers requests for a profile.
  is_admin BOOLEAN NOT NULL,
  UNIQUE (family_id, id)
);

-- An adult an admin invited.
CREATE TABLE invitation (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  family_id INTEGER NOT NULL,
  invited_by INTEGER NOT NULL,
  name TEXT NOT NULL,
  -- Lower case.
  email TEXT NOT NULL,
  makes_admin BOOLEAN NOT NULL,
  -- SHA-256 of the code in the emailed link.
  code_hash BYTEA NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (family_id, email),
  FOREIGN KEY (family_id, invited_by) REFERENCES adult (family_id, id) ON DELETE CASCADE
);
CREATE INDEX invitation_expiry ON invitation (expires_at);

-- A computer joining a family. It goes from waiting, to claimed (user_id), to
-- verified, to joined (family_id).
CREATE TABLE pairing (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- SHA-256 of the computer's token. In the QR code, and later the device's.
  token_hash BYTEA NOT NULL UNIQUE,
  device_name TEXT NOT NULL,
  -- Whose phone shows the digits.
  user_id TEXT REFERENCES "user" (id) ON DELETE CASCADE,
  digits SMALLINT CHECK (digits BETWEEN 0 AND 99),
  -- Whether the computer sent the right digits.
  verified BOOLEAN NOT NULL DEFAULT false,
  family_id INTEGER REFERENCES family (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK ((user_id IS NULL) = (digits IS NULL)),
  CHECK (NOT verified OR digits IS NOT NULL),
  CHECK (family_id IS NULL OR verified)
);
CREATE INDEX pairing_expiry ON pairing (expires_at);
